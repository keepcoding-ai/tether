// Extension requests and events (N1, renderer half): `ui.daemon.request(name, args)` sends `ext-request` with the extension's
// own id (the core sets `ext`, never the extension), and `ui.daemon.onEvent(name, listener)` hears the daemon's `ext-event` of
// that extension and name. The listeners live here, not on a connection: a reconnection changes nothing for them. Pure (no DOM).
import type { IDisposable } from '../../shared/vscode-lifecycle.ts'
import { toDisposable } from '../../shared/vscode-lifecycle.ts'
import type { DaemonAsk } from './objects.ts'
import { NO_DAEMON } from '../../shared/api.ts'

/** The daemon's `ext-event` body (without the `t`). */
export interface ExtEventBody { ext: string; name: string; payload?: unknown }

/** A request the daemon refused: `code` is the pipe's error code (`unknown-request`, `bad-request`, or the handler's own). */
export class ExtRequestError extends Error {
  readonly code: string
  constructor(code: string, message: string) { super(message); this.code = code; this.name = 'ExtRequestError' }
}

/** Whether a request failed only because main has no connection to tetherd (yet, or again): tetherd may just be late. */
export function isOffline(e: unknown): boolean {
  return e !== null && typeof e === 'object' && (e as { message?: unknown }).message === NO_DAEMON
}

/** The first pause before a read that failed for lack of a connection is tried again; it doubles up to OFFLINE_RETRY_MAX_MS. */
export const OFFLINE_RETRY_MIN_MS = 500
export const OFFLINE_RETRY_MAX_MS = 10_000

/**
 * One reader's retry while tetherd is away (a pane's first read, a list read at start). Costs nothing while the reader is fine:
 * a timer and a place in the connection's wait list exist only between a failure for lack of a connection and the next try.
 */
export interface OfflineRetry {
  /**
   * After a failed read: when `e` is the lack of a connection to tetherd, `again` runs later (a growing pause, 0.5 s doubling
   * to 10 s, or at once when tetherd is connected again) and the answer is true. Any other failure answers false (no retry).
   */
  failed(e: unknown): boolean
  /** The read succeeded: the pause starts over and nothing is pending. */
  succeeded(): void
  /** The reader went: nothing more runs. */
  dispose(): void
}

export interface ExtRequestOptions {
  /** The `ctx.call` of the command that asks: tetherd tells the handler which agent acts, and refuses it once that call is over. */
  call?: string | undefined
}

/** One extension's way to its daemon half (the `daemon` block of the TetherUi). */
export interface ExtDaemon {
  /** Asks the handler the extension's daemon half registered under `name`; resolves with its result (undefined when none). */
  request<T = unknown>(name: string, args?: unknown, opts?: ExtRequestOptions): Promise<T>
  /** Hears every `events.emit(name, payload)` of the extension's daemon half, across reconnections. */
  onEvent<T = unknown>(name: string, listener: (payload: T) => void): IDisposable
  /**
   * A retry for a read that may run before tetherd answers (at mount, at start): call `failed(e)` in the read's catch and
   * `succeeded()` after it worked; `again` is the read. While main has no connection its `request` fails at once, so a reader
   * without this keeps the first failure for good.
   */
  retrier(again: () => void): OfflineRetry
  /**
   * `listener` runs when tetherd is connected: at start and again on EVERY reconnection (a new connection forgets what the
   * extension asked the daemon to keep, e.g. a watch), right after the readers waiting for it were told. No timer, no polling.
   */
  onConnected?(listener: () => void): IDisposable
}

export class ExtRequests {
  /** ext → name → listeners. Grows with what the extensions listen to, not with events. */
  private readonly listeners = new Map<string, Map<string, Set<(payload: unknown) => void>>>()
  private readonly ask: DaemonAsk
  /** The retries waiting for tetherd: run at once by `connected`. Holds only readers between a failure and their next try. */
  private readonly waiting = new Set<() => void>()
  /** ext → listeners of `onConnected`. Grows with the extensions that listen, never with the connections. */
  private readonly connectedBy = new Map<string, Set<() => void>>()

  constructor(ask: DaemonAsk) { this.ask = ask }

  /** tetherd answers again (the slot list was read on a new connection): every reader waiting for it tries now. */
  connected(): void {
    const now = [...this.waiting]
    this.waiting.clear()
    for (const fn of now) {
      try { fn() } catch (err) { console.error('offline retry:', err) }
    }
    for (const [ext, set] of [...this.connectedBy]) {
      for (const fn of [...set]) {
        try { fn() } catch (err) { console.error(`connected ${ext}:`, err) }
      }
    }
  }

  retrier(again: () => void): OfflineRetry {
    let delay = OFFLINE_RETRY_MIN_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    let gone = false
    const clear = (): void => {
      if (timer !== undefined) { clearTimeout(timer); timer = undefined }
      this.waiting.delete(fire)
    }
    const fire = (): void => {
      clear()
      if (!gone) again()
    }
    return {
      failed: e => {
        if (gone || !isOffline(e)) return false
        clear()
        timer = setTimeout(fire, delay)
        delay = Math.min(delay * 2, OFFLINE_RETRY_MAX_MS)
        this.waiting.add(fire)
        return true
      },
      succeeded: () => { clear(); delay = OFFLINE_RETRY_MIN_MS },
      dispose: () => { gone = true; clear() },
    }
  }

  apiFor(ext: string): ExtDaemon {
    return {
      request: async <T>(name: string, args?: unknown, opts?: ExtRequestOptions): Promise<T> => {
        const reply = await this.ask({ t: 'ext-request', ext, name, ...(args === undefined ? {} : { args }), ...(opts?.call === undefined ? {} : { call: opts.call }) })
        if (reply.t === 'error') throw new ExtRequestError(reply.code, reply.message)
        return (reply as { result?: unknown }).result as T
      },
      onEvent: <T>(name: string, listener: (payload: T) => void): IDisposable => {
        let byName = this.listeners.get(ext)
        if (!byName) { byName = new Map(); this.listeners.set(ext, byName) }
        let set = byName.get(name)
        if (!set) { set = new Set(); byName.set(name, set) }
        const fn = listener as (payload: unknown) => void
        set.add(fn)
        return toDisposable(() => {
          const now = this.listeners.get(ext)?.get(name)
          if (!now) return
          now.delete(fn)
          if (now.size === 0) this.listeners.get(ext)!.delete(name)
          if (this.listeners.get(ext)!.size === 0) this.listeners.delete(ext)
        })
      },
      retrier: again => this.retrier(again),
      onConnected: (listener: () => void): IDisposable => {
        let set = this.connectedBy.get(ext)
        if (!set) { set = new Set(); this.connectedBy.set(ext, set) }
        set.add(listener)
        return toDisposable(() => {
          const now = this.connectedBy.get(ext)
          if (!now) return
          now.delete(listener)
          if (now.size === 0) this.connectedBy.delete(ext)
        })
      },
    }
  }

  /** The daemon's `ext-event`. One listener that throws does not stop the others. */
  apply(e: ExtEventBody): void {
    const set = this.listeners.get(e.ext)?.get(e.name)
    if (!set) return
    for (const fn of [...set]) {
      try { fn(e.payload) } catch (err) { console.error(`ext-event ${e.ext}/${e.name}:`, err) }
    }
  }
}
