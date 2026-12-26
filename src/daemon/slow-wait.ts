// What a wait with no deadline leaves in the log: a line once it has lasted SLOW_WAIT_MS, then one every SLOW_WAIT_EVERY_MS,
// and one when it ends, if any was written. It never ends the wait. One timer per wait, gone with it.

export const SLOW_WAIT_MS = 30_000
export const SLOW_WAIT_EVERY_MS = 300_000

export interface WaitClock {
  now(): number
  /** Runs `fn` once after `ms`; the answer cancels it. */
  after(ms: number, fn: () => void): () => void
}

const realClock: WaitClock = {
  now: () => Date.now(),
  after: (ms, fn) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t) },
}

/** Begins to watch a wait; the answer stops it. `say` gets the end of a sentence: "is still waited for after 30 s". */
export function tellSlow(say: (text: string) => void, clock: WaitClock = realClock): () => void {
  const began = clock.now()
  const seconds = (): number => Math.round((clock.now() - began) / 1000)
  let told = false
  let over = false
  let cancel: () => void
  const next = (ms: number): void => {
    cancel = clock.after(ms, () => { next(SLOW_WAIT_EVERY_MS); told = true; say(`is still waited for after ${seconds()} s`) })
  }
  next(SLOW_WAIT_MS)
  return () => {
    if (over) return
    over = true
    cancel()
    if (told) say(`is no longer waited for, after ${seconds()} s`)
  }
}
