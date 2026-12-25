import { setTimeout as sleep } from 'node:timers/promises'

/** Waits for a condition, at most 5 seconds. */
export async function until(done) {
  const deadline = Date.now() + 5000
  while (!done()) {
    if (Date.now() > deadline) throw new Error('the condition never came')
    await sleep(5)
  }
}
