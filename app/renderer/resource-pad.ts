// The mold of the agent-resources pads (Browser, Computador, Processos adopt it): one header with the lifecycle's counts and
// the space used, sort and filter behind ONE icon; the resources grouped by agent (collapsed by default, a summary each,
// active first inside, "Liberar" sends a group's closed ones to the reserve); a virtual list; a detail view inside the pad
// (the adopting pad draws it) with "← voltar" and Esc, back where the list was; and the footer's "Lixeira" (the reserve:
// Restaurar, Esvaziar agora with an inline confirm). Rules and texts in resource-pad-rules.ts; the pad's own API behind a
// ResourceAdapter.
//
// What it costs (mind: a tela leve do tether):
//   - the DOM holds the rows in view plus a small overscan, never the list: rows have fixed heights (a record's row, a group's
//     header), so the window is arithmetic over the groups' sizes (resource-pad-rules.ts groupedLayout, windowIn, prefixOf,
//     locate), with no row measured;
//   - a change redraws its own row, found by key: a record that keeps its place only marks its row dirty; one that moves
//     changes the groups' sorted arrays by binary search (no scan of the list, no serialization of it), and the rows in view
//     slide by a transform;
//   - changes in a burst land in one frame (one requestAnimationFrame, only while something is pending); while the pad is
//     hidden or another view covers the list, changes only update the model, and the list pays once when it shows again;
//   - the only layout read is the scroller's scrollTop inside its own scroll event; the viewport's height comes from the
//     ResizeObserver's entry. Clicks are delegated (one listener per list, none per row).
import { icon } from './icons.ts'
import {
  BACK, CANCEL, compareGroups, compareRecords, DEFAULT_SORTS, DEFAULT_WORDS, EMPTY_CONFIRM, EMPTY_NOW, emptyQuestion, findSorted, groupSummary,
  headerText, insertSorted, isFiltering, LIST_EMPTY, LIST_NO_MATCH, locate, matchesView, type PadCounts, prefixOf, RELEASE, RELEASE_TITLE,
  releasableIds, removeSorted, type ResourceAdapter, type ResourceRecord, type ResourceShow, type ResourceSort, type ResourceView,
  type ResourceWords, RESTORE, groupedLayout, type RowLayout, sameRecord, shortTime, shownRows, TRASH_EMPTY, TRASH_LABEL, trashButtonText,
  uniformLayout, viewIsDefault, windowIn,
} from './resource-pad-rules.ts'

export const ROW_HEIGHT = 28
export const OVERSCAN = 6
/** Detached rows kept for reuse, per kind. */
const POOL_MAX = 48
/** How long a revealed row stays lit. */
const FLASH_MS = 1200

export interface ResourcePadOptions {
  adapter: ResourceAdapter
  /** The agent's name for a group's header. */
  ownerLabel(owner: string): string
  /** The adopting pad's detail of a record, drawn into `host` (emptied before each open); the result is disposed on back. */
  renderDetail(record: ResourceRecord, host: HTMLElement): { dispose(): void } | void
  /**
   * The pad's own gesture on a row (a click, Enter; `target` is what was clicked, a button of the pad's row content included,
   * null for Enter): true when the pad handled it (the Browser goes to an open tab, reopens a closed one, closes one); otherwise
   * the mold opens the record's detail.
   */
  onActivate?(record: ResourceRecord, target: EventTarget | null): boolean
  /**
   * The pad's own content after a default record row (the Browser's "Reabrir", "✕", "⋯"): its buttons are plain, their clicks
   * reach onActivate with the button as `target` (one listener per list). `bind` runs only for new or changed rows.
   */
  itemExtra?: { create(): HTMLElement; bind(content: HTMLElement, record: ResourceRecord): void }
  /** The pad's own content in a group's header, after the summary (the Browser's "⋯"). Called only for new or changed headers. */
  groupExtra?: { create(): HTMLElement; bind(content: HTMLElement, group: { owner: string; active: number; closed: number }): void }
  /** The pad's own gesture on a group's header (`target`: what was clicked): true when handled; otherwise the group folds. */
  onGroupActivate?(owner: string, target: EventTarget | null): boolean
  /** The owner whose group always comes first (the Browser's "Com você", the Processos' "Pedem atenção"). */
  firstOwner?: string
  /** Whether a group offers "Liberar" (default: any group with closed records). */
  canRelease?(owner: string): boolean
  /** The sorts the filter icon offers, the first one the default (default: most recent, name). */
  sorts?: readonly { id: ResourceSort; label: string }[]
  /** What the list says when there is nothing at all (default: LIST_EMPTY). */
  emptyText?: string
  /** The pad's words for each state ('aberta/abertas'...). */
  words?: Partial<ResourceWords>
  /** The pad's own row content (default: a state dot, title, address, badge and time). Called only for new or changed rows. */
  row?: { create(): HTMLElement; bind(content: HTMLElement, record: ResourceRecord): void; dispose?(content: HTMLElement): void }
  /** What serialize() returned last time. */
  initial?: unknown
  /** The state serialize() gives changed (a group opened, the sort): the adopting pad persists. */
  onStateChange?(): void
  /** Extra class on the root (the pad's own styles). */
  className?: string
  rowHeight?: number
  /** A group's header, when it is not as tall as a record's row (Processos: rows of five lines, headers of one). */
  groupHeight?: number
  overscan?: number
}

