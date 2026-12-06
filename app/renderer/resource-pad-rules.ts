// The pure rules of the agent-resources pad mold (resource-pad.ts): what a record is, how open records group by agent and order
// inside a group, the inner views and the bar's trail, the closed ones (footer, rows, "Limpar"), the requests (strip, queue
// grouped by kind, identical asks merged), the virtual window's arithmetic and the adapter each adopting pad implements over
// its own lifecycle API (app/shared/resource-life.ts; "Limpar" and a closed row's ✕ are its release). No DOM: the unit
// tests run these as they are.
import type { LifeState, ResourceCounts } from '../shared/resource-life.ts'
import { wordFilter } from './word-filter.ts'

/** One resource as the mold shows it. The adopting pad maps its own entry (a tab, a session, a process) into this. */
export interface ResourceRecord {
  /** Unique in the pad (a reserved record keeps its id). */
  id: string
  /** The agent that owns it (a slot id): the group it falls in. */
  owner: string
  state: LifeState
  title: string
  /** The dim second text (an address, a command line). */
  sub?: string
  /** When it last changed (ms): the order inside a group ('recent') and the time the row shows. */
  at: number
  /** Space it takes on disk, when the pad knows it. */
  bytes?: number
  /** A short mark at the row's end ('8 ações', ':5173'). */
  badge?: string
  /**
   * What else the pad's own row renderer shows, as one short string the pad builds per record (never the whole list): the
   * mold redraws a row when any shown field or this changes, and leaves it alone otherwise.
   */
  sig?: string
  /** A closed record: who closed it and why ("fechou ao terminar", "prazo vencido", "você fechou"), as the pad knows it. */
  closedNote?: string
  /** The row's picture (a page's favicon), for a pad with `icons`: without one the row shows the title's first letter. */
  icon?: string
  /** The one the person has in front now (her tab in view): the row is lit. */
  current?: boolean
  /** A closed record the pad keeps in the list (the Processos: a stopped one with an unseen notice or an open problem). */
  keep?: boolean
}

/** 'size': the heaviest first (a record's `bytes`: the space on disk, a process' memory). */
export type ResourceSort = 'recent' | 'name' | 'size'
/** What "Buscar e filtrar…" (in the pad's "⋯") sets: the order inside a group and the words a row must have. */
export interface ResourceView { sort: ResourceSort; text: string }
export const DEFAULT_VIEW: ResourceView = { sort: 'recent', text: '' }
/** The sorts the filter offers, the first one the default (a pad may offer others: Processos sorts by name or memory). */
export const DEFAULT_SORTS: readonly { id: ResourceSort; label: string }[] = [{ id: 'recent', label: 'Mais recentes' }, { id: 'name', label: 'Nome' }]
export const viewIsDefault = (v: ResourceView, defaultSort: ResourceSort = 'recent'): boolean => v.sort === defaultSort && v.text.trim() === ''
/** Words typed: groups show only what matches (and open by themselves). */
export const isFiltering = (v: ResourceView): boolean => v.text.trim() !== ''

/** Singular and plural of each state, per pad: guias "abertas/fechadas", processos "rodando/parados". */
export interface ResourceWords {
  active: readonly [string, string]
  closed: readonly [string, string]
  reserved: readonly [string, string]
}
export const DEFAULT_WORDS: ResourceWords = { active: ['ativo', 'ativos'], closed: ['fechado', 'fechados'], reserved: ['reservado', 'reservados'] }

export const countWord = (n: number, [one, many]: readonly [string, string]): string => `${n} ${n === 1 ? one : many}`


/** Bytes in pt-BR: '0 B', '512 B', '1,5 KB', '12,3 MB', '1,1 GB'. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n, u = 0
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++ }
  const text = u === 0 ? String(Math.round(v)) : (v >= 100 ? String(Math.round(v)) : v.toFixed(1).replace('.', ','))
  return `${text} ${units[u]}`
}

/** What the header counts: the lifecycle's numbers and, when the pad knows it, the space used. */
export interface PadCounts extends ResourceCounts { bytes?: number }

/** The pad bar's context while the list shows: '3 abertas' (nothing at zero: the empty list says it). */
export const contextText = (active: number, words: ResourceWords): string => (active > 0 ? countWord(active, words.active) : '')

