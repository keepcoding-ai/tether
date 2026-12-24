// The Workbench's pure rules: the state the pane keeps (view, desk, filter, sort), the filter, the board's columns, the list's order,
// the counts and the small texts (relative time, the owner's state). No DOM and no I/O, so the unit test reads them as they are.
import { paneStateOf, type PaneStateView } from '../../../app/shared/pane-state.ts'
import { splitDone } from '../../done-rules.ts'
import { effortDoneAt, isStatus, STATUSES, statusOrder, type Status, type Summary } from '../rules.ts'

/** The desk selector's value for the efforts that have no desk. '' means every desk. */
export const NO_DESK = '-'

export type ViewKey = 'kanban' | 'list' | 'mural' | 'panel'
export const VIEWS: readonly ViewKey[] = ['kanban', 'list', 'mural', 'panel']

/** The bar's filter: the owner's id, one status, the labels (an effort with ANY of them passes), and the person's open decisions. */
export interface Filter {
  owner: string
  status: Status | ''
  labels: string[]
  decisions: boolean
}
export const emptyFilter = (): Filter => ({ owner: '', status: '', labels: [], decisions: false })

export type SortKey = 'title' | 'owner' | 'status' | 'decision' | 'labels' | 'desk' | 'updated'
export const SORT_KEYS: readonly SortKey[] = ['title', 'owner', 'status', 'decision', 'labels', 'desk', 'updated']
export interface Sort { key: SortKey; dir: 'asc' | 'desc' }

/** What the pane keeps per window (in the pane's params). */
export interface WbState {
  view: ViewKey
  desk: string
  filter: Filter
  sort: Sort
  /** "Ver todos" is open: the done efforts past the latest five are listed. */
  allDone: boolean
  /** The state tab the narrowest tier's Kanban shows (absent: the first column with someone). */
  tab?: Status
}
export const defaultState = (): WbState => ({ view: 'kanban', desk: '', filter: emptyFilter(), sort: { key: 'updated', dir: 'desc' }, allDone: false })

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** The state from saved params: anything unknown or malformed falls back to the default, field by field. */
export function readState(params: unknown): WbState {
  const base = defaultState()
  const p = (params && typeof params === 'object' ? (params as Record<string, unknown>).wb : undefined) as Record<string, unknown> | undefined
  if (!p || typeof p !== 'object') return base
  const f = (p.filter && typeof p.filter === 'object' ? p.filter : {}) as Record<string, unknown>
  const s = (p.sort && typeof p.sort === 'object' ? p.sort : {}) as Record<string, unknown>
  return {
    view: VIEWS.includes(p.view as ViewKey) ? (p.view as ViewKey) : base.view,
    desk: str(p.desk),
    filter: {
      owner: str(f.owner),
      status: isStatus(f.status) ? f.status : '',
      labels: Array.isArray(f.labels) ? f.labels.filter((x): x is string => typeof x === 'string').slice(0, 64) : [],
      decisions: f.decisions === true,
    },
    sort: { key: SORT_KEYS.includes(s.key as SortKey) ? (s.key as SortKey) : base.sort.key, dir: s.dir === 'asc' ? 'asc' : 'desc' },
    allDone: p.allDone === true,
    ...(isStatus(p.tab) ? { tab: p.tab } : {}),
  }
}
/** The params that keep the state (merged by the pane over its other params). */
export const stateParams = (s: WbState): Record<string, unknown> => ({ wb: { view: s.view, desk: s.desk, filter: s.filter, sort: s.sort, allDone: s.allDone, ...(s.tab ? { tab: s.tab } : {}) } })

// ---- the filter --------------------------------------------------------------------------------

export const inDesk = (e: Pick<Summary, 'desk'>, desk: string): boolean => desk === '' || (desk === NO_DESK ? !e.desk : e.desk === desk)

/** Whether an effort passes the bar (the desk apart: it is the base the counts are made on). */
export function passes(e: Summary, f: Filter): boolean {
  if (f.owner !== '' && e.owner !== f.owner) return false
  if (f.status !== '' && e.status !== f.status) return false
  if (f.labels.length > 0 && !e.labels.some(l => f.labels.includes(l))) return false
  if (f.decisions && e.openDecisions === 0) return false
  return true
}
/** The bar's own controls are on (owner, status, labels): what "Limpar" is for besides the decisions pill. */
export const barOn = (f: Filter): boolean => f.owner !== '' || f.status !== '' || f.labels.length > 0
export const anyFilter = (f: Filter): boolean => barOn(f) || f.decisions

/** A label of the bar by click: plain click adds or removes it, keeping the others. */
export function toggleLabel(labels: readonly string[], id: string): string[] {
  return labels.includes(id) ? labels.filter(l => l !== id) : [...labels, id]
}
/** Alt+click or the middle button: only this label; on the one that is alone, back to every label. */
export const soloLabel = (labels: readonly string[], id: string): string[] => (labels.length === 1 && labels[0] === id ? [] : [id])