export interface ResourcePadStats { renders: number; created: number; bound: number; moved: number; released: number }

export interface ResourcePadTestView {
  mode: 'list' | 'detail' | 'trash'
  /** Rows in the list's DOM / rows the viewport can show. */
  rows: number
  visible: number
  viewport: number
  scrollTop: number
  keys: string[]
  expanded: string[]
  header: string
  trashRows: number
  stats: ResourcePadStats
}

export interface ResourcePad {
  readonly element: HTMLElement
  /** The whole list again (the first load, a reconnection). Reserved records are left out: they live in the Lixeira. */
  setRecords(list: readonly ResourceRecord[]): void
  /** One record new or changed (a record that became `deleted` leaves the list). Nothing happens when it shows the same. */
  upsert(record: ResourceRecord): void
  remove(id: string): void
  /** The header's numbers (from the pad's own `resources` event). */
  setCounts(counts: PadCounts): void
  /** Asks the adapter for the numbers. */
  refreshCounts(): Promise<void>
  /** The agent's name changed. */
  relabel(owner: string): void
  /** Opens an agent's group (the Browser's "Ver guias do ‹agente›"); nothing when it is open already. */
  expand(owner: string): void
  /** Brings a record's row into view (its group opened, the list back from the detail or the Lixeira), focused and lit a moment. */
  reveal(id: string): void
  openDetail(id: string): void
  /** The record the detail shows, if open. */
  detailId(): string | undefined
  openTrash(): Promise<void>
  /** From the detail or the Lixeira back to the list, where it was. */
  back(): void
  focus(): void
  setVisible(visible: boolean): void
  serialize(): { expanded: string[]; sort: ResourceSort; show: ResourceShow }
  testView(resetStats?: boolean): ResourcePadTestView
  dispose(): void
}

type RowKind = 'group' | 'item' | 'trash'
type RowEl = HTMLElement & { _i?: number; _top?: number; _kind?: RowKind; _key?: string }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

interface VirtualSource {
  count(): number
  keyAt(i: number): string
  kindAt(i: number): RowKind
  create(kind: RowKind): RowEl
  bind(row: RowEl, i: number): void
  /** A row the list lets go of for good (past the pool, or the list disposed): what its content holds is released. */
  drop?(row: RowEl): void
}

