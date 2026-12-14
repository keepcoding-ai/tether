// The rules of the pocket app's shell (tether de bolso, M5 5a), pure: what a body of the house must look like before the
// screen reads it (`chats.catalog`, `chats.list`, `chats.changed`), the rows of "Conversas" and of "Itens" made from them,
// the layout by width, what stays open when the lists change, and whether the agent of a Direto is working. No DOM, no wire.
//
// Every name on screen comes from a title the house sent (a slot's name, a channel's name, a declaration's title). The one
// table of names here (ITEM_NAMES) only stands in while the catalog carries no title for a pane type; a title the catalog
// brings wins over it, and an extension the table does not know shows by its id, so a new declaration is never hidden.

import type { ThingKind } from './items-rules.ts'

// ---------------------------------------------------------------- the layout

export type Layout = 'phone' | 'tablet'
/** From this width on the list and the open conversation stand side by side (desktop and TV follow the tablet). */
export const TABLET_MIN_PX = 768
export const layoutOf = (widthPx: number): Layout => (widthPx >= TABLET_MIN_PX ? 'tablet' : 'phone')

// ---------------------------------------------------------------- the bodies

const isRec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0
const ID_RE = /^[\w.:-]{1,64}$/
const ICON_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')

export type CatalogUse = 'direct' | 'chat' | 'item'
export interface CatalogEntry { extension: string; kind: 'paneType' | 'feature'; id: string; use: CatalogUse; title?: string; icon?: string }

/** `chats.catalog`: the entries of the right shape (the others are dropped); undefined when the body is not a catalog. */
export function catalogOf(body: Record<string, unknown>): CatalogEntry[] | undefined {
  if (!Array.isArray(body.entries)) return undefined
  const out: CatalogEntry[] = []
  for (const e of body.entries) {
    if (!isRec(e) || typeof e.extension !== 'string' || !ID_RE.test(e.extension) || typeof e.id !== 'string' || !ID_RE.test(e.id)) continue
    if ((e.kind !== 'paneType' && e.kind !== 'feature') || (e.use !== 'direct' && e.use !== 'chat' && e.use !== 'item')) continue
    const title = text(e.title, 64).trim()
    out.push({
      extension: e.extension, kind: e.kind, id: e.id, use: e.use,
      ...(title ? { title } : {}), ...(typeof e.icon === 'string' && ICON_RE.test(e.icon) ? { icon: e.icon } : {}),
    })
  }
  return out
}

export type DirectState = 'busy' | 'idle' | 'asks'
export interface ChatDirect { id: string; name: string; engine: string; state: DirectState; desk?: { id: string; name: string } }
export interface ChatRoom { id: string; name: string; kind: 'channel' | 'broadcast'; unread: number; toMe: number }
export interface Chats {
  directs: ChatDirect[]
  directsMore: number
  rooms: ChatRoom[]
  roomsMore: number
  /** The device may read the channels (without it the rooms never come). */
  channels: boolean
  /** The device may open the Diretos (without it they are listed by name only). */
  direct: boolean
}

/** `chats.list`: undefined when the body is not a list; a row of the wrong shape is dropped. */
export function chatsOf(body: Record<string, unknown>): Chats | undefined {
  if (!Array.isArray(body.directs) || !Array.isArray(body.rooms)) return undefined
  const directs: ChatDirect[] = []
  for (const d of body.directs) {
    if (!isRec(d) || typeof d.id !== 'string' || !ID_RE.test(d.id) || typeof d.engine !== 'string' || !ID_RE.test(d.engine)) continue
    const state: DirectState = d.state === 'asks' || d.state === 'busy' ? d.state : 'idle'
    const desk = isRec(d.desk) && typeof d.desk.id === 'string' && ID_RE.test(d.desk.id) ? { id: d.desk.id, name: text(d.desk.name, 64) } : undefined
    directs.push({ id: d.id, name: text(d.name, 64) || d.engine, engine: d.engine, state, ...(desk ? { desk } : {}) })
  }
  const rooms: ChatRoom[] = []
  for (const r of body.rooms) {
    if (!isRec(r) || typeof r.id !== 'string' || !ID_RE.test(r.id)) continue
    rooms.push({ id: r.id, name: text(r.name, 64) || r.id, kind: r.kind === 'broadcast' ? 'broadcast' : 'channel', unread: isCount(r.unread) ? r.unread : 0, toMe: isCount(r.toMe) ? r.toMe : 0 })
  }
  return {
    directs, directsMore: isCount(body.directsMore) ? body.directsMore : 0, rooms, roomsMore: isCount(body.roomsMore) ? body.roomsMore : 0,
    channels: body.channels === true, direct: body.direct !== false,
  }
}