export const LIST_EMPTY = 'Nenhum recurso.'
/** Nothing open, closed ones in the footer. */
export const LIST_NONE_OPEN = 'Nada aberto agora.'
export const LIST_NO_MATCH = 'Nada com esse filtro.'
export const FILTER_LABEL = 'Buscar e filtrar…'
/** The group of the person's own resources: always first, by this name. */
export const PERSON_GROUP = 'Suas'

// ── Inner views: the list, a record's detail, the closed ones and the requests, with the bar's trail ──────────────────────

export type PadMode = 'list' | 'detail' | 'closed' | 'requests'
export const CLOSED_TITLE = 'Fechados'
export const REQUESTS_TITLE = 'Pedidos'
/** The item of the bar's trail ("‹ Computador / stacking-input"): none while the list shows. */
export function crumbItem(mode: PadMode, detailTitle: string | undefined): string | undefined {
  if (mode === 'detail') return detailTitle || '…'
  if (mode === 'closed') return CLOSED_TITLE
  if (mode === 'requests') return REQUESTS_TITLE
  return undefined
}

// ── Closed ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const CLEAR = 'Limpar'
export const CLEAR_TITLE = 'Tira todos os fechados daqui'
export const REMOVE_ONE = 'Tirar só este'
export const CLOSED_NONE = 'Nenhum fechado.'
export const daysText = (days: number): string => (days === 1 ? '1 dia' : `${days} dias`)
/** The footer and the closed view's note: 'somem em 30 dias' (the retention the person set). */
export const fadeText = (days: number): string => `somem em ${daysText(days)}`
/** The closed view's top line. */
export const closedLead = (days: number): string => `Fechados pelo agente, por prazo vencido ou por você. Somem sozinhos em ${daysText(days)}.`
/** A closed row's second line: who owned it, what it was, who closed it and why, when ('knot-m7 · 12 min · prazo vencido · 14:02'). */
export function closedDetail(r: ResourceRecord, ownerName: string, now: number): string {
  return [ownerName, r.sub, r.closedNote || 'fechado', shortTime(r.at, now)].filter(Boolean).join(' · ')
}
/** The order of the closed view: the newest first, the id last (a total order: binary search finds a record). */
export const compareClosed = (a: ResourceRecord, b: ResourceRecord): number => b.at - a.at || idOrder(a.id, b.id)
/** "Limpar": the closed ids by owner (the adapter takes one agent at a time). */
export function idsByOwner(items: Iterable<ResourceRecord>): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const r of items) {
    let ids = out.get(r.owner)
    if (!ids) out.set(r.owner, ids = [])
    ids.push(r.id)
  }
  return out
}

// ── Requests: what only the person can decide ─────────────────────────────────────────────────────────────────────────

/** One thing an agent needs from the person (a login, a confirmation, an error that stopped it). */
export interface PadRequest {
  id: string
  /** One of the pad's RequestKind ids. */
  kind: string
  /** The agent asking (a slot id). */
  owner: string
  /** What it is about ('github.com', 'Enviar formulário em fly.io'). */
  title: string
  /** Why the agent asks ('abrir o PR do provedor'). */
  sub?: string
  /** Requests with the same kind and key are the same ask (one site, one login): they merge into one row. Default: the id. */
  key?: string
}

/** How a pad names and answers one kind of request. */
export interface RequestKind {
  id: string
  /** 'login'/'logins'. */
  label: readonly [string, string]
  /** The group's title in the queue ('Logins'); default: the plural, capitalized. */
  title?: string
  /** A row's button ('Entrar'); none: the row only opens. */
  act?: string
  /** The button of a row that merged several agents' asks ('Entrar uma vez'); default: `act`. */
  actMerged?: string
  /** The group's batch button ('Abrir todos', 'Recusar todas'); none: no batch. */
  batch?: string
}

/** A queue row: one ask, or several agents' identical asks merged. */
export interface RequestRow { key: string; kind: string; title: string; sub?: string; ids: string[]; owners: string[] }
export interface RequestGroup { kind: RequestKind; count: number; rows: RequestRow[] }

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
const kindOf = (kinds: readonly RequestKind[], id: string): RequestKind => kinds.find(k => k.id === id) ?? { id, label: ['pedido', 'pedidos'] }

