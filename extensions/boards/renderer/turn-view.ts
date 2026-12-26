// Whose turn it is in an impeded issue and why, as data and then as DOM: the same line on a card, a row and a line of the panel. The
// rule is the issues' (`impededBy`); here is only how it is drawn. Pure of requests: the link to the awaited issue is the pane's click.
import { dueWords, impededBy, NO_REASON, reviewOf, type Impeded, type ImpededTurn } from '../../issues/hold-view.ts'
import type { Summary } from '../../issues/schema.ts'
import { issueNo, issueSaid, issueThe, planStateCount } from '../../issues/words.ts'
import { el } from './dom.ts'
import { glyph, type GlyphName } from './glyphs.ts'

export interface TurnView extends Pick<Impeded, 'turn' | 'from' | 'words' | 'issue' | 'reason'> {
  icon: GlyphName
  /** The reason where there is one line for everything. */
  short: string
  /** The reason in full, what the agent wrote when the reason is not it, and the deadline: a cut line still says it all. */
  tip: string
  /** The deadline to review ("hoje, 18:00"), or that it passed ("venceu às 12:00"); with nothing on the record, when the tether will ask the owner, while that is to come. */
  due?: { text: string; late: boolean }
}

export const REVIEW_BY = 'rever até'

const ICON: Readonly<Record<ImpededTurn, GlyphName>> = { you: 'question', to: 'question', owner: 'question', issue: 'flag', machine: 'memory', paused: 'pause' }

/** The turn says one of the things that wait for the person (`withYou`), and not that the owner does not answer. */
export const saysWait = (v: TurnView | undefined): boolean => v?.turn === 'you' && v.from !== 'silence'

/** What an issue of the moment `impeded` says of its turn; undefined in any other moment. */
export function turnView(s: Summary, now: number): TurnView | undefined {
  const by = impededBy(s, now)
  if (!by) return undefined
  const { turn, from, words, issue, reason, short = reason, late } = by
  const review = reviewOf(s, now)
  const due = review === undefined ? undefined : dueWords(review, now)
  const wrote = s.hold && s.hold.reason !== NO_REASON && s.hold.reason !== reason ? s.hold.reason : ''
  return {
    turn, from, words, reason, short, icon: late ? 'alarm' : ICON[turn], ...(issue ? { issue } : {}), ...(due ? { due } : {}),
    tip: [reason, wrote, due && !due.late ? `${REVIEW_BY} ${due.text}` : ''].filter(Boolean).join('\n'),
  }
}

/** The number of the awaited issue, which opens that issue and not the card it is on. */
function issueLink({ id, number }: { id: string; number: number }): HTMLButtonElement {
  const b = el('button', 'bd-go', issueNo(number))
  b.type = 'button'
  b.dataset.act = 'issue'
  b.dataset.issue = id
  b.title = `Abrir a ${issueThe({ number })}`
  b.setAttribute('aria-label', `abrir a issue ${issueSaid(number)}`)
  return b
}

/** Icon (a dot when it is the person's turn) and "espera …"; with `why`, the reason beside it, cut to the line. */
export function buildTurn(v: TurnView, why?: string): HTMLElement {
  const line = el('span', `bd-tu ${v.turn}`)
  const words = el('span', 'tu')
  if (v.issue) words.append(v.words.slice(0, -issueNo(v.issue.number).length), issueLink(v.issue))
  else words.textContent = v.words
  line.append(v.turn === 'you' ? el('span', 'bd-dotm') : glyph(v.icon), words)
  if (why !== undefined) line.append(tipped(el('span', 'wy', why), v.tip))
  return line
}

/** The reason under the turn, on an expanded card. */
export const buildWhy = (v: TurnView): HTMLElement => tipped(el('span', 'bd-why', v.reason), v.tip)

/** "hoje, 18:00" ("rever até" before it where no header says so), or "venceu às 12:00"; empty with no deadline. */
export function buildDue(v: TurnView | undefined): HTMLElement {
  const cell = el('span', 'bd-l-v')
  if (!v?.due) return cell
  if (v.due.late) cell.append(el('span', 'late', v.due.text))
  else cell.append(el('span', 'pre', `${REVIEW_BY} `), v.due.text)
  return cell
}

export interface SideView { text: string; tip: string }
/** "1 impedido": steps impeded while another goes on. `n`: what the plan's number counts, else the leaves. */
export function sideView(s: Summary, n: number): SideView | undefined {
  if (s.stage === 'impeded' || s.stage === 'closed' || s.counts.blocked === 0) return undefined
  const text = planStateCount('blocked', n || s.counts.blocked)
  return { text, tip: s.hold ? `${s.hold.text}: ${s.hold.reason}` : text }
}
export function buildSide(v: SideView): HTMLElement {
  const m = tipped(el('span', 'bd-mk'), v.tip)
  m.append(glyph('warning-circle'), v.text)
  return m
}

function tipped(node: HTMLElement, tip: string): HTMLElement {
  node.title = tip
  return node
}
