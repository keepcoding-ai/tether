// The 12 h of an unlock by this page's own clock (./entry.ts): past them what is in sight is covered, before the house is asked
// anything. The house counts them again from each proof that opens (`uv.assert`: the unlock, and the window, which renews it),
// and so does this. The proof of one act opens nothing there: counting from it would leave the screen in sight past the lock.
import { ABS_LOCK_MS } from '../../../../src/remote/index.ts'
import type { Prover } from '../manage.ts'

export interface CoverClock {
  /** Counts to the end of the last unlock: called at each one, and when a page that slept comes back. */
  arm(): void
}

export function coverClock(o: {
  /** When the person last opened; undefined: this page does not know. */
  at(): number | undefined
  /** The 12 h are over: what `at` says is of no use any more. */
  over(): void
  now?: () => number
  setTimer?: (f: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
}): CoverClock {
  const now = o.now ?? Date.now
  const setTimer = o.setTimer ?? ((f: () => void, ms: number) => setTimeout(f, ms))
  const clearTimer = o.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>))
  let timer: unknown
  const arm = (): void => {
    if (timer !== undefined) clearTimer(timer)
    timer = undefined
    const at = o.at()
    if (at === undefined) return
    const left = at + ABS_LOCK_MS - now()
    if (left > 0) timer = setTimer(arm, left)
    else o.over()
  }
  return { arm }
}

/** The person's prover, telling each window the house opened: her unlock begins again there. */
export const tellingOpen = (p: Prover, opened: () => void): Prover => ({
  act: (s, op, actId, body, again) => p.act(s, op, actId, body, again),
  async window(s, deviceId, act) {
    const r = await p.window(s, deviceId, act)
    if (r.ok) opened()
    return r
  },
})
