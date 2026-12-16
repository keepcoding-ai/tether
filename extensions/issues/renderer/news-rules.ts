// When an issue has news for the person (pure). News is a change the person did not make since she last saw the issue.
import type { Summary } from '../schema.ts'
import type { Seen } from './news-memory.ts'
import type { EmbedMarks } from '../../channels/renderer/embed.ts'
import type { PaneView } from './flip-rules.ts'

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
