// The sessions box's rules, pure (unit-tested in test/unit/app.sessions-box-rules.test.ts): the windowing arithmetic of the
// list, the query built from what the person picked, the group layout, the facet model, the "N sessões mudaram" count and the
// words of the header. No DOM, no daemon: view.ts, list.ts, filters.ts and detail.ts draw what these return.
//
// The list never holds all sessions. It has a fixed pool of row elements (its size follows the viewport's height, never the
// number of sessions) and asks the daemon only for the rows in view plus FETCH_MARGIN above and below, by offset/limit.
import type { SessionsSummary, SessionsFacets } from '../../../src/daemon/sessions-index.ts'
import {
  GROUP_LABEL, MAX_LIMIT, ORDER_LABEL, VIEW_DEFAULT_ORDER, VIEW_LABEL, deskLabel,
  type GroupCount, type GroupId, type OrderId, type SessionsFilters, type SessionsQuery, type ViewId,
} from '../../../src/daemon/sessions-query.ts'
import {
  AGE_BUCKETS, AGE_LABEL, CREATOR_BUCKETS, CREATOR_LABEL, SESSION_STATES, SESSION_STATE_LABEL,
  type AgeBucket, type CreatorBucket, type SessionStateId,
} from '../../../src/daemon/sessions-vocab.ts'
import { linkGesture, type LinkGestureEvent } from '../link-gesture-rules.ts'
import { formatMemory } from '../sessions-rules.ts'

// --- the views, orders and groupings the box offers ---------------------------------------------

/**
 * The ready-made views, in the preview's order, as far as the daemon has them. Limpeza, Arquivadas and Em pausa come with
 * the archive and the pause: each is one more entry here (and in the daemon's VIEW_IDS), nothing else changes.
 */
export const BOX_VIEWS: readonly ViewId[] = ['now', 'calling', 'heavy', 'asleep', 'ended', 'loose', 'all']
export const DEFAULT_VIEW: ViewId = 'now'
export const viewLabel = (v: ViewId): string => VIEW_LABEL[v]

/** The orders the query supports today (the preview's "Duração" is not one yet). */
export const BOX_ORDERS: readonly OrderId[] = ['activity', 'memory', 'created', 'name', 'state']
export const orderLabel = (o: OrderId): string => ORDER_LABEL[o]
/** The groupings the query supports today (the preview's "Pasta" and "Dia" are not ones yet). */
export const BOX_GROUPS: readonly GroupId[] = ['none', 'desk', 'state', 'creator']
export const groupLabel = (g: GroupId): string => GROUP_LABEL[g]

/** Each order's direction when the person has not flipped it. Mirrors sessions-query.ts ORDER_DEFAULT_DIR (not exported). */
const ORDER_DIR: Record<OrderId, 'asc' | 'desc'> = { activity: 'desc', name: 'asc', created: 'desc', state: 'asc', memory: 'desc' }

/** What a view says when it is empty. */
const VIEW_EMPTY: Partial<Record<ViewId, string>> = {
  now: 'Nenhuma sessão viva agora.',
  calling: 'Nenhuma sessão chama você agora.',
  heavy: 'Nenhuma sessão viva pesando agora.',
  asleep: 'Nenhuma sessão dormindo.',
  ended: 'Nenhuma sessão encerrada.',
  loose: 'Nenhuma sessão viva sem mesa.',
  all: 'Nenhuma sessão.',
}
export const viewEmpty = (v: ViewId): string => VIEW_EMPTY[v] ?? 'Nenhuma sessão nesta vista.'

// --- what the person picked ---------------------------------------------------------------------

export type FacetId = 'state' | 'desk' | 'creator' | 'kind' | 'age'
export const FACETS: readonly FacetId[] = ['state', 'desk', 'creator', 'kind', 'age']
export const FACET_LABEL: Record<FacetId, string> = { state: 'Estado', desk: 'Onde', creator: 'De quem', kind: 'Tipo', age: 'Idade' }

export interface BoxState {
  view: ViewId
  /** Ticked buckets per facet (AND across facets, OR inside one). */
  filters: Record<FacetId, ReadonlySet<string>>
  text: string
  /** The person's order; undefined = the view's own (Pesando: memory; the rest: last activity). */
  order?: OrderId
  /** Flipped from the order's own direction (a second click on the same column header). */
  reversed: boolean
  group: GroupId
}

export function initialState(view: ViewId = DEFAULT_VIEW): BoxState {
  return { view, filters: { state: new Set(), desk: new Set(), creator: new Set(), kind: new Set(), age: new Set() }, text: '', reversed: false, group: 'none' }
}

