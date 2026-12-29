// What the channel's pane shows, as pure functions (no DOM, no daemon): the history becomes rows, a say and a system notice are
// drawn apart, the members come with the state of each, and the page of the history merges into what is held. The pane only
// paints these. Words on the screen are Portuguese (P12: dono, membro, moderador, calado); the code says owner, member, moderator,
// muted. Nothing here is orange: the "to me" mark is the U3's.
import type { DoingLine } from '../daemon/doing.ts'
import { hueOf } from '../../../app/renderer/agent-hue.ts'
import { tabUrl } from '../../../app/shared/tether-url.ts'
import { isBeingId } from '../../../src/being-id.ts'
import type { PaneEmblem } from '../../../app/renderer/ext-api.ts'
import { fileRef, kindOf, KIND_LABEL, sizeLabel, type FileKind } from '../attachments.ts'
import { amendOf, foldAmends, pinOf, type ReaderCursor, type Line, type LineEventType, type LineFile } from '../rules.ts'
import type { ChannelSummary, MemberInfo, MessageReactions, PinView, PollState } from '../daemon/requests.ts'
import { groupChannels, type GroupId } from './channel-groups.ts'
import { compareNamed } from './names.ts'
import { ownerNow } from './ownership.ts'
import { isDeaf } from './flip-rules.ts'
import type { PairTool } from './pair.ts'
import { quoteOf, type Quote } from './speech-refs.ts'

/** The answer of the `history` request. `polls`: the state of each poll line of the page (open, or its result). */
export interface HistoryPage { channel: ChannelSummary; lines: Line[]; reactions?: MessageReactions[]; polls?: PollState[]; pins?: PinView[]; readers?: ReaderCursor[]; doing?: DoingLine[]; more: boolean; last: number; moderator?: { name: string } }
/** The answer of the `members` request. */
export interface MembersAnswer { channel: ChannelSummary; members: MemberInfo[]; removed: string[] }

/** The moderator's default display name in a line's `to` (setting `extensions.channels.moderatorName`). */
export const DEFAULT_MODERATOR_NAME = 'usuário'
/** How far from the bottom (px) the pane still counts as "reading the end". */
export const BOTTOM_SLACK_PX = 80

// ---------- the timeline held by one pane ----------

/** The lines the pane holds, ascending by `seq`, with no repeat. `more`: older lines exist; `last`: the newest `seq` known. */
export interface Timeline { lines: readonly Line[]; more: boolean; last: number }

/** A line as the view holds it. `covered`: it is no row for now (a conversation of two, whose card draws the same thing). */
export type ViewLine = Line & { covered?: true; /** An activity drawn as a block (pair-tools.ts). */ tool?: PairTool }
const covered = (l: Line): boolean => (l as ViewLine).covered === true

export const emptyTimeline = (): Timeline => ({ lines: [], more: false, last: 0 })

/** Whether `a` was edited or deleted later than `b` (the edit notices are no row: a page is how a pane that missed one learns of it). */
const amendedLater = (a: Line, b: Line): boolean => (a.deletedAt !== undefined && b.deletedAt === undefined) || (a.deletedAt === undefined && b.deletedAt === undefined && (a.editedAt ?? '') > (b.editedAt ?? ''))

/** Merges lines into an ascending list without repeats (a `seq` already held keeps the held one, unless the incoming one was edited or deleted after it). */
function mergeLines(held: readonly Line[], incoming: readonly Line[]): Line[] {
  const bySeq = new Map<number, Line>()
  for (const l of incoming) bySeq.set(l.seq, l)
  for (const l of held) { const had = bySeq.get(l.seq); if (!had || (!amendedLater(had, l) && covered(had) === covered(l))) bySeq.set(l.seq, l) }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
}

/**
 * The held lines with the edits and deletions among them folded in (a notice just heard, or heard before the page came): the
 * speeches change, the notices stay as lines (they hold the numbers) and are no row. The same timeline when nothing changes.
 */
export function foldedTimeline(t: Timeline): Timeline {
  const lines = foldAmends(t.lines)
  return lines === t.lines ? t : { ...t, lines }
}

/** The first page (the newest) replaces what is held; an older page (`before`) goes on top. */
export function applyPage(t: Timeline, page: Pick<HistoryPage, 'lines' | 'more' | 'last'>, older: boolean): Timeline {
  if (!older) return { lines: mergeLines([], page.lines), more: page.more, last: Math.max(page.last, page.lines.at(-1)?.seq ?? 0) }
  return { lines: mergeLines(t.lines, page.lines), more: page.more, last: Math.max(t.last, page.last) }
}

/**
 * The held lines with the name each author has now while it is a member (a tab renamed: the daemon's reads already give it, the
 * lines held from before do not). One who left keeps the name written. The same timeline when nothing changes.
 */
export function renamedTimeline(t: Timeline, members: readonly Pick<MemberInfo, 'id' | 'name'>[]): Timeline {
  const names = new Map(members.map((m) => [m.id, m.name]))
  let changed = false
  const lines = t.lines.map((l) => {
    const name = names.get(l.from.seat)
    if (name === undefined || name === l.from.name) return l
    changed = true
    return { ...l, from: { ...l.from, name } }
  })
  return changed ? { ...t, lines } : t
}

