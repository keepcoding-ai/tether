// A deadline passes with no event of the daemon's, and a pane has no clock of its own (its hours are read at each drawing). So a pane in
// sight holds ONE timer, aimed at the nearest deadline of what it shows; nothing ticks before that, and with none there is no timer.
// Used by the issue's tab and by the board.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'

/** The longest wait `setTimeout` takes; a deadline further than that is aimed at again when it ends. */
const WAIT_MAX = 2 ** 31 - 1

export interface Timers { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }
/** Under Node (no page) a deadline hours away does not hold the process open; a page's timer is a number and has no `unref`. */
const start = (fn: () => void, ms: number): unknown => { const h: unknown = setTimeout(fn, ms); (h as { unref?(): void }).unref?.(); return h }
const REAL: Timers = { set: start, clear: (h) => { clearTimeout(h as ReturnType<typeof setTimeout>) } }

export class DeadlineTimer implements IDisposable {
  private readonly passed: () => void
  private readonly timers: Timers
  private armed: { at: number; handle: unknown } | undefined

  /** `passed`: the moment came (or the longest wait ended); it draws and aims again. */
  constructor(passed: () => void, timers = REAL) {
    this.passed = passed
    this.timers = timers
  }

  /** Aims at `at`, in place of what it was aimed at; undefined: at nothing. The same moment again keeps the timer it has. */
  aim(at: number | undefined, now: number): void {
    if (at === this.armed?.at) return
    this.dispose()
    if (at === undefined) return
    const handle = this.timers.set(() => { this.armed = undefined; this.passed() }, Math.min(Math.max(0, at - now), WAIT_MAX))
    this.armed = { at, handle }
  }

  /** Lets the timer go; `aim` may arm it again. */
  dispose(): void {
    if (this.armed) this.timers.clear(this.armed.handle)
    this.armed = undefined
  }
}