export const effectiveOrder = (s: BoxState): OrderId => s.order ?? VIEW_DEFAULT_ORDER[s.view]
export const effectiveDir = (s: BoxState): 'asc' | 'desc' => {
  const d = ORDER_DIR[effectiveOrder(s)]
  return s.reversed ? (d === 'asc' ? 'desc' : 'asc') : d
}

/** Another view: the filters and the text stay (they "add to the view"), the order goes back to the view's own. */
export function withView(s: BoxState, view: ViewId): BoxState {
  return { ...s, view, order: undefined, reversed: false }
}

/** A click on a column header: the same order flips its direction, another order starts in its own. */
export function withHeaderOrder(s: BoxState, order: OrderId): BoxState {
  return effectiveOrder(s) === order ? { ...s, order, reversed: !s.reversed } : { ...s, order, reversed: false }
}

export function withFilter(s: BoxState, facet: FacetId, bucket: string, on: boolean): BoxState {
  const next = new Set(s.filters[facet])
  if (on) next.add(bucket); else next.delete(bucket)
  return { ...s, filters: { ...s.filters, [facet]: next } }
}

export function withoutFilters(s: BoxState): BoxState {
  return { ...initialState(s.view), order: s.order, reversed: s.reversed, group: s.group }
}

export const filtersActive = (s: BoxState): boolean => !!s.text.trim() || FACETS.some(f => s.filters[f].size > 0)

/** The query of a window of rows: the view, the ticked filters, the text, the order and the grouping, offset/limit. */
export function queryOf(s: BoxState, offset: number, limit: number): SessionsQuery {
  const q: SessionsQuery = { view: s.view, offset: Math.max(0, Math.floor(offset)), limit: Math.max(0, Math.min(MAX_LIMIT, Math.floor(limit))) }
  const f: SessionsFilters = {}
  if (s.filters.state.size) f.state = [...s.filters.state] as SessionStateId[]
  if (s.filters.desk.size) f.desk = [...s.filters.desk]
  if (s.filters.creator.size) f.creator = [...s.filters.creator] as CreatorBucket[]
  if (s.filters.kind.size) f.kind = [...s.filters.kind]
  if (s.filters.age.size) f.age = [...s.filters.age] as AgeBucket[]
  if (Object.keys(f).length) q.filters = f
  const text = s.text.trim()
  if (text) q.text = text
  if (s.order) q.order = s.order
  if (s.reversed) q.dir = effectiveDir(s)
  if (s.group !== 'none') q.group = s.group
  return q
}

// --- the window of rows -------------------------------------------------------------------------

export const ROW_PX = 32
/** Rows of the pool beyond the ones the viewport holds (a partial row at each edge and one of slack). */
export const POOL_EXTRA = 3
/** Rows asked above and below the ones in view, so a short scroll finds them already there. */
export const FETCH_MARGIN = 20
const MIN_VIEWPORT_PX = 200

/** How many row elements the list keeps: from the viewport's height only, never from the number of sessions. */
export function poolSize(viewportPx: number): number {
  return Math.ceil(Math.max(viewportPx, MIN_VIEWPORT_PX) / ROW_PX) + POOL_EXTRA
}

/** The display rows in view (end exclusive), one above for slack, clipped to the list's length. */
export function visibleRange(scrollTop: number, viewportPx: number, length: number): { first: number; end: number } {
  const first = Math.max(0, Math.floor(Math.max(0, scrollTop) / ROW_PX) - 1)
  const end = Math.min(length, first + poolSize(viewportPx))
  return { first: Math.min(first, length), end }
}

/** The list as displayed: with a grouping, each group is a header line followed by its rows. */
export interface Layout {
  /** Display lines (rows plus group headers). */
  length: number
  /** The headers, in order: display index `at`, the group, and the row index (in the query's order) of its first row. */
  heads: { at: number; group: GroupCount; firstRow: number }[]
}

export function layoutOf(total: number, groups?: readonly GroupCount[]): Layout {
  if (!groups || !groups.length) return { length: total, heads: [] }
  const heads: Layout['heads'] = []
  let at = 0
  let row = 0
  for (const g of groups) {
    heads.push({ at, group: g, firstRow: row })
    at += 1 + g.count
    row += g.count
  }
  return { length: at, heads }
}

export type Line = { kind: 'group'; group: GroupCount } | { kind: 'row'; row: number }

/** What display line `i` is: a group header, or the row of that index in the query's order. */
export function lineAt(layout: Layout, i: number): Line | undefined {
  if (i < 0 || i >= layout.length) return undefined
  if (!layout.heads.length) return { kind: 'row', row: i }
  let lo = 0
  let hi = layout.heads.length - 1
  while (lo < hi) { // the last head at or before i
    const mid = (lo + hi + 1) >> 1
    if (layout.heads[mid]!.at <= i) lo = mid; else hi = mid - 1
  }
  const h = layout.heads[lo]!
  return i === h.at ? { kind: 'group', group: h.group } : { kind: 'row', row: h.firstRow + (i - h.at - 1) }
}

