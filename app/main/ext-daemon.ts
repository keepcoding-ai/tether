// Extension requests and events, Electron main's half (TetherMain.daemon): the same line to an extension's daemon half that
// the renderer has (app/renderer/door/ext-requests.ts), over main's own connection to tetherd. It works with no window: an
// extension's main side hears its daemon and asks it while the app sits in the tray. `request` sends `ext-request` with the
// extension's own id (the host sets `ext`, never the extension); `onEvent` hears that extension's `ext-event` of that name.
// The listeners live here, not on a connection: a reconnection changes nothing for them. Pure: main.ts feeds it.
import type { Reply } from '../../src/daemon/protocol.ts'
import type { RequestBody } from '../shared/api.ts'
import { NO_DAEMON } from '../shared/api.ts'
import { toDisposable, type IDisposable } from '../shared/vscode-lifecycle.ts'

/** A request the daemon refused: `code` is the pipe's error code (`unknown-request`, `bad-request`, or the handler's own). */
export class MainExtRequestError extends Error {
  readonly code: string
  constructor(code: string, message: string) { super(message); this.code = code; this.name = 'MainExtRequestError' }
}

/** One extension's way to its daemon half from Electron main. */
export interface MainDaemon {
  /** Asks the handler the extension's daemon half registered under `name`; rejects at once while main has no connection. */
  request<T = unknown>(name: string, args?: unknown): Promise<T>
  /** Hears every `events.emit(name, payload)` of the extension's daemon half, across reconnections. */
  onEvent<T = unknown>(name: string, listener: (payload: T) => void): IDisposable
  /** Runs now when main is connected, and again on every new connection. No timer, no polling. */
  onConnected(listener: () => void): IDisposable
  /** Runs every time main loses its connection to tetherd. */
  onLost(listener: () => void): IDisposable
}

export const inertMainDaemon: MainDaemon = {
  request: () => Promise.reject(new MainExtRequestError('bad-request', NO_DAEMON)),
  onEvent: () => toDisposable(() => {}),
  onConnected: () => toDisposable(() => {}),
  onLost: () => toDisposable(() => {}),
}

export class MainExtDaemon {
  /** ext → name → listeners. Grows with what the extensions listen to, never with the events. */
  private readonly listeners = new Map<string, Map<string, Set<(payload: unknown) => void>>>()
  private readonly connectedSet = new Set<() => void>()
  private readonly lostSet = new Set<() => void>()
  private readonly ask: (body: RequestBody) => Promise<Reply>
  private live = false

  constructor(ask: (body: RequestBody) => Promise<Reply>) { this.ask = ask }

  /** main has a (new) connection to tetherd. */
  connected(): void {
    this.live = true
    for (const fn of [...this.connectedSet]) this.run(fn, 'connected')
  }

  /** main lost its connection to tetherd. */
  lost(): void {
    if (!this.live) return
    this.live = false
    for (const fn of [...this.lostSet]) this.run(fn, 'lost')
  }

  /** tetherd's `ext-event`: only the listeners of that extension and name run. */
  event(e: { ext: string; name: string; payload?: unknown }): void {
    const set = this.listeners.get(e.ext)?.get(e.name)
    if (!set) return
    for (const fn of [...set]) {
      try { fn(e.payload) } catch (err) { console.error(`ext-event ${e.ext}/${e.name}:`, err) }
    }
  }

  apiFor(ext: string): MainDaemon {
    return {
      request: async <T>(name: string, args?: unknown): Promise<T> => {
        const reply = await this.ask({ t: 'ext-request', ext, name, ...(args === undefined ? {} : { args }) } as RequestBody)
        if (reply.t === 'error') throw new MainExtRequestError(reply.code, reply.message)
        return (reply as { result?: unknown }).result as T
      },
      onEvent: <T>(name: string, listener: (payload: T) => void): IDisposable => {
        let byName = this.listeners.get(ext)
        if (!byName) this.listeners.set(ext, byName = new Map())
        let set = byName.get(name)
        if (!set) byName.set(name, set = new Set())
        const fn = listener as (payload: unknown) => void
        set.add(fn)
        return toDisposable(() => {
          set.delete(fn)
          if (set.size === 0) byName.delete(name)
          if (byName.size === 0) this.listeners.delete(ext)
        })
      },
      onConnected: listener => {
        this.connectedSet.add(listener)
        if (this.live) this.run(listener, 'connected')
        return toDisposable(() => { this.connectedSet.delete(listener) })
      },
      onLost: listener => {
        this.lostSet.add(listener)
        return toDisposable(() => { this.lostSet.delete(listener) })
      },
    }
  }

  private run(fn: () => void, what: string): void {
    try { fn() } catch (err) { console.error(`ext daemon ${what}:`, err) }
  }
}