/**
 * The queue: one group per kind (the pad's order of kinds, unknown kinds after), each with its asks merged by key (the first
 * ask's text; the owners in order of arrival, once each). `count` is the asks, not the rows.
 */
export function groupRequests(list: readonly PadRequest[], kinds: readonly RequestKind[]): RequestGroup[] {
  const groups = new Map<string, { kind: RequestKind; count: number; rows: Map<string, RequestRow> }>()
  for (const k of kinds) groups.set(k.id, { kind: k, count: 0, rows: new Map() })
  for (const r of list) {
    let g = groups.get(r.kind)
    if (!g) groups.set(r.kind, g = { kind: kindOf(kinds, r.kind), count: 0, rows: new Map() })
    g.count++
    const key = r.key ?? `id:${r.id}`
    const row = g.rows.get(key)
    if (row) {
      row.ids.push(r.id)
      if (!row.owners.includes(r.owner)) row.owners.push(r.owner)
    } else g.rows.set(key, { key, kind: r.kind, title: r.title, ...(r.sub ? { sub: r.sub } : {}), ids: [r.id], owners: [r.owner] })
  }
  const out: RequestGroup[] = []
  for (const g of groups.values()) if (g.count > 0) out.push({ kind: g.kind, count: g.count, rows: [...g.rows.values()] })
  return out
}

export const requestGroupTitle = (k: RequestKind): string => k.title ?? cap(k.label[1])
/** The strip at the top: '⚠ 7 pedidos · 5 logins · 2 confirmações' (empty when there is none: the strip hides). */
export function requestStripText(groups: readonly RequestGroup[]): string {
  const total = groups.reduce((n, g) => n + g.count, 0)
  if (total === 0) return ''
  return [`⚠ ${countWord(total, ['pedido', 'pedidos'])}`, ...groups.map(g => countWord(g.count, g.kind.label))].join(' · ')
}
/** A merged row's second line: the agents asking ('knot-m7, soul-context') or the one agent and why. */
export function requestDetail(row: RequestRow, ownerName: (owner: string) => string): string {
  if (row.owners.length > 1) return row.owners.map(ownerName).join(', ')
  return [ownerName(row.owners[0] ?? ''), row.sub].filter(Boolean).join(' · ')
}
/** A row's button: the merged label when several agents asked the same. */
export const requestAct = (k: RequestKind, row: RequestRow): string | undefined => (row.ids.length > 1 ? k.actMerged ?? k.act : k.act)
/** The agents with a request open: their groups come first in the list and open by themselves. */
export function requestOwners(list: readonly PadRequest[]): Set<string> {
  const out = new Set<string>()
  for (const r of list) out.add(r.owner)
  return out
}
/** The letter a row shows without a picture: the title's first letter or digit, upper case ('G' for 'github.com'). */
export function rowLetter(title: string): string {
  const m = /[\p{L}\p{N}]/u.exec(title)
  return m ? m[0].toLocaleUpperCase('pt-BR') : '·'
}

