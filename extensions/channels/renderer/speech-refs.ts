// How one speech points at another, as pure rules (no DOM): the speech's address (`<channel name>#<seq>`, what "Copiar
// referência" copies and the agents read as `ref` / `inReplyTo`), where such addresses sit in a speech's text (a click there goes
// to the speech), the box's "respondendo a" while the person answers a speech, and the short quote drawn over a reply.
import { USER, type Line } from '../rules.ts'
import { markdownPlain } from './speech-markdown.ts'

/** The address of speech `seq` of a channel: the same text the agents get as `ref`. */
export const speechRef = (channelName: string, seq: number): string => `${channelName}#${seq}`

// Where a speech's address sits in a text is the core's rule (app/shared/linkify.ts): the same on every surface.
export { speechRefSpans, type SpeechRefSpan } from '../../../app/shared/linkify.ts'

/**
 * Whether speech `seq` may be in a channel whose last known number is `last` (0 or less: not known, any number may be).
 * The pane refuses a number past it: such an address names nothing yet.
 */
export const mayExist = (seq: number, last: number): boolean => last <= 0 || seq <= last

/** The longest stretch of a speech shown in the box's "respondendo a" and in a reply's quote. */
export const SNIPPET_MAX = 80

/** A speech as one short line: its plain text (no markdown marks), spaces folded, cut at SNIPPET_MAX with "…"; "anexo" when it is only files. */
export function snippetOf(body: string, files = 0): string {
  const plain = markdownPlain(body).replace(/\s+/g, ' ').trim()
  if (plain === '') return files > 1 ? `${files} anexos` : files === 1 ? 'anexo' : ''
  const chars = [...plain]
  return chars.length <= SNIPPET_MAX ? plain : `${chars.slice(0, SNIPPET_MAX - 1).join('').trimEnd()}…`
}

/** Whether a line is the person's own (she is the moderator in every channel). */
const isMine = (l: Pick<Line, 'from'>): boolean => l.from.seat === USER || l.from.role === 'moderator'

/** Who said a speech, as the person reads it: "você" for her own. */
export const whoOf = (l: Pick<Line, 'from'>): string => (isMine(l) ? 'você' : l.from.name)

/** The speech the box is answering: its number, who said it and its first words. */
export interface ReplyDraft { seq: number; who: string; snippet: string }

/**
 * Something from outside the channel the box quotes (an item of another extension's record): the label the bar shows ("Issue
 * Seletor · passo 2"), the link the speech carries and the text shown beside the label. The box keeps it until it is sent or given up.
 */
export interface OutsideQuote {
  label: string
  link: string
  text: string
  /** What the box draws as a card: absent, the quote is the one line ("citando <label> · <text>"). */
  card?: QuoteCard
  /** Words that go into the box with the quote, for the person to read, change and send. They are the box's text from then on: the quote kept has no copy. */
  draft?: string
}

/**
 * The quote as a card: where it is from (`title`, and `part` of it: '' when the quote is the whole record), the state's word as it
 * was when quoted, and `to`, the agent (id) the speech is addressed to by itself while the box carries the quote and the agent is a member.
 */
export interface QuoteCard { title: string; part: string; state?: string; tone?: 'good' | 'warn'; to?: string }

/** Whether a value is a well-formed outside quote (what a kept draft or another extension hands in). */
export const isOutsideQuote = (v: unknown): v is OutsideQuote => {
  if (typeof v !== 'object' || v === null) return false
  const o = v as Record<string, unknown>
  return typeof o.label === 'string' && typeof o.link === 'string' && o.link.trim() !== '' && typeof o.text === 'string'
}

const isCard = (v: unknown): v is QuoteCard => {
  if (typeof v !== 'object' || v === null) return false
  const o = v as Record<string, unknown>
  return typeof o.title === 'string' && typeof o.part === 'string' && [o.state, o.to].every(x => x === undefined || typeof x === 'string')
}