/** The display line of a row index (inverse of `lineAt`). */
export function lineOfRow(layout: Layout, row: number): number {
  if (!layout.heads.length) return row
  let line = row
  for (const h of layout.heads) { if (h.firstRow <= row) line = h.at + 1 + (row - h.firstRow); else break }
  return line
}

/** The rows (query indexes, end exclusive) that display lines [first, end) show. */
export function rowsOfLines(layout: Layout, first: number, end: number): { from: number; to: number } {
  let from = -1
  let to = -1
  for (let i = first; i < end; i++) {
    const l = lineAt(layout, i)
    if (l?.kind !== 'row') continue
    if (from < 0) from = l.row
    to = l.row + 1
  }
  return from < 0 ? { from: 0, to: 0 } : { from, to }
}

/** The rows the box holds now: `count` rows from `offset`, in the query's order. */
export interface Loaded { offset: number; count: number }

/** Whether rows [from, to) are not all held (rows past `total` are never asked). */
export function needsFetch(loaded: Loaded | undefined, from: number, to: number, total: number): boolean {
  const end = Math.min(to, total)
  if (end <= from) return false
  if (!loaded) return true
  return from < loaded.offset || end > loaded.offset + loaded.count
}

/** The offset/limit asked for rows [from, to): the margin above and below, never past MAX_LIMIT. */
export function fetchRange(from: number, to: number): { offset: number; limit: number } {
  const offset = Math.max(0, from - FETCH_MARGIN)
  const limit = Math.min(MAX_LIMIT, (to - offset) + FETCH_MARGIN)
  return { offset, limit }
}

// --- "N sessões mudaram" ------------------------------------------------------------------------

interface Seen { slotId: string; state: SessionStateId }

/**
 * How many sessions changed under the person since the list was drawn, judged on the rows the box holds: a row whose state
 * changed, a row that left the window and a row that came into it each count once; when the held rows say nothing changed
 * but the total did, the difference of the totals. 0: nothing to say.
 */
export function changedCount(old: readonly Seen[], fresh: readonly Seen[], oldTotal: number, newTotal: number): number {
  const before = new Map<string, SessionStateId>()
  for (const r of old) before.set(r.slotId, r.state)
  let n = 0
  const now = new Set<string>()
  for (const r of fresh) {
    now.add(r.slotId)
    const was = before.get(r.slotId)
    if (was === undefined || was !== r.state) n++
  }
  for (const r of old) if (!now.has(r.slotId)) n++
  return n || Math.abs(newTotal - oldTotal)
}

export function changedNotice(n: number): string {
  return n === 1 ? '1 sessão mudou' : `${n.toLocaleString('pt-BR')} sessões mudaram`
}

// --- when the daemon cannot answer ------------------------------------------------------------

/**
 * What the box says when a query fails. The app is often newer than the running tetherd, and an older one does not know
 * `sessions-query` ("mensagem desconhecida"): the box says plainly that the service needs a restart, never a loading state.
 */
export function queryFailureText(message: string | undefined): string {
  if (message && /desconhecid|unknown|bad-request/i.test(message)) {
    return 'O serviço do Tether (tetherd) é mais antigo que o app e ainda não sabe listar as sessões. Reinicie o tetherd (paleta: "Reiniciar o tetherd…") para ver o acompanhamento.'
  }
  return message ? `Não foi possível ler as sessões do tetherd: ${message}` : 'Não foi possível ler as sessões do tetherd (sem conexão).'
}

// --- words --------------------------------------------------------------------------------------

const fmtInt = (n: number): string => n.toLocaleString('pt-BR')
export const plural = (n: number, one: string, many: string): string => `${fmtInt(n)} ${n === 1 ? one : many}`

/**
 * The header's summary of what is in view: "17 sessões · 4,1 GB", "283 sessões · paradas" when the view holds only stopped
 * ones (`stoppedOnly`), else just the count (live sessions whose memory is not measured, such as shells, weigh nothing known).
 */
export function summaryLine(total: number, memoryMB: number, stoppedOnly = false): string {
  if (total === 0) return '0 sessões'
  const mem = formatMemory(memoryMB)
  const n = plural(total, 'sessão', 'sessões')
  return mem ? `${n} · ${mem}` : stoppedOnly ? `${n} · paradas` : n
}

/** A view's count, from the daemon's summary (the same counts as the quick menu). Undefined before the summary arrives. */
export function viewCount(view: ViewId, s: SessionsSummary | undefined): number | undefined {
  if (!s) return undefined
  switch (view) {
    case 'now': case 'heavy': return s.live
    case 'calling': return s.byState.calling
    case 'asleep': return s.byState.asleep
    case 'ended': return s.byState.ended
    case 'loose': return s.loose.count
    case 'all': return s.total
    default: return undefined
  }
}