/**
 * The newest page again, over what a pane already holds (it came back to a desk, or it missed lines): the held lines stay, and
 * the page fills the end. A page that does not touch what is held (more than a page was missed) replaces it.
 */
export function mergeNewest(t: Timeline, page: Pick<HistoryPage, 'lines' | 'more' | 'last'>): Timeline {
  const held = t.lines
  const first = page.lines[0]?.seq
  if (held.length === 0 || first === undefined || first > t.last + 1) return applyPage(emptyTimeline(), page, false)
  return { lines: mergeLines(held, page.lines), more: held[0]!.seq <= first ? t.more : page.more, last: Math.max(t.last, page.last) }
}

/**
 * The `before` of the next older page, or undefined when there is none. `floor`: the lowest `seq` the pages asked so far cover.
 * A page made only of reactions brings no line, so the first held line would not move and the same page would be asked again:
 * the floor is what advances (the page of `before` N covers N-PAGE..N-1).
 */
export function olderCursor(t: Timeline, floor?: number): number | undefined {
  if (!t.more) return undefined
  const first = t.lines[0]?.seq
  if (floor === undefined) return first
  return first === undefined ? floor : Math.min(first, floor)
}

/**
 * A new line from the `line` event. `gap`: the pane missed some (its `seq` is not the next one), so it asks the newest page again.
 * A line already held (or older than what is) changes nothing.
 */
export function applyLine(t: Timeline, line: Line, quiet?: ReadonlySet<number>, sparse = false): { timeline: Timeline; added: boolean; gap: boolean } {
  if (line.seq <= t.last) return { timeline: t, added: false, gap: false }
  // Sparse keys (ChatShape.denseSeq off): the next line is any greater one, never a hole.
  if (sparse) return { timeline: { lines: [...t.lines, line], more: t.more, last: line.seq }, added: true, gap: false }
  // `quiet`: the `seq`s of reactions heard live (they take a number but are no line of the conversation): not a hole.
  let next = t.last + 1
  while (quiet?.has(next)) next++
  const gap = t.last > 0 && line.seq !== next
  return { timeline: { lines: mergeLines(t.lines, [line]), more: t.more, last: line.seq }, added: true, gap }
}

/**
 * The held lines cut at the head when more than `max` are held: the newest `keep` stay and `more` says older ones exist (the
 * pages bring them back). The same timeline when it is within `max`.
 */
export function trimmedHead(t: Timeline, max: number, keep = max): Timeline {
  if (t.lines.length <= max) return t
  return { lines: t.lines.slice(-Math.max(1, Math.min(keep, max))), more: true, last: t.last }
}

/**
 * A line whose `seq` is held already, with other content (a conversation of two: the reply that grew comes again under its place):
 * it takes the held one's place. The same timeline when the line is not held or nothing changed.
 */
/** A call's change comes whole with its first line: only how it ended, and what it answered, can differ. */
const sameTool = (a: PairTool | undefined, b: PairTool | undefined): boolean => a?.state === b?.state && a?.result === b?.result && a?.diff?.rows.length === b?.diff?.rows.length

export function replaceLine(t: Timeline, line: Line): Timeline {
  // From the end: what grows is the newest.
  let i = t.lines.length - 1
  while (i >= 0 && t.lines[i]!.seq > line.seq) i--
  if (i < 0 || t.lines[i]!.seq !== line.seq) return t
  const had = t.lines[i]!
  if (had.body === line.body && had.kind === line.kind && had.detail === line.detail && had.at === line.at && covered(had) === covered(line) && sameTool((had as ViewLine).tool, (line as ViewLine).tool)) return t
  const lines = [...t.lines]
  lines[i] = line
  return { ...t, lines }
}

// ---------- rows ----------

export type NoticeGlyph = 'join' | 'leave' | 'remove' | 'mute' | 'unmute' | 'close' | 'reopen' | 'owner' | 'create' | 'info' | 'activity' | 'interrupt'

export const noticeGlyph = (type: LineEventType | undefined): NoticeGlyph => {
  switch (type) {
    case 'join': return 'join'
    case 'leave': return 'leave'
    case 'remove': return 'remove'
    case 'mute': return 'mute'
    case 'unmute': return 'unmute'
    case 'close': return 'close'
    case 'reopen': return 'reopen'
    case 'create': return 'create'
    case 'activity': return 'activity'
    case 'interrupt': return 'interrupt'
    case 'owner-ended': case 'owner-changed': return 'owner'
    default: return 'info'
  }
}

/** The tag shown beside a speaker: only what departs from the default ("dono"); an agent's "membro" and the person's "moderador" are empty. */
export type SpeakerRole = 'dono' | ''
const ROLE_TEXT: Record<'owner' | 'member' | 'moderator', SpeakerRole> = { owner: 'dono', member: '', moderator: '' }

export interface Addressee { name: string; hue?: number; you: boolean }

/**
 * A file of a speech as the conversation draws it: its kind decides a thumbnail (image) or a card; `label` is "PDF · 2,3 MB";
 * `n` is its place in the speech (1-based, the order of the `anexos:` line) and `ref` how the text cites it (`[imagem 1]`).
 */
export interface ViewFile { name: string; path: string; size: number; kind: FileKind; label: string; n: number; ref: string }