/** A copy with only what a quote has: a card that is not well formed is left out and the quote is its one line. */
export function cleanQuote(q: OutsideQuote): OutsideQuote {
  const c: unknown = q.card
  return {
    label: q.label, link: q.link, text: q.text,
    ...(isCard(c) ? { card: { title: c.title, part: c.part, ...(c.state !== undefined ? { state: c.state } : {}), ...(c.tone === 'good' || c.tone === 'warn' ? { tone: c.tone } : {}), ...(c.to !== undefined ? { to: c.to } : {}) } } : {}),
  }
}

/**
 * The body of a speech sent with an outside quote: its link on the first line, then the text (just the link when there is no text).
 * A text that already carries the link goes as it is.
 */
export function quotedBody(text: string, q: OutsideQuote | undefined): string {
  if (!q) return text
  const link = q.link.trim()
  if (text.includes(link)) return text
  return text.trim() === '' ? link : `${link}\n\n${text}`
}

/** The box's text once a quote comes: what she was writing stays, and the words the quote brings go after it, once. */
export function textWithDraft(text: string, q: OutsideQuote): string {
  if (!q.draft || text.includes(q.draft)) return text
  return text.trim() === '' ? q.draft : `${text.trimEnd()}\n\n${q.draft}`
}

export function replyDraft(l: Pick<Line, 'seq' | 'from' | 'body' | 'files'>): ReplyDraft {
  return { seq: l.seq, who: whoOf(l), snippet: snippetOf(l.body, l.files?.length ?? 0) }
}

/**
 * The quote over a reply: the speech it answers when it is held (who, first words, whether it is hers, the author's id for the
 * colour), or only its number when it is not (older than what the pane holds, or gone).
 */
export type Quote =
  | { seq: number; held: true; who: string; snippet: string; mine: boolean; authorId: string }
  | { seq: number; held: false }

export function quoteOf(seq: number, bySeq: ReadonlyMap<number, Line>): Quote {
  const l = bySeq.get(seq)
  if (!l || (l.kind !== 'message' && l.kind !== 'poll')) return { seq, held: false }
  const mine = isMine(l)
  const snippet = l.kind === 'poll' && l.poll ? snippetOf(l.poll.question) : snippetOf(l.body, l.files?.length ?? 0)
  return { seq, held: true, who: whoOf(l), snippet, mine, authorId: mine ? USER : l.from.seat }
}

/** The words of replying and of the addresses on the screen. */
export const REF_TEXT = {
  reply: 'Responder',
  copyRef: 'Copiar referência',
  /** The box's line while it answers a speech. */
  replying: (who: string): string => `respondendo a ${who}`,
  cancelReply: 'Desistir de responder (Esc)',
  cancelQuote: 'Tirar a citação',
  /** The box's line while it quotes something from outside the channel. */
  quoting: (label: string): string => `citando ${label}`,
  quotingAria: (q: { label: string; text: string }): string => (q.text === '' ? `Citando ${q.label}` : `Citando ${q.label}: ${q.text}`),
  /** What a screen reader hears of the box's line. */
  replyingAria: (d: ReplyDraft): string => `Respondendo a ${d.who}: ${d.snippet}`,
  copied: (ref: string): string => `Referência copiada: ${ref}`,
  /** The tip of a quote and of an address in a speech. */
  goTo: (seq: number): string => `Ir à fala ${seq}`,
  goToIn: (name: string, seq: number): string => `Ir à fala ${seq} de #${name}`,
  /** A quote whose speech the pane does not hold. */
  earlier: (seq: number): string => `fala ${seq}`,
  quoteAria: (who: string, snippet: string): string => `Em resposta a ${who}: ${snippet}`,
  notFound: (seq: number): string => `Não encontrei a fala ${seq} neste canal.`,
  /** The box is off (nobody hears): there is nobody to answer to yet. */
  replyOff: 'Ninguém ouve ainda: chame um agente ao canal para responder.',
} as const

/** How long the short notice of a copy stays, and how long a speech reached by an address stays marked. */
export const COPIED_MS = 2200
export const REF_FLASH_MS = 1800