/** The efforts of the chosen desk and those among them that pass the bar. */
export function visible(all: readonly Summary[], s: Pick<WbState, 'desk' | 'filter'>): { base: Summary[]; shown: Summary[] } {
  const base = all.filter(e => inDesk(e, s.desk))
  return { base, shown: base.filter(e => passes(e, s.filter)) }
}

/** Efforts with an open decision (the pill), among those of the chosen desk. */
export const decisionCount = (all: readonly Summary[], desk: string): number => all.filter(e => inDesk(e, desk) && e.openDecisions > 0).length

export interface DeskChoice { id: string; name: string; count: number }
/** The desk selector's counts: every desk, those of the efforts too (a gone desk keeps its id as its name), and "no desk". */
export function deskChoices(all: readonly Summary[], known: readonly { id: string; name: string }[]): { total: number; none: number; desks: DeskChoice[] } {
  const count = new Map<string, number>()
  let none = 0
  for (const e of all) { if (e.desk) count.set(e.desk, (count.get(e.desk) ?? 0) + 1); else none++ }
  const desks: DeskChoice[] = known.map(d => ({ id: d.id, name: d.name, count: count.get(d.id) ?? 0 }))
  for (const [id, n] of count) if (!known.some(d => d.id === id)) desks.push({ id, name: id, count: n })
  return { total: all.length, none, desks }
}

/** The owners the bar offers: those that own an effort and the live agents (a live agent's tab name wins), by name. */
export function ownerOptions(all: readonly Summary[], live: readonly { id: string; name: string }[], nameOf?: (id: string) => string): { id: string; name: string }[] {
  const out = new Map<string, string>()
  for (const e of all) if (e.owner !== '') out.set(e.owner, e.ownerName || nameOf?.(e.owner) || e.owner)
  for (const a of live) out.set(a.id, a.name)
  return [...out].map(([id, name]) => ({ id, name })).sort((a, b) => collator.compare(a.name, b.name))
}

// ---- the board ---------------------------------------------------------------------------------

/** The same day, in the clock's own zone. */
export function isToday(iso: string, now: Date): boolean {
  const t = new Date(iso)
  return !Number.isNaN(t.getTime()) && t.getFullYear() === now.getFullYear() && t.getMonth() === now.getMonth() && t.getDate() === now.getDate()
}

const byRecent = (a: Summary, b: Summary): number => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export interface Column {
  status: Status
  /** In the chosen desk. */
  total: number
  /** That also pass the bar. */
  filtered: number
  /** What the column draws as cards, newest first. */
  cards: Summary[]
  /** The Done column only: what is past the cards. */
  done?: DoneView
  /** The column has nobody in the chosen desk: it is drawn narrow. */
  empty: boolean
}

/** The five columns in the order of STATUSES. Done draws its latest five as cards; open, its rows take their place. */
export function boardColumns(all: readonly Summary[], s: Pick<WbState, 'desk' | 'filter' | 'allDone'>, now: Date, archiveLimit = ARCHIVE_BLOCK): Column[] {
  const { base, shown } = visible(all, s)
  return STATUSES.map(status => {
    const total = base.filter(e => e.status === status).length
    const mine = shown.filter(e => e.status === status).sort(byRecent)
    const column = { status, total, filtered: mine.length, empty: total === 0 }
    if (status !== 'done') return { ...column, cards: mine }
    const done = doneView(mine, now, s.allDone, archiveLimit)
    return { ...column, cards: done.open ? [] : done.shown, done }
  })
}

// ---- the done ones -----------------------------------------------------------------------------

/** How many archived efforts "Ver mais antigos" brings at a time. */
export const ARCHIVE_BLOCK = 20

export interface DoneView {
  /** "Ver todos" is open (only where there is something past the latest five). */
  open: boolean
  /** Every done one, recent and archived. */
  total: number
  /** The latest five of the last seven days: what is shown collapsed. */
  shown: Summary[]
  /** Every one of the last seven days: the open view's first section. */
  recent: Summary[]
  /** The archive loaded so far, and how many it holds. */
  older: Summary[]
  archivedTotal: number
  /** There is more than what the collapsed screen shows. */
  link: boolean
  /** Nothing in the last seven days, but there is an archive. */
  noneRecent: boolean
}

export function doneView(done: readonly Summary[], now: Date, open: boolean, archiveLimit = ARCHIVE_BLOCK): DoneView {
  const { shown, more, archived } = splitDone(done, now.getTime(), effortDoneAt)
  const link = done.length > shown.length
  return {
    open: open && link, total: done.length, shown, recent: [...shown, ...more], older: archived.slice(0, archiveLimit),
    archivedTotal: archived.length, link, noneRecent: shown.length === 0 && archived.length > 0,
  }
}

/** For a list that mixes the statuses: the efforts it draws itself (collapsed, the latest done among them) and the done view. */
export function foldDone(list: readonly Summary[], now: Date, open: boolean, archiveLimit = ARCHIVE_BLOCK): { rest: Summary[]; done: DoneView } {
  const done = doneView(list.filter(e => e.status === 'done'), now, open, archiveLimit)
  const drawn = new Set(done.open ? [] : done.shown.map(e => e.id))
  return { rest: list.filter(e => e.status !== 'done' || drawn.has(e.id)), done }
}