/** The view of the n-th file of a speech. */
export function viewFile(f: LineFile, n = 1): ViewFile {
  const kind = kindOf(f.name)
  return { name: f.name, path: f.path, size: f.size, kind, label: `${KIND_LABEL[kind]} · ${sizeLabel(f.size)}`, n, ref: fileRef(n, f.name) }
}

export interface SayRow {
  kind: 'say'
  seq: number
  at: string
  time: string
  /** The name on the line; the person's own is "Você". */
  name: string
  hue?: number
  role: SpeakerRole
  /** The owner of the channel (draws the crown). */
  crown: boolean
  /** The person's own line. */
  mine: boolean
  /** Empty = "para todos". */
  to: Addressee[]
  body: string
  replyTo?: number
  /** What a reply answers, drawn as one short line over its text (speech-refs.ts quoteOf); `hue`: the quoted author's colour. */
  quote?: Quote & { hue?: number }
  /** The speech's files, in order: images are thumbnails, the others cards (the pane draws them). */
  files?: ViewFile[]
  /** Said from a device ("de longe"). */
  afar?: true
  /** Said in a reserved conversation: only the person and some agents heard it (a discreet mark). */
  reserved?: true
  /** The person edited it ("(editada)"). */
  edited?: true
  /** The person deleted it: only the tombstone is drawn ("mensagem apagada"), `body` is ''. */
  deleted?: true
  /** The id of the author ('user' for the person). */
  authorId: string
  /** The same author, to the same people, right after: no header. */
  continued: boolean
}

