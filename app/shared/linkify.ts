// Finding the links in a text to read, for every surface (a channel's speech, a front's fields, a card): the text and the facts of
// the place go in, the ordered pieces come out, plain text or a link with its target. Pure: no DOM, no disk (unit-tested in
// test/unit/app.linkify.test.ts). The DOM over it is `ui.links.linkify` (app/renderer/linkify-dom.ts), which draws each link
// with the app's one link element and confirms the paths on the disk.
//
//   url       http(s) and tether://                             always first: a path, a `#name` read inside it is not one
//   path      an absolute file or folder, :12 :12:5 (12,5) #L12  "to confirm": a link only once the disk says it exists
//   speech    `name#N` of a known channel                         the speech (`speechExists` may refuse a number)
//   channel   `#name` of a known channel                          the channel
//   mention   `@name` of a known member                           the agent (its slot id)
//
// Pieces never overlap; what wins is the earlier row of the table above, then the earlier place in the text.
import { type ChannelRef, detectChannelRefs, detectUrlLinks, type LinkTarget, linkTargetOfUrl } from './links.ts'
import { MAX_PATHS_PER_SPEECH, pathCandidates } from './text-paths.ts'
import { parseTetherUrl } from './tether-url.ts'
import type { LinkOs } from './vscode-terminal-link-parsing.ts'

/** The kinds of link linkify finds. */
export type LinkifyKind = 'url' | 'path' | 'speech' | 'channel' | 'mention'

export type LinkifyPiece =
  | { kind: 'text'; text: string }
  /** A link found in the text, ready. */
  | { kind: 'link'; type: Exclude<LinkifyKind, 'path'>; text: string; target: LinkTarget }
  /** An absolute path written in the text: a link only once the disk confirms it (text-paths.ts candidateOnDisk, pathTarget). */
  | { kind: 'path'; text: string }

/** A member of the place, as `@name` names it: its display name and the agent's slot id. */
export interface LinkifyMember { id: string; name: string }

export interface LinkifyFacts {
  /** How paths are read (the system the app runs on). */
  os: LinkOs
  /** The channels a `#name` may name (an open one wins over a closed one of the same name). */
  channels?: readonly ChannelRef[]
  /** The channels a `name#N` may name; `channels` when absent. */
  speechChannels?: readonly ChannelRef[]
  /** Whether speech `seq` of a channel may exist (the channel's own pane refuses a number past its last). Absent: any may. */
  speechExists?(channelId: string, seq: number): boolean
  /** The members an `@name` may name. */
  members?: readonly LinkifyMember[]
  /** Ranges of the text that are something else already: nothing is found touching them. */
  skip?: ReadonlyArray<{ start: number; end: number }>
  /** The kinds to find; all when absent. A URL left out still wins over what is read inside it (it then stays text). */
  find?: readonly LinkifyKind[]
  /** At most this many paths to confirm (MAX_PATHS_PER_SPEECH when absent); the rest stays text. */
  maxPaths?: number
}

// ---------- `@name` (the rule of the channels' `to`: whole segment of a member's name, case-blind) ----------

/** A mention starts at the line start or after a character that cannot be part of a word, and runs over letters, digits, `_` and `-`. */
export const MENTION_PATTERN = /(^|[^\p{L}\p{N}_@-])@([\p{L}\p{N}_-]+)/gu
const SEGMENT_SPLIT = /[^\p{L}\p{N}_-]+/u
const fold = (s: string): string => s.toLocaleLowerCase('pt-BR')

/** The segments of a display name, folded: "soul · bancada" -> ["soul", "bancada"]. */
export const segmentsOf = (name: string): string[] => fold(name).split(SEGMENT_SPLIT).filter(s => s !== '')

/** The member a token names, when exactly one does (by segment, or by the whole name with its spaces removed). */
export function resolveMention(token: string, names: readonly string[]): string | undefined {
  const t = fold(token)
  const hits = names.filter(n => segmentsOf(n).includes(t) || fold(n).replace(/\s+/g, '') === t)
  return hits.length === 1 ? hits[0] : undefined
}

// ---------- `name#N` (a speech's address, what "Copiar referência" copies) ----------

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

