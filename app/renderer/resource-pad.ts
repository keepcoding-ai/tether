// The mold of the agent-resources pads (Browser, Computador, Processos adopt it). What every one of them shares:
//   - the list shows only what is open, grouped: "Suas" (the person's own, when the pad has them) first, then one group per
//     agent with its number and a one-line summary; a row is the name above, the dim detail below, the state or a badge on the
//     right, and the actions on hover in the same row;
//   - inner views take the whole pad: a record's detail (the adopting pad draws it), the closed ones and the requests; the
//     pad bar's name becomes a trail ("‹ Computador / stacking-input", PadHost.setCrumb) and ‹, the name or Esc go back to
//     the list where it was;
//   - the footer's one line "▸ Fechados N · somem em N dias [Limpar]", hidden at zero: it opens the closed view (who closed
//     each and why, the pad's own actions and ✕ per row); ✕ and Limpar are the adapter's release (to the reserve);
//   - the requests strip at the top, "⚠ N pedidos · 5 logins · 2 confirmações ›", hidden at zero: it opens the queue, one
//     group per kind with its batch action, identical asks of several agents merged into one row (setRequests);
//   - "Buscar e filtrar…" (sort and words) lives in the pad's "⋯" (menuEntries), the open count in the bar's context.
// Rules and texts in resource-pad-rules.ts; the pad's own API behind a ResourceAdapter.
//
// Management (the one close/clean of every pad; study "pranchetas de gestão"). A pad turns it on with `manage` and an adapter
// that has `close` (and `reopen`, for Desfazer and the Fechados' ↺):
//   - the abandoned predicate: `manage.abandoned(record)` is true when it ended, crashed or its lease ran out; `manage.inUse`
//     when an agent uses it now. In use wins: nothing in use or free is ever cleaned, in any scope (rules: useOf, plan*);
//   - the actions per state: `manage.actions(record)` returns the record's RowActions for the state it is in, each with its
//     slot (red, state, own); the mold orders them, keeps at most three icons and puts the rest in the ⋯ (rules: rowBar).
//     `manage.pinned()` hands the person's pins (the existing quick-actions setting): the red one always shows, the others
//     only if pinned. CLOSE_ACTION is the mold's own red "Fechar" (confirm when in use, Desfazer); any other id goes to
//     `manage.onAction`, the ⋯ to `manage.onMore` with what did not fit;
//   - scopes: Fechar on a row; "Limpar N" on an agent's header (its abandoned, no question) and `groupMenuEntries(owner)`
//     ("Fechar tudo") for the pad's group ⋯; "Limpar N" in `menuEntries()` (pinned in the pad bar; `onMenuChange` tells the
//     pad to call host.menuChanged), over the filter, asking past 20 records or 3 agents;
//   - one confirm (resource-pad-confirm.ts, `confirm()` for the pad's other questions) and one undo line in the footer;
//   - the layout: `manage.layout` 'standard' (16 px mark, 40 px) or 'thumb' (48×32, 48 px, `manage.mark` draws the picture).
//
// What it costs (mind: a tela leve do tether):
//   - the DOM holds the rows in view plus a small overscan, never the list: rows have fixed heights (a record's row, a group's
//     header), so the window is arithmetic over the groups' sizes (resource-pad-rules.ts groupedLayout, windowIn, prefixOf,
//     locate), with no row measured; the closed view is a second virtual list of the same kind;
//   - a change redraws its own row, found by key: a record that keeps its place only marks its row dirty; one that moves
//     changes the sorted arrays by binary search (no scan of the list, no serialization of it), and the rows in view slide by
//     a transform;
//   - changes in a burst land in one frame (one requestAnimationFrame, only while something is pending); while the pad is
//     hidden or another view covers the list, changes only update the model, and the view pays once when it shows again; the
//     queue (a handful of rows after merging) is drawn whole, and only while it shows;
//   - the only layout reads are the scrollers' scrollTop inside their own scroll events; the viewports' heights come from the
//     ResizeObserver's entries. Clicks are delegated (one listener per list, none per row).
import type { ContextMenuEntry, PadCrumb } from './ext-api.ts'
import { icon } from './icons.ts'
import { hostPopup, type HostedPopup } from './phone-popup.ts'
import {
  CLEAR, CLEAR_TITLE, CLOSED_NONE, CLOSED_TITLE, closedDetail, closedLead, compareClosed, compareGroups, compareRecords, contextText, requestOwners, rowLetter,
  crumbItem, DEFAULT_SORTS, DEFAULT_WORDS, fadeText, FILTER_LABEL, findSorted, groupRequests, idsByOwner, insertSorted, isFiltering, LIST_EMPTY, LIST_NONE_OPEN,
  LIST_NO_MATCH, locate, matchesView, type PadCounts, type PadMode, type PadRequest, PERSON_GROUP, prefixOf, REMOVE_ONE, removeSorted,
  requestAct, requestDetail, requestGroupTitle, type RequestGroup, type RequestKind, requestStripText, REQUESTS_TITLE, type ResourceAdapter,
  type ResourceRecord, type ResourceSort, type ResourceView, type ResourceWords, groupedLayout, type RowLayout, sameRecord, shortTime, shownRows,
  uniformLayout, viewIsDefault, windowIn,
} from './resource-pad-rules.ts'
import { RETENTION_DEFAULT_DAYS } from '../shared/resource-life.ts'
import {
  CLEAR_CLOSED, CLOSE_ACTION, CLOSE_ALL, cleanLabel, confirmClearClosed, confirmFor, createUndoSlot, isAbandoned, isNarrow, planGeneralClean, planItem,
  planOwnerClean, planOwnerClose, REOPEN_ONE, rowBar, rowPitch, UNDO, undoText, useOf, type ConfirmSpec, type RowAction, type RowLayoutKind,
  type ScopePlan, type UseRules,
} from './resource-pad-rules.ts'
import { createPadConfirm } from './resource-pad-confirm.ts'
import { bindRowBar, createRowBar, MORE_ACT } from './resource-pad-bar.ts'

/** A row: 36 px of two lines plus 8 px between rows (a transparent border of 4 px above and below). */
export const ROW_HEIGHT = 44
/** A group's header: 12 px above it (with the last row's 4 px and its own 4 px, 20 px between sections) and a 32 px line. */
export const GROUP_HEIGHT = 44
export const OVERSCAN = 6
export const BACK = '← voltar'
/** Detached rows kept for reuse, per kind. */
const POOL_MAX = 48
/** How long a revealed row stays lit. */
const FLASH_MS = 1200

export { CLOSE_ACTION }

/** What a pad declares to use the management (see the header). */
export interface ResourceManage extends UseRules {
  /** The row's layout (default 'standard'); the row height follows it unless `rowHeight` is given. */
  layout?: RowLayoutKind
  /** The record's actions in its state, each with its slot. */
  actions?(record: ResourceRecord): readonly RowAction[]
  /** The ids the person pinned out of the ⋯ (the quick-actions setting); undefined: every declared action may show. */
  pinned?(): readonly string[] | undefined
  /** A bar icon other than CLOSE_ACTION was clicked. */
  onAction?(record: ResourceRecord, id: string, el: HTMLElement): void
  /** The ⋯ was clicked: `more` is what did not fit in the bar (the pad adds the rest of its menu). */
  onMore?(record: ResourceRecord, el: HTMLElement, more: readonly RowAction[]): void
  /** The mark (a 'thumb' row's picture, a pad's own icon); default: the favicon with `icons`, else the state's dot. */
  mark?: { create(): HTMLElement; bind(el: HTMLElement, record: ResourceRecord): void }
  /** The value at the row's end (memory, duration, a badge); default: the badge, else the time. */
  value?(record: ResourceRecord): string
}

/** A closed row's own action (the Browser's "Reabrir", the Computador's "Ver", the Processos' "Saída"). */
export interface ClosedAction { id: string; label: string }