/** A virtual list of fixed-height rows inside `scroller`, keyed: a row is created or bound only when it enters or changes. */
class VirtualRows {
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

interface Group { owner: string; name: string; items: ResourceRecord[]; shown: ResourceRecord[]; active: number; closed: number }

type Mode = 'list' | 'detail' | 'trash'

export function createResourcePad(opts: ResourcePadOptions): ResourcePad {
  const words: ResourceWords = { ...DEFAULT_WORDS, ...opts.words }
  const rowHeight = opts.rowHeight ?? ROW_HEIGHT
  const overscan = opts.overscan ?? OVERSCAN
  const initial = (opts.initial && typeof opts.initial === 'object' ? opts.initial : {}) as { expanded?: unknown; sort?: unknown; show?: unknown }
  const sorts = opts.sorts?.length ? opts.sorts : DEFAULT_SORTS
  const defaultSort = sorts[0]!.id
  const stats: ResourcePadStats = { renders: 0, created: 0, bound: 0, moved: 0, released: 0 }

  // ── Model ──
  const records = new Map<string, ResourceRecord>()
  const groups = new Map<string, Group>()
  const expanded = new Set<string>(Array.isArray(initial.expanded) ? initial.expanded.filter((x): x is string => typeof x === 'string') : [])
  let view: ResourceView = {
    sort: sorts.find(s => s.id === initial.sort)?.id ?? defaultSort,
    show: initial.show === 'active' || initial.show === 'closed' ? initial.show : 'all',
    text: '',
  }
  let cmp = compareRecords(view.sort)
  let order: Group[] = []
  let prefix: number[] = [0]
  let structureDirty = true
  let counts: PadCounts = { active: 0, closed: 0, reserved: 0 }
  let trash: ResourceRecord[] = []

  // ── View state ──
  let mode: Mode = 'list'
  let visible = true
  let disposed = false
  let frame = 0
  let headerDirty = true
  let listDirty = true
  let trashDirty = false
  let savedScroll = 0
  let detailOf: string | undefined
  let detailHandle: { dispose(): void } | void
  let confirming = false
  let flashKey: string | undefined
  let flashTimer: ReturnType<typeof setTimeout> | undefined

  // ── DOM ──
  const root = el('div', `rpad${opts.className ? ` ${opts.className}` : ''}`)
  root.dataset.mode = 'list'
  const groupHeight = opts.groupHeight ?? rowHeight
  root.style.setProperty('--rpad-row', `${rowHeight}px`)
  root.style.setProperty('--rpad-group', `${groupHeight}px`)
  const listSection = el('div', 'rpad-list')
  const head = el('div', 'rpad-head')
  const countsEl = el('span', 'rpad-counts')
  const filterBtn = el('button', 'rpad-icon rpad-filter')
  filterBtn.type = 'button'
  filterBtn.title = 'Ordenar e filtrar'
  filterBtn.setAttribute('aria-label', 'Ordenar e filtrar')
  filterBtn.setAttribute('aria-haspopup', 'true')
  filterBtn.append(icon('funnel'))
  head.append(countsEl, filterBtn)
  const scroller = el('div', 'rpad-scroller')
  scroller.tabIndex = 0
  scroller.setAttribute('role', 'list')
  const emptyEl = el('div', 'rpad-empty')
  emptyEl.hidden = true
  const foot = el('div', 'rpad-foot')
  const trashBtn = el('button', 'rpad-trash-btn')
  trashBtn.type = 'button'
  const trashText = el('span', 'rpad-trash-text', TRASH_LABEL)
  trashBtn.append(icon('trash'), trashText)
  const note = el('span', 'rpad-note')
  foot.append(trashBtn, note)
  listSection.append(head, scroller, emptyEl, foot)

  const detailSection = el('div', 'rpad-detail')
  const detailBar = el('div', 'rpad-bar')
  const detailBack = el('button', 'rpad-back', BACK)
  detailBack.type = 'button'
  const detailTitle = el('span', 'rpad-bar-title')
  detailBar.append(detailBack, detailTitle)
  const detailBody = el('div', 'rpad-detail-body')
  detailSection.append(detailBar, detailBody)

  const trashSection = el('div', 'rpad-trash')
  const trashBar = el('div', 'rpad-bar')
  const trashBack = el('button', 'rpad-back', BACK)
  trashBack.type = 'button'
  const trashTitle = el('span', 'rpad-bar-title', TRASH_LABEL)
  const emptyBtn = el('button', 'rpad-btn rpad-empty-now', EMPTY_NOW)
  emptyBtn.type = 'button'
  const confirmEl = el('span', 'rpad-confirm')
  confirmEl.hidden = true
  const confirmText = el('span', 'rpad-confirm-text')
  const confirmYes = el('button', 'rpad-btn rpad-danger', EMPTY_CONFIRM)
  confirmYes.type = 'button'
  const confirmNo = el('button', 'rpad-btn', CANCEL)
  confirmNo.type = 'button'
  confirmEl.append(confirmText, confirmYes, confirmNo)
  trashBar.append(trashBack, trashTitle, emptyBtn, confirmEl)
  const trashScroller = el('div', 'rpad-scroller')
  trashScroller.setAttribute('role', 'list')
  const trashEmpty = el('div', 'rpad-empty', TRASH_EMPTY)
  trashEmpty.hidden = true
  trashSection.append(trashBar, trashScroller, trashEmpty)
  root.append(listSection, detailSection, trashSection)

  // ── Groups ──
  const isOpen = (g: Group): boolean => expanded.has(g.owner) || view.text.trim() !== ''
  const filtering = (): boolean => isFiltering(view)

  function groupOf(owner: string): Group {
    let g = groups.get(owner)
    if (!g) {
      g = { owner, name: opts.ownerLabel(owner), items: [], shown: [], active: 0, closed: 0 }
      g.shown = g.items
      groups.set(owner, g)
    }
    return g
  }
  function addToGroup(r: ResourceRecord): void {
    const g = groupOf(r.owner)
    insertSorted(g.items, r, cmp)
    if (g.shown !== g.items && matchesView(r, view)) insertSorted(g.shown, r, cmp)
    if (r.state === 'active') g.active++
    else g.closed++
    rowsList.markDirty(`g:${g.owner}`)
  }
  function removeFromGroup(r: ResourceRecord): void {
    const g = groups.get(r.owner)
    if (!g) return
    if (removeSorted(g.items, r, cmp) < 0) return
    if (g.shown !== g.items) removeSorted(g.shown, r, cmp)
    if (r.state === 'active') g.active--
    else g.closed--
    if (g.items.length === 0) groups.delete(g.owner)
    else rowsList.markDirty(`g:${g.owner}`)
  }
  function refilter(): void {
    const on = filtering()
    for (const g of groups.values()) g.shown = on ? g.items.filter(r => matchesView(r, view)) : g.items
  }
  function rebuild(): void {
    if (!structureDirty) return
    structureDirty = false
    const on = filtering()
    order = []
    for (const g of groups.values()) if (!on || g.shown.length > 0) order.push(g)
    const first = opts.firstOwner
    order.sort(first === undefined ? compareGroups : (a, b) => (b.owner === first ? 1 : 0) - (a.owner === first ? 1 : 0) || compareGroups(a, b))
    prefix = prefixOf(order.map(g => 1 + (isOpen(g) ? g.shown.length : 0)))
  }

  // ── Rows ──
  function createGroupRow(): RowEl {
    const row = el('div', 'rpad-row rpad-group') as RowEl
    row.setAttribute('role', 'button')
    row.tabIndex = -1
    const caret = el('span', 'rpad-caret')
    caret.append(icon('caret-right'))
    const release = el('button', 'rpad-btn rpad-release', RELEASE)
    release.type = 'button'
    release.title = RELEASE_TITLE
    row.append(caret, el('span', 'rpad-owner'), el('span', 'rpad-summary'))
    if (opts.groupExtra) row.append(opts.groupExtra.create())
    row.append(release)
    return row
  }
  function bindGroupRow(row: RowEl, g: Group): void {
    const open = isOpen(g)
    row.classList.toggle('is-open', open)
    row.setAttribute('aria-expanded', String(open))
    const [, owner, summary, extra] = row.children as unknown as HTMLElement[]
    owner!.textContent = g.name
    summary!.textContent = groupSummary(g.active, g.closed, words)
    if (opts.groupExtra) opts.groupExtra.bind(extra!, { owner: g.owner, active: g.active, closed: g.closed })
    ;(row.lastElementChild as HTMLButtonElement).hidden = g.closed === 0 || opts.canRelease?.(g.owner) === false
  }
  function createItemRow(): RowEl {
    const row = el('div', 'rpad-row rpad-item') as RowEl
    row.setAttribute('role', 'listitem')
    row.tabIndex = -1
    if (opts.row) row.append(opts.row.create())
    else row.append(el('span', 'rpad-dot'), el('span', 'rpad-title'), el('span', 'rpad-sub'), el('span', 'rpad-badge'), el('span', 'rpad-when'))
    if (!opts.row && opts.itemExtra) row.append(opts.itemExtra.create())
    return row
  }
  function bindItemRow(row: RowEl, r: ResourceRecord): void {
    if (row.dataset.state !== r.state) row.dataset.state = r.state
    if (opts.row) { opts.row.bind(row.firstElementChild as HTMLElement, r); return }
    const [, title, sub, badge, when, extra] = row.children as unknown as HTMLElement[]
    title!.textContent = r.title
    title!.title = r.title
    sub!.textContent = r.sub ?? ''
    badge!.textContent = r.badge ?? ''
    when!.textContent = shortTime(r.at, Date.now())
    if (opts.itemExtra) opts.itemExtra.bind(extra!, r)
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

  const trashSource: VirtualSource = {
    count: () => trash.length,
    keyAt: i => `t:${trash[i]!.id}`,
    kindAt: () => 'trash',
    create() {
      const row = el('div', 'rpad-row rpad-item rpad-reserved') as RowEl
      row.setAttribute('role', 'listitem')
      const restore = el('button', 'rpad-btn rpad-restore', RESTORE)
      restore.type = 'button'
      row.append(el('span', 'rpad-title'), el('span', 'rpad-sub'), el('span', 'rpad-when'), restore)
      return row
    },
    bind(row, i) {
      const r = trash[i]!
      const [title, sub, when, restore] = row.children as unknown as HTMLElement[]
      title!.textContent = r.title
      title!.title = r.title
      sub!.textContent = opts.ownerLabel(r.owner)
      when!.textContent = shortTime(r.at, Date.now())
      ;(restore as HTMLButtonElement).disabled = false
    },
  }
  const trashList = new VirtualRows(trashScroller, trashSource, uniformLayout(rowHeight), overscan, stats)

  // ── Frame ──
  function schedule(): void {
    if (frame || disposed || !visible) return
    frame = requestAnimationFrame(flush)
  }
  function flush(): void {
    frame = 0
    if (disposed || !visible) return
    if (headerDirty) {
      headerDirty = false
      const text = headerText(counts, words)
      if (countsEl.textContent !== text) countsEl.textContent = text
      const t = trashButtonText(counts.reserved)
      if (trashText.textContent !== t) trashText.textContent = t
      filterBtn.classList.toggle('is-on', !viewIsDefault(view, defaultSort))
    }
    if (mode === 'list' && listDirty) {
      listDirty = false
      rebuild()
      rowsList.render()
      const none = order.length === 0
      if (emptyEl.hidden !== !none) emptyEl.hidden = !none
      if (none) emptyEl.textContent = groups.size > 0 ? LIST_NO_MATCH : opts.emptyText ?? LIST_EMPTY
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
    if (mode === 'trash' && trashDirty) {
      trashDirty = false
      trashList.render()
      trashEmpty.hidden = trash.length > 0
      emptyBtn.disabled = trash.length === 0
    }
  }
  const changed = (): void => { listDirty = true; schedule() }

  // ── Scroll and size ──
  const onScroll = (): void => { rowsList.scrollTop = scroller.scrollTop; changed() }
  const onTrashScroll = (): void => { trashList.scrollTop = trashScroller.scrollTop; trashDirty = true; schedule() }
  scroller.addEventListener('scroll', onScroll, { passive: true })
  trashScroller.addEventListener('scroll', onTrashScroll, { passive: true })
  // A hidden section reports 0: the last real height stays, so the list never draws empty while it shows again.
  const resize = new ResizeObserver(entries => {
    for (const e of entries) {
      const h = e.contentRect.height
      if (h <= 0) continue
      if (e.target === scroller && h !== rowsList.viewport) { rowsList.viewport = h; changed() }
      if (e.target === trashScroller && h !== trashList.viewport) { trashList.viewport = h; trashDirty = true; schedule() }
    }
  })
  resize.observe(scroller)
  resize.observe(trashScroller)

  // ── Gestures ──
  function setMode(next: Mode): void {
    mode = next
    root.dataset.mode = next
  }
  function toggleGroup(owner: string): void {
    if (expanded.has(owner)) expanded.delete(owner)
    else expanded.add(owner)
    structureDirty = true
    rowsList.markDirty(`g:${owner}`)
    changed()
    opts.onStateChange?.()
  }
  async function release(owner: string, button: HTMLButtonElement): Promise<void> {
    const g = groups.get(owner)
    if (!g) return
    const ids = releasableIds(g.items)
    if (ids.length === 0) return
    button.disabled = true
    try {
      await opts.adapter.release(owner, ids)
      await refreshCounts()
    } catch (e) {
      say(e)
    } finally {
      button.disabled = false
    }
  }
  function say(e: unknown): void { note.textContent = `Não deu: ${e instanceof Error ? e.message : String(e)}` }

  function openDetail(id: string): void {
    const r = records.get(id)
    if (!r) return
    closePop()
    if (mode === 'list') savedScroll = rowsList.scrollTop
    disposeDetail()
    detailOf = id
    detailTitle.textContent = r.title
    detailBody.replaceChildren()
    setMode('detail')
    detailHandle = opts.renderDetail(r, detailBody)
    detailBack.focus({ preventScroll: true })
  }
  function disposeDetail(): void {
    const h = detailHandle
    detailHandle = undefined
    detailOf = undefined
    if (h) h.dispose()
  }
  async function openTrash(): Promise<void> {
    closePop()
    if (mode === 'list') savedScroll = rowsList.scrollTop
    disposeDetail()
    setConfirm(false)
    setMode('trash')
    trashBack.focus({ preventScroll: true })
    try {
      trash = await opts.adapter.reserved()
    } catch (e) {
      trash = []
      say(e)
    }
    if (disposed || mode !== 'trash') return
    trashList.markAllDirty()
    trashList.setScrollTop(0)
    trashDirty = true
    schedule()
  }
  function back(): void {
    if (mode === 'list') return
    const from = detailOf
    disposeDetail()
    setConfirm(false)
    setMode('list')
    rebuild()
    // The rows in view stayed mounted under the hidden section: the scroll goes back to where it was and the window is the
    // same, so the first frame already shows the list (changes that came meanwhile land in the next one).
    rowsList.setScrollTop(savedScroll)
    changed()
    const row = from ? rowsList.rowOf(`r:${from}`) : undefined
    ;(row ?? scroller).focus({ preventScroll: true })
  }
  function setConfirm(on: boolean): void {
    confirming = on
    confirmEl.hidden = !on
    emptyBtn.hidden = on
    if (on) confirmText.textContent = emptyQuestion(trash.length, words)
  }
  async function emptyNow(): Promise<void> {
    confirmYes.disabled = true
    try {
      await opts.adapter.emptyReserved()
      trash = []
      trashList.markAllDirty()
      trashDirty = true
      // The confirm held the focus: it goes to "← voltar", so Esc still works.
      setConfirm(false)
      trashBack.focus({ preventScroll: true })
      await refreshCounts()
      schedule()
    } catch (e) {
      say(e)
    } finally {
      confirmYes.disabled = false
    }
  }
  async function restore(id: string, button: HTMLButtonElement): Promise<void> {
    button.disabled = true
    try {
      if (await opts.adapter.restore(id)) {
        const i = trash.findIndex(r => r.id === id)
        if (i >= 0) trash.splice(i, 1)
        // The row (and the button that held the focus) leaves at the next frame: the focus goes to "← voltar", so Esc still works.
        trashBack.focus({ preventScroll: true })
        trashDirty = true
        schedule()
        await refreshCounts()
      }
    } catch (e) {
      say(e)
    } finally {
      button.disabled = false
    }
  }

  // One listener per list: the row says what it is by its key.
  function activate(row: RowEl, target: EventTarget | null): void {
    const key = row._key ?? ''
    if (key.startsWith('g:')) {
      const owner = key.slice(2)
      const releaseBtn = (target as Element | null)?.closest?.('.rpad-release') as HTMLButtonElement | null
      if (releaseBtn) void release(owner, releaseBtn)
      else if (!opts.onGroupActivate?.(owner, target)) toggleGroup(owner)
    } else if (key.startsWith('r:')) {
      const r = records.get(key.slice(2))
      if (r && opts.onActivate?.(r, target)) return
      openDetail(key.slice(2))
    }
  }
  scroller.addEventListener('click', e => {
    const row = (e.target as Element).closest('.rpad-row') as RowEl | null
    if (row) activate(row, e.target)
  })
  scroller.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    const row = (e.target as Element).closest('.rpad-row') as RowEl | null
    if (!row || (e.target as Element).closest('button')) return
    e.preventDefault()
    activate(row, null)
  })
  trashScroller.addEventListener('click', e => {
    const btn = (e.target as Element).closest('.rpad-restore') as HTMLButtonElement | null
    const row = btn?.closest('.rpad-row') as RowEl | null
    if (btn && row?._key) void restore(row._key.slice(2), btn)
  })
  trashBtn.addEventListener('click', () => { void openTrash() })
  detailBack.addEventListener('click', back)
  trashBack.addEventListener('click', back)
  emptyBtn.addEventListener('click', () => { setConfirm(true); confirmNo.focus({ preventScroll: true }) })
  confirmNo.addEventListener('click', () => { setConfirm(false); emptyBtn.focus({ preventScroll: true }) })
  confirmYes.addEventListener('click', () => { void emptyNow() })
  root.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return
    if (pop && !pop.hidden) { closePop(); filterBtn.focus({ preventScroll: true }) }
    else if (confirming) { setConfirm(false); emptyBtn.focus({ preventScroll: true }) }
    else if (mode !== 'list') back()
    else return
    e.preventDefault()
    e.stopPropagation()
  })

  // ── The one filter icon ──
  let pop: HTMLDivElement | undefined
  let popInput: HTMLInputElement | undefined
  const onOutside = (e: PointerEvent): void => {
    if (pop && !pop.contains(e.target as Node) && !filterBtn.contains(e.target as Node)) closePop()
  }
  function radio(label: string, on: boolean, pick: () => void): HTMLButtonElement {
    const b = el('button', 'rpad-opt', label)
    b.type = 'button'
    b.setAttribute('role', 'radio')
    b.setAttribute('aria-checked', String(on))
    b.addEventListener('click', pick)
    return b
  }
  function fillPop(): void {
    if (!pop) return
    // A choice redrawn under the keyboard keeps it (else the focus falls to the body and Esc no longer reaches the pad).
    const had = document.activeElement
    const kept = had instanceof HTMLElement && had.classList.contains('rpad-opt') && pop.contains(had)
      ? `${had.closest('.rpad-pop-group')?.getAttribute('aria-label') ?? ''}${had.textContent ?? ''}` : undefined
    const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
    const shows: [ResourceShow, string][] = [['all', 'Tudo'], ['active', cap(words.active[1])], ['closed', cap(words.closed[1])]]
    const group = (title: string, rows: HTMLButtonElement[]): HTMLDivElement => {
      const g = el('div', 'rpad-pop-group')
      g.setAttribute('role', 'radiogroup')
      g.setAttribute('aria-label', title)
      g.append(el('div', 'rpad-pop-label', title), ...rows)
      return g
    }
    pop.replaceChildren(
      popInput!,
      group('Ordenar', sorts.map(({ id, label }) => radio(label, view.sort === id, () => setView({ ...view, sort: id })))),
      group('Mostrar', shows.map(([s, label]) => radio(label, view.show === s, () => setView({ ...view, show: s })))),
    )
    if (kept !== undefined) {
      for (const b of pop.querySelectorAll<HTMLElement>('.rpad-opt')) {
        if (`${b.closest('.rpad-pop-group')?.getAttribute('aria-label') ?? ''}${b.textContent ?? ''}` === kept) { b.focus({ preventScroll: true }); break }
      }
    }
  }
  function openPop(): void {
    if (!pop) {
      // A small panel with a text field and two choices (not a context menu: the core's menu has no field).
      pop = el('div', 'rpad-pop')
      pop.setAttribute('role', 'dialog')
      pop.setAttribute('aria-label', 'Ordenar e filtrar')
      popInput = el('input', 'rpad-q')
      popInput.type = 'search'
      popInput.placeholder = 'Filtrar'
      popInput.addEventListener('input', () => setView({ ...view, text: popInput!.value }))
      head.after(pop)
    }
    fillPop()
    pop.hidden = false
    filterBtn.setAttribute('aria-expanded', 'true')
    document.addEventListener('pointerdown', onOutside, true)
    popInput!.focus({ preventScroll: true })
  }
  function closePop(): void {
    if (!pop || pop.hidden) return
    pop.hidden = true
    filterBtn.setAttribute('aria-expanded', 'false')
    document.removeEventListener('pointerdown', onOutside, true)
  }
  filterBtn.addEventListener('click', () => { if (pop && !pop.hidden) closePop(); else openPop() })

  function setView(next: ResourceView): void {
    const sortChanged = next.sort !== view.sort
    const persisted = sortChanged || next.show !== view.show
    view = next
    if (sortChanged) {
      cmp = compareRecords(view.sort)
      for (const g of groups.values()) g.items.sort(cmp)
    }
    refilter()
    structureDirty = true
    rowsList.markAllDirty()
    headerDirty = true
    if (pop && !pop.hidden && persisted) fillPop()
    changed()
    if (persisted) opts.onStateChange?.()
  }

  // ── Records ──
  function setRecords(list: readonly ResourceRecord[]): void {
    records.clear()
    groups.clear()
    for (const r of list) {
      if (r.state === 'deleted') continue
      records.set(r.id, r)
      const g = groupOf(r.owner)
      g.items.push(r)
      if (r.state === 'active') g.active++
      else g.closed++
    }
    for (const g of groups.values()) g.items.sort(cmp)
    refilter()
    structureDirty = true
    rowsList.markAllDirty()
    changed()
  }
  function upsert(r: ResourceRecord): void {
    const old = records.get(r.id)
    if (old && sameRecord(old, r)) return
    if (r.state === 'deleted') { if (old) remove(r.id); return }
    records.set(r.id, r)
    if (old && old.owner === r.owner && cmp(old, r) === 0 && matchesView(old, view) === matchesView(r, view)) {
      // Same place: the record is swapped in its slot and only its row is redrawn.
      const g = groups.get(r.owner)!
      const i = findSorted(g.items, old, cmp)
      if (i >= 0) g.items[i] = r
      if (g.shown !== g.items) { const j = findSorted(g.shown, old, cmp); if (j >= 0) g.shown[j] = r }
      rowsList.markDirty(`r:${r.id}`)
      if (detailOf === r.id) detailTitle.textContent = r.title
      changed()
      return
    }
    if (old) removeFromGroup(old)
    addToGroup(r)
    rowsList.markDirty(`r:${r.id}`)
    structureDirty = true
    changed()
  }
  function remove(id: string): void {
    const old = records.get(id)
    if (!old) return
    records.delete(id)
    removeFromGroup(old)
    structureDirty = true
    changed()
  }
  function setCounts(c: PadCounts): void {
    counts = { ...c }
    headerDirty = true
    schedule()
  }
  async function refreshCounts(): Promise<void> {
    try {
      setCounts(await opts.adapter.counts())
    } catch (e) {
      say(e)
    }
  }
  function relabel(owner: string): void {
    const g = groups.get(owner)
    if (!g) return
    const name = opts.ownerLabel(owner)
    if (name === g.name) return
    g.name = name
    structureDirty = true
    rowsList.markDirty(`g:${owner}`)
    changed()
  }

  void refreshCounts()

  return {
    element: root,
    setRecords,
    upsert,
    remove,
    setCounts,
    refreshCounts,
    relabel,
    expand(owner) { if (!expanded.has(owner)) toggleGroup(owner) },
    reveal(id) {
      const r = records.get(id)
      if (!r) return
      if (mode !== 'list') back()
      if (!expanded.has(r.owner) && view.text.trim() === '') toggleGroup(r.owner)
      if (filtering() && !matchesView(r, view)) setView({ ...view, show: 'all', text: '' })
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
    openDetail,
    detailId: () => detailOf,
    openTrash,
    back,
    focus() {
      const target = mode === 'detail' ? detailBack : mode === 'trash' ? trashBack : scroller
      target.focus({ preventScroll: true })
    },
    setVisible(v) {
      if (visible === v) return
      visible = v
      if (!v) { if (frame) { cancelAnimationFrame(frame); frame = 0 } closePop(); return }
      // A scroller that was out of the layout forgets its position: it goes back to the one the list kept (a write only).
      if (mode === 'list') rowsList.setScrollTop(rowsList.scrollTop)
      else if (mode === 'trash') trashList.setScrollTop(trashList.scrollTop)
      listDirty = true
      if (mode === 'trash') trashDirty = true
      headerDirty = true
      schedule()
    },
    serialize: () => ({ expanded: [...expanded], sort: view.sort, show: view.show }),
    testView(resetStats) {
      const out: ResourcePadTestView = {
        mode,
        rows: rowsList.size,
        visible: rowsList.shown(),
        viewport: rowsList.viewport,
        scrollTop: rowsList.scrollTop,
        keys: rowsList.keys(),
        expanded: [...expanded],
        header: countsEl.textContent ?? '',
        trashRows: trashList.size,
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
      resize.disconnect()
      scroller.removeEventListener('scroll', onScroll)
      trashScroller.removeEventListener('scroll', onTrashScroll)
      disposeDetail()
      rowsList.dispose()
      trashList.dispose()
      root.remove()
    },
  }
}