// ---------- linkify ----------

interface Found { start: number; end: number; rank: number; piece: LinkifyPiece }

const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }): boolean => a.start < b.end && b.start < a.end

/** The text in ordered pieces: plain text, ready links and paths to confirm (see the table at the top). */
export function linkify(text: string, facts: LinkifyFacts): LinkifyPiece[] {
  if (text === '') return []
  const wants = (k: LinkifyKind): boolean => !facts.find || facts.find.includes(k)
  const found: Found[] = []
  const skip = facts.skip ?? []

  const urls = detectUrlLinks(text)
  for (const u of urls) {
    const piece: LinkifyPiece = wants('url')
      ? { kind: 'link', type: 'url', text: text.slice(u.start, u.end), target: linkTargetOfUrl(u.url) }
      : { kind: 'text', text: text.slice(u.start, u.end) }
    found.push({ start: u.start, end: u.end, rank: 0, piece })
  }
  if (wants('path')) {
    const max = facts.maxPaths ?? MAX_PATHS_PER_SPEECH
    for (const c of pathCandidates(text, facts.os, [...urls, ...skip]).slice(0, Math.max(0, max))) {
      found.push({ start: c.start, end: c.end, rank: 1, piece: { kind: 'path', text: c.text } })
    }
  }
  const channels = facts.channels ?? []
  const speechChannels = facts.speechChannels ?? channels
  if (wants('speech') && speechChannels.length > 0) {
    const byName = (name: string): ChannelRef | undefined => preferOpen(speechChannels.filter(c => c.name.toLowerCase() === name.toLowerCase()))
    const exists = facts.speechExists
    for (const s of speechRefSpans(text, speechChannels.map(c => c.name), exists ? (name, seq) => { const c = byName(name); return !!c && exists(c.id, seq) } : undefined)) {
      const c = byName(s.name)
      if (!c) continue
      found.push({ start: s.start, end: s.end, rank: 2, piece: { kind: 'link', type: 'speech', text: text.slice(s.start, s.end), target: { kind: 'speech', channel: c.id, seq: s.seq, name: c.name } } })
    }
  }
  if (wants('channel') && channels.length > 0) {
    for (const l of detectChannelRefs(text, channels)) {
      const link = parseTetherUrl(l.url)
      if (link?.kind !== 'channel') continue
      found.push({ start: l.start, end: l.end, rank: 3, piece: { kind: 'link', type: 'channel', text: text.slice(l.start, l.end), target: { kind: 'channel', id: link.id } } })
    }
  }
  const members = facts.members ?? []
  if (wants('mention') && members.length > 0 && text.includes('@')) {
    const names = members.map(m => m.name)
    for (const m of text.matchAll(MENTION_PATTERN)) {
      const name = resolveMention(m[2]!, names)
      const member = name === undefined ? undefined : members.find(x => x.name === name)
      if (!member) continue
      const start = m.index + m[1]!.length
      const end = start + 1 + m[2]!.length
      found.push({ start, end, rank: 4, piece: { kind: 'link', type: 'mention', text: text.slice(start, end), target: { kind: 'agent', id: member.id } } })
    }
  }

  const kept: Found[] = []
  for (const f of found.sort((a, b) => a.rank - b.rank || a.start - b.start)) {
    if (skip.some(s => overlaps(s, f)) || kept.some(k => overlaps(k, f))) continue
    kept.push(f)
  }
  kept.sort((a, b) => a.start - b.start)

  const out: LinkifyPiece[] = []
  const plain = (t: string): void => {
    if (t === '') return
    const last = out[out.length - 1]
    if (last?.kind === 'text') last.text += t
    else out.push({ kind: 'text', text: t })
  }
  let at = 0
  for (const k of kept) {
    plain(text.slice(at, k.start))
    if (k.piece.kind === 'text') plain(k.piece.text)
    else out.push(k.piece)
    at = k.end
  }
  plain(text.slice(at))
  return out
}

/** Of channels sharing a name, the open one. */
function preferOpen(list: readonly ChannelRef[]): ChannelRef | undefined {
  return list.find(c => !c.closed) ?? list[0]
}