export interface ResourcePadOptions {
  adapter: ResourceAdapter
  /** The agent's name for a group's header. */
  ownerLabel(owner: string): string
  /**
   * The agent's identity for a group's header, drawn before its name (agent-identity.ts `identityMark`): `key` says when it must be
   * drawn again (engine, emblem or letter, hue), `build` draws it; undefined: no mark (the person's own group). Cheap: it runs once
   * per header drawn, and `build` only when the key changed.
   */
  ownerMark?: { key(owner: string): string; build(owner: string): HTMLElement | undefined }
  /** The adopting pad's detail of a record, drawn into `host` (emptied before each open); the result is disposed on back. */
  renderDetail(record: ResourceRecord, host: HTMLElement): { dispose(): void } | void
  /**
   * The pad's own gesture on a row (a click, Enter; `target` is what was clicked, a button of the pad's row content included,
   * null for Enter): true when the pad handled it (the Browser goes to an open tab, closes one); otherwise the mold opens the
   * record's detail.
   */
  onActivate?(record: ResourceRecord, target: EventTarget | null): boolean
  /**
   * The pad's own actions after a default record row (the Browser's "✕", "⋯"): shown on hover or focus, in the row. Their
   * clicks reach onActivate with the button as `target` (one listener per list). `bind` runs only for new or changed rows.
   */
  itemExtra?: { create(): HTMLElement; bind(content: HTMLElement, record: ResourceRecord): void }
  /** The pad's own content in a group's header, after the summary (the Browser's "⋯"). Called only for new or changed headers. */
  groupExtra?: { create(): HTMLElement; bind(content: HTMLElement, group: { owner: string; active: number }): void }
  /** The pad's own gesture on a group's header (`target`: what was clicked): true when handled; otherwise the group folds. */
  onGroupActivate?(owner: string, target: EventTarget | null): boolean
  /** A group's one-line summary after its number ('lendo electronjs.org'); default none. Called only for new or changed headers. */
  groupSummary?(owner: string, items: readonly ResourceRecord[]): string
  /**
   * Whether a record is in the list (default: open ones); the others are in the closed view. A function of the record's own
   * fields: the Processos keep a stopped process that asks for attention in its group until someone looks at it.
   */
  listed?(record: ResourceRecord): boolean
  /** The owner of the person's own resources: its group is named "Suas", comes first and is open unless she folds it. */
  personOwner?: string
  /** Rows lead with the record's picture (`icon`) or its letter (the Browser's favicons). */
  icons?: boolean
  /** An owner whose group comes first after the person's (the Processos' "Pedem atenção"). */
  firstOwner?: string
  /**
   * An owner whose group comes last and holds no resources (the Processos' "Receitas"): it never makes the list non-empty
   * (the empty line shows above it), never counts in the bar's context and has no group action.
   */
  lastOwner?: string
  /** A closed row's own actions, before its ✕; their clicks call onClosedAction. */
  closedActions?(record: ResourceRecord): readonly ClosedAction[]
  /** What the pad says a closed row was, in place of the record's `sub` (the Computador adds the duration); undefined: `sub`. */
  closedDetail?(record: ResourceRecord): string | undefined
  onClosedAction?(record: ResourceRecord, action: string): void
  /** How many days a closed record stays (the footer's "somem em N dias"; default the lifecycle's retention). */
  retentionDays?(): number
  /** The kinds of request the pad feeds (setRequests), in the queue's order. */
  requestKinds?: readonly RequestKind[]
  /** The person answered requests: a row's button (the ids it merged) or a group's batch (`batch`: every id of the kind). */
  onRequest?(ids: readonly string[], kind: string, batch: boolean): void
  /** The pad bar's trail while an inner view shows (PadHost.setCrumb): without it, each inner view draws its own "← voltar". */
  setCrumb?(crumb: PadCrumb | undefined): void
  /** The trail's item for a record's detail (default: its title): the Computador's "knot-m7 · 16:40". */
  crumbTitle?(record: ResourceRecord): string
  /** The pad bar's context ('3 abertas', PadHost.setContext), for a pad that has no state line of its own. */
  setContext?(text: string | undefined): void
  /** The view in front changed: an inner view takes the whole pad, so the pad hides what it shows around the mold. */
  onMode?(mode: PadMode): void
  /** The id of "Buscar e filtrar…" in the pad's menu (default 'resource-pad.filter'). */
  filterId?: string
  /** The sorts the filter offers, the first one the default (default: most recent, name). */
  sorts?: readonly { id: ResourceSort; label: string }[]
  /** What the list says when there is nothing open (default: LIST_EMPTY). */
  emptyText?: string
  /** What it says when nothing is open but closed ones wait in the footer (default: LIST_NONE_OPEN). */
  emptyOpenText?: string
  /** The pad's words for each state ('aberta/abertas'...). */
  words?: Partial<ResourceWords>
  /** The pad's own row content (default: the name above the detail, the badge or the time, the actions). Called only for new or changed rows. */
  row?: { create(): HTMLElement; bind(content: HTMLElement, record: ResourceRecord): void; dispose?(content: HTMLElement): void }
  /** What serialize() returned last time. */
  initial?: unknown
  /** The state serialize() gives changed (a group opened, the sort): the adopting pad persists. */
  onStateChange?(): void
  /** Extra class on the root (the pad's own styles). */
  className?: string
  rowHeight?: number
  /** A group's header, when it is not GROUP_HEIGHT (Processos: rows of five lines). */
  groupHeight?: number
  overscan?: number
  /** The close/clean management (see the header). */
  manage?: ResourceManage
  /** What `menuEntries()` gives changed (the "Limpar N" count): the pad calls its host's menuChanged. */
  onMenuChange?(): void
}

export interface ResourcePadStats { renders: number; created: number; bound: number; moved: number; released: number }

export interface ResourcePadTestView {
  mode: PadMode
  /** Rows in the list's DOM / rows the viewport can show. */
  rows: number
  visible: number
  viewport: number
  scrollTop: number
  keys: string[]
  expanded: string[]
  /** The bar's context the mold gives ('3 abertas'). */
  header: string
  /** The footer's line ('' while hidden), the closed records, the closed rows in the DOM. */
  footer: string
  closed: number
  closedRows: number
  /** The closed view's rows its viewport can show, and its scroll (the closed list is virtual too). */
  closedVisible: number
  closedScrollTop: number
  /** The strip's line ('' while hidden) and the queue as drawn: per kind, its rows' titles and buttons. */
  strip: string
  requests: { kind: string; title: string; count: number; batch: string; rows: { title: string; sub: string; act: string; ids: string[] }[] }[]
  /** The trail the mold gave the bar (undefined in the list). */
  crumb: string | undefined
  counts: PadCounts
  stats: ResourcePadStats
}

export interface ResourcePad {
  readonly element: HTMLElement
  /** The whole list again (the first load, a reconnection). Reserved records are left out. */
  setRecords(list: readonly ResourceRecord[]): void
  /** One record new or changed (a record that became `deleted` leaves). Nothing happens when it shows the same. */
  upsert(record: ResourceRecord): void
  remove(id: string): void
  /** The lifecycle's numbers from the pad's own `resources` event (kept for the pad's tests; the mold shows its own model). */
  setCounts(counts: PadCounts): void
  /** Asks the adapter for the numbers. */
  refreshCounts(): Promise<void>
  /** What agents ask of the person now (the whole list each time): the strip and the queue follow. */
  setRequests(list: readonly PadRequest[]): void
  /** The person's pins changed (`manage.pinned`): the rows in view take the new bar at the next frame. */
  restyleRows(): void
  /** The agent's name changed. */
  relabel(owner: string): void
  /** What a group's header says changed (its summary, the pad's own extra): the header is redrawn at the next frame. */
  refreshGroup(owner: string): void
  /** Opens an agent's group (the Browser's "Ver guias do ‹agente›"); nothing when it is open already. */
  expand(owner: string): void
  /** Brings an open record's row into view (its group opened, the list back from an inner view), focused and lit a moment. */
  reveal(id: string): void
  openDetail(id: string): void
  /** The record the detail shows, if open. */
  detailId(): string | undefined
  openClosed(): void
  openRequests(): void
  /** From an inner view back to the list, where it was. */
  back(): void
  /** "Buscar e filtrar…" for the pad's menu, and "Limpar N" (the general clean) when the management is on and there is any. */
  menuEntries(): ContextMenuEntry[]
  /** An agent's group ⋯ rows the mold owns: "Fechar tudo". */
  groupMenuEntries(owner: string): ContextMenuEntry[]
  /** Fechar one record (asks when in use). */
  closeItem(id: string): Promise<void>
  /** "Limpar N" of one agent: its abandoned, no question. */
  cleanOwner(owner: string): Promise<void>
  /** "Fechar tudo" of one agent (asks when something is in use). */
  closeAll(owner: string): Promise<void>
  /** "Limpar N" of all: the abandoned that pass the filter (asks past 20 records or 3 agents). */
  cleanAll(): Promise<void>
  /** The one confirm, for the pad's other questions; true when the person chose the act. */
  confirm(spec: ConfirmSpec): Promise<boolean>
  /** Runs the undo line's undo, if one shows. */
  undo(): Promise<void>
  /** The undo line's text, if one shows. */
  undoText(): string | undefined
  focus(): void
  setVisible(visible: boolean): void
  serialize(): { expanded: string[]; folded: string[]; sort: ResourceSort }
  testView(resetStats?: boolean): ResourcePadTestView
  dispose(): void
}

/** The kinds of row a virtual list holds (a pad that has its own kinds, like Issues, names them as it likes: the list only pools by kind). */
export type RowKind = string
export type RowEl = HTMLElement & { _i?: number; _top?: number; _kind?: RowKind; _key?: string; _acts?: string; _icon?: string }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}
const btn = (className: string, text: string): HTMLButtonElement => {
  const b = el('button', className, text)
  b.type = 'button'
  return b
}

export interface VirtualSource {
  count(): number
  keyAt(i: number): string
  kindAt(i: number): RowKind
  create(kind: RowKind): RowEl
  bind(row: RowEl, i: number): void
  /** A row the list lets go of for good (past the pool, or the list disposed): what its content holds is released. */
  drop?(row: RowEl): void
}

