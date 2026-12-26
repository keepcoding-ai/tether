// The app's half of the for-agents bridge, as the daemon's half sees it over the pipe, for the tests of its verbs: it says it
// hears, answers, and goes. And a clock moved by hand.
import type { ExtRequestHandler } from '../../src/daemon/door/types.ts'
import type { WaitClock } from '../../src/daemon/slow-wait.ts'
import { HIBERNATED_REQUEST, READY_REQUEST } from '../../extensions/for-agents/sleep-names.ts'

export function fakeAppSide() {
  const handlers = new Map<string, ExtRequestHandler<unknown>>()
  const closed = new Set<(conn: number) => void>()
  const windows = new Set<(conn: number) => void>()
  const add = <T>(set: Set<T>, l: T) => { set.add(l); return { dispose() { set.delete(l) } } }
  return {
    requests: {
      handle: (name: string, h: ExtRequestHandler<unknown>) => { handlers.set(name, h); return { dispose() { handlers.delete(name) } } },
      onConnClosed: (l: (conn: number) => void) => add(closed, l),
      onWindowGone: (l: (conn: number) => void) => add(windows, l),
    },
    ready: (page = 'page-1', conn = 1, away?: true) => handlers.get(READY_REQUEST)!({ page, ...(away ? { away } : {}) }, { client: 'app', conn }),
    answer: (args: unknown, conn = 1, client = 'app') => handlers.get(HIBERNATED_REQUEST)!(args, { client, conn }),
    connClosed: (conn = 1): void => { for (const l of closed) l(conn) },
    windowGone: (conn = 1): void => { for (const l of windows) l(conn) },
  }
}

export function handClock(): WaitClock & { pass(ms: number): void; pending(): number } {
  let now = 0
  const timers = new Set<{ at: number; fn: () => void }>()
  return {
    now: () => now,
    after: (ms, fn) => { const t = { at: now + ms, fn }; timers.add(t); return () => { timers.delete(t) } },
    pending: () => timers.size,
    pass: (ms) => {
      const end = now + ms
      for (;;) {
        const due = [...timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        timers.delete(due)
        now = due.at
        due.fn()
      }
      now = end
    },
  }
}

/** Lets what is already resolved run. */
export const settled = (): Promise<void> => new Promise((r) => setImmediate(r))