/** The time a row shows: the hour today, the day otherwise (no timer: the text is right when drawn and stays true). */
export function shortTime(at: number, now: number): string {
  const d = new Date(at), n = new Date(now)
  const pad = (x: number): string => String(x).padStart(2, '0')
  if (d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`
}

const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true })
const stateRank = (s: LifeState): number => (s === 'active' ? 0 : s === 'closed' ? 1 : 2)
const idOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The order inside a group: active first, then by the sort (newest first, or by title), the id last. A total order: two
 * records compare equal only when they are the same id with the same keys, so a binary search finds a record's place.
 */
export function compareRecords(sort: ResourceSort): (a: ResourceRecord, b: ResourceRecord) => number {
  if (sort === 'name') return (a, b) => stateRank(a.state) - stateRank(b.state) || collator.compare(a.title, b.title) || b.at - a.at || idOrder(a.id, b.id)
  if (sort === 'size') return (a, b) => stateRank(a.state) - stateRank(b.state) || (b.bytes ?? -1) - (a.bytes ?? -1) || collator.compare(a.title, b.title) || b.at - a.at || idOrder(a.id, b.id)
  return (a, b) => stateRank(a.state) - stateRank(b.state) || b.at - a.at || collator.compare(a.title, b.title) || idOrder(a.id, b.id)
}

/** What orders the groups: the agent's name and whether it has anything active. */
export interface GroupKey { owner: string; name: string; active: number }
/** Groups with something active first, then by the agent's name: stable while agents work (a group never jumps on an action). */
export const compareGroups = (a: GroupKey, b: GroupKey): number =>
  (b.active > 0 ? 1 : 0) - (a.active > 0 ? 1 : 0) || collator.compare(a.name, b.name) || idOrder(a.owner, b.owner)

/** The first index where `item` may go in the sorted `arr` (lower bound). */
export function sortedIndex<T>(arr: readonly T[], item: T, cmp: (a: T, b: T) => number): number {
  let lo = 0, hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (cmp(arr[mid]!, item) < 0) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Puts `item` in its place; returns the index. */
export function insertSorted<T>(arr: T[], item: T, cmp: (a: T, b: T) => number): number {
  const i = sortedIndex(arr, item, cmp)
  arr.splice(i, 0, item)
  return i
}

/** The index of `item` (compared by its keys, as it was when inserted), or -1. */
export function findSorted<T>(arr: readonly T[], item: T, cmp: (a: T, b: T) => number): number {
  const i = sortedIndex(arr, item, cmp)
  return i < arr.length && cmp(arr[i]!, item) === 0 ? i : -1
}

/** Takes `item` out (found by its keys); returns the index it had, or -1. */
export function removeSorted<T>(arr: T[], item: T, cmp: (a: T, b: T) => number): number {
  const i = findSorted(arr, item, cmp)
  if (i >= 0) arr.splice(i, 1)
  return i
}

/** Whether a record passes the view's filter (the text over title, address and badge). */
export function matchesView(r: ResourceRecord, v: ResourceView): boolean {
  const q = v.text.trim()
  if (!q) return true
  return wordFilter(q, r.title) !== null || (!!r.sub && wordFilter(q, r.sub) !== null) || (!!r.badge && wordFilter(q, r.badge) !== null)
}

/** Whether two versions of a record show the same: no redraw when true. Field by field, never a serialization. */
export const sameRecord = (a: ResourceRecord, b: ResourceRecord): boolean =>
  a.id === b.id && a.owner === b.owner && a.state === b.state && a.title === b.title && a.sub === b.sub && a.at === b.at &&
  a.bytes === b.bytes && a.badge === b.badge && a.sig === b.sig && a.closedNote === b.closedNote && a.icon === b.icon && a.current === b.current && a.keep === b.keep


// ── The virtual window ──────────────────────────────────────────────────────────────────────────────────────────────────
// Rows have one fixed height, so the window is arithmetic: no row is measured.

/** The rows to have in the DOM: [start, end). Empty when there is no room or no row. */
export interface Span { start: number; end: number }

export function windowOf(scrollTop: number, viewport: number, rowHeight: number, count: number, overscan: number): Span {
  if (count <= 0 || rowHeight <= 0 || viewport <= 0) return { start: 0, end: 0 }
  const top = clampScroll(scrollTop, viewport, rowHeight, count)
  const first = Math.floor(top / rowHeight)
  const last = Math.ceil((top + viewport) / rowHeight)
  return { start: Math.max(0, first - overscan), end: Math.min(count, last + overscan) }
}

/** A scroll position the list can have: within 0 and the last full screen. */
export function clampScroll(scrollTop: number, viewport: number, rowHeight: number, count: number): number {
  const max = Math.max(0, count * rowHeight - viewport)
  return Math.min(max, Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0))
}

/** The rows before each group (`prefix[g]`) and in all (`prefix[sizes.length]`). */
export function prefixOf(sizes: readonly number[]): number[] {
  const out = new Array<number>(sizes.length + 1)
  out[0] = 0
  for (let i = 0; i < sizes.length; i++) out[i + 1] = out[i]! + sizes[i]!
  return out
}

/** Which group a row falls in and which of its rows it is (-1 = the group's header). Binary search over the groups. */
export function locate(prefix: readonly number[], row: number): { group: number; item: number } {
  let lo = 0, hi = prefix.length - 2
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    if (prefix[mid]! <= row) lo = mid
    else hi = mid - 1
  }
  return { group: lo, item: row - prefix[lo]! - 1 }
}

/**
 * Where the rows of a virtual list sit, by arithmetic: the space they take, the top of row `i`, the row at a height. A list
 * whose rows all have one height is uniform; the mold's list may give a group's header its own height (a pad with tall rows).
 */
export interface RowLayout {
  total(count: number): number
  top(i: number): number
  /** The row that covers `px` (clamped to the rows there are). */
  at(px: number, count: number): number
}

export function uniformLayout(rowHeight: number): RowLayout {
  return {
    total: count => Math.max(0, count) * rowHeight,
    top: i => i * rowHeight,
    at: (px, count) => Math.min(Math.max(0, count - 1), Math.max(0, Math.floor(px / rowHeight))),
  }
}

/**
 * Groups of rows, each a header of `groupHeight` and its items of `rowHeight`; `prefix()` is the rows before each group
 * (prefixOf), read at each call. The top of a group is arithmetic over the prefix; the row at a height is a binary search over
 * the groups, then arithmetic inside one.
 */
export function groupedLayout(prefix: () => readonly number[], groupHeight: number, rowHeight: number): RowLayout {
  const groupTop = (pre: readonly number[], g: number): number => g * groupHeight + (pre[g]! - g) * rowHeight
  return {
    total() { const pre = prefix(), n = pre.length - 1; return n * groupHeight + (pre[n]! - n) * rowHeight },
    top(i) {
      const pre = prefix(), at = locate(pre, i), base = groupTop(pre, at.group)
      return at.item < 0 ? base : base + groupHeight + at.item * rowHeight
    },
    at(px, count) {
      const pre = prefix(), n = pre.length - 1
      if (n <= 0 || count <= 0) return 0
      let lo = 0, hi = n - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1
        if (groupTop(pre, mid) <= px) lo = mid
        else hi = mid - 1
      }
      const inside = px - groupTop(pre, lo) - groupHeight
      const items = pre[lo + 1]! - pre[lo]! - 1
      const row = inside < 0 || items <= 0 ? pre[lo]! : pre[lo]! + 1 + Math.min(items - 1, Math.floor(inside / rowHeight))
      return Math.min(count - 1, Math.max(0, row))
    },
  }
}

/** The rows to have in the DOM for a layout: the ones the viewport covers, plus the overscan on each side. */
export function windowIn(layout: RowLayout, scrollTop: number, viewport: number, count: number, overscan: number): Span {
  if (count <= 0 || viewport <= 0) return { start: 0, end: 0 }
  const top = Math.min(Math.max(0, layout.total(count) - viewport), Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0))
  const first = layout.at(top, count), last = layout.at(top + viewport, count)
  return { start: Math.max(0, first - overscan), end: Math.min(count, last + 1 + overscan) }
}

/** How many rows the viewport shows now (a row cut at each edge included). */
export function shownRows(layout: RowLayout, scrollTop: number, viewport: number, count: number): number {
  if (count <= 0 || viewport <= 0) return 0
  return layout.at(scrollTop + viewport, count) - layout.at(scrollTop, count) + 1
}

// ── The adapter ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What an adopting pad implements over its lifecycle API (R1: the browser's `resourceCounts`/`reservedList`/
 * `restoreReserved`/`emptyReserved`, the computer's `resources`/`sessions {reserved}`/`restore`/`empty`, the daemon's
 * `proc-resources`/`proc-reserved`/`proc-restore`/`proc-empty`). The list itself (active and closed) the pad pushes into the
 * mold from its own events; the mold asks only these, on the person's gestures.
 */
export interface ResourceAdapter {
  /** The lifecycle in numbers (and the space used, when known). */
  counts(): Promise<PadCounts>
  /** The reserve: what agents deleted, newest first. */
  reserved(): Promise<ResourceRecord[]>
  /** One reserved record back (closed again, its agent sees it): false when it was not there. */
  restore(id: string): Promise<boolean>
  /** "Esvaziar agora": the reserve (all, or the ids given) goes for good; how many went. */
  emptyReserved(ids?: readonly string[]): Promise<number>
  /** "Liberar": these closed records of `owner` go to the reserve; how many went. */
  release(owner: string, ids: readonly string[]): Promise<number>
}