/** A virtual list of fixed-height rows inside `scroller`, keyed: a row is created or bound only when it enters or changes. */
export class VirtualRows {
  readonly spacer: HTMLDivElement
  scrollTop = 0
  viewport = 0
  private readonly mounted = new Map<string, RowEl>()
  private readonly pool = new Map<RowKind, RowEl[]>()
  private readonly dirty = new Set<string>()
  private allDirty = false
  private height = -1
  readonly scroller: HTMLElement
  private readonly src: VirtualSource
  readonly layout: RowLayout
  readonly overscan: number
  readonly stats: ResourcePadStats

  constructor(scroller: HTMLElement, src: VirtualSource, layout: RowLayout, overscan: number, stats: ResourcePadStats) {
    this.scroller = scroller
    this.src = src
    this.layout = layout
    this.overscan = overscan
    this.stats = stats
    this.spacer = el('div', 'rpad-spacer')
    scroller.append(this.spacer)
  }

  markDirty(key: string): void { if (this.mounted.has(key)) this.dirty.add(key) }
  /** The rows the viewport shows now. */
  shown(): number { return shownRows(this.layout, this.scrollTop, this.viewport, this.src.count()) }
  markAllDirty(): void { this.allDirty = true }
  /** Every row it holds, in view and pooled, let go of (the pad is disposed). */
  dispose(): void {
    for (const row of this.mounted.values()) this.src.drop?.(row)
    for (const rows of this.pool.values()) for (const row of rows) this.src.drop?.(row)
    this.mounted.clear()
    this.pool.clear()
  }
  get size(): number { return this.mounted.size }
  keys(): string[] { return [...this.mounted.values()].sort((a, b) => (a._i ?? 0) - (b._i ?? 0)).map(r => r._key!) }
  rowOf(key: string): RowEl | undefined { return this.mounted.get(key) }

  /** Moves the scroll (a write); the window follows from the value given, nothing is read back. */
  setScrollTop(top: number): void {
    const count = this.src.count()
    const max = Math.max(0, this.layout.total(count) - this.viewport)
    this.scrollTop = Math.min(max, Math.max(0, top))
    this.scroller.scrollTop = this.scrollTop
  }

  render(): void {
    this.stats.renders++
    const count = this.src.count()
    const h = this.layout.total(count)
    if (h !== this.height) { this.height = h; this.spacer.style.height = `${h}px` }
    const span = windowIn(this.layout, this.scrollTop, this.viewport, count, this.overscan)
    const want = new Map<string, number>()
    for (let i = span.start; i < span.end; i++) want.set(this.src.keyAt(i), i)
    for (const [key, row] of this.mounted) {
      if (want.has(key)) continue
      this.mounted.delete(key)
      row.remove()
      row.classList.remove('is-flash')
      this.stats.released++
      const kind = row._kind!
      let p = this.pool.get(kind)
      if (!p) this.pool.set(kind, p = [])
      if (p.length < POOL_MAX) p.push(row)
      else this.src.drop?.(row)
    }
    for (const [key, i] of want) {
      let row = this.mounted.get(key)
      if (!row) {
        const kind = this.src.kindAt(i)
        row = this.pool.get(kind)?.pop()
        if (!row) { row = this.src.create(kind); row._kind = kind; this.stats.created++ }
        row._key = key
        row.dataset.key = key
        row._i = undefined
        this.src.bind(row, i)
        this.stats.bound++
        this.spacer.append(row)
        this.mounted.set(key, row)
      } else if (this.allDirty || this.dirty.has(key)) {
        this.src.bind(row, i)
        this.stats.bound++
      }
      const top = this.layout.top(i)
      if (row._i !== i || row._top !== top) {
        row._i = i
        row._top = top
        row.style.transform = `translateY(${top}px)`
        this.stats.moved++
      }
    }
    this.dirty.clear()
    this.allDirty = false
  }
}

/** One owner's open records. */
interface Group { owner: string; name: string; items: ResourceRecord[]; shown: ResourceRecord[]; /** Abandoned among items (management). */ ab: number }

