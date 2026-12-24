// What the closed column (kanban) and the closed issues of the list show: the latest five, then "Ver todos (N)" with the last
// seven days and the archive (done-rules.ts). The stage is read in pages ordered by `updated`, and an issue is never closed after
// its last change, so what is not loaded was closed at or before the oldest loaded `updated`: that says when a number or an order
// is certain. A number that is not certain is left out, never guessed. Pure: no DOM, no requests, no clock.
import type { Summary } from '../issues/schema.ts'
import { DONE_ARCHIVE_AFTER_MS, splitDone } from '../done-rules.ts'

/** How many archived issues "Ver mais antigos" brings at a time. */
export const ARCHIVE_BLOCK = 20

export const closedAtOf = (s: Pick<Summary, 'closedAt' | 'updated'>): string => s.closedAt ?? s.updated

export interface ClosedInput {
  /** The loaded closed issues the word and the desk leave in sight. */
  items: readonly Summary[]
  /** The loaded closed issues, all of them, newest `updated` first. */
  loaded: readonly Summary[]
  /** How many the daemon counts in the stage. */
  total: number
  /** A typed word or the desk cut narrows what is loaded: the daemon's total does not count it. */
  narrowed: boolean
  open: boolean
  limit: number
  now: number
}

export interface ClosedView {
  open: boolean
  /** Every closed one of the cut; undefined while it is not known. */
  total: number | undefined
  /** The latest five of the last seven days: what is shown collapsed. */
  shown: Summary[]
  /** Every one of the last seven days, once all of them are loaded. */
  recent: Summary[]
  recentComplete: boolean
  /** The archive shown so far, and how many it holds (undefined while not known). */
  older: Summary[]
  archivedTotal: number | undefined
  hasOlder: boolean
  link: boolean
  /** Nothing in the last seven days, but there is an archive. */
  noneRecent: boolean
  /** More pages are needed to say all of the above. */
  want: boolean
}

export function closedView(i: ClosedInput): ClosedView {
  const left = Math.max(0, i.total - i.loaded.length)
  const last = i.loaded.at(-1)
  // What is not loaded was closed at or before `floor`.
  const floor = left === 0 ? -Infinity : last ? Date.parse(last.updated) : Infinity
  const complete = left === 0 || i.now - floor > DONE_ARCHIVE_AFTER_MS
  const total = !i.narrowed ? i.total : left === 0 ? i.items.length : undefined
  const { shown, more, archived } = splitDone(i.items, i.now, closedAtOf)
  const recent = [...shown, ...more]
  const link = total !== undefined ? total > shown.length : true
  const open = i.open && link
  const sure = archived.filter((s) => Date.parse(closedAtOf(s)) >= floor)
  const older = open ? sure.slice(0, i.limit) : []
  const archivedTotal = complete && total !== undefined ? total - recent.length : undefined
  const hasOlder = open && (archivedTotal !== undefined ? older.length < archivedTotal : left > 0 || older.length < sure.length)
  const short = open && older.length < i.limit && hasOlder
  return {
    open, total, shown, recent, recentComplete: complete, older, archivedTotal, hasOlder, link,
    noneRecent: complete && shown.length === 0 && (total !== undefined ? total > 0 : archived.length > 0),
    want: left > 0 && (!complete || i.narrowed || short),
  }
}
