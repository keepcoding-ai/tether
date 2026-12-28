// How the pane helps reading, as pure rules (no DOM): where the "Novas mensagens" line goes, when the jump pill shows, and what
// "Copiar como markdown" puts on the clipboard. The pane only reads the numbers and draws.
import type { Line } from '../rules.ts'
import { timeOf } from './view-model.ts'

type Speaker = Pick<Line, 'kind' | 'seq' | 'from'>

export const isMine = (l: Pick<Line, 'from'>): boolean => l.from.seat === 'user' || l.from.role === 'moderator'

/**
 * The speech the "Novas mensagens" line goes before: the first speech (a say or a poll, not a notice, not hers) newer than `seen`,
 * the last number she saw. `undefined`: nothing unread, no line. The pane asks this when it opens or comes back into view
 * (never per message), keeps the answer until she speaks, and asks again on the next return.
 */
export function firstUnreadSeq(lines: readonly Speaker[], seen: number): number | undefined {
  for (const l of lines) if (l.seq > seen && (l.kind === 'message' || l.kind === 'poll') && !isMine(l)) return l.seq
  return undefined
}

/** Scrolled up past this many view heights from the end, the jump pill shows even with nothing new. */
export const FAR_VIEWS = 2

/** Whether the view is far above the end: more than FAR_VIEWS screens of conversation lie below it. */
export const isFarUp = (scrollTop: number, clientHeight: number, scrollHeight: number): boolean =>
  clientHeight > 0 && scrollHeight - scrollTop - clientHeight > clientHeight * FAR_VIEWS

/** What the jump pill shows: with unread speeches their count ("N"), far above the end only the arrow (0), nothing at the end. */
export function jumpPill(stick: boolean, unread: number, far: boolean): { show: boolean; count: number } {
  if (stick) return { show: false, count: 0 }
  if (unread > 0) return { show: true, count: unread }
  return { show: far, count: 0 }
}

/** The number on the jump button's corner: the count itself up to 99, then "99+". */
export const unreadBadge = (n: number): string => (n > 99 ? '99+' : String(n))

/** The jump click glides when less than FAR_VIEWS screens lie below the view, and goes straight when more do. */
export function jumpBehavior(scrollTop: number, clientHeight: number, scrollHeight: number): 'smooth' | 'auto' {
  return isFarUp(scrollTop, clientHeight, scrollHeight) ? 'auto' : 'smooth'
}

/** A speech as markdown to paste elsewhere: "**author** · 14:03", a blank line, then the body as it was written. */
export function speechAsMarkdown(line: Pick<Line, 'body' | 'at'>, who: string): string {
  const time = timeOf(line.at)
  return `**${who}**${time === '' ? '' : ` · ${time}`}\n\n${line.body}`
}
