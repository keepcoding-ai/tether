// What a channel's tab shows of its marks, from the numbers (pure, unit-tested): the quiet ring for lines nobody has seen and the
// counter for what waits for the person. The core draws them (PaneTabMark 'unread' and 'count'); the count's "99+" is its own.
import type { PaneTabMark } from '../../../app/renderer/ext-api.ts'
import { forYouLabel, unreadLabel, waitsLabel } from './view-model.ts'

/** The numbers a channel's tab reads from the marks. */
export interface ChannelTabNumbers {
  /** Lines nobody has seen, including the ones for the person. */
  unread: number
  /** Lines addressed to the person. */
  toMe: number
  /** Reactions that ask the person. */
  asks: number
  /** Open polls that wait for the person's vote. */
  owed: number
}

/**
 * The ring when lines that are not for the person wait unseen (its tip counts them); the counter when anything waits for her
 * (lines for her + reactions that ask + polls owed). Both can show; none when nothing waits.
 */
export function channelTabMarks(n: ChannelTabNumbers): PaneTabMark[] {
  const plain = Math.max(0, n.unread - n.toMe)
  const count = n.toMe + n.asks + n.owed
  const marks: PaneTabMark[] = []
  if (plain > 0) marks.push({ kind: 'unread', tip: unreadLabel(plain) })
  if (count > 0) marks.push({ kind: 'count', count, tip: n.toMe > 0 ? forYouLabel(n.toMe) : waitsLabel(n.asks, n.owed) })
  return marks
}