// ---------------------------------------------------------------- the words

export const TEXT = {
  conversations: 'Conversas',
  items: 'Itens',
  agents: 'Agentes',
  rooms: 'Canais',
  live: 'ao vivo',
  loading: 'lendo…',
  offline: 'offline',
  back: 'Voltar',
  lock: 'Trancar',
  lockTip: 'Trancar este aparelho: para voltar, a biometria',
  noChats: 'Nenhuma conversa agora. Os agentes que estiverem rodando no tether aparecem aqui.',
  noItems: 'Nada para mostrar aqui ainda.',
  noScope: 'Este aparelho não tem permissão para ver as conversas. Libere em Aparelhos, no tether do computador.',
  failed: 'Não consegui ler as conversas. Tento de novo quando algo mudar.',
  noDirect: 'sem permissão para abrir',
  pick: 'Escolha uma conversa ou um item.',
  soonTitle: 'Em breve',
  soon: (name: string) => `${name} chega a este app em breve. Por enquanto, abra no tether do computador.`,
  gone: 'Esta conversa terminou no tether.',
  thinking: 'pensando…',
  directBox: 'Mensagem',
  more: (n: number) => (n === 1 ? 'e mais 1 que não coube' : `e mais ${n} que não couberam`),
  offTitle: 'Seu tether está offline',
  offLead: 'Não consegui falar com a máquina. Ela pode estar desligada, dormindo ou sem rede.',
  offKept: 'Nada da máquina fica guardado neste aparelho: as conversas voltam quando ela voltar.',
  retry: 'Tentar agora',
} as const

/** What a Direto's row says under the name, by its state. */
export const STATE_TEXT: Readonly<Record<DirectState, string>> = { asks: 'espera você', busy: 'trabalhando…', idle: '' }

const two = (n: number): string => String(n).padStart(2, '0')
/** "hoje às 14:37", or the day when it was not today (this device's clock). */
export function whenOf(ms: number, nowMs: number): string {
  const d = new Date(ms)
  const n = new Date(nowMs)
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()
  return sameDay ? `hoje às ${clock}` : `em ${two(d.getDate())}/${two(d.getMonth() + 1)} às ${clock}`
}
export const retryWords = (s: number | undefined): string => (s === undefined || s <= 0 ? 'Tentando agora…' : `Tento de novo em ${s} s.`)

// ---------------------------------------------------------------- "Conversas"

export interface ConvRow {
  /** `direct:<slot>` or `room:<channel>`: the row's key in the list and the open target. */
  key: string
  kind: 'direct' | 'room'
  id: string
  name: string
  /** The second line: the engine's title and the desk, or the kind of room. */
  sub: string
  /** What the row says of now ("espera você", "trabalhando…"); empty when it rests. */
  state: string
  /** It calls the person (an agent asks, a speech is to her): the row is marked and comes first. */
  calls: boolean
  /** The counter at the right (unread lines of a room). */
  count: number
  /** The engine (a Direto): what draws its mark. */
  engine?: string
  /** A Direto the device may not open. */
  closed?: true
}

/** The titles the catalog gives the engines (`direct` features), by engine id. */
export function engineTitles(entries: readonly CatalogEntry[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const e of entries) if (e.use === 'direct' && e.kind === 'feature' && e.title) out.set(e.id, e.title)
  return out
}

const byCallThenName = (a: ConvRow, b: ConvRow): number =>
  Number(b.calls) - Number(a.calls) || a.name.localeCompare(b.name, 'pt-BR') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** The rows of "Conversas": the Diretos, then the rooms; in each, who calls the person first, then by name. */
