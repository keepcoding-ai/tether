// When an issue has news for the person (pure). News is a change the person did not make since she last saw the issue.
import type { IssueDocument, Summary } from '../schema.ts'
import type { Seen } from './news-memory.ts'
import type { EmbedMarks } from '../../channels/renderer/embed.ts'
import type { PaneView } from './flip-rules.ts'
import { attachmentItem } from '../../../app/shared/tether-url.ts'

/** The summary moved after what was seen, and not by the person. Never seen: no news (the first sight writes the baseline). A missing `updatedBy` counts as news. */
export function hasNews(summary: Pick<Summary, 'updated' | 'updatedBy'> | undefined, seen: Pick<Seen, 'at'> | undefined, me: string): boolean {
  if (!summary || !seen) return false
  return summary.updated > seen.at && summary.updatedBy !== me
}

/** The ends of the flip: a dot on "issue" for news (while the person is on the channel; on the issue she is reading it), the channel's unread number and a dot when something is to her. */
export interface FlipMarks { issueDot: boolean; unread: number; channelDot: boolean }

export function flipMarks(news: boolean, view: PaneView, marks: Pick<EmbedMarks, 'unread' | 'toMe'> | undefined): FlipMarks {
  return { issueDot: news && view === 'channel', unread: marks?.unread ?? 0, channelDot: (marks?.toMe ?? 0) > 0 }
}

export const flipMarksSig = (m: FlipMarks): string => `${m.issueDot ? 1 : 0}.${m.unread}.${m.channelDot ? 1 : 0}`

// ---- the items ---------------------------------------------------------------------------------

/** What the rules need of an item: its id, its last change, and its author (`by`: the item's own field, who wrote it; the schema keeps no author per change). */
export interface NewsItem { id: string; updated: string; by: string; updatedBy?: string }

/** The item changed after what was seen of it, and its author is not the person. An item never seen while the issue was: what was seen of the issue (`at`) is the mark. Never seen issue: no news. */
export function itemHasNews(item: NewsItem, seen: Seen | undefined, me: string): boolean {
  if (!seen || (item.updatedBy ?? item.by) === me) return false
  return item.updated > (seen.items[item.id] ?? seen.at)
}

/** An attachment as a news item: keyed `file:<name>` (never an item id), changed at its `at`, by whoever put it (empty for a file put there by hand: someone else). */
export const attachmentNews = (a: { name: string; at: string; by?: string }): NewsItem => ({ id: attachmentItem(a.name), updated: a.at, by: a.by ?? '' })

/** The items of a document that count for news, attachments included (the workflow's rules do not). */
export const newsItemsOf = (doc: Pick<IssueDocument, 'questions' | 'plan' | 'yours' | 'deliverables'> & { attachments?: IssueDocument['attachments'] }): NewsItem[] =>
  [...doc.questions, ...doc.plan, ...doc.yours, ...doc.deliverables, ...(doc.attachments ?? []).map(attachmentNews)]

/** The ids of the items with news; empty when the issue was never seen. */
export function itemsWithNews(items: readonly NewsItem[], seen: Seen | undefined, me: string): Set<string> {
  const out = new Set<string>()
  if (seen) for (const it of items) if (itemHasNews(it, seen, me)) out.add(it.id)
  return out
}

/** How many of these ids have news: the number a folded section says. */
export const countNews = (ids: readonly string[], news: ReadonlySet<string>): number => ids.reduce((n, id) => n + (news.has(id) ? 1 : 0), 0)

export const newsWord = (n: number): string => `${n} ${n === 1 ? 'novidade' : 'novidades'}`

/** The same ids in the two sets (for knowing whether a drawing must be redone). */
export const sameNews = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((id) => b.has(id))

/**
 * What to write in the memory when the person is looking: each item on show is seen at its `updated`; an item out of sight that has news
 * and no entry is pinned at what was seen of the issue, so the summary's own advance does not swallow its news. Nothing is
 * written for an issue never seen (its first sight is the baseline).
 */
export function itemsToSee(items: readonly NewsItem[], shown: ReadonlySet<string>, seen: Seen | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!seen) return out
  for (const it of items) {
    const was = seen.items[it.id]
    if (shown.has(it.id)) { if (was === undefined || was < it.updated) out[it.id] = it.updated }
    else if (was === undefined && it.updated > seen.at) out[it.id] = seen.at
  }
  return out
}

/**
 * The one flash rule, shared by every list of rows: a row that gains news flashes once. `flash` takes the ids that came into `next` and
 * were not in `prev`, and drops those that are not this list's (`mine`); the list takes an id out of `flash` when it draws that row.
 */
export function flashArrivals(flash: Set<string>, prev: ReadonlySet<string>, next: ReadonlySet<string>, mine: (id: string) => boolean): void {
  for (const id of next) if (!prev.has(id) && mine(id)) flash.add(id)
  for (const id of [...flash]) if (!mine(id)) flash.delete(id)
}

/** The ids in one set and not in the other (the rows to draw again when the news moved). */
export function newsMoves(a: ReadonlySet<string>, b: ReadonlySet<string>): string[] {
  const out: string[] = []
  for (const id of a) if (!b.has(id)) out.push(id)
  for (const id of b) if (!a.has(id)) out.push(id)
  return out
}