/** The column's number: "filtered/total" while a filter narrows it, else the total. */
export const columnCount = (c: Pick<Column, 'total' | 'filtered'>, narrowed: boolean): string => (narrowed && c.total > 0 ? `${c.filtered}/${c.total}` : String(c.total))

// ---- the list ----------------------------------------------------------------------------------

export interface SortNames {
  /** The desk's name ('' for none). */
  desk(id: string | undefined): string
  /** The text of a label ('' when the catalog lacks it). */
  label(id: string): string
}
const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true })

/** A column header's click: the same key flips the direction; a new key starts ascending (the time, newest first). */
export function nextSort(cur: Sort, key: SortKey): Sort {
  if (cur.key === key) return { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' }
  return { key, dir: key === 'updated' || key === 'decision' ? 'desc' : 'asc' }
}

export function sortList(list: readonly Summary[], sort: Sort, names: SortNames): Summary[] {
  const sign = sort.dir === 'asc' ? 1 : -1
  const firstLabel = (e: Summary): string => (e.labels[0] ? names.label(e.labels[0]) : '')
  const cmp = (a: Summary, b: Summary): number => {
    switch (sort.key) {
      case 'title': return collator.compare(a.title, b.title)
      case 'owner': return collator.compare(a.ownerName, b.ownerName)
      case 'status': return statusOrder(a.status) - statusOrder(b.status)
      case 'decision': return a.openDecisions - b.openDecisions
      case 'labels': return a.labels.length === 0 || b.labels.length === 0 ? (a.labels.length === 0 ? 1 : 0) - (b.labels.length === 0 ? 1 : 0) || 0 : collator.compare(firstLabel(a), firstLabel(b))
      case 'desk': return a.desk === undefined || b.desk === undefined ? (a.desk === undefined ? 1 : 0) - (b.desk === undefined ? 1 : 0) : collator.compare(names.desk(a.desk), names.desk(b.desk))
      case 'updated': return a.updated < b.updated ? -1 : a.updated > b.updated ? 1 : 0
    }
  }
  // Desk and labels sort the empty ones last whatever the direction.
  const emptyLast = sort.key === 'desk' || sort.key === 'labels'
  const emptyOf = (e: Summary): boolean => (sort.key === 'desk' ? e.desk === undefined : e.labels.length === 0)
  return [...list].sort((a, b) => {
    if (emptyLast && emptyOf(a) !== emptyOf(b)) return emptyOf(a) ? 1 : -1
    return sign * cmp(a, b) || byRecent(a, b)
  })
}

// ---- small texts -------------------------------------------------------------------------------

/** The time since `iso`, short and in Portuguese: "agora", "há 5 min", "há 3 h", "ontem", "há 4 d", then the date. */
export function relativeTime(iso: string, now: Date): string {
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return ''
  const sec = Math.max(0, Math.round((now.getTime() - t) / 1000))
  if (sec < 45) return 'agora'
  const min = Math.round(sec / 60)
  if (min < 60) return `há ${min} min`
  const hours = Math.round(min / 60)
  if (hours < 24 && isToday(iso, now)) return `há ${hours} h`
  const days = Math.floor((startOfDay(now) - startOfDay(new Date(t))) / 86_400_000)
  if (days <= 1) return 'ontem'
  if (days < 30) return `há ${days} d`
  const d = new Date(t)
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
}
const startOfDay = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

/** The facts of an agent's tab the Frentes read (the host's `agentState`). */
export interface AgentFacts { alive: boolean; busy: boolean; attention?: 'done' | 'waiting' | undefined; asleep?: boolean | undefined; suspended?: boolean | undefined }

/** The owner's state in the app's own words (pane-state.ts); an agent with no live tab is ended ("encerrado"). */
export function ownerState(agent: AgentFacts | undefined): PaneStateView {
  return paneStateOf({ attention: agent?.attention, busy: agent?.busy, asleep: agent?.asleep, suspended: agent?.suspended, exited: !agent || !agent.alive })
}

/** "1 decisão sua" / "N decisões suas". */
export const decisionsLabel = (n: number): string => (n === 1 ? 'decisão sua' : 'decisões suas')
export const effortsLabel = (n: number): string => `${n} ${n === 1 ? 'frente' : 'frentes'}`

/** What a card says about the checklist: "3 de 7" for the milestones (agent list) and "2 para você" for what the person still owes. */
export function checklistSigns(s: Pick<Summary, 'checklist'>): { marks?: string; user?: string } {
  const c = s.checklist
  if (!c) return {}
  const out: { marks?: string; user?: string } = {}
  if (c.agent.total > 0) out.marks = `${c.agent.done} de ${c.agent.total}`
  const left = c.user.total - c.user.done
  if (left > 0) out.user = `${left} para você`
  return out
}
