// What a list or column shows of its done items: one rule for every screen, desktop and remote web.
// Nothing is dropped: archived is only a place not shown by default, and every item can be reopened.

export const DONE_SHOWN_MAX = 5
export const DONE_ARCHIVE_AFTER_MS = 7 * 24 * 60 * 60 * 1000

// ISO text (issue `closedAt`, effort `updated`, channel `closed.at`), epoch ms (tabs, sessions) or Date.
export type DoneAt = string | number | Date | null | undefined

export interface DoneSplit<T> { shown: T[]; more: T[]; archived: T[] }

const timeOf = (at: DoneAt): number =>
  typeof at === 'string' ? Date.parse(at) : at instanceof Date ? at.getTime() : typeof at === 'number' ? at : NaN

// Newest first. An item with no usable date goes last, in the order given, and is never archived.
export function splitDone<T>(items: readonly T[], now: number, doneAt: (item: T) => DoneAt): DoneSplit<T> {
  const dated = items.map((item) => {
    const at = timeOf(doneAt(item))
    return { item, at: Number.isFinite(at) ? at : -Infinity }
  })
  dated.sort((a, b) => (a.at === b.at ? 0 : b.at > a.at ? 1 : -1))
  const out: DoneSplit<T> = { shown: [], more: [], archived: [] }
  for (const { item, at } of dated) {
    if (at !== -Infinity && now - at > DONE_ARCHIVE_AFTER_MS) out.archived.push(item)
    else (out.shown.length < DONE_SHOWN_MAX ? out.shown : out.more).push(item)
  }
  return out
}
