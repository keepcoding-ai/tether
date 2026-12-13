// A deadline for what an E2E waits on. Playwright's `keyboard`, `mouse` and `evaluate` calls take no timeout of their own, and a
// hand-made polling loop ends only when its condition comes: a page that stops answering held a test (and the battery behind
// it) for 30 minutes. Every wait of a test goes through here, so a condition that never comes fails, saying what it waited for.
// Used by: app.html-preview. (A test that waits for more than the default timeouts of `page.waitForFunction` should too.)

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

/** `work`'s result, or a rejection naming `what` when it has not settled in `ms` (the timer never keeps the process alive). */
export function deadline<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no answer in ${ms} ms`)), ms)
    timer.unref()
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

/**
 * Polls `check` until it is true or `ms` has passed. A `check` that itself hangs (an evaluate on a page that does not answer)
 * counts against the same deadline. The error says what was expected: `what`, or the source of the condition.
 */
export async function waitUntil(check: () => Promise<boolean> | boolean, ms = 10_000, what?: string): Promise<void> {
  const label = what ?? check.toString().replace(/\s+/g, ' ').slice(0, 160)
  const end = Date.now() + ms
  await deadline((async () => {
    while (Date.now() < end) { if (await check()) return; await sleep(100) }
    throw new Error(`condition not met in ${ms} ms: ${label}`)
  })(), ms + 1000, `condition (${label})`)
}

/** Where a long test is, for the message of the deadline that ends it. */
export class Progress {
  at = 'start'
  mark(step: string): void { this.at = step; console.error(`[step] ${step}`) }
}
