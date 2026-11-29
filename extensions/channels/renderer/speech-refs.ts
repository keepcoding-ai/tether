// How one speech points at another, as pure rules (no DOM): the speech's address (`<channel name>#<seq>`, what "Copiar
// referência" copies and the agents read as `ref` / `inReplyTo`), where such addresses sit in a speech's text (a click there goes
// to the speech), the box's "respondendo a" while the person answers a speech, and the short quote drawn over a reply.
import { USER, type Line } from '../rules.ts'
import { markdownPlain } from './speech-markdown.ts'

/** The address of speech `seq` of a channel: the same text the agents get as `ref`. */
export const speechRef = (channelName: string, seq: number): string => `${channelName}#${seq}`

/**
 * `<name>#<seq>`: a channel's name as the channels take it (letters, digits and inner hyphens) glued to `#` and a number. Not after
 * a letter, digit, `_`, `-`, `@`, `#`, `.`, `/`, `:` or `\` (a longer word, a mention, a path or an address's fragment), and not
 * followed by a letter, digit, `_` or `#` (`v1#2a`). A bare `#123` (a colour, an issue) has no name and never matches.
 */
const SPEECH_REF = /(?<![\p{L}\p{N}_@#./:\\-])([\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?)#([1-9][0-9]{0,8})(?![\p{L}\p{N}_#])/gu

/** A speech's address found in a text: where it is, the channel's name as known and the speech's number. */
export interface SpeechRefSpan { start: number; end: number; name: string; seq: number }

/**
 * The addresses in `text` that name one of the known channels (whole name, case-blind); `exists` may refuse a speech that is known
 * not to be there (a number past the channel's last). Anything else stays text.
 */
export function speechRefSpans(text: string, names: readonly string[], exists?: (name: string, seq: number) => boolean): SpeechRefSpan[] {
  if (names.length === 0 || !text.includes('#')) return []
  const out: SpeechRefSpan[] = []
  for (const m of text.matchAll(SPEECH_REF)) {
    const token = m[1]!.toLowerCase()
    const name = names.find(n => n.toLowerCase() === token)
    if (name === undefined) continue
    const seq = Number(m[2])
    if (exists && !exists(name, seq)) continue
    out.push({ start: m.index, end: m.index + m[0].length, name, seq })
  }
  return out
}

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
const isMine = (l: Pick<Line, 'from'>): boolean => l.from.id === USER || l.from.role === 'moderator'

/** Who said a speech, as the person reads it: "você" for her own. */
export const whoOf = (l: Pick<Line, 'from'>): string => (isMine(l) ? 'você' : l.from.name)

/** The speech the box is answering: its number, who said it and its first words. */
export interface ReplyDraft { seq: number; who: string; snippet: string }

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
  return { seq, held: true, who: whoOf(l), snippet, mine, authorId: mine ? USER : l.from.id }
}

/** The words of replying and of the addresses on the screen. */
export const REF_TEXT = {
  reply: 'Responder',
  copyRef: 'Copiar referência',
  /** The box's line while it answers a speech. */
  replying: (who: string): string => `respondendo a ${who}`,
  cancelReply: 'Desistir de responder (Esc)',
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
