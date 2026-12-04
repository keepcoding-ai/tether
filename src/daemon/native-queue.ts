// One queue for every call that reaches node-pty's native side from the main thread (spawn, resize, release).
// node-pty (Windows) keeps a C++ vector of handles that the main thread edits on those calls and that each terminal's
// wait thread edits when its process ends, with no lock: bursts of them crash the host (0xC0000005). Here the main-thread
// side is made one-at-a-time, in order, each step on its own turn of the loop, with an optional pause after a step so
// the wait threads of terminals that just ended get a window. Callers stay asynchronous; the loop is never blocked.

export interface NativeQueueOptions {
  /** Pause after a task of the given kind before the next one starts. Default: none. */
  gapMs?: (kind: string) => number
  /** Called when a task throws (the caller's promise rejects as well). */
  onError?: (kind: string, e: unknown) => void
}

export class NativeQueue {
  private tail: Promise<void> = Promise.resolve()
  private waiting = 0
  private readonly gapMs: (kind: string) => number

  private readonly opts: NativeQueueOptions

  constructor(opts: NativeQueueOptions = {}) {
    this.opts = opts
    this.gapMs = opts.gapMs ?? (() => 0)
  }

  /** Tasks queued or running. */
  get pending(): number { return this.waiting }

  /** Runs `fn` after every earlier task finished (and its gap passed). Resolves with fn's result; a throw rejects only this caller. */
  run<T>(kind: string, fn: () => T): Promise<T> {
    this.waiting++
    const result = this.tail.then(() => new Promise<T>((resolve, reject) => {
      setImmediate(() => {
        try { resolve(fn()) } catch (e) { this.opts.onError?.(kind, e); reject(e) }
      })
    }))
    const settled = result.then(() => undefined, () => undefined)
    result.then(() => { this.waiting-- }, () => { this.waiting-- })
    this.tail = settled.then(() => {
      const gap = this.gapMs(kind)
      return gap > 0 ? new Promise<void>((r) => setTimeout(r, gap)) : undefined
    })
    return result
  }

  /** Fire-and-forget form: errors are swallowed (reported through onError). */
  post(kind: string, fn: () => void): void {
    this.run(kind, fn).catch(() => { /* reported by onError */ })
  }
}

/** The ptyd's queue: openings are spaced; resize/release only ordered. */
export const SPAWN_GAP_MS = 25
export const nativeQueue = new NativeQueue({ gapMs: (kind) => (kind === 'spawn' ? SPAWN_GAP_MS : 0) })
