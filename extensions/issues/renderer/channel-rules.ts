// The issue and its channel, as data and words: which of a channel's issues the strip shows, the bar's word, which rows the ⋯ menu
// holds for each state, the name a new channel takes, and what "Discutir" quotes. No DOM, no clock, no requests: the callers hand in
// the summaries and the channels' feed, and what is drawn or asked is theirs.
import type { OutsideQuote } from '../../channels/renderer/embed.ts'
import { issueUrl, USER } from '../rules.ts'
import type { IssueDocument, Summary } from '../schema.ts'
import { issueTitled } from '../words.ts'
import { itemFacts } from './quote-rules.ts'

/** A channel as the issue's screen needs it: its room, whether it is closed and how many agents are in it (the feed's `list`). */
export interface ChannelInfo { id: string; name: string; closed?: unknown; members?: number }

/** The most letters of an item's text in a quote's label. */
const LABEL_TEXT_MAX = 40

/** An issue the channel's strip may show: not closed. */
export const isOpenIssue = (s: Summary): boolean => s.closedAt === undefined && s.stage !== 'closed'

/** `issue#12`: how an issue is cited (a quote's label, a line in a channel). */
export const issueRef = (s: Pick<Summary, 'number'>): string => `issue#${s.number}`

// ---- the strip -----------------------------------------------------------------------------

/** Newest change first; the number breaks a tie (the later issue first). */
const newest = (a: Summary, b: Summary): number => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : b.number - a.number)

/**
 * The issue the channel's strip shows now and the others behind its "+N". Closed ones are not there. The current one is the issue the
 * person chose in this channel (`chosen`, while it is still open and still in the channel), else the open one changed most recently.
 */
export function currentOf(issues: readonly Summary[], chosen?: string): { current: Summary; others: Summary[] } | undefined {
  const open = issues.filter(isOpenIssue).sort(newest)
  if (open.length === 0) return undefined
  const current = open.find((s) => s.id === chosen) ?? open[0]!
  return { current, others: open.filter((s) => s !== current) }
}

// ---- the bar ---------------------------------------------------------------------------------

/** The bar's value for the issue's channel: `#name`, `#name (fechado)`; the id when the channels do not know it (they may be off). */
export function channelWord(id: string, channel: ChannelInfo | undefined): string {
  if (!channel) return `#${id}`
  return `#${channel.name}${channel.closed ? ' (fechado)' : ''}`
}

// ---- the menu --------------------------------------------------------------------------------

/** The ids of the ⋯ rows about the channel, in order, for an issue that is tied (`linked`) or not. */
export function channelRowIds(linked: boolean): string[] {
  return linked ? ['issues.channel-swap', 'issues.channel-unlink'] : ['issues.channel-link', 'issues.channel-create']
}

/** The name a channel made for the issue takes (the room's rule: lowercase, digits and hyphens, at most 40). */
export function channelNameFor(s: Pick<Summary, 'number' | 'title'>): string {
  const slug = s.title.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const head = `issue-${s.number}`
  const name = slug === '' ? head : `${head}-${slug}`
  return name.slice(0, 40).replace(/-+$/g, '')
}

// ---- discuss ---------------------------------------------------------------------------------

const shorten = (t: string): string => { const one = t.replace(/\s+/g, ' ').trim(); return one.length > LABEL_TEXT_MAX ? `${one.slice(0, LABEL_TEXT_MAX - 1)}…` : one }

/** Whom a citation speaks to by itself: the agent that runs the issue (the person's own has nobody to address). */
const addressee = (s: Pick<Summary, 'owner'>): { to: string } | Record<string, never> => (s.owner !== undefined && s.owner !== USER ? { to: s.owner } : {})

/** The issue itself, quoted: `issue#12`, the address "Copiar link" gives and the title. */
export const issueQuote = (s: Pick<Summary, 'id' | 'number' | 'title' | 'owner'>, state?: { state: string; tone?: 'good' | 'warn' }): OutsideQuote =>
  ({ label: issueRef(s), link: issueUrl(s.id), text: s.title, card: { title: issueTitled(s), part: '', ...state, ...addressee(s) } })

/** What "Discutir esse assunto" puts in the channel's box: the issue or one of its items, as the document has it now, with the address "Copiar link" gives. */
export function quoteOf(doc: IssueDocument, item?: string): OutsideQuote | undefined {
  const s = doc.summary
  const f = itemFacts(doc, item)
  if (!f) return undefined
  const state = { state: f.state, ...(f.tone ? { tone: f.tone } : {}) }
  if (item === undefined) return issueQuote(s, state)
  return { label: `${issueRef(s)} · ${shorten(f.text)}`, link: issueUrl(s.id, item), text: f.text, card: { title: issueTitled(s), part: f.part, ...state, ...addressee(s) } }
}

/** "Discutir com quem?": the open channels but the issue's own, each with how many are in it (the person is one of them). */
export const otherChannels = (list: readonly ChannelInfo[], own: string | undefined): ChannelInfo[] => list.filter((c) => !c.closed && c.id !== own)
export const membersWord = (agents: number): string => (agents === 0 ? '1 membro' : `${agents + 1} membros`)

/** The part of the channels' feed that "Discutir" needs. */
export interface DiscussFeed {
  openWithQuote(channel: string, quote: OutsideQuote): boolean
  peek(channel: string, quote?: OutsideQuote): boolean
}

/**
 * Takes the quote to the channel by the quick view alone: the peek focuses the channel's tab when one exists (hidden, or on another desk) and opens the
 * peek when there is none. (openWithQuote always makes a new tab, so calling it first would never reach the peek.) `false`: the peek could not.
 */
export function discussIn(feed: Pick<DiscussFeed, 'peek'>, channel: string, quote: OutsideQuote): boolean {
  return feed.peek(channel, quote)
}