export function conversationRows(chats: Chats, entries: readonly CatalogEntry[]): { directs: ConvRow[]; rooms: ConvRow[] } {
  const titles = engineTitles(entries)
  const directs = chats.directs.map((d): ConvRow => ({
    key: `direct:${d.id}`, kind: 'direct', id: d.id, name: d.name, engine: d.engine,
    sub: [titles.get(d.engine) ?? d.engine, d.desk?.name ?? ''].filter(Boolean).join(' · '),
    state: chats.direct ? STATE_TEXT[d.state] : TEXT.noDirect, calls: d.state === 'asks', count: 0,
    ...(chats.direct ? {} : { closed: true as const }),
  })).sort(byCallThenName)
  const rooms = chats.rooms.map((r): ConvRow => ({
    key: `room:${r.id}`, kind: 'room', id: r.id, name: `#${r.name}`, sub: r.kind === 'broadcast' ? 'Broadcast' : '',
    state: r.toMe > 0 ? (r.toMe === 1 ? '1 fala para você' : `${r.toMe} falas para você`) : '', calls: r.toMe > 0, count: r.unread,
  })).sort(byCallThenName)
  return { directs, rooms }
}

// ---------------------------------------------------------------- "Itens"

export interface ItemRow {
  /** `item:<extension>`, or `item:<extension>.<part>` for the types SPLIT_ROWS gives a row of their own. */
  key: string
  title: string
  icon: string
  /** The pane types of the catalog behind this row. */
  types: string[]
}

/**
 * The name and the icon of an extension's items while the catalog brings no title for a pane type. A stand-in: a title in
 * the catalog wins, and an extension not listed here shows by its id.
 */
export const ITEM_NAMES: Readonly<Record<string, { title: string; icon: string }>> = {
  issues: { title: 'Issues', icon: 'clipboard-text' },
  boards: { title: 'Quadros', icon: 'columns' },
  efforts: { title: 'Frentes', icon: 'flag' },
  note: { title: 'Notas', icon: 'note-pencil' },
  'note.previews': { title: 'Prévias', icon: 'eye' },
  processes: { title: 'Processos', icon: 'gear-six' },
  search: { title: 'Busca', icon: 'magnifying-glass' },
  remote: { title: 'Aparelhos', icon: 'device-mobile' },
}
const DEFAULT_ITEM_ICON = 'squares-four'

/**
 * The pane types that make a row of their own inside their extension's: the note's previews only read, the notes are
 * written, so the person finds them apart (two rows, "Notas" and "Prévias", as the catalog names them).
 */
export const SPLIT_ROWS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  note: { 'md-preview': 'previews', 'html-preview': 'previews', 'image-preview': 'previews' },
}

const capital = (s: string): string => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)

/**
 * The rows of "Itens": one per extension that declares an `item` (and one per part SPLIT_ROWS names), in the catalog's order.
 * Nothing declared, nothing shown.
 */
export function itemRowsOf(entries: readonly CatalogEntry[]): ItemRow[] {
  const rows = new Map<string, ItemRow & { named: boolean }>()
  for (const e of entries) {
    if (e.use !== 'item') continue
    const part = SPLIT_ROWS[e.extension]?.[e.id]
    const id = part ? `${e.extension}.${part}` : e.extension
    const known = ITEM_NAMES[id]
    let row = rows.get(id)
    if (!row) {
      row = { key: `item:${id}`, title: known?.title ?? capital(e.extension.replace(/[-_.]+/g, ' ')), icon: known?.icon ?? DEFAULT_ITEM_ICON, types: [], named: false }
      rows.set(id, row)
    }
    row.types.push(e.id)
    // The first title the catalog brings for the extension names the row, and its icon draws it.
    if (e.title && !row.named) { row.title = e.title; row.named = true; if (e.icon) row.icon = e.icon }
  }
  return [...rows.values()].map(({ named: _named, ...r }) => r)
}

// ---------------------------------------------------------------- what is open

/** A Direto, a room, a row of "Itens" (its em breve), or one issue, board, effort, note, preview or process (items-view.ts). */
export type Open = { kind: 'direct' | 'room' | 'item' | ThingKind; id: string }
export const openKey = (o: Open): string => `${o.kind}:${o.id}`

/**
 * Whether what is open is still in the lists. A Direto whose agent stopped stays on screen (the person reads what was
 * said) and is told it ended; a room or an item that left closes.
 */