export function createResourcePad(opts: ResourcePadOptions): ResourcePad {
  const words: ResourceWords = { ...DEFAULT_WORDS, ...opts.words }
  const manage = opts.manage
  const rowHeight = opts.rowHeight ?? (manage ? rowPitch(manage.layout ?? 'standard') : ROW_HEIGHT)
  const groupHeight = opts.groupHeight ?? GROUP_HEIGHT
  const overscan = opts.overscan ?? OVERSCAN
  const initial = (opts.initial && typeof opts.initial === 'object' ? opts.initial : {}) as { expanded?: unknown; folded?: unknown; sort?: unknown }
  const sorts = opts.sorts?.length ? opts.sorts : DEFAULT_SORTS
  const defaultSort = sorts[0]!.id
  const kinds = opts.requestKinds ?? []
  const stats: ResourcePadStats = { renders: 0, created: 0, bound: 0, moved: 0, released: 0 }
  const retention = (): number => opts.retentionDays?.() ?? RETENTION_DEFAULT_DAYS
  const listed = (r: ResourceRecord): boolean => opts.listed?.(r) ?? r.state === 'active'
  const canClose = (): boolean => !!manage && typeof opts.adapter.close === 'function'
  const abandonedOf = (r: ResourceRecord): boolean => !!manage && isAbandoned(r, manage)

  // ── Model ──
  const records = new Map<string, ResourceRecord>()
  const groups = new Map<string, Group>()
  /** The closed records, newest first (compareClosed). */
  let closed: ResourceRecord[] = []
  let active = 0
  const expanded = new Set<string>(Array.isArray(initial.expanded) ? initial.expanded.filter((x): x is string => typeof x === 'string') : [])
  /** The groups open by default (the person's, an agent's with a request open) that she folded. */
  const folded = new Set<string>(Array.isArray(initial.folded) ? initial.folded.filter((x): x is string => typeof x === 'string') : [])
  /** The agents with a request open (setRequests): their groups come right after the person's, open. */
  let asking = new Set<string>()
  let view: ResourceView = { sort: sorts.find(s => s.id === initial.sort)?.id ?? defaultSort, text: '' }
  let cmp = compareRecords(view.sort)
  let order: Group[] = []
  let prefix: number[] = [0]
  let structureDirty = true
  let counts: PadCounts = { active: 0, closed: 0, reserved: 0 }
  let requests: RequestGroup[] = []
  /** Abandoned records the list shows (the filter applied): the general "Limpar N". */
  let abShown = 0
  let menuCountNow = 0
  let narrow = false

  // ── View state ──
  let mode: PadMode = 'list'
  let visible = true
  let disposed = false
  let frame = 0
  let chromeDirty = true
  let listDirty = true
  let closedDirty = false
  let requestsDirty = false
  let savedScroll = 0
  /** A detail opened from the closed view (its row's own action) goes back there, at the closed view's scroll. */
  let detailFromClosed = false
  let detailOf: string | undefined
  let detailHandle: { dispose(): void } | void
  let crumbNow: string | undefined
  let contextNow: string | undefined
  let flashKey: string | undefined
  let flashTimer: ReturnType<typeof setTimeout> | undefined

  // ── DOM ──
  const root = el('div', `rpad${opts.className ? ` ${opts.className}` : ''}${opts.setCrumb ? ' has-crumb' : ''}`)
  root.dataset.mode = 'list'
  root.style.setProperty('--rpad-row', `${rowHeight}px`)
  root.style.setProperty('--rpad-group', `${groupHeight}px`)

  const listSection = el('div', 'rpad-list')
  const strip = btn('rpad-strip', '')
  strip.hidden = true
  const stripText = el('span', 'rpad-strip-text')
  strip.append(stripText, el('span', 'rpad-strip-go', '›'))
  const scroller = el('div', 'rpad-scroller')
  scroller.tabIndex = 0
  scroller.setAttribute('role', 'list')
  const emptyEl = el('div', 'rpad-empty')
  emptyEl.hidden = true
  const foot = el('div', 'rpad-foot')
  foot.hidden = true
  foot.tabIndex = 0
  foot.setAttribute('role', 'button')
  foot.title = 'Ver os fechados'
  const footCaret = el('span', 'rpad-caret')
  footCaret.append(icon('caret-right'))
  const footCount = el('span', 'rpad-n')
  const footFade = el('span', 'rpad-fade')
  const footClear = btn('rpad-btn rpad-clear', CLEAR)
  footClear.title = CLEAR_TITLE
  foot.append(footCaret, el('span', 'rpad-foot-label', CLOSED_TITLE), footCount, el('span', 'rpad-sp'), footFade, footClear)
  // The empty line above the (empty) scroller, which takes the room down to the footer.
  listSection.append(strip, emptyEl, scroller, foot)

  /** An inner view's own bar, for a pad with no trail in its pad bar (has-crumb hides it). */
  const innerBar = (title: string): { bar: HTMLElement; back: HTMLButtonElement; title: HTMLElement } => {
    const bar = el('div', 'rpad-bar')
    const back = btn('rpad-back', BACK)
    const t = el('span', 'rpad-bar-title', title)
    bar.append(back, t)
    return { bar, back, title: t }
  }

  const detailSection = el('div', 'rpad-detail')
  detailSection.tabIndex = -1
  const detailBar = innerBar('')
  const detailBody = el('div', 'rpad-detail-body')
  detailSection.append(detailBar.bar, detailBody)

  const closedSection = el('div', 'rpad-closed')
  closedSection.tabIndex = -1
  const closedBar = innerBar(CLOSED_TITLE)
  const closedHead = el('div', 'rpad-closed-head')
  const closedLeadEl = el('span', 'rpad-closed-lead')
  const closedClear = btn('rpad-btn rpad-clear', CLEAR_CLOSED)
  closedClear.title = CLEAR_TITLE
  closedHead.append(closedLeadEl, closedClear)
  const closedScroller = el('div', 'rpad-scroller')
  closedScroller.setAttribute('role', 'list')
  const closedEmpty = el('div', 'rpad-empty', CLOSED_NONE)
  closedEmpty.hidden = true
  closedSection.append(closedBar.bar, closedHead, closedScroller, closedEmpty)

  const requestsSection = el('div', 'rpad-requests')
  requestsSection.tabIndex = -1
  const requestsBar = innerBar(REQUESTS_TITLE)
  const requestsBody = el('div', 'rpad-requests-body')
  requestsSection.append(requestsBar.bar, requestsBody)

  const note = el('div', 'rpad-note')
  note.hidden = true
  // The undo line: one, under every view, for the last operation of any scope.
  const undoLine = el('div', 'rpad-undo')
  undoLine.hidden = true
  const undoTextEl = el('span', 'rpad-undo-text')
  const undoBtn = btn('rpad-btn rpad-undo-btn', UNDO)
  undoLine.append(undoTextEl, undoBtn)
  root.append(listSection, detailSection, closedSection, requestsSection, undoLine, note)
  const confirmBox = createPadConfirm(root)
  const undoSlot = createUndoSlot(text => {
    if (text !== undefined && undoTextEl.textContent !== text) undoTextEl.textContent = text
    undoLine.hidden = text === undefined
  })
  undoBtn.addEventListener('click', () => { void takeUndo() })

  // ── Groups ──
  const opensByDefault = (owner: string): boolean => owner === opts.personOwner || asking.has(owner)
  const ownerOpen = (owner: string): boolean => (opensByDefault(owner) ? !folded.has(owner) : expanded.has(owner))
  const isOpen = (g: Group): boolean => ownerOpen(g.owner) || isFiltering(view)
  const nameOf = (owner: string): string => (owner === opts.personOwner ? PERSON_GROUP : opts.ownerLabel(owner))
  const rank = (owner: string): number => (owner === opts.personOwner ? 3 : owner === opts.firstOwner ? 2 : asking.has(owner) ? 1 : owner === opts.lastOwner ? -1 : 0)

  function groupOf(owner: string): Group {
    let g = groups.get(owner)
    if (!g) {
      g = { owner, name: nameOf(owner), items: [], shown: [], ab: 0 }
      g.shown = g.items
      groups.set(owner, g)
    }
    return g
  }
  /** An open record into its group, or a closed one into the closed list. */
  function place(r: ResourceRecord): void {
    if (!listed(r)) {
      insertSorted(closed, r, compareClosed)
      closedDirty = true
      chromeDirty = true
      return
    }
    const g = groupOf(r.owner)
    insertSorted(g.items, r, cmp)
    const shown = g.shown === g.items || matchesView(r, view)
    if (g.shown !== g.items && shown) insertSorted(g.shown, r, cmp)
    tally(g, r, 1, shown)
    if (r.owner !== opts.lastOwner) active++
    chromeDirty = true
    rowsList.markDirty(`g:${g.owner}`)
  }
  function unplace(r: ResourceRecord): void {
    if (!listed(r)) {
      if (removeSorted(closed, r, compareClosed) >= 0) { closedDirty = true; chromeDirty = true }
      return
    }
    const g = groups.get(r.owner)
    if (!g || removeSorted(g.items, r, cmp) < 0) return
    const shown = g.shown === g.items || removeSorted(g.shown, r, cmp) >= 0
    tally(g, r, -1, shown)
    if (r.owner !== opts.lastOwner) active--
    chromeDirty = true
    if (g.items.length === 0) groups.delete(g.owner)
    else rowsList.markDirty(`g:${g.owner}`)
  }
  /** The abandoned counts follow each record in and out (no scan): the header's and the bar's "Limpar N". */
  function tally(g: Group, r: ResourceRecord, sign: 1 | -1, shown: boolean): void {
    if (!abandonedOf(r)) return
    g.ab += sign
    if (shown) abShown += sign
    chromeDirty = true
  }
  function refilter(): void {
    const on = isFiltering(view)
    abShown = 0
    for (const g of groups.values()) {
      g.shown = on ? g.items.filter(r => matchesView(r, view)) : g.items
      if (manage) for (const r of g.shown) if (abandonedOf(r)) abShown++
    }
    chromeDirty = true
  }
  function rebuild(): void {
    if (!structureDirty) return
    structureDirty = false
    const on = isFiltering(view)
    order = []
    for (const g of groups.values()) if (!on || g.shown.length > 0) order.push(g)
    order.sort((a, b) => rank(b.owner) - rank(a.owner) || compareGroups({ owner: a.owner, name: a.name, active: a.items.length }, { owner: b.owner, name: b.name, active: b.items.length }))
    prefix = prefixOf(order.map(g => 1 + (isOpen(g) ? g.shown.length : 0)))
  }

  // ── Rows ──
  function createGroupRow(): RowEl {
    const row = el('div', 'rpad-row rpad-group') as RowEl
    row.setAttribute('role', 'button')
    row.tabIndex = -1
    const caret = el('span', 'rpad-caret')
    caret.append(icon('caret-right'))
    row.append(caret, el('span', 'rpad-mark'), el('span', 'rpad-owner'), el('span', 'rpad-n'), el('span', 'rpad-summary'))
    if (opts.groupExtra) row.append(opts.groupExtra.create())
    if (canClose()) {
      const clean = btn('rpad-btn rpad-gclean', '')
      clean.dataset.mact = 'clean-owner'
      clean.title = 'Fecha os abandonados deste agente (terminaram, caíram ou o prazo venceu); nada em uso ou livre'
      clean.hidden = true
      row.append(clean)
    }
    return row
  }
  function bindGroupRow(row: RowEl, g: Group): void {
    const open = isOpen(g)
    row.classList.toggle('is-open', open)
    if (row.getAttribute('aria-expanded') !== String(open)) row.setAttribute('aria-expanded', String(open))
    row.classList.toggle('is-person', g.owner === opts.personOwner)
    const [, mark, owner, n, summary, extra] = row.children as unknown as HTMLElement[]
    if (opts.ownerMark) {
      const key = opts.ownerMark.key(g.owner)
      if (mark!.dataset.key !== key) {
        mark!.dataset.key = key
        const built = opts.ownerMark.build(g.owner)
        mark!.replaceChildren(...(built ? [built] : []))
      }
    }
    // Write a cell only when its text changed: a sample touches only the cell that moved.
    const nextN = String(g.items.length)
    const nextSummary = opts.groupSummary?.(g.owner, g.items) ?? ''
    if (owner!.textContent !== g.name) owner!.textContent = g.name
    if (n!.textContent !== nextN) n!.textContent = nextN
    if (summary!.textContent !== nextSummary) summary!.textContent = nextSummary
    if (opts.groupExtra) opts.groupExtra.bind(extra!, { owner: g.owner, active: g.items.length })
    if (canClose()) {
      const clean = row.lastElementChild as HTMLButtonElement
      const label = g.ab > 0 ? cleanLabel(g.ab) : ''
      if (clean.textContent !== label) clean.textContent = label
      if (clean.hidden !== (g.ab === 0)) clean.hidden = g.ab === 0
    }
  }
  function createItemRow(): RowEl {
    const row = el('div', 'rpad-row rpad-item') as RowEl
    row.setAttribute('role', 'listitem')
    row.tabIndex = -1
    if (opts.row) { row.append(opts.row.create()); return row }
    if (manage) return createAnatRow(row)
    row.classList.add('rpad-std')
    if (opts.icons) { row.classList.add('rpad-with-fav'); row.append(el('span', 'rpad-fav')) }
    const main = el('div', 'rpad-main')
    main.append(el('span', 'rpad-title'), el('span', 'rpad-sub'))
    const state = el('span', 'rpad-state')
    state.append(el('span', 'rpad-badge'), el('span', 'rpad-when'))
    const acts = el('span', 'rpad-acts')
    if (opts.itemExtra) acts.append(opts.itemExtra.create())
    row.append(main, state, acts)
    return row
  }
  function bindItemRow(row: RowEl, r: ResourceRecord): void {
    if (row.dataset.state !== r.state) row.dataset.state = r.state
    if (opts.row) { opts.row.bind(row.firstElementChild as HTMLElement, r); return }
    if (manage) { bindAnatRow(row, r, manage); return }
    const current = r.current === true
    if (row.classList.contains('is-current') !== current) row.classList.toggle('is-current', current)
    if (opts.icons) bindFav(row.firstElementChild as HTMLElement, row, r)
    const [main, state, acts] = (opts.icons ? [...row.children].slice(1) : row.children) as unknown as HTMLElement[]
    const [title, sub] = main!.children as unknown as HTMLElement[]
    const [badge, when] = state!.children as unknown as HTMLElement[]
    // Each cell is written only when its text changed (a write of equal text still queues a mutation).
    const whenText = r.badge ? '' : shortTime(r.at, Date.now())
    if (title!.textContent !== r.title) title!.textContent = r.title
    if (title!.title !== r.title) title!.title = r.title
    const subText = r.sub ?? ''
    if (sub!.textContent !== subText) sub!.textContent = subText
    const badgeText = r.badge ?? ''
    if (badge!.textContent !== badgeText) badge!.textContent = badgeText
    if (when!.textContent !== whenText) when!.textContent = whenText
    if (opts.itemExtra) opts.itemExtra.bind(acts!.firstElementChild as HTMLElement, r)
  }

  /**
   * The management's row: mark, title over detail, value, and the action bar that takes the value's place on hover (the same
   * classes as the standard row, so the hover rules are one). The detail cuts first, then the title; the mark and the bar never.
   */
  function createAnatRow(row: RowEl): RowEl {
    const layout = manage!.layout ?? 'standard'
    row.classList.add('rpad-std', 'rpad-anat', `rpad-${layout}`)
    const mark = manage!.mark ? manage!.mark.create() : opts.icons ? el('span', 'rpad-fav') : el('span', 'rpad-dot')
    mark.classList.add('rpad-amark')
    const main = el('div', 'rpad-main')
    main.append(el('span', 'rpad-title'), el('span', 'rpad-sub'))
    const value = el('span', 'rpad-state')
    value.append(el('span', 'rpad-badge'))
    const acts = el('span', 'rpad-acts')
    acts.append(createRowBar())
    if (opts.itemExtra) acts.append(opts.itemExtra.create())
    row.append(mark, main, value, acts)
    return row
  }
  function bindAnatRow(row: RowEl, r: ResourceRecord, m: ResourceManage): void {
    const [mark, main, value, acts] = row.children as unknown as HTMLElement[]
    const use = useOf(r, m)
    if (row.dataset.use !== use) row.dataset.use = use
    const current = r.current === true
    if (row.classList.contains('is-current') !== current) row.classList.toggle('is-current', current)
    if (m.mark) m.mark.bind(mark!, r)
    else if (opts.icons) bindFav(mark!, row, r)
    const [title, sub] = main!.children as unknown as HTMLElement[]
    if (title!.textContent !== r.title) title!.textContent = r.title
    if (title!.title !== r.title) title!.title = r.title
    const subText = r.sub ?? ''
    if (sub!.textContent !== subText) sub!.textContent = subText
    const valueText = m.value?.(r) ?? r.badge ?? shortTime(r.at, Date.now())
    const v = value!.firstElementChild as HTMLElement
    if (v.textContent !== valueText) v.textContent = valueText
    bindRowBar(acts!.firstElementChild as HTMLElement, rowBar(m.actions?.(r) ?? [], { pinned: m.pinned?.() }))
    if (opts.itemExtra) opts.itemExtra.bind(acts!.children[1] as HTMLElement, r)
  }

  /** The row's picture, written only when it changed (a pooled row keeps the last one it showed); a broken one falls to the letter. */
  function bindFav(fav: HTMLElement, row: RowEl, r: ResourceRecord): void {
    const want = r.icon ? `i:${r.icon}` : `l:${rowLetter(r.title)}`
    if (row._icon === want) return
    row._icon = want
    if (!r.icon) { fav.replaceChildren(); fav.textContent = want.slice(2); return }
    const img = el('img', 'rpad-fav-img')
    img.alt = ''
    img.decoding = 'async'
    img.draggable = false
    const letter = rowLetter(r.title)
    img.addEventListener('error', () => { if (row._icon === want) fav.textContent = letter }, { once: true })
    img.src = r.icon
    fav.replaceChildren(img)
  }

  const listSource: VirtualSource = {
    count: () => prefix[prefix.length - 1]!,
    keyAt(i) {
      const at = locate(prefix, i), g = order[at.group]!
      return at.item < 0 ? `g:${g.owner}` : `r:${g.shown[at.item]!.id}`
    },
    kindAt: i => (locate(prefix, i).item < 0 ? 'group' : 'item'),
    create: kind => (kind === 'group' ? createGroupRow() : createItemRow()),
    drop(row) { if (row._kind === 'item' && opts.row?.dispose) opts.row.dispose(row.firstElementChild as HTMLElement) },
    bind(row, i) {
      const at = locate(prefix, i), g = order[at.group]!
      if (at.item < 0) bindGroupRow(row, g)
      else bindItemRow(row, g.shown[at.item]!)
    },
  }
  const rowsList = new VirtualRows(scroller, listSource, groupedLayout(() => prefix, groupHeight, rowHeight), overscan, stats)

  const closedSource: VirtualSource = {
    count: () => closed.length,
    keyAt: i => `c:${closed[i]!.id}`,
    kindAt: () => 'closed',
    create() {
      const row = el('div', 'rpad-row rpad-std rpad-closed-row') as RowEl
      row.setAttribute('role', 'listitem')
      const main = el('div', 'rpad-main')
      main.append(el('span', 'rpad-title'), el('span', 'rpad-sub'))
      const acts = el('span', 'rpad-acts')
      const own = el('span', 'rpad-own-acts')
      if (opts.adapter.reopen) {
        const re = btn('rpad-icon rpad-reopen', '')
        re.dataset.act = 'reopen'
        re.title = REOPEN_ONE
        re.setAttribute('aria-label', REOPEN_ONE)
        re.append(icon('arrow-counter-clockwise'))
        acts.append(re)
      }
      const x = btn('rpad-icon rpad-remove', '')
      x.dataset.act = 'remove'
      x.title = REMOVE_ONE
      x.setAttribute('aria-label', REMOVE_ONE)
      x.append(icon('x'))
      acts.prepend(own)
      acts.append(x)
      row.append(main, acts)
      return row
    },
    bind(row, i) {
      const r = closed[i]!
      const [main, acts] = row.children as unknown as HTMLElement[]
      const [title, sub] = main!.children as unknown as HTMLElement[]
      title!.textContent = r.title
      title!.title = r.title
      sub!.textContent = closedDetail(r, opts.ownerLabel(r.owner), Date.now(), opts.closedDetail?.(r))
      const list = opts.closedActions?.(r) ?? []
      const sig = list.map(a => `${a.id}\u0000${a.label}`).join('\u0001')
      if (row._acts !== sig) {
        row._acts = sig
        const own = acts!.firstElementChild as HTMLElement
        own.replaceChildren(...list.map(a => { const b = btn('rpad-btn rpad-closed-act', a.label); b.dataset.act = a.id; return b }))
      }
    },
  }
  const closedList = new VirtualRows(closedScroller, closedSource, uniformLayout(ROW_HEIGHT), overscan, stats)

  // ── Frame ──
  function schedule(): void {
    if (frame || disposed || !visible) return
    frame = requestAnimationFrame(flush)
  }
  function flush(): void {
    frame = 0
    if (disposed || !visible) return
    if (chromeDirty) {
      chromeDirty = false
      drawChrome()
    }
    if (mode === 'list' && listDirty) {
      listDirty = false
      const held = scroller.contains(document.activeElement) && document.activeElement !== scroller
      rebuild()
      rowsList.render()
      // The row that held the keyboard may be gone (closed, forgotten, scrolled out): the list keeps it.
      if (held && !scroller.contains(document.activeElement)) scroller.focus({ preventScroll: true })
      const none = order.length === 0 || (order.length === 1 && order[0]!.owner === opts.lastOwner)
      if (emptyEl.hidden !== !none) emptyEl.hidden = !none
      if (none) writeEmpty()
      if (flashKey) {
        const row = rowsList.rowOf(flashKey)
        flashKey = undefined
        if (row) {
          row.classList.add('is-flash')
          row.focus({ preventScroll: true })
          clearTimeout(flashTimer)
          flashTimer = setTimeout(() => { row.classList.remove('is-flash') }, FLASH_MS)
        }
      }
    }
    if (mode === 'closed' && closedDirty) {
      closedDirty = false
      const held = closedSection.contains(document.activeElement)
      closedList.render()
      // The row that held the focus may be gone (reopened, deleted): the section keeps the keyboard, so Esc still goes back.
      if (held && !closedSection.contains(document.activeElement)) focusInner(closedSection, closedBar.back)
      if (closedEmpty.hidden !== closed.length > 0) closedEmpty.hidden = closed.length > 0
      // A disabled button with the focus drops it to the body (and Esc no longer reaches the pad): the section takes it first.
      if (closed.length === 0 && document.activeElement === closedClear) focusInner(closedSection, closedBar.back)
      closedClear.disabled = closed.length === 0
    }
    if (mode === 'requests' && requestsDirty) {
      requestsDirty = false
      drawRequests()
    }
  }
  const changed = (): void => { listDirty = true; schedule() }

  /** The empty list's line: a filter that hides all, nothing open with closed ones in the footer, or nothing at all. */
  function writeEmpty(): void {
    const text = groups.size > (opts.lastOwner !== undefined && groups.has(opts.lastOwner) ? 1 : 0) ? LIST_NO_MATCH : closed.length > 0 ? opts.emptyOpenText ?? LIST_NONE_OPEN : opts.emptyText ?? LIST_EMPTY
    if (emptyEl.textContent !== text) emptyEl.textContent = text
  }

  /** The strip, the footer and the bar's context: texts written only where they changed. */
  function drawChrome(): void {
    const s = requestStripText(requests)
    if (stripText.textContent !== s) stripText.textContent = s
    if (strip.hidden !== (s === '')) strip.hidden = s === ''
    const n = closed.length
    if (foot.hidden !== (n === 0)) foot.hidden = n === 0
    if (!emptyEl.hidden) writeEmpty()
    const nText = String(n)
    if (footCount.textContent !== nText) footCount.textContent = nText
    const fade = fadeText(retention())
    if (footFade.textContent !== fade) footFade.textContent = fade
    if (mode === 'closed') {
      const lead = closedLead(retention())
      if (closedLeadEl.textContent !== lead) closedLeadEl.textContent = lead
    }
    const ctx = contextText(active, words)
    if (ctx !== contextNow) { contextNow = ctx; opts.setContext?.(ctx || undefined) }
    const menuCount = canClose() && mode === 'list' ? abShown : 0
    if (menuCount !== menuCountNow) { menuCountNow = menuCount; opts.onMenuChange?.() }
  }

  function drawRequests(): void {
    const out: HTMLElement[] = []
    for (const g of requests) {
      const box = el('div', 'rpad-qgrp')
      box.dataset.kind = g.kind.id
      const head = el('div', 'rpad-qh')
      head.append(el('span', 'rpad-qtitle', requestGroupTitle(g.kind)), el('span', 'rpad-n', String(g.count)), el('span', 'rpad-sp'))
      if (g.kind.batch) { const b = btn('rpad-btn rpad-qbatch', g.kind.batch); b.dataset.act = 'batch'; head.append(b) }
      box.append(head)
      for (const r of g.rows) {
        const row = el('div', 'rpad-row rpad-qrow')
        row.dataset.key = r.key
        const main = el('div', 'rpad-main')
        const title = el('span', 'rpad-title', r.title)
        if (r.ids.length > 1) title.append(el('span', 'rpad-n', `×${r.ids.length}`))
        main.append(title, el('span', 'rpad-sub', requestDetail(r, opts.ownerLabel)))
        row.append(main)
        const act = requestAct(g.kind, r)
        if (act) { const b = btn('rpad-btn rpad-qact', act); b.dataset.act = 'one'; row.append(b) }
        box.append(row)
      }
      out.push(box)
    }
    if (out.length === 0) out.push(el('div', 'rpad-empty', 'Nenhum pedido.'))
    requestsBody.replaceChildren(...out)
  }

  // ── Scroll and size ──
  const onScroll = (): void => { rowsList.scrollTop = scroller.scrollTop; changed() }
  const onClosedScroll = (): void => { closedList.scrollTop = closedScroller.scrollTop; closedDirty = true; schedule() }
  scroller.addEventListener('scroll', onScroll, { passive: true })
  closedScroller.addEventListener('scroll', onClosedScroll, { passive: true })
  // A hidden section reports 0: the last real height stays, so the list never draws empty while it shows again.
  const resize = new ResizeObserver(entries => {
    for (const e of entries) {
      const h = e.contentRect.height
      if (e.target === scroller && e.contentRect.width > 0 && isNarrow(e.contentRect.width) !== narrow) {
        narrow = !narrow
        root.classList.toggle('is-narrow', narrow)
      }
      if (h <= 0) continue
      if (e.target === scroller && h !== rowsList.viewport) { rowsList.viewport = h; changed() }
      if (e.target === closedScroller && h !== closedList.viewport) { closedList.viewport = h; closedDirty = true; schedule() }
    }
  })
  resize.observe(scroller)
  resize.observe(closedScroller)

  // ── Inner views ──
  function paintCrumb(): void {
    if (!opts.setCrumb) return
    const rec = detailOf ? records.get(detailOf) : undefined
    const item = crumbItem(mode, rec ? opts.crumbTitle?.(rec) ?? rec.title : undefined)
    if (item === crumbNow) return
    crumbNow = item
    opts.setCrumb(item === undefined ? undefined : { item, back })
  }
  /** Leaves the list (its scroll kept) or another inner view for `next`. */
  function enter(next: Exclude<PadMode, 'list'>): void {
    closePop()
    if (mode === 'list') savedScroll = rowsList.scrollTop
    detailFromClosed = next === 'detail' && mode === 'closed'
    disposeDetail()
    const was = mode
    mode = next
    root.dataset.mode = next
    if (was === 'list') opts.onMode?.(next)
    // "Limpar N" belongs to the list: the pad bar drops it in every inner view (it would sit over the trail).
    chromeDirty = true
    schedule()
  }
  function focusInner(section: HTMLElement, back: HTMLButtonElement): void {
    ;(opts.setCrumb ? section : back).focus({ preventScroll: true })
  }
  function openDetail(id: string): void {
    const r = records.get(id)
    if (!r) return
    enter('detail')
    detailOf = id
    detailBar.title.textContent = r.title
    detailBody.replaceChildren()
    paintCrumb()
    detailHandle = opts.renderDetail(r, detailBody)
    focusInner(detailSection, detailBar.back)
  }
  function disposeDetail(): void {
    const h = detailHandle
    detailHandle = undefined
    detailOf = undefined
    if (h) h.dispose()
  }
  function openClosed(keepScroll = false): void {
    const top = closedList.scrollTop
    enter('closed')
    paintCrumb()
    closedList.markAllDirty()
    closedList.setScrollTop(keepScroll ? top : 0)
    closedDirty = true
    chromeDirty = true
    focusInner(closedSection, closedBar.back)
    schedule()
  }
  function openRequests(): void {
    enter('requests')
    paintCrumb()
    requestsDirty = true
    focusInner(requestsSection, requestsBar.back)
    schedule()
  }
  function back(): void {
    if (mode === 'list') return
    if (mode === 'detail' && detailFromClosed) { openClosed(true); return }
    const from = detailOf
    disposeDetail()
    mode = 'list'
    root.dataset.mode = 'list'
    opts.onMode?.('list')
    paintCrumb()
    rebuild()
    // The rows in view stayed mounted under the hidden section: the scroll goes back to where it was and the window is the
    // same, so the first frame already shows the list (changes that came meanwhile land in the next one).
    rowsList.setScrollTop(savedScroll)
    chromeDirty = true
    changed()
    const row = from ? rowsList.rowOf(`r:${from}`) : undefined
    ;(row ?? scroller).focus({ preventScroll: true })
  }

  function say(e: unknown): void {
    note.textContent = `Não deu: ${e instanceof Error ? e.message : String(e)}`
    note.hidden = false
  }
  function hush(): void { if (!note.hidden) { note.hidden = true; note.textContent = '' } }

  /**
   * ✕ on a closed row ("Apagar", with Desfazer: the adapter's restore), or "Limpar fechados" (all of them, after the confirm,
   * for good: release and then the reserve emptied of those ids; no Desfazer). What went leaves the mold now.
   */
  async function dropClosed(items: readonly ResourceRecord[], from: HTMLButtonElement | undefined, forGood = false): Promise<void> {
    hush()
    if (items.length === 0) return
    undoSlot.clear()
    if (forGood && !(await confirmBox.ask(confirmClearClosed(items.length, words)))) return
    if (from) from.disabled = true
    try {
      for (const [owner, ids] of idsByOwner(items)) {
        await opts.adapter.release(owner, ids)
        for (const id of ids) remove(id)
      }
      if (forGood) await opts.adapter.emptyReserved(items.map(r => r.id))
      else {
        const ids = items.map(r => r.id)
        undoSlot.offer(items.length === 1 ? `Apagado: ${items[0]!.title}` : `Apagados ${items.length}`, async () => { for (const id of ids) await opts.adapter.restore(id) })
      }
    } catch (e) {
      say(e)
    } finally {
      if (from) from.disabled = false
      // The button that held the focus may be gone with its row: the section keeps the keyboard, so Esc still works.
      if (mode === 'closed' && (!document.activeElement || !closedSection.contains(document.activeElement))) focusInner(closedSection, closedBar.back)
    }
  }

  // ── Management: the three scopes ──
  /** The listed records in reach (no scan unless a gesture asks). */
  function listedRecords(): ResourceRecord[] {
    const out: ResourceRecord[] = []
    for (const g of groups.values()) out.push(...g.items)
    return out
  }
  /** Runs a plan: the next operation clears the undo line; the confirm when the plan asks; the adapter per owner; Desfazer reopens. */
  async function runPlan(plan: ScopePlan, title?: string): Promise<void> {
    const close = opts.adapter.close
    if (!manage || !close || plan.ids.length === 0) return
    undoSlot.clear()
    if (plan.ask && !(await confirmBox.ask(confirmFor(plan, opts.ownerLabel, words, title)))) return
    hush()
    try {
      for (const [owner, ids] of plan.byOwner) await close(owner, ids)
    } catch (e) {
      say(e)
      return
    }
    const reopen = opts.adapter.reopen
    if (reopen) undoSlot.offer(undoText(plan, opts.ownerLabel, words, title), async () => { for (const [owner, ids] of plan.byOwner) await reopen(owner, ids) })
  }
  async function closeItem(id: string): Promise<void> {
    const r = records.get(id)
    if (!r || !manage || !listed(r)) return
    await runPlan(planItem(r, manage), r.title)
  }
  async function cleanOwner(owner: string): Promise<void> {
    const g = groups.get(owner)
    if (!g || !manage) return
    await runPlan(planOwnerClean(g.items, owner, manage))
  }
  async function closeAll(owner: string): Promise<void> {
    const g = groups.get(owner)
    if (!g || !manage || owner === opts.lastOwner) return
    await runPlan(planOwnerClose(g.items, owner, manage))
  }
  async function cleanAll(): Promise<void> {
    if (!manage) return
    await runPlan(planGeneralClean(listedRecords(), manage, r => matchesView(r, view)))
  }
  async function reopenClosed(r: ResourceRecord): Promise<void> {
    const reopen = opts.adapter.reopen, close = opts.adapter.close
    if (!reopen) return
    undoSlot.clear()
    hush()
    try {
      await reopen(r.owner, [r.id])
    } catch (e) {
      say(e)
      return
    }
    if (close) undoSlot.offer(`Reaberto: ${r.title}`, async () => { await close(r.owner, [r.id]) })
  }
  async function takeUndo(): Promise<void> {
    hush()
    try {
      await undoSlot.take()
    } catch (e) {
      say(e)
    }
  }
  /** A bar icon: the mold's "Fechar", the ⋯ (with what did not fit, narrow included), or the pad's own. */
  function rowAct(r: ResourceRecord, id: string, b: HTMLElement): void {
    if (!manage) return
    if (id === MORE_ACT) manage.onMore?.(r, b, rowBar(manage.actions?.(r) ?? [], { pinned: manage.pinned?.(), narrow }).more)
    else if (id === CLOSE_ACTION.id && canClose()) void closeItem(r.id)
    else manage.onAction?.(r, id, b)
  }

  // ── Gestures ──
  function toggleGroup(owner: string): void {
    const set = opensByDefault(owner) ? folded : expanded
    if (set.has(owner)) set.delete(owner)
    else set.add(owner)
    structureDirty = true
    rowsList.markDirty(`g:${owner}`)
    changed()
    opts.onStateChange?.()
  }

  // One listener per list: the row says what it is by its key.
  function activate(row: RowEl, target: EventTarget | null): void {
    const key = row._key ?? ''
    if (key.startsWith('g:')) {
      const owner = key.slice(2)
      if (!opts.onGroupActivate?.(owner, target)) toggleGroup(owner)
    } else if (key.startsWith('r:')) {
      const r = records.get(key.slice(2))
      if (r && opts.onActivate?.(r, target)) return
      openDetail(key.slice(2))
    }
  }
  scroller.addEventListener('click', e => {
    const row = (e.target as Element).closest('.rpad-row') as RowEl | null
    if (!row) return
    const key = row._key ?? ''
    const ract = (e.target as Element).closest<HTMLElement>('button[data-ract]')
    if (ract && key.startsWith('r:')) {
      const r = records.get(key.slice(2))
      if (r) rowAct(r, ract.dataset.ract!, ract)
      return
    }
    if ((e.target as Element).closest('button[data-mact="clean-owner"]') && key.startsWith('g:')) { void cleanOwner(key.slice(2)); return }
    activate(row, e.target)
  })
  scroller.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    const row = (e.target as Element).closest('.rpad-row') as RowEl | null
    if (!row || (e.target as Element).closest('button')) return
    e.preventDefault()
    activate(row, null)
  })
  closedScroller.addEventListener('click', e => {
    const b = (e.target as Element).closest('button[data-act]') as HTMLButtonElement | null
    const row = b?.closest('.rpad-row') as RowEl | null
    const r = row?._key ? records.get(row._key.slice(2)) : undefined
    if (!b || !r) return
    if (b.dataset.act === 'remove') void dropClosed([r], b)
    else if (b.dataset.act === 'reopen') void reopenClosed(r)
    else {
      // The act may take the row out of this view (reopened, started again): the keys stay with the view, so Esc still works.
      closedSection.focus({ preventScroll: true })
      opts.onClosedAction?.(r, b.dataset.act!)
    }
  })
  requestsBody.addEventListener('click', e => {
    const b = (e.target as Element).closest('button[data-act]') as HTMLButtonElement | null
    const kind = b?.closest<HTMLElement>('.rpad-qgrp')?.dataset.kind
    const g = kind === undefined ? undefined : requests.find(x => x.kind.id === kind)
    if (!b || !g) return
    if (b.dataset.act === 'batch') opts.onRequest?.(g.rows.flatMap(r => r.ids), g.kind.id, true)
    else {
      const key = b.closest<HTMLElement>('.rpad-qrow')?.dataset.key
      const row = g.rows.find(r => r.key === key)
      if (row) opts.onRequest?.(row.ids, g.kind.id, false)
    }
  })
  strip.addEventListener('click', openRequests)
  foot.addEventListener('click', e => { if (!(e.target as Element).closest('.rpad-clear')) openClosed() })
  foot.addEventListener('keydown', e => {
    if ((e.key !== 'Enter' && e.key !== ' ') || e.target !== foot) return
    e.preventDefault()
    openClosed()
  })
  footClear.addEventListener('click', () => { void dropClosed([...closed], footClear, true) })
  closedClear.addEventListener('click', () => { void dropClosed([...closed], closedClear, true) })
  detailBar.back.addEventListener('click', back)
  closedBar.back.addEventListener('click', back)
  requestsBar.back.addEventListener('click', back)
  root.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return
    if (pop && !pop.hidden) closePop()
    else if (mode !== 'list') back()
    else return
    e.preventDefault()
    e.stopPropagation()
  })

  // ── "Buscar e filtrar…" ──
  let pop: HTMLDivElement | undefined
  let popInput: HTMLInputElement | undefined
  /** The panel is in the phone's drawer. */
  let popHosted: HostedPopup | undefined
  const onOutside = (e: PointerEvent): void => { if (pop && !pop.contains(e.target as Node)) closePop() }
  function radio(label: string, on: boolean, pick: () => void): HTMLButtonElement {
    const b = btn('rpad-opt', label)
    b.setAttribute('role', 'radio')
    b.setAttribute('aria-checked', String(on))
    b.addEventListener('click', pick)
    return b
  }
  function fillPop(): void {
    if (!pop) return
    // A choice redrawn under the keyboard keeps it (else the focus falls to the body and Esc no longer reaches the pad).
    const had = document.activeElement
    const kept = had instanceof HTMLElement && had.classList.contains('rpad-opt') && pop.contains(had) ? had.textContent ?? '' : undefined
    const group = el('div', 'rpad-pop-group')
    group.setAttribute('role', 'radiogroup')
    group.setAttribute('aria-label', 'Ordenar')
    group.append(el('div', 'rpad-pop-label', 'Ordenar'), ...sorts.map(({ id, label }) => radio(label, view.sort === id, () => setView({ ...view, sort: id }))))
    pop.replaceChildren(popInput!, group)
    if (kept !== undefined) for (const b of pop.querySelectorAll<HTMLElement>('.rpad-opt')) if (b.textContent === kept) { b.focus({ preventScroll: true }); break }
  }
  function openPop(): void {
    if (popHosted) return
    if (mode !== 'list') back()
    if (!pop) {
      // A small panel with a text field and the sorts (not a context menu: the core's menu has no field).
      pop = el('div', 'rpad-pop')
      pop.setAttribute('role', 'dialog')
      pop.setAttribute('aria-label', FILTER_LABEL)
      popInput = el('input', 'rpad-q')
      popInput.type = 'search'
      popInput.placeholder = 'Buscar'
      popInput.addEventListener('input', () => setView({ ...view, text: popInput!.value }))
      root.append(pop)
    }
    fillPop()
    pop.hidden = false
    popHosted = hostPopup(pop, { title: FILTER_LABEL, key: 'filter', closed: () => { popHosted = undefined; closePop() } })
    if (popHosted) return
    document.addEventListener('pointerdown', onOutside, true)
    // The menu that ran this gives the focus back to its opener as it closes: the field takes it after that.
    setTimeout(() => { if (pop && !pop.hidden) popInput!.focus({ preventScroll: true }) }, 0)
  }
  function closePop(): void {
    if (!pop || pop.hidden) return
    if (popHosted) { popHosted.close(); return }
    pop.hidden = true
    document.removeEventListener('pointerdown', onOutside, true)
    if (pop.contains(document.activeElement)) scroller.focus({ preventScroll: true })
  }

  function setView(next: ResourceView): void {
    const sortChanged = next.sort !== view.sort
    view = next
    if (sortChanged) {
      cmp = compareRecords(view.sort)
      for (const g of groups.values()) g.items.sort(cmp)
    }
    refilter()
    structureDirty = true
    rowsList.markAllDirty()
    if (pop && !pop.hidden && sortChanged) fillPop()
    changed()
    if (sortChanged) opts.onStateChange?.()
  }

  // ── Records ──
  function setRecords(list: readonly ResourceRecord[]): void {
    records.clear()
    groups.clear()
    closed = []
    active = 0
    for (const r of list) {
      if (r.state === 'deleted') continue
      records.set(r.id, r)
      if (!listed(r)) { closed.push(r); continue }
      const g = groupOf(r.owner)
      g.items.push(r)
      if (abandonedOf(r)) g.ab++
      if (r.owner !== opts.lastOwner) active++
    }
    for (const g of groups.values()) g.items.sort(cmp)
    closed.sort(compareClosed)
    refilter()
    structureDirty = true
    rowsList.markAllDirty()
    closedList.markAllDirty()
    closedDirty = true
    chromeDirty = true
    changed()
  }
  function upsert(r: ResourceRecord): void {
    const old = records.get(r.id)
    if (old && sameRecord(old, r)) return
    if (r.state === 'deleted') { if (old) remove(r.id); return }
    records.set(r.id, r)
    if (old && listed(old) && listed(r) && old.owner === r.owner && cmp(old, r) === 0 && matchesView(old, view) === matchesView(r, view)) {
      // Same place: the record is swapped in its slot and only its row is redrawn.
      const g = groups.get(r.owner)!
      const i = findSorted(g.items, old, cmp)
      if (i >= 0) g.items[i] = r
      const shown = matchesView(r, view)
      tally(g, old, -1, shown)
      tally(g, r, 1, shown)
      if (g.shown !== g.items) { const j = findSorted(g.shown, old, cmp); if (j >= 0) g.shown[j] = r }
      rowsList.markDirty(`r:${r.id}`)
      rowsList.markDirty(`g:${r.owner}`)
      if (detailOf === r.id) { detailBar.title.textContent = r.title; paintCrumb() }
      changed()
      return
    }
    if (old && !listed(old) && !listed(r) && compareClosed(old, r) === 0) {
      const i = findSorted(closed, old, compareClosed)
      if (i >= 0) closed[i] = r
      closedList.markDirty(`c:${r.id}`)
      closedDirty = true
      schedule()
      return
    }
    if (old) unplace(old)
    place(r)
    rowsList.markDirty(`r:${r.id}`)
    closedList.markDirty(`c:${r.id}`)
    structureDirty = true
    if (detailOf === r.id) { detailBar.title.textContent = r.title; paintCrumb() }
    changed()
  }
  function remove(id: string): void {
    const old = records.get(id)
    if (!old) return
    records.delete(id)
    unplace(old)
    structureDirty = true
    changed()
  }
  function setCounts(c: PadCounts): void { counts = { ...c } }
  async function refreshCounts(): Promise<void> {
    try {
      setCounts(await opts.adapter.counts())
    } catch (e) {
      say(e)
    }
  }
  function setRequests(list: readonly PadRequest[]): void {
    requests = groupRequests(list, kinds)
    const next = requestOwners(list)
    let moved = next.size !== asking.size
    for (const o of next) if (!asking.has(o)) { moved = true; rowsList.markDirty(`g:${o}`) }
    for (const o of asking) {
      if (next.has(o)) continue
      moved = true
      rowsList.markDirty(`g:${o}`)
      // The request is over: the group goes back to how she keeps it (folded by default), and opens by itself on the next one.
      folded.delete(o)
    }
    if (moved) { asking = next; structureDirty = true; listDirty = true }
    chromeDirty = true
    requestsDirty = true
    schedule()
  }
  function restyleRows(): void {
    rowsList.markAllDirty()
    changed()
  }
  function relabel(owner: string): void {
    // Closed rows carry the owner's name too: the ones in view take it at the next frame.
    closedList.markAllDirty()
    closedDirty = true
    requestsDirty = true
    const g = groups.get(owner)
    if (!g) { schedule(); return }
    const name = nameOf(owner)
    if (name === g.name) { schedule(); return }
    g.name = name
    structureDirty = true
    rowsList.markDirty(`g:${owner}`)
    changed()
  }

  return {
    element: root,
    setRecords,
    upsert,
    remove,
    setCounts,
    refreshCounts,
    setRequests,
    relabel,
    refreshGroup(owner) { if (!groups.has(owner)) return; rowsList.markDirty(`g:${owner}`); listDirty = true; schedule() },
    expand(owner) { if (!ownerOpen(owner)) toggleGroup(owner) },
    reveal(id) {
      const r = records.get(id)
      if (!r || !listed(r)) return
      if (mode !== 'list') back()
      if (!ownerOpen(r.owner) && !isFiltering(view)) toggleGroup(r.owner)
      if (isFiltering(view) && !matchesView(r, view)) setView({ ...view, text: '' })
      rebuild()
      const g = groups.get(r.owner)!
      const at = order.indexOf(g)
      const i = at < 0 ? -1 : findSorted(g.shown, r, cmp)
      if (i < 0) return
      const row = prefix[at]! + 1 + i
      rowsList.setScrollTop(rowsList.layout.top(row) - Math.max(0, (rowsList.viewport - rowHeight) / 2))
      flashKey = `r:${id}`
      changed()
    },
    restyleRows,
    openDetail,
    detailId: () => detailOf,
    openClosed: () => openClosed(),
    openRequests,
    back,
    menuEntries: () => [{
      id: opts.filterId ?? 'resource-pad.filter', icon: 'funnel', label: FILTER_LABEL, checked: !viewIsDefault(view, defaultSort),
      run: () => openPop(),
    }, ...(canClose() && mode === 'list' && abShown > 0 ? [{
      id: 'resource-pad.clean', icon: 'broom', label: cleanLabel(abShown), danger: true, pin: 'highlight' as const,
      tip: 'Fecha os abandonados de todos os agentes (terminaram, caíram ou o prazo venceu), dentro do filtro; nada em uso ou livre',
      run: () => { void cleanAll() },
    }] : [])],
    groupMenuEntries: owner => (canClose() && groups.has(owner) && owner !== opts.lastOwner
      ? [{ id: 'resource-pad.close-all', icon: 'x', label: CLOSE_ALL, danger: true, dynamic: true, run: () => { void closeAll(owner) } }]
      : []),
    closeItem,
    cleanOwner,
    closeAll,
    cleanAll,
    confirm: spec => confirmBox.ask(spec),
    undo: takeUndo,
    undoText: () => undoSlot.text(),
    focus() {
      const target = mode === 'detail' ? (opts.setCrumb ? detailSection : detailBar.back)
        : mode === 'closed' ? (opts.setCrumb ? closedSection : closedBar.back)
          : mode === 'requests' ? (opts.setCrumb ? requestsSection : requestsBar.back) : scroller
      target.focus({ preventScroll: true })
    },
    setVisible(v) {
      if (visible === v) return
      visible = v
      if (!v) { if (frame) { cancelAnimationFrame(frame); frame = 0 } closePop(); return }
      // A scroller that was out of the layout forgets its position: it goes back to the one the list kept (a write only).
      if (mode === 'list') rowsList.setScrollTop(rowsList.scrollTop)
      else if (mode === 'closed') closedList.setScrollTop(closedList.scrollTop)
      listDirty = true
      if (mode === 'closed') closedDirty = true
      if (mode === 'requests') requestsDirty = true
      chromeDirty = true
      schedule()
    },
    serialize: () => ({ expanded: [...expanded], folded: [...folded], sort: view.sort }),
    testView(resetStats) {
      const out: ResourcePadTestView = {
        mode,
        rows: rowsList.size,
        visible: rowsList.shown(),
        viewport: rowsList.viewport,
        scrollTop: rowsList.scrollTop,
        keys: rowsList.keys(),
        expanded: [...expanded],
        header: contextNow ?? '',
        footer: foot.hidden ? '' : `${CLOSED_TITLE} ${closed.length} · ${footFade.textContent ?? ''}`,
        closed: closed.length,
        closedRows: closedList.size,
        closedVisible: closedList.shown(),
        closedScrollTop: closedList.scrollTop,
        strip: strip.hidden ? '' : stripText.textContent ?? '',
        requests: requests.map(g => ({
          kind: g.kind.id, title: requestGroupTitle(g.kind), count: g.count, batch: g.kind.batch ?? '',
          rows: g.rows.map(r => ({ title: r.title, sub: requestDetail(r, opts.ownerLabel), act: requestAct(g.kind, r) ?? '', ids: [...r.ids] })),
        })),
        crumb: crumbNow,
        counts: { ...counts },
        stats: { ...stats },
      }
      if (resetStats) { stats.renders = 0; stats.created = 0; stats.bound = 0; stats.moved = 0; stats.released = 0 }
      return out
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      clearTimeout(flashTimer)
      closePop()
      confirmBox.dismiss()
      undoSlot.dispose()
      resize.disconnect()
      scroller.removeEventListener('scroll', onScroll)
      closedScroller.removeEventListener('scroll', onClosedScroll)
      disposeDetail()
      if (crumbNow !== undefined) opts.setCrumb?.(undefined)
      rowsList.dispose()
      closedList.dispose()
      root.remove()
    },
  }
}

