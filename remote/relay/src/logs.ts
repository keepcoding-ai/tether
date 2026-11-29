// The relay's log at the process boundary (T8-8). Every refusal and limit is an event of the core, and a stranger can
// make thousands of them a second: one line each would fill the operator's disk. Those events go out folded, one line
// per second per kind, with how many there were (`n`). What is rare and is the operator's business (start, stop,
// stats, the operator's bans and files) goes out as it comes.
//
// A kind is the event with its string fields (`leg`, `scope`, `dir`, `reason`...): small fixed sets in the core, so a
// line still says which limit was hit. Numeric fields (counts, sizes) are dropped: they are per occurrence.
import type { RelayLog } from './core.ts'

/**
 * Events written as they come: the process's own lines, the two operator files, what the operator did to the ban
 * list, and a defect of the core. `ban.auto` and `ban.evict` are folded like any limit: disposable fake houses can
 * get themselves banned on purpose, many a second (T8R-8).
 */
const PASS_PREFIXES = ['relay.', 'bans.', 'prefixes.', 'core.'] as const
const PASS_EVENTS = new Set(['ban.operator', 'ban.operator-full', 'ban.list', 'ban.lifted', 'ban.truncated'])

/** Kinds kept apart at once. More than the core can name: past it, a kind folds into its bare event. */
const MAX_KINDS = 256

export interface FoldedLog {
  /** The log to hand the relay. */
  readonly log: RelayLog
  /** Writes what was folded since the last flush, one line per kind, and starts again. */
  flush(): void
  /** Flushes and stops the timer. */
  stop(): void
}

export function foldedLog(sink: RelayLog, everyMs = 1_000): FoldedLog {
  const counts = new Map<string, { event: string; fields: Record<string, string>; n: number }>()
  const flush = (): void => {
    for (const { event, fields, n } of counts.values()) sink(event, { ...fields, n })
    counts.clear()
  }
  const timer = everyMs > 0 ? setInterval(flush, everyMs) : undefined
  timer?.unref()
  const log: RelayLog = (event, fields = {}) => {
    if (PASS_EVENTS.has(event) || PASS_PREFIXES.some(p => event.startsWith(p))) return sink(event, fields)
    const kept: Record<string, string> = {}
    for (const [k, v] of Object.entries(fields)) if (typeof v === 'string') kept[k] = v
    let key = `${event}\u0000${JSON.stringify(kept)}`
    let entry = counts.get(key)
    if (!entry && counts.size >= MAX_KINDS) {
      key = event
      entry = counts.get(key)
      if (!entry) { entry = { event, fields: {}, n: 0 }; counts.set(key, entry) }
    } else if (!entry) {
      entry = { event, fields: kept, n: 0 }
      counts.set(key, entry)
    }
    entry.n++
  }
  return {
    log, flush,
    stop: () => { if (timer) clearInterval(timer); flush() },
  }
}