export function viewCountText(view: ViewId, s: SessionsSummary | undefined): string {
  const n = viewCount(view, s)
  if (n === undefined) return ''
  if (view === 'heavy' && s && s.memoryMB > 0) return `${fmtInt(n)} · ${formatMemory(s.memoryMB)}`
  return fmtInt(n)
}

/** "agora", "há 5 min", "há 3 dias": the same short span the quick menu uses. */
export { formatAgo, formatMemory } from '../sessions-rules.ts'

/** "12 min", "3 h 05", "4 dias": how long a session lived (created to ended, or to now while it is not ended). */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ''
  const min = Math.floor(ms / 60_000)
  if (min < 1) return '< 1 min'
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h} h ${String(min % 60).padStart(2, '0')}`
  const d = Math.floor(h / 24)
  return d === 1 ? '1 dia' : `${d} dias`
}

export function durationOf(createdAt: number | undefined, endedAt: number | undefined, now: number): number | undefined {
  if (!createdAt) return undefined
  return Math.max(0, (endedAt ?? now) - createdAt)
}

export const stateLabel = (s: SessionStateId): string => SESSION_STATE_LABEL[s]
export const creatorLabel = (c: CreatorBucket): string => CREATOR_LABEL[c]
export const reasonLabel = (r: 'asked' | 'finished' | undefined): string => (r === 'asked' ? 'perguntou' : r === 'finished' ? 'terminou' : '')

// --- the facets ---------------------------------------------------------------------------------

export interface FacetItem { bucket: string; label: string; count: number; checked: boolean }
export interface FacetSection { facet: FacetId; label: string; items: FacetItem[]; ticked: number }

/**
 * The left column's filters with their counts. Fixed facets (state, creator, age) list every bucket; the open ones (desk,
 * kind) list the buckets the daemon counted plus any ticked one it did not (so it can be unticked).
 */
export function facetSections(facets: SessionsFacets | undefined, s: BoxState): FacetSection[] {
  const item = (facet: FacetId, bucket: string, label: string, count: number): FacetItem => ({ bucket, label, count, checked: s.filters[facet].has(bucket) })
  const fixed = <K extends string>(facet: FacetId, keys: readonly K[], labels: Record<K, string>, counts: Record<K, number> | undefined): FacetItem[] =>
    keys.map(k => item(facet, k, labels[k], counts?.[k] ?? 0))
  const open = (facet: FacetId, counted: { key: string; label: string; count: number }[]): FacetItem[] => {
    const items = counted.map(c => item(facet, c.key, c.label, c.count))
    for (const b of s.filters[facet]) if (!counted.some(c => c.key === b)) items.push(item(facet, b, facet === 'desk' ? deskLabel(b) : b, 0))
    return items
  }
  const desks = (facets?.byDesk ?? []).map(d => ({ key: d.key, label: deskLabel(d.key, d.name), count: d.count }))
  const kinds = Object.entries(facets?.byKind ?? {}).sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : 1)).map(([k, n]) => ({ key: k, label: k, count: n }))
  const sections: [FacetId, FacetItem[]][] = [
    ['state', fixed('state', SESSION_STATES, SESSION_STATE_LABEL, facets?.byState)],
    ['desk', open('desk', desks)],
    ['creator', fixed('creator', CREATOR_BUCKETS, CREATOR_LABEL, facets?.byCreator)],
    ['kind', open('kind', kinds)],
    ['age', fixed('age', AGE_BUCKETS, AGE_LABEL, facets?.byAge)],
  ]
  return sections.map(([facet, items]) => ({ facet, label: FACET_LABEL[facet], items, ticked: s.filters[facet].size }))
}

// --- gestures on a row --------------------------------------------------------------------------

/** What a click on a row does. */
export type RowAct = 'focus' | 'go' | 'peek'

/**
 * A click on a row, read through the app's one table of link gestures (link-gesture-rules.ts): a plain click focuses the row
 * (its detail on the right; a double click or Enter goes), Ctrl+click opens the session in its tab, Ctrl+Alt+click peeks.
 * Ctrl+Shift (the large quick view) has no session counterpart yet and does nothing; the middle and right buttons neither.
 */
export function rowClickAct(ev: LinkGestureEvent, mac: boolean): RowAct | undefined {
  const g = linkGesture(ev, { mac })
  if (g === 'open') return 'go'
  if (g === 'peek') return 'peek'
  if (g !== undefined) return undefined
  if (ev.button !== 0 || ev.shiftKey || ev.altKey || ev.ctrlKey || ev.metaKey) return undefined
  return 'focus'
}