export function openNow(open: Open | undefined, chats: Chats | undefined, items: readonly ItemRow[]): 'none' | 'there' | 'ended' | 'gone' {
  if (!open) return 'none'
  // An issue, a board, an effort, a note, a preview or a process says itself when it is gone (its screen reads it).
  if (open.kind !== 'direct' && open.kind !== 'room' && open.kind !== 'item') return 'there'
  if (open.kind === 'item') return items.some(i => i.key === openKey(open)) ? 'there' : 'gone'
  if (!chats) return 'there'
  if (open.kind === 'direct') return chats.directs.some(d => d.id === open.id) ? 'there' : 'ended'
  return chats.rooms.some(r => r.id === open.id) ? 'there' : 'gone'
}

// ---------------------------------------------------------------- the Direto: is the agent working?

export type Turn = 'start' | 'end'

/** The newest turn mark among `events` (chronological), else the one held: the transcript says when a turn starts and ends. */
export function turnAfter(held: Turn | undefined, events: readonly unknown[]): Turn | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (isRec(e) && (e.turn === 'start' || e.turn === 'end')) return e.turn
  }
  return held
}

/** The state of a card as the house sends it (`direct.card`, its event): what the agent's screen shows now. */
export type CardKind = 'busy' | 'idle' | 'unknown' | 'asking'
export function cardKindOf(card: unknown): CardKind {
  const s = isRec(card) ? card.state : undefined
  if (s === 'permission' || s === 'question' || s === 'dialog') return 'asking'
  return s === 'busy' || s === 'idle' ? s : 'unknown'
}

/**
 * Whether the agent works, as the last sign that came says: true, false, or not known yet. Three signs, each newer than
 * what was held when it comes:
 *   a page of the conversation (history): its newest turn mark, but only while the agent's screen has not been read as
 *     busy or idle (the screen is of now; the page is of before);
 *   the feed (live): the newest turn mark of the events that came (a turn started, a turn ended);
 *   the card (the agent's screen read again): busy or idle.
 * An engine that marks no turns is followed by its screen alone.
 */
export type Work = boolean | undefined
const workOfTurn = (events: readonly unknown[], held: Work): Work => { const t = turnAfter(undefined, events); return t ? t === 'start' : held }
export const workAfterPage = (held: Work, events: readonly unknown[], card: CardKind): Work => (card === 'busy' || card === 'idle' ? held : workOfTurn(events, held))
export const workAfterFeed = (held: Work, events: readonly unknown[]): Work => workOfTurn(events, held)
export const workAfterCard = (held: Work, card: CardKind): Work => (card === 'busy' ? true : card === 'idle' ? false : held)

/** "pensando…": never while the agent asks the person; else what the signs say, and without any, what the list says of the agent. */
export function thinkingOf(f: { work: Work; card: CardKind; listed: DirectState | undefined }): boolean {
  if (f.card === 'asking' || f.listed === 'asks') return false
  return f.work ?? f.listed === 'busy'
}

// ---------------------------------------------------------------- the Direto: what a refusal of the portal says

/** A write the portal itself refused (before the agent's extension answered), in words the note under the box can end with. */
export function portalRefusal(why: 'no-credential' | 'no-scope' | 'slow-down' | 'gone' | 'failed'): string {
  switch (why) {
    case 'no-credential': return 'este aparelho só acompanha. Proteja-o com a biometria para escrever'
    case 'no-scope': return 'este aparelho não tem permissão para escrever aos agentes'
    case 'slow-down': return 'muitos gestos seguidos; espere um instante'
    case 'gone': return 'sem conexão com a máquina agora'
    default: return 'a máquina não respondeu'
  }
}

/** A read the portal refused, in the words the screen of the Direto shows in place of the conversation. */
export function readRefusal(why: 'no-scope' | 'not-found' | 'limit' | 'gone' | 'failed'): string {
  switch (why) {
    case 'no-scope': return 'este aparelho não tem permissão para ler as conversas com os agentes'
    case 'not-found': return 'este agente não está mais rodando'
    case 'limit': return 'muitos pedidos seguidos; tente de novo em instantes'
    case 'gone': return 'sem conexão com a máquina agora'
    default: return 'a máquina não respondeu'
  }
}