export interface NoticeRow { kind: 'notice'; seq: number; at: string; time: string; glyph: NoticeGlyph; text: string; /** An activity's longer text (its title). */ detail?: string; tool?: PairTool }
export interface DayRow { kind: 'day'; key: string; label: string }
/** "novas para você · 14:05": drawn right before the first unseen line addressed to the person (the orange line of the conversation). */
export interface UnseenRow { kind: 'unseen'; seq: number; label: string }
/** A poll in the conversation: who opened it (drawn like a speech's header) and the question; the card is drawn from its state. */
export interface PollRow {
  kind: 'poll'
  seq: number
  at: string
  time: string
  name: string
  hue?: number
  role: SpeakerRole
  crown: boolean
  mine: boolean
  authorId: string
  question: string
  /** Opened from a device ("de longe"). */
  afar?: true
}
/** The line "Novas mensagens": drawn right before the first speech that was unread when the pane came into view (reading-rules.ts). */
export interface NewRow { kind: 'new'; seq: number }
export type Row = SayRow | PollRow | NoticeRow | DayRow | UnseenRow | NewRow

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** "14:03" in the local time of the window. */
export function timeOf(at: string): string {
  const d = new Date(at)
  return Number.isNaN(d.getTime()) ? '' : `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

const dayKey = (d: Date): string => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`

/** "hoje", "ontem" or "23/11" (with the year when it is not this one). */
export function dayLabel(at: string, now: Date): string {
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return ''
  const key = dayKey(d)
  if (key === dayKey(now)) return 'hoje'
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (key === dayKey(yesterday)) return 'ontem'
  const base = `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`
  return d.getFullYear() === now.getFullYear() ? base : `${base}/${d.getFullYear()}`
}

/**
 * A system line names the person by her moderator name ("usuário abriu #obra", "calado por usuário"); on the screen she is "Você"
 * (P12). Whole words only, capital at the start of a sentence; a room (`#usuário`) or a longer word is left alone.
 */
export function nameYou(text: string, moderator: string): string {
  const name = moderator.trim()
  if (name === '') return text
  const re = new RegExp(`(?<![\\p{L}\\p{N}_#@-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_-])`, 'gu')
  return text.replace(re, (m, offset: number, whole: string) => (offset === 0 || /[.!?:]\s+$/.test(whole.slice(0, offset)) ? 'Você' : 'você'))
}

/**
 * The record's own lines are the same text the agents read, which still says "owner" in two of them (the desk channel's birth and
 * the owner ending). The screen says "dono" (P12): swapped here by the line's type, anchored on the fixed phrase of that line, so
 * a name or a room that happens to hold the word is left alone.
 */
export function screenText(type: LineEventType | undefined, text: string): string {
  if (type === 'create') return text.replace(/^(#\S+ nasceu com a mesa · )owner:/, '$1dono:')
  if (type === 'owner-ended') return text.replace(/^(.+ deixou de ser o )owner( de #\S+;)/, '$1dono$2')
  return text
}

export interface RowsOptions {
  /** The `seq` of the first unseen line addressed to the person (marks.ts): the separator goes right before it. */
  firstToMe?: number
  /** The `seq` of the first speech unread when the pane came into view (reading-rules.ts firstUnreadSeq): "Novas mensagens" goes right before it. */
  newFrom?: number
  /** name → agent id of the members (to give a name in a `to` its hue). */
  idByName?: ReadonlyMap<string, string>
  /**
   * The agent that owns the channel now, `null` when the person does: "dono" and the crown are on its lines and on no other, whatever
   * each one was when it spoke. Absent (the view does not know the owner): the role the line was written with.
   */
  ownerId?: string | null
  moderatorName?: string
  now?: Date
}

/** The history as rows: a day separator when the day changes, a notice for the tether's lines, a say for the rest. */
export function rowsOf(lines: readonly Line[], opts: RowsOptions = {}): Row[] {
  const moderator = opts.moderatorName ?? DEFAULT_MODERATOR_NAME
  const now = opts.now ?? new Date()
  const rows: Row[] = []
  let lastDay = ''
  let prev: SayRow | undefined
  /** The held lines by number, built only when a reply needs its quote. */
  let bySeq: Map<number, Line> | undefined
  const quote = (seq: number): Quote & { hue?: number } => {
    bySeq ??= new Map(lines.map(l => [l.seq, l]))
    const q = quoteOf(seq, bySeq)
    return q.held && !q.mine ? { ...q, hue: hueOf(q.authorId) } : q
  }
  for (const l of lines) {
    // The person's edit or deletion of a speech: it changed that speech (a read folds it) and is no row of its own.
    if (amendOf(l) || pinOf(l) || covered(l)) continue
    const day = dayKey(new Date(l.at))
    if (day !== lastDay && !day.includes('NaN')) { rows.push({ kind: 'day', key: day, label: dayLabel(l.at, now) }); lastDay = day; prev = undefined }
    if (l.kind === 'notice') {
      rows.push({ kind: 'notice', seq: l.seq, at: l.at, time: timeOf(l.at), glyph: noticeGlyph(l.event?.type), text: nameYou(screenText(l.event?.type, l.body), moderator), ...(l.detail ? { detail: l.detail } : {}), ...((l as ViewLine).tool ? { tool: (l as ViewLine).tool! } : {}) })
      prev = undefined
      continue
    }
    if (opts.newFrom !== undefined && l.seq === opts.newFrom) {
      rows.push({ kind: 'new', seq: l.seq })
      prev = undefined
    }
    if (opts.firstToMe !== undefined && l.seq === opts.firstToMe) {
      rows.push({ kind: 'unseen', seq: l.seq, label: `novas para você · ${timeOf(l.at)}` })
      prev = undefined
    }
    const mine = l.from.seat === 'user' || l.from.role === 'moderator'
    const crown = !mine && (opts.ownerId === undefined ? l.from.role === 'owner' : l.from.seat === opts.ownerId)
    const role = ROLE_TEXT[mine ? 'moderator' : crown ? 'owner' : 'member']
    if (l.kind === 'poll' && l.poll) {
      rows.push({
        kind: 'poll', seq: l.seq, at: l.at, time: timeOf(l.at), name: mine ? 'Você' : l.from.name, ...(mine ? {} : { hue: hueOf(l.from.seat) }),
        role, crown, mine, authorId: mine ? 'user' : l.from.seat, question: l.poll.question,
        ...(l.afar ? { afar: true as const } : {}),
      })
      prev = undefined
      continue
    }
    const to: Addressee[] = (l.to ?? []).map(n => {
      if (n === moderator) return { name: 'você', you: true }
      const id = opts.idByName?.get(n)
      return { name: n, you: false, ...(id !== undefined ? { hue: hueOf(id) } : {}) }
    })
    const toKey = to.map(t => t.name).join('\u0000')
    const row: SayRow = {
      kind: 'say', seq: l.seq, at: l.at, time: timeOf(l.at),
      name: mine ? 'Você' : l.from.name,
      ...(mine ? {} : { hue: hueOf(l.from.seat) }),
      role, crown, mine, to, body: l.body,
      ...(l.replyTo !== undefined ? { replyTo: l.replyTo, quote: quote(l.replyTo) } : {}),
      ...(l.files?.length ? { files: l.files.map((f, i) => viewFile(f, i + 1)) } : {}),
      ...(l.afar ? { afar: true as const } : {}),
      ...(l.reserved ? { reserved: true as const } : {}),
      ...(l.editedAt !== undefined ? { edited: true as const } : {}),
      ...(l.deletedAt !== undefined ? { deleted: true as const } : {}),
      authorId: mine ? 'user' : l.from.seat,
      // A broadcast owner's message (it carries its target) is a round of its own: it never joins the one before under a header.
      continued: l.target === undefined && prev !== undefined && prev.afar === (l.afar ? true : undefined) && prev.authorId === (mine ? 'user' : l.from.seat) && prev.to.map(t => t.name).join('\u0000') === toKey,
    }
    rows.push(row)
    prev = row
  }
  return rows
}

// ---------- the header and the members ----------

export interface MemberRow {
  id: string
  name: string
  /** What the member is; absent: nobody is there any more. */
  type?: NonNullable<MemberInfo['type']>
  hue: number
  role: 'dono' | ''
  crown: boolean
  muted: boolean
  /** The person deafened it: it hears nothing and speaks nothing (deaf implies muted, and the row says only "surdo"). */
  deafened: boolean
  /** Left out of the reserved conversation that lasts: it hears nothing until it ends (the row says "surdo", the title why). */
  outside: boolean
  route: MemberInfo['path']
  /** What the member does right now with what is said: how a line reaches it. */
  state: string
  /** 'on' it hears, 'wait' it will hear later, 'off' its process does not run. */
  tone: 'on' | 'wait' | 'off'
  /** What the state means in full, for the tooltip (only where the short text leaves a question). */
  hint?: string
  /** A being that is not connected: the row says so in words beside the dot. */
  offline?: true
  /** It came into the channel by the desk. */
  fromDesk: boolean
  /** The emblem the person put on this member's tab, when it wears one. */
  emblem?: PaneEmblem
  /** A live agent no pane shows: there is no tab to go to, only the peek card. */
  noDesk: boolean
}

/** Why a member on the `wait` route does not hear now (the row's tooltip). */
export const WAIT_HINT = 'A guia deste agente está com você e ele não recebe falas por dentro. As falas ficam na fila até a guia ser dada a um agente.'
/**
 * The same, for a member with no pane. `wait` means no stream inside and no agent holding a live pane: the lines queue and reach it
 * together in one notice once it can hear. (A member that hears inside shows no hint.)
 */
export const NO_DESK_WAIT_HINT = 'Este agente está sem mesa e não ouve por dentro: as falas ficam em espera e chegam juntas quando ele puder ouvir.'

/** Whether a being is connected now, in the boxes and in its row. */
export const presenceMark = (online: boolean): string => (online ? 'no ar' : 'fora do ar')

/** What a being that is not connected does with what is said. */
export const OFFLINE_ROUTE = { state: presenceMark(false), tone: 'off', hint: 'Fora do ar: as falas ficam guardadas e chegam quando voltar.' } as const

/** How the person hears: nothing is delivered to her. */
export const SEES_TEXT = 'vê pela tela'

const ROUTE_TEXT: Record<MemberInfo['path'], { state: string; tone: MemberRow['tone']; hint?: string }> = {
  inside: { state: 'ouvindo', tone: 'on' },
  terminal: { state: 'ouve pelo terminal', tone: 'on' },
  wait: { state: 'não ouve agora · falas em espera', tone: 'wait', hint: WAIT_HINT },
  away: { state: 'parado', tone: 'off' },
  screen: { state: SEES_TEXT, tone: 'on' },
}

/** Reads the emblem the person put on the tab of the pane with this id (the agent's slot id): `ui.panes.personEmblem`. */
export type EmblemReader = (id: string) => PaneEmblem | undefined

/** Whether the agent with this id is a live session no pane shows (`ui.agents.get(id)?.placed === false`). */
export type NoDeskReader = (id: string) => boolean

/** The owner first, then the others in the order the daemon gave. `emblemOf` adds the emblem of each member that wears one. */
export function memberRows(answer: MembersAnswer, emblemOf?: EmblemReader, noDeskOf?: NoDeskReader): MemberRow[] {
  const owner = ownerNow(answer.channel)
  const ownerId = owner.kind === 'agent' ? owner.id : undefined
  const rows = answer.members.map((m): MemberRow => {
    const offline = m.online === false
    const route = offline ? OFFLINE_ROUTE : ROUTE_TEXT[m.path]
    const emblem = emblemOf?.(m.id)
    const noDesk = noDeskOf?.(m.id) === true
    const hint = m.path === 'wait' && noDesk ? NO_DESK_WAIT_HINT : route.hint
    return {
      id: m.id, name: m.name, ...(m.type ? { type: m.type } : {}), hue: hueOf(m.id), role: m.id === ownerId ? 'dono' : '', crown: m.id === ownerId,
      muted: m.muted, deafened: m.deafened === true, outside: m.outside === true, route: m.path, state: route.state, tone: route.tone, ...(hint !== undefined ? { hint } : {}), ...(offline ? { offline: true as const } : {}),
      fromDesk: m.by === 'desk', ...(emblem ? { emblem } : {}), noDesk,
    }
  })
  return [...rows.filter(r => r.crown), ...rows.filter(r => !r.crown).sort(compareNamed)]
}

/** The whole sentence of a member's row for a screen reader: who, the role, "calado" when muted, how it hears ("claude · conferente, membro, calado, ouvindo"). */
export function memberAria(m: Pick<MemberRow, 'name' | 'role' | 'muted' | 'state'> & { deafened?: boolean }): string {
  return [m.name, ...(m.role ? [m.role] : []), ...(m.deafened ? ['surdo'] : m.muted ? ['calado'] : []), m.state].join(', ')
}

/** The person's own row in the list. */
export const MODERATOR_ARIA = 'Você lê tudo e fala em qualquer canal'

type HerPlace = Pick<ChannelSummary, 'person'>

/** What the owner took from her in the channel: her voice, her place in it, or nothing. */
export const barredOf = (c: HerPlace | undefined): 'muted' | 'removed' | undefined => { const s = c?.person?.state; return s === 'out' ? undefined : s }

/** Her row's words where she does not speak: the chip, and the row for a screen reader. */
export const BARRED_ROW = {
  muted: { chip: 'sem voz', aria: 'Você lê tudo, sem voz neste canal' },
  removed: { chip: 'fora do canal', aria: 'Você lê tudo, fora deste canal' },
} as const

/** What stands in the place of the speaking box. `by`: the name of who did it, when known. */
export function barredText(state: 'muted' | 'removed', by: string | undefined): string {
  if (state === 'muted') return by ? `${by} silenciou você neste canal.` : 'Silenciaram você neste canal.'
  return `${by ? `${by} tirou` : 'Tiraram'} você deste canal. Você ainda pode ler.`
}

/** How many are in a channel `c`: `agents` is what the daemon counts (ChannelSummary.members), and the person, who reads every channel and is in the list even where she never spoke (`out`), unless she was removed. */
export const membersTotal = (agents: number, c: HerPlace): number => agents + (c.person?.state === 'removed' ? 0 : 1)
export const membersCount = (agents: number, c: HerPlace): string => { const n = membersTotal(agents, c); return n === 1 ? '1 membro' : `${n} membros` }

/**
 * The tether://tab link of an agent's pane (a member's id is its pane's id). The person ("user") and the tether's own lines have no
 * pane: no link, so no clickable identity. A being has no pane either, so its menu has
 * no way to one. What a click on an identity opens, this tab or a card, is said by the pane (channel-pane.ts opensOf).
 */
export function agentLinkOf(id: string | undefined): string | undefined {
  return id === undefined || id === '' || id === 'user' || id === 'tether' || isBeingId(id) ? undefined : tabUrl(id)
}

export interface Header {
  /** The owner agent's id (its pane id); absent when the person owns the channel. */
  ownerId?: string
  title: string
  /** "4 membros · dono: Atrium" */
  sub: string
  closed: boolean
  /** The owner's name and hue (the person's own: "Você", no hue). */
  ownerName: string
  ownerHue?: number
  mutedCount: number
}

export function headerOf(answer: MembersAnswer): Header {
  const c = answer.channel
  const now = ownerNow(c)
  const owner = now.kind === 'agent' ? { name: now.name, hue: hueOf(now.id) } : { name: 'Você' }
  const mutedCount = answer.members.filter(silent).length
  const parts = [membersCount(answer.members.length, c), `dono: ${owner.name}`]
  if (c.closed) parts.push('encerrado')
  return { title: `${c.kind === 'broadcast' ? '!' : '#'}${c.name}`, sub: parts.join(' · '), closed: c.closed !== undefined, ownerName: owner.name, ...(now.kind === 'agent' ? { ownerId: now.id } : {}), ...('hue' in owner ? { ownerHue: owner.hue } : {}), mutedCount }
}

/** A member that does not speak now: muted, deafened, or out of the reserved conversation (the "calados" count). */
export const silent = (m: Pick<MemberInfo, 'muted' | 'deafened' | 'outside'>): boolean => m.muted || m.deafened === true || m.outside === true

/** How many emblems the folded strip of the narrow composition stacks (the rest is in the count). */
export const FOLD_MARKS = 4

export interface FoldMark { id: string; name: string; hue: number; crown: boolean }

/** What the narrow strip says of the members while folded: who (the first emblems), how many, how many muted, how many do not hear now. */
export interface Fold {
  count: number
  muted: number
  /** Members that do not hear now (the `wait` route): the strip keeps a warning on them even folded. */
  waiting: number
  marks: FoldMark[]
  /** "4 membros": the person too, when she is in it. */
  label: string
}

export function foldOf(answer: MembersAnswer): Fold {
  const rows = memberRows(answer)
  return {
    count: rows.length,
    muted: rows.filter(r => r.muted || r.deafened || r.outside).length,
    waiting: rows.filter(r => r.tone === 'wait').length,
    marks: rows.slice(0, FOLD_MARKS).map(r => ({ id: r.id, name: r.name, hue: r.hue, crown: r.crown })),
    label: membersCount(rows.length, answer.channel),
  }
}

/** The accessible name of the strip's button: the numbers, then what it does. */
export function foldAria(f: Fold, open: boolean): string {
  const parts = [f.label]
  if (f.muted > 0) parts.push(f.muted === 1 ? '1 calado' : `${f.muted} calados`)
  if (f.waiting > 0) parts.push(f.waiting === 1 ? '1 não ouve agora' : `${f.waiting} não ouvem agora`)
  return `${parts.join(', ')}. ${open ? 'Recolher membros' : 'Mostrar membros'}`
}

/**
 * The warning beside the count of members in the header (what the narrow strip of the old column said while folded): the members
 * that do not hear now (the `wait` route: the lines queue for them), by name. None on a closed channel, with nobody waiting, and
 * on a deafened channel: there the strip under the header already says that nobody hears (flip-rules.ts), and the reserve band is gone.
 */
export interface HearWarn { count: number; names: string[]; label: string; title: string }

export function hearWarn(answer: MembersAnswer): HearWarn | undefined {
  const c = answer.channel
  if (c.closed !== undefined || isDeaf(c)) return undefined
  const names = answer.members.filter(m => m.path === 'wait').sort(compareNamed).map(m => m.name)
  if (names.length === 0) return undefined
  const n = names.length
  return {
    count: n, names,
    label: n === 1 ? '1 não ouve' : `${n} não ouvem`,
    title: `${n === 1 ? '1 não ouve agora' : `${n} não ouvem agora`}: ${names.join(', ')}. As falas ficam em espera até ${n === 1 ? 'ele poder' : 'poderem'} ouvir.`,
  }
}

/** name → id of the members (the hue of the names a line addresses). */
export const idByName = (answer: MembersAnswer): Map<string, string> => new Map(answer.members.map(m => [m.name, m.id]))

/** The "calado" bar under the conversation: who is muted. Empty when nobody is. */
export function muteBar(answer: MembersAnswer): string {
  const names = answer.members.filter(m => m.muted).map(m => m.name)
  if (names.length === 0) return ''
  return `${names.length === 1 ? '1 calado' : `${names.length} calados`} neste canal: ${names.join(', ')}. Ouve tudo e não fala.`
}

// ---------- scroll ----------

/** Whether the pane is reading the end of the conversation: a new line then scrolls into view; otherwise it only counts. */
export const isNearBottom = (scrollTop: number, clientHeight: number, scrollHeight: number, slack = BOTTOM_SLACK_PX): boolean =>
  scrollHeight - (scrollTop + clientHeight) <= slack

/**
 * `stick` after a scroll event. `handled` is the conversation's height the size observers last saw (undefined: none yet). A
 * scroll event of an earlier append can be delivered after something took room from the conversation (a card) and before the
 * observer ran: the distance to the end then comes from the resize, not from a scroll, so such an event never turns `stick`
 * off. At a height already handled, the position alone decides.
 */
export const stickAfterScroll = (stick: boolean, handled: number | undefined, scrollTop: number, clientHeight: number, scrollHeight: number): boolean =>
  handled !== undefined && handled !== clientHeight ? stick : isNearBottom(scrollTop, clientHeight, scrollHeight)

export const unreadLabel = (n: number): string => (n === 1 ? '1 fala nova' : `${n} falas novas`)

// ---------- what the person really sees (the "seen" rule) ----------
// A row is seen only when it is in the conversation's view AND nothing of the tether covers it: the docked quick view, a modal,
// a menu over the conversation. The pane asks the page what is on top at a few points of the row (elementFromPoint), these
// rules decide from the answers.

export interface Box { left: number; top: number; width: number; height: number }

/** Where to ask what is on top of a row: three points across its middle line, inside the part of it in the view. None: out of view. */
export function seenProbes(row: Box, view: Box): { x: number; y: number }[] {
  const top = Math.max(row.top, view.top)
  const bottom = Math.min(row.top + row.height, view.top + view.height)
  const left = Math.max(row.left, view.left)
  const right = Math.min(row.left + row.width, view.left + view.width)
  if (bottom - top < 1 || right - left < 1) return []
  const y = (top + bottom) / 2
  return [1 / 6, 1 / 2, 5 / 6].map(f => ({ x: left + (right - left) * f, y }))
}

/** A row is shown when most of its probes find the conversation itself on top (`hits`: one per probe). */
export const rowShown = (hits: readonly boolean[]): boolean => hits.length > 0 && hits.filter(Boolean).length * 2 > hits.length

/**
 * At the end of the conversation, how far it is seen: up to `last`, unless a row newer than `seen` that is in the view is
 * covered; then only up to the line before the first such row (the rows below it wait until the cover goes). Rows above the
 * view, scrolled away at the end, count as read, as always. `rows`: the rows in the view newer than `seen`, any order.
 */
export function seenUpTo(last: number, seen: number, rows: readonly { seq: number; shown: boolean }[]): number {
  let upTo = last
  for (const r of rows) if (r.seq > seen && !r.shown && r.seq - 1 < upTo) upTo = r.seq - 1
  return upTo
}

// ---------- who read up to where (the avatars on a speech) ----------

/** The most avatars on one speech; the rest is "+N". */
export const READERS_SHOWN = 5

/** A speech a reader can sit on: a message not deleted (a notice, a poll or a tombstone draws no avatar). */
const isReadable = (l: Pick<Line, 'kind' | 'deletedAt'>): boolean => l.kind === 'message' && l.deletedAt === undefined

/**
 * The speech a read cursor sits on: the newest readable one at or before `cursor` among the held lines (ascending by seq), found
 * by bisection; the cursor may point at a notice, a poll or a line the pane does not hold, and then it sits on the speech before it.
 * Undefined: no held speech is at or before it (the reader is behind what the pane holds).
 */
export function readPlace(lines: readonly Pick<Line, 'seq' | 'kind' | 'deletedAt'>[], cursor: number): number | undefined {
  let lo = 0
  let hi = lines.length - 1
  let at = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid]!.seq <= cursor) { at = mid; lo = mid + 1 } else hi = mid - 1
  }
  for (let i = at; i >= 0; i--) if (isReadable(lines[i]!)) return lines[i]!.seq
  return undefined
}

/** The held line with this seq, by bisection (the lines are ascending by seq). */
export function lineAt<T extends Pick<Line, 'seq'>>(lines: readonly T[], seq: number): T | undefined {
  let lo = 0
  let hi = lines.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const s = lines[mid]!.seq
    if (s === seq) return lines[mid]
    if (s < seq) lo = mid + 1
    else hi = mid - 1
  }
  return undefined
}

/** Every member's place at once (the full repaint): speech seq -> the members that sit on it, in the order of `cursors`. */
export function readersBySpeech(cursors: ReadonlyMap<string, number>, lines: readonly Pick<Line, 'seq' | 'kind' | 'deletedAt'>[]): Map<number, string[]> {
  const out = new Map<number, string[]>()
  for (const [id, cursor] of cursors) {
    const seq = readPlace(lines, cursor)
    if (seq === undefined) continue
    const at = out.get(seq)
    if (at) at.push(id)
    else out.set(seq, [id])
  }
  return out
}

/** What a speech draws of its readers: its author never (they wrote it), at most `max` avatars, the rest counted, and the tooltip naming all. */
export function readerChips(ids: readonly string[], author: string, name: (id: string) => string, max = READERS_SHOWN): { shown: string[]; more: number; title: string } | undefined {
  const others = ids.filter(id => id !== author)
  if (others.length === 0) return undefined
  return { shown: others.slice(0, max), more: Math.max(0, others.length - max), title: `Lido por ${others.map(name).join(', ')}` }
}

/** The bar for the lines addressed to the person (the only orange of the channels, P1). */
/** The bar and the tab's tooltip for reactions of agents that ask the person (❓ doubt, ❌ disagree) on her speeches. */
export const asksLabel = (n: number): string => (n === 1 ? '1 reação pede você' : `${n} reações pedem você`)
/** Open polls that call the person and wait for her vote. */
export const owedLabel = (n: number): string => (n === 1 ? '1 enquete espera o seu voto' : `${n} enquetes esperam o seu voto`)
/** The bar and the tab's tooltip for what asks her besides a line: reactions and polls in one text (each part only when there is one). */
export const waitsLabel = (asks: number, owed: number): string => [asks > 0 ? asksLabel(asks) : '', owed > 0 ? owedLabel(owed) : ''].filter(Boolean).join(' · ')
export const forYouLabel =(n: number): string => (n === 1 ? '1 nova para você' : `${n} novas para você`)

// ---------- the top bar icon (U3) ----------

export type StatusLook = 'idle' | 'normal' | 'warn'

/** What the marks hold of a channel (marks.ts), as far as the popover needs. */
export interface MarksOf { unread: number; toMe: number }

/** Grey with nothing, normal with unread lines, amber (`warn`) only for a line addressed to her. */
export const stateOf = (t: MarksOf): StatusLook => (t.toMe > 0 ? 'warn' : t.unread > 0 ? 'normal' : 'idle')

export const titleOf = (t: MarksOf): string =>
  t.toMe > 0 ? `Canais: ${t.toMe === 1 ? '1 fala' : `${t.toMe} falas`} para você` : t.unread > 0 ? `Canais: ${unreadLabel(t.unread)}` : 'Canais'

export interface PopRow { id: string; name: string; members: string; unread: number; toMe: number; text: string; starred: boolean }

const forYouText = (n: number): string => (n === 1 ? 'para você' : `${n} para você`)

/** One group of the popover: its rows in the rule's order, and the sign of what it holds (what a folded header says). */
export interface PopGroup { id: GroupId; label: string; rows: PopRow[]; toMe: number; unread: number; sign: string }

/**
 * The popover's groups: the open channels, grouped and ordered by the rule (channel-groups.ts); unread lines do not change the
 * order. The sign of a group is "para você" when a line is for her, else the unread lines; empty when it holds neither.
 */
export function popGroups(list: readonly ChannelSummary[], marksOf: (id: string) => MarksOf): PopGroup[] {
  return groupChannels(list.filter(c => !c.closed)).map((g): PopGroup => {
    const rows = g.rows.map((c): PopRow => {
      const m = marksOf(c.id)
      const plain = Math.max(0, m.unread - m.toMe)
      const text = m.toMe > 0 ? forYouText(m.toMe) : plain > 0 ? unreadLabel(plain) : ''
      return { id: c.id, name: c.name, members: membersCount(c.members, c), unread: m.unread, toMe: m.toMe, text, starred: c.starred === true }
    })
    const toMe = rows.reduce((n, r) => n + r.toMe, 0)
    const unread = rows.reduce((n, r) => n + Math.max(0, r.unread - r.toMe), 0)
    return { id: g.id, label: g.label, rows, toMe, unread, sign: toMe > 0 ? forYouText(toMe) : unread > 0 ? unreadLabel(unread) : '' }
  })
}

/** The popover's rows, all groups flattened in the rule's order (folding is a matter of the screen, not of the rows). */
export const popRows = (list: readonly ChannelSummary[], marksOf: (id: string) => MarksOf): PopRow[] => popGroups(list, marksOf).flatMap(g => g.rows)

/** The person's speech while the tether's pause holds whom it is said to (#46): kept by the tether, it reaches them when she resumes. */
export const HELD_TEXT = { mark: 'guardada', tip: 'O tether está pausado: esta fala fica guardada e chega quando você retomar' } as const

/**
 * A speech of the person is "guardada" while the pause that holds one of whom it is said to (everyone, or those of `to`) began
 * before it: read from the tetherd (the members' `pausedSince`), so it holds after a restart and goes when the pause lets go.
 */
export function heldSpeech(r: Pick<SayRow, 'mine' | 'at' | 'to'>, members: readonly Pick<MemberInfo, 'name' | 'pausedSince'>[]): boolean {
  if (!r.mine) return false
  const at = Date.parse(r.at)
  return members.some(m => m.pausedSince !== undefined && (r.to.length === 0 || r.to.some(t => t.name === m.name)) && at >= Date.parse(m.pausedSince))
}
