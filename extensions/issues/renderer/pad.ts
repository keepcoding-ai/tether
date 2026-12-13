// The pad "Issues" on the left bar: the list of the open issues (grouped by moment, owner, desk or tag; search and filter chips), the
// closed ones in a view of their own, and an issue opened inside the pad. The data is the daemon's Summary only: no document is held for
// a row, and a closed issue is held only while the person looks at it (the closed view or a search that reaches it).
//
// What it costs (mind: a tela leve do tether; the pad is the mold's way, with its own rows):
//   - a closed pad is not made; a pad made and never shown asks for nothing; the first show reads the open issues once (a page of
//     200 at a time) and later shows read nothing: an event keeps the model, one summary at a time (O(1));
//   - hidden, an event only updates the model and marks the list old; the pad pays when it shows again (one rebuild, one frame);
//   - the list is a window (VirtualRows, fixed heights): the DOM holds the rows in view plus a few; an event of one issue marks the
//     rows that show it (`group|id`, one per group it is in) and a row binds only what changed; the order is rebuilt only when what
//     it depends on changed (the group, the filters, the sort key), never for a change that keeps the issue where it is;
//   - no timer and no polling: "há N min" is computed when a row is bound; the one timer is the pause after typing in a search
//     (one shot, cleared on dispose);
//   - the closed issues (view or search) are read with `keep: false`, so the client's cache never holds them, and they are let go
//     of when the view is left or the search is cleared.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { ContextMenuEntry, PadCrumb, PadHost, PadView } from '../../../app/renderer/ext-api.ts'
import { icon } from '../../../app/renderer/icons.ts'
import { VirtualRows, type ResourcePadStats } from '../../../app/renderer/resource-pad.ts'
import type { RowLayout } from '../../../app/renderer/resource-pad-rules.ts'
import type { Summary } from '../schema.ts'
import { newerSummary } from './doc-rules.ts'
import type { IssueListPage, IssuesClient, ListArgs } from './client.ts'
import { bindRow, createRow, heightOf, type GroupItem, type IssueItem, type MoreItem, type PadItem, type RowEnv } from './pad-rows.ts'
import {
  askWords, BYS, chipName, contextOf, cutOldest, FILTER_WORD, fold, groupsOf, hit, isFiltering, isOpen, momentOf, monthOpen, monthsOf, ORDERS, outcomeOf, parseTerms,
  passes, rowAt, SHUT, sortGroup, stripShows, stripWords, suggest, TOP, topsOf, touchedAt, waitAt, type By, type Filter, type Names, type Order, type Suggestion, type Term,
} from './pad-rules.ts'

/** The agent's mark and name as a list draws it (`bare`: the mark alone, for a group's header). */
export type OwnerChip = (slot: string | undefined, name: string | undefined, bare: boolean) => { key: string; build(): HTMLElement | undefined }

/** An issue shown inside the pad: the pane the extension builds (the tab's own), its visibility and the issue's menu. */
export interface PadDetail {
  setVisible(visible: boolean): void
  dispose(): void
}

/** What the pad asks of the extension. */
export interface PadDeps {
  client: IssuesClient
  desks: { list(): readonly { id: string; name: string }[]; nameOf(id: string): string | undefined; onDidChange(listener: () => void): IDisposable }
  /** The agents: a change of one's name or mark (the slot), and how to draw the mark. */
  agents: { onDidChange(listener: (slot: string) => void): IDisposable; chip: OwnerChip }
  /** Told at the first connection and on every reconnection to tetherd. */
  onConnected?(listener: () => void): IDisposable
  /** The issue as a tab. */
  openTab(id: string): void
  /** The issue's own menu under `opener` (the same rows as the tab's ⋯). */
  menu(id: string, x: number, y: number, opener: HTMLElement): void
  /** The creation gesture ("Nova issue"): the title (asked unless given), the workflow pick, the request. Answers the issue made, or undefined when the person left. */
  create(title?: string): Promise<string | undefined>
  /** The issue inside `host`; `onTitle` is told when its title is read or changes. */
  detail(id: string, host: HTMLElement, onTitle: (title: string) => void): PadDetail
  say(text: string): void
  now(): number
}

const MAX_PAGES = 10
const PAGE = 200
/** The most closed issues a search of the list brings (the closed view pages through the rest). */
const SEARCH_CLOSED = 50
const TYPE_PAUSE_MS = 250

type Mode = 'list' | 'closed' | 'detail'
type Side = 'issues' | 'workflows'
interface Back { mode: Mode; scroll: number; focus: string | undefined; id: string | undefined }
interface Saved { by: By; order: Order; folds: Record<string, boolean>; side: Side }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}
const btn = (className: string, action: string, text?: string, title?: string): HTMLButtonElement => {
  const b = el('button', className, text)
  b.type = 'button'
  b.dataset.a = action
  if (title) { b.title = title; b.setAttribute('aria-label', title) }
  return b
}

/** One window of rows: the scroller, the items in order, where each starts and the index of a key. */
class ListView {
  readonly scroller = el('div', 'ip-scroll')
  readonly rows: VirtualRows
  items: PadItem[] = []
  private tops: number[] = [0]
  private readonly index = new Map<string, number>()
  /** The keys that show an issue, by issue id (a tag puts one issue in several groups). */
  readonly keysOf = new Map<string, string[]>()

  constructor(env: RowEnv, stats: ResourcePadStats) {
    this.scroller.tabIndex = -1
    const layout: RowLayout = {
      total: () => this.tops[this.tops.length - 1]!,
      top: (i) => this.tops[i]!,
      at: (px, count) => Math.min(Math.max(0, count - 1), rowAt(this.tops, px)),
    }
    this.rows = new VirtualRows(this.scroller, {
      count: () => this.items.length, keyAt: (i) => this.items[i]!.key, kindAt: (i) => this.items[i]!.kind,
      create: (kind) => createRow(kind), bind: (row, i) => { bindRow(row, this.items[i]!, env) },
    }, layout, 6, stats)
  }

  set(items: PadItem[]): void {
    this.items = items
    this.tops = topsOf(items.map(heightOf))
    this.index.clear()
    this.keysOf.clear()
    items.forEach((it, i) => {
      this.index.set(it.key, i)
      if (it.kind === 'issue') { const l = this.keysOf.get(it.id); if (l) l.push(it.key); else this.keysOf.set(it.id, [it.key]) }
    })
    this.rows.markAllDirty()
  }
  indexOf(key: string): number | undefined { return this.index.get(key) }
  topOf(i: number): number { return this.tops[i] ?? 0 }
  clear(): void { this.set([]); this.rows.render() }
  dispose(): void { this.rows.dispose(); this.scroller.remove() }
}

export class IssuesPad implements PadView {
  readonly element = el('div', 'ip-pad')
  private readonly host: PadHost
  private readonly deps: PadDeps
  private visible = false
  private disposed = false
  private readonly subs: IDisposable[] = []

  // ---- the model: the open issues, by id, and what the strip and the bar say, kept per event
  private readonly open = new Map<string, Summary>()
  private loaded = false
  private loading = false
  private readonly pending = new Map<string, Summary | undefined>()
  private tally = { n: 0, q: 0, d: 0 }
  /** What the order of an issue depends on, to know when an event moves it. */
  private readonly sigs = new Map<string, string>()
  /** How many closed issues there are (a count from the daemon, not a list). */
  private closedTotal = 0
  /** The owners' marks as last drawn, by slot: an agent that changes name or mark redraws the rows it owns. */
  private readonly ownerKeys = new Map<string, string>()

  // ---- what the person set (saved: by, order, folds, side) and what lasts a visit (the search, the filters)
  private by: By
  private order: Order
  private folds: Record<string, boolean>
  private side: Side
  private q = ''
  private filters: Filter[] = []
  private qfolds: Record<string, boolean> = {}
  private more = false
  /** A search of the list also reaches the closed ones: they are here only while it lasts. */
  private found = new Map<string, Summary>()
  private foundTotal = 0
  private foundSeq = 0
  private foundTimer: ReturnType<typeof setTimeout> | undefined

  // ---- the closed view
  private readonly closed = new Map<string, Summary>()
  private cq = ''
  private cfolds: Record<string, boolean> = {}
  private cnext: string | undefined
  private ctotal = 0
  private cseq = 0
  private ctimer: ReturnType<typeof setTimeout> | undefined
  private cloading = false

  // ---- the views
  private mode: Mode = 'list'
  private readonly stack: Back[] = []
  private detail: PadDetail | undefined
  private detailId: string | undefined
  private detailTitle = ''
  private crumb: string | undefined
  private readonly stats: ResourcePadStats = { renders: 0, created: 0, bound: 0, moved: 0, released: 0 }
  private readonly list: ListView
  private readonly clist: ListView

  private readonly strip = btn('ip-strip', 'strip', undefined, 'Ir para o que espera você')
  private readonly stripText = el('span', 'ip-st-t')
  private readonly top = el('div', 'ip-top')
  private readonly flip = el('span', 'ip-flip')
  private readonly search = el('label', 'ip-srch')
  private readonly input = el('input', 'ip-q')
  private readonly kbd = el('kbd', '', '/')
  private readonly clear = btn('ip-qx', 'clearq', undefined, 'Limpar a busca (Esc)')
  private readonly byBar = el('div', 'ip-by')
  private readonly flt = el('div', 'ip-flt')
  private readonly listBox = el('div', 'ip-list')
  private readonly nil = el('div', 'ip-nil')
  private readonly foot = btn('ip-foot', 'closed')
  private readonly footCount = el('span', 'ip-gn')
  private readonly closedBox = el('div', 'ip-closed')
  private readonly cinput = el('input', 'ip-q')
  private readonly cclear = btn('ip-qx', 'clearc', undefined, 'Limpar a busca (Esc)')
  private readonly ckbd = el('kbd', '', '/')
  private readonly cst = el('div', 'ip-cst')
  private readonly cmore = btn('ip-cmore', 'cmore', 'Mais fechadas')
  private readonly cnil = el('div', 'ip-nil')
  private readonly detailBox = el('div', 'ip-detail')
  private readonly wfBox = el('div', 'ip-wf')

  private frame = 0
  private listDirty = true
  private closedDirty = false
  private chromeDirty = true
  private readonly dirtyKeys = new Set<string>()
  private chipSig = ''
  private terms: Term[] = []
  private readonly env: RowEnv

  private readonly onDispose: (() => void) | undefined

  constructor(host: PadHost, deps: PadDeps, onDispose?: () => void) {
    this.host = host
    this.deps = deps
    this.onDispose = onDispose
    const saved = savedOf(host.state)
    this.by = saved.by
    this.order = saved.order
    this.folds = saved.folds
    this.side = saved.side
    this.env = {
      summary: (id) => this.open.get(id) ?? this.found.get(id) ?? this.closed.get(id),
      now: () => deps.now(),
      terms: () => this.terms,
      loose: () => this.by !== 'moment',
      chip: (slot, name, bare) => deps.agents.chip(slot, name, bare),
    }
    this.list = new ListView(this.env, this.stats)
    this.clist = new ListView(this.env, this.stats)
    this.build()
    this.subs.push(
      deps.client.onSeen((id, s) => { this.seen(id, s) }),
      deps.desks.onDidChange(() => { this.listDirty = true; this.chromeDirty = true; this.schedule() }),
      deps.agents.onDidChange((slot) => { this.agentChanged(slot) }),
    )
    if (deps.onConnected) this.subs.push(deps.onConnected(() => { if (this.loaded || this.loading) { this.loaded = false; if (this.visible) void this.load() } }))
    this.paintMode()
  }

  // ---- the DOM (made once) ------------------------------------------------------------------

  private build(): void {
    const root = this.element
    root.dataset.pad = 'issues.list'
    // The flip: issues | workflows.
    this.flip.setAttribute('role', 'group')
    this.flip.setAttribute('aria-label', 'Alternar entre issues e workflows')
    for (const [side, word, ic] of [['issues', 'issues', 'flag'], ['workflows', 'workflows', 'checks']] as const) {
      const b = btn('', 'side', undefined, side === 'issues' ? 'Issues' : 'Workflows')
      b.dataset.v = side
      b.append(icon(ic), el('span', 'ip-flip-t', word))
      this.flip.append(b)
    }
    this.input.type = 'text'
    this.input.setAttribute('role', 'searchbox')
    this.input.autocomplete = 'off'
    this.input.spellcheck = false
    this.input.placeholder = 'Buscar em todas'
    this.input.setAttribute('aria-label', 'Buscar nas abertas e nas fechadas')
    this.clear.append(icon('x'))
    this.clear.hidden = true
    this.search.append(icon('magnifying-glass'), this.input, this.kbd, this.clear)
    this.top.append(this.flip, this.search)
    this.byBar.setAttribute('role', 'radiogroup')
    this.byBar.setAttribute('aria-label', 'Agrupar por')
    for (const [k, t] of BYS) { const b = btn('', 'by', t, `Agrupar por ${t}`); b.dataset.v = k; b.setAttribute('role', 'radio'); this.byBar.append(b) }
    this.flt.hidden = true
    this.strip.hidden = true
    this.strip.append(this.stripText, icon('caret-right'))
    this.nil.hidden = true
    this.foot.append(icon('check'), el('span', '', 'Fechadas'), this.footCount, el('span', 'ip-sp'), icon('caret-right'))
    this.foot.hidden = true
    this.listBox.append(this.byBar, this.flt, this.list.scroller, this.nil, this.foot)
    // The closed view.
    this.cinput.type = 'text'
    this.cinput.setAttribute('role', 'searchbox')
    this.cinput.autocomplete = 'off'
    this.cinput.spellcheck = false
    this.cinput.placeholder = 'Buscar nas fechadas'
    this.cinput.setAttribute('aria-label', 'Buscar nas fechadas')
    this.cclear.append(icon('x'))
    this.cclear.hidden = true
    const csrch = el('label', 'ip-srch')
    csrch.append(icon('magnifying-glass'), this.cinput, this.ckbd, this.cclear)
    const cfind = el('div', 'ip-top')
    cfind.append(csrch)
    this.cmore.hidden = true
    this.cnil.hidden = true
    this.closedBox.append(cfind, this.cst, this.clist.scroller, this.cnil, this.cmore)
    this.detailBox.hidden = true
    this.wfBox.hidden = true
    this.wfBox.append(el('p', 'ip-empty', 'Os workflows compartilhados entram aqui, ao lado das issues.'))
    root.append(this.strip, this.top, this.listBox, this.closedBox, this.detailBox, this.wfBox)

    root.addEventListener('click', this.onClick)
    root.addEventListener('keydown', this.onKey)
    this.input.addEventListener('input', this.onInput)
    this.cinput.addEventListener('input', this.onClosedInput)
    this.list.scroller.addEventListener('scroll', this.onScroll, { passive: true })
    this.clist.scroller.addEventListener('scroll', this.onClosedScroll, { passive: true })
    // A hidden section reports 0: the last real height stays, so the list never draws empty while it shows again.
    this.resize = new ResizeObserver((entries) => {
      for (const e of entries) {
        const h = e.contentRect.height
        if (h <= 0) continue
        if (e.target === this.list.scroller && h !== this.list.rows.viewport) { this.list.rows.viewport = h; this.listDirty = true; this.schedule() }
        if (e.target === this.clist.scroller && h !== this.clist.rows.viewport) { this.clist.rows.viewport = h; this.closedDirty = true; this.schedule() }
      }
    })
    this.resize.observe(this.list.scroller)
    this.resize.observe(this.clist.scroller)
  }
  private resize!: ResizeObserver

  // ---- reading ------------------------------------------------------------------------------

  /** The open issues, a page of 200 at a time (the first show, and a new connection to tetherd). */
  private async load(): Promise<void> {
    if (this.loading || this.disposed) return
    this.loading = true
    try {
      const got: Summary[] = []
      let cursor: string | undefined
      let counts: IssueListPage['counts'] | undefined
      for (let i = 0; i < MAX_PAGES; i++) {
        const page = await this.deps.client.list({ limit: PAGE, ...(cursor ? { cursor } : {}) })
        got.push(...page.issues)
        counts = page.counts
        cursor = page.next
        if (!cursor) break
      }
      if (this.disposed) return
      this.open.clear()
      this.sigs.clear()
      for (const s of got) this.open.set(s.id, s)
      // What came while the reading was out is newer than, or the same as, what it brought.
      for (const [id, s] of this.pending) {
        if (!s || s.stage === 'closed' || hibernated(s)) this.open.delete(id)
        else if (newerSummary(this.open.get(id), s)) this.open.set(id, s)
      }
      this.pending.clear()
      this.closedTotal = counts?.closed ?? 0
      this.retally()
      this.loaded = true
      this.listDirty = true
      this.chromeDirty = true
      this.schedule()
    } catch (e) {
      this.deps.say(e instanceof Error ? e.message : String(e))
      // Not loaded: the next show asks again.
    } finally {
      this.loading = false
    }
  }

  private retally(): void {
    this.tally = { n: 0, q: 0, d: 0 }
    for (const s of this.open.values()) this.count(s, 1)
  }
  private count(s: Summary, sign: 1 | -1): void {
    if (s.withYou > 0) this.tally.n += sign
    this.tally.q += sign * s.questions
    this.tally.d += sign * s.delivered
  }

  /** What decides where an issue stands in the list: a change of it moves the issue; any other change redraws only its row. */
  private sigOf(s: Summary): string {
    const sort = this.order === 'name' ? s.title : String(touchedAt(s))
    const shown = this.filtering ? passes(s, this.terms, this.filters, this.names) : true
    return [momentOf(s, this.deps.now()), s.owner ?? '', s.desk ?? '', s.tags.join('\u0002'), s.withYou > 0, s.pause?.kind ?? '', s.counts.blocked > 0 && s.counts.doing === 0, sort, this.by === 'moment' && s.withYou > 0 ? waitAt(s) : '', shown].join('\u0001')
  }

  /** An event of the daemon: the summary of an issue (undefined: it is gone). */
  private seen(id: string, s: Summary | undefined): void {
    if (this.disposed) return
    const heldClosed = this.closed.has(id) || this.found.has(id)
    this.touchClosed(id, s)
    if (this.loading) { this.pending.set(id, s); return }
    if (!this.loaded) return
    const prev = this.open.get(id)
    if (!s || s.stage === 'closed' || hibernated(s)) {
      if (!prev) return
      this.count(prev, -1)
      this.open.delete(id)
      this.sigs.delete(id)
      if (s?.stage === 'closed') this.closedTotal++
      this.listDirty = true
      this.chromeDirty = true
      this.schedule()
      return
    }
    if (prev && !newerSummary(prev, s)) return
    if (prev) this.count(prev, -1)
    // One the view or the search held as closed and that is open now was reopened: the footer's count follows.
    else if (heldClosed) this.closedTotal = Math.max(0, this.closedTotal - 1)
    this.count(s, 1)
    this.open.set(id, s)
    const sig = this.sigOf(s)
    if (this.sigs.get(id) !== sig) { this.sigs.set(id, sig); this.listDirty = true }
    else for (const k of this.list.keysOf.get(id) ?? []) this.dirtyKeys.add(k)
    this.chromeDirty = true
    this.schedule()
  }

  /** An issue of the closed view or the search changed: its row follows; one reopened leaves. */
  private touchClosed(id: string, s: Summary | undefined): void {
    if (this.closed.has(id)) {
      if (s && s.stage === 'closed') { this.closed.set(id, s); for (const k of this.clist.keysOf.get(id) ?? []) this.dirtyKeys.add(k) }
      else { this.closed.delete(id); this.ctotal = Math.max(0, this.ctotal - 1); this.closedDirty = true }
      this.schedule()
    } else if (s && s.stage === 'closed' && this.mode === 'closed' && this.cq === '' && this.cnext === undefined) {
      this.closed.set(id, s)
      this.ctotal++
      this.closedDirty = true
      this.schedule()
    }
    if (this.found.has(id)) {
      if (s && s.stage === 'closed') { this.found.set(id, s); for (const k of this.list.keysOf.get(id) ?? []) this.dirtyKeys.add(k) }
      else { this.found.delete(id); this.foundTotal = Math.max(0, this.foundTotal - 1); this.listDirty = true }
      this.schedule()
    }
  }

  private agentChanged(slot: string): void {
    const now = this.deps.agents.chip(slot, undefined, true).key
    if (this.ownerKeys.get(slot) === now) return
    this.ownerKeys.set(slot, now)
    this.listDirty = true
    this.closedDirty = this.closedDirty || this.closed.size > 0
    this.schedule()
  }

  // ---- the names the rules ask for ----------------------------------------------------------

  private readonly names: Names & { owner(id: string): string } = {
    desk: (id) => (id ? this.deps.desks.nameOf(id) ?? id : ''),
    owner: (id) => { for (const s of this.open.values()) if (s.owner === id && s.ownerName) return s.ownerName; return id },
  }

  // ---- the list -----------------------------------------------------------------------------

  private get filtering(): boolean { return isFiltering(this.q, this.filters) }
  private get foldsNow(): Record<string, boolean> { return this.filtering ? this.qfolds : this.folds }

  private rebuildList(): void {
    const now = this.deps.now()
    const filt = this.filtering
    this.terms = parseTerms(this.q)
    const open = [...this.open.values()].filter((s) => !filt || passes(s, this.terms, this.filters, this.names))
    const items: PadItem[] = []
    for (const g of groupsOf(this.by, open, now, this.names)) {
      if (g.items.length === 0) continue
      sortGroup(this.by, g.key, g.items, this.order)
      const gkey = `${this.by}.${g.key}`
      const isOpened = isOpen(this.foldsNow, gkey, this.by === 'moment' && SHUT.has(g.key), filt)
      const you = this.by === 'moment' && g.key === 'you'
      const cut = you && !filt ? cutOldest(g.items, TOP, this.more) : { shown: g.items, extra: 0, cut: false }
      let q = 0, d = 0, blocked = 0
      for (const s of g.items) { q += s.questions; d += s.delivered; if (s.counts.blocked > 0 && s.counts.doing === 0 && !s.pause) blocked++ }
      const note = you ? askWords({ q, d }) || 'tudo resolvido' : this.by === 'moment' && g.key === 'stale' ? 'sem mudança há 5 dias ou mais' : ''
      const head: GroupItem = {
        kind: 'group', key: gkey, gkey, title: g.title, count: g.items.length, open: isOpened, you, asks: q + d, blocked, note,
        owner: this.by === 'owner' && g.key ? { slot: g.key, name: g.items[0]!.ownerName ?? g.key } : undefined,
      }
      items.push(head)
      if (!isOpened) continue
      for (const s of cut.shown) items.push({ kind: 'issue', key: `${gkey}|${s.id}`, id: s.id, you, closed: false } satisfies IssueItem)
      if (cut.cut) items.push({ kind: 'more', key: `${gkey}|more`, gkey: `${gkey}|more`, open: this.more, extra: cut.extra, keep: TOP } satisfies MoreItem)
    }
    // The closed ones a search reached: a group of their own at the end.
    if (filt && this.found.size > 0) {
      const gkey = 'x.closed'
      const list = [...this.found.values()].sort((a, b) => touchedAt(b) - touchedAt(a))
      const isOpened = isOpen(this.qfolds, gkey, false, true)
      items.push({ kind: 'group', key: gkey, gkey, title: 'Fechadas', count: this.foundTotal, open: isOpened, you: false, asks: 0, blocked: 0, note: '', owner: undefined })
      if (isOpened) for (const s of list) items.push({ kind: 'issue', key: `${gkey}|${s.id}`, id: s.id, you: false, closed: true })
    }
    this.list.set(items)
    // Where every open issue stands now, to tell later whether an event moves it (a scan once per rebuild, never per event).
    this.sigs.clear()
    for (const s of this.open.values()) this.sigs.set(s.id, this.sigOf(s))
    this.shownCount = open.length
  }
  private shownCount = 0

  private rebuildClosed(): void {
    const now = this.deps.now()
    const searching = this.cq.trim() !== ''
    const terms = parseTerms(this.cq)
    const all = [...this.closed.values()].filter((s) => terms.every((t) => hit(s, t, this.names) || (!t.k && fold(outcomeOf(s)).includes(t.w))))
    const items: PadItem[] = []
    monthsOf(all, now).forEach((m, i) => {
      const gkey = `m.${m.key}`
      const isOpened = monthOpen(this.cfolds, gkey, i, searching)
      items.push({ kind: 'group', key: gkey, gkey, title: m.title, count: m.items.length, open: isOpened, you: false, asks: 0, blocked: 0, note: '', owner: undefined })
      if (isOpened) for (const s of m.items) items.push({ kind: 'issue', key: `${gkey}|${s.id}`, id: s.id, you: false, closed: true })
    })
    this.clist.set(items)
    this.closedShown = all.length
  }
  private closedShown = 0

  // ---- the frame ----------------------------------------------------------------------------

  private schedule(): void {
    if (this.frame || this.disposed || !this.visible) return
    this.frame = requestAnimationFrame(() => { this.flush() })
  }

  private flush(): void {
    this.frame = 0
    if (this.disposed || !this.visible) return
    if (this.mode === 'list' && this.side === 'issues') {
      if (this.listDirty && this.loaded) {
        this.listDirty = false
        const held = this.list.scroller.contains(document.activeElement) && document.activeElement !== this.list.scroller
        this.rebuildList()
        this.dirtyKeys.clear()
        this.rendering = false
        this.list.rows.render()
        // The row that held the keyboard may be gone (folded, moved out, scrolled out): the list keeps it.
        if (held && !this.list.scroller.contains(document.activeElement)) this.list.scroller.focus({ preventScroll: true })
        this.chromeDirty = true
      } else if (this.dirtyKeys.size > 0 || this.rendering) {
        for (const k of this.dirtyKeys) this.list.rows.markDirty(k)
        this.dirtyKeys.clear()
        this.rendering = false
        this.list.rows.render()
      }
    }
    if (this.mode === 'closed' && (this.closedDirty || this.dirtyKeys.size > 0 || this.rendering)) {
      if (this.closedDirty) { this.closedDirty = false; this.rebuildClosed() }
      for (const k of this.dirtyKeys) this.clist.rows.markDirty(k)
      this.dirtyKeys.clear()
      this.rendering = false
      this.clist.rows.render()
      this.chromeDirty = true
    }
    if (this.chromeDirty) { this.chromeDirty = false; this.paintChrome() }
  }
  private rendering = false

  private onScroll = (): void => { this.list.rows.scrollTop = this.list.scroller.scrollTop; this.rendering = true; this.schedule() }
  private onClosedScroll = (): void => { this.clist.rows.scrollTop = this.clist.scroller.scrollTop; this.rendering = true; this.schedule() }

  // ---- the chrome: strip, chips, counts, footer, the bar's words ---------------------------------

  private paintChrome(): void {
    this.host.setContext(contextOf(this.tally.n))
    if (this.mode === 'list') this.paintList(stripWords(this.tally.n, this.tally.q, this.tally.d), this.tally.n)
    else if (this.mode === 'closed') this.paintClosed()
    else { this.strip.hidden = true }
  }

  private paintList(stripText: string, waiting: number): void {
    const filt = this.filtering
    const show = this.side === 'issues' && stripShows(waiting, this.by, filt, false)
    if (this.strip.hidden === show) this.strip.hidden = !show
    if (show && this.stripText.textContent !== stripText) this.stripText.textContent = stripText
    for (const b of Array.from(this.flip.children) as HTMLElement[]) {
      const on = b.dataset.v === this.side
      if (b.getAttribute('aria-pressed') !== String(on)) { b.setAttribute('aria-pressed', String(on)); b.classList.toggle('on', on) }
    }
    const issues = this.side === 'issues'
    this.search.hidden = !issues
    this.listBox.hidden = !issues
    this.wfBox.hidden = issues
    if (!issues) return
    for (const b of Array.from(this.byBar.children) as HTMLElement[]) {
      const on = b.dataset.v === this.by
      if (b.getAttribute('aria-checked') !== String(on)) { b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; b.classList.toggle('on', on) }
    }
    if (this.clear.hidden === (this.q !== '')) { this.clear.hidden = this.q === ''; this.kbd.hidden = this.q !== '' }
    this.paintChips(filt)
    const none = this.list.items.length === 0 && this.loaded
    if (this.nil.hidden === none) this.nil.hidden = !none
    if (none) this.paintNil(filt)
    // The footer: the closed ones, one line (only a count here: the list of them is not read until it is asked).
    const closedN = this.closedTotal
    const showFoot = closedN > 0 && this.loaded
    if (this.foot.hidden === showFoot) this.foot.hidden = !showFoot
    if (showFoot && this.footCount.textContent !== String(closedN)) this.footCount.textContent = String(closedN)
  }

  private paintChips(filt: boolean): void {
    const sg: Suggestion[] = this.q.trim() ? suggest(this.q, [...this.open.values()], this.pool(), this.filters) : []
    const all = this.open.size + this.closedTotal
    const shown = this.shownCount + (filt ? this.foundTotal : 0)
    const sig = [filt, this.filters.map((f) => `${f.k}:${f.v}`).join(','), shown, all, sg.map((s) => `${s.k}:${s.v}:${s.c}`).join(',')].join('|')
    if (sig === this.chipSig) return
    this.chipSig = sig
    const out: Node[] = []
    if (filt) {
      this.filters.forEach((f, n) => {
        const word = FILTER_WORD[f.k]
        const b = btn('ip-chip on', 'delf', undefined, `Tirar o filtro ${chipName(f, this.names)}`)
        b.dataset.n = String(n)
        if (word) b.append(document.createTextNode(`${word} `))
        b.append(el('b', '', chipName(f, this.names)), icon('x'))
        out.push(b)
      })
      const o = el('span', 'ip-out')
      o.append(el('b', '', String(shown)), document.createTextNode(` à vista, ${Math.max(0, all - shown)} de fora`))
      out.push(o)
      if (this.filters.length > 0) out.push(btn('ip-lnk', 'clear', 'Limpar'))
    }
    if (sg.length > 0) {
      out.push(el('span', 'ip-sug', 'filtrar por'))
      for (const s of sg) {
        const b = btn('ip-chip dash', 'addf', undefined, 'Virar filtro')
        b.dataset.v = `${s.k}|${s.v}`
        b.append(document.createTextNode(`${FILTER_WORD[s.k]} `), el('b', '', s.name), document.createTextNode(' '), el('i', '', String(s.c)))
        out.push(b)
      }
    }
    this.flt.replaceChildren(...out)
    this.flt.hidden = out.length === 0
  }

  private pool(): { owners: Map<string, string>; desks: Map<string, string>; tags: string[] } {
    const owners = new Map<string, string>()
    const tags = new Set<string>()
    for (const s of this.open.values()) { if (s.owner && s.ownerName) owners.set(s.owner, s.ownerName); for (const t of s.tags) tags.add(t) }
    return { owners, desks: new Map(this.deps.desks.list().map((d) => [d.id, d.name])), tags: [...tags].sort((a, b) => a.localeCompare(b, 'pt')) }
  }

  private paintNil(filt: boolean): void {
    const q = this.q.trim()
    const box = this.nil
    box.replaceChildren()
    const h = el('h4', '', filt ? (q ? `Nada com “${q}”` : 'Nada com estes filtros') : 'Tudo fechado')
    const p = el('p', '', filt ? `Procurei em ${this.open.size} ${this.open.size === 1 ? 'aberta' : 'abertas'} e ${this.closedTotal} ${this.closedTotal === 1 ? 'fechada' : 'fechadas'}${this.filters.length ? ', com os filtros de cima' : ': título, tag, dono e mesa'}.` : 'Nenhuma issue aberta. As antigas estão no rodapé.')
    box.append(icon(filt ? 'magnifying-glass' : 'check'), h, p)
    if (filt) {
      box.append(btn('ip-btn', 'clear', 'Limpar'))
      if (q) { const b = btn('ip-btn quiet', 'new'); b.dataset.v = q; b.append(icon('plus'), document.createTextNode('Criar issue com este título')); box.append(b) }
    } else { const b = btn('ip-btn', 'new'); b.append(icon('plus'), document.createTextNode('Nova issue')); box.append(b) }
  }

  private paintClosed(): void {
    const q = this.cq.trim()
    const all = this.closedTotal
    const n = q ? this.ctotal : all
    const rest = q ? ` à vista, ${Math.max(0, all - n)} de fora` : ' ao todo. Nenhuma se apaga sozinha.'
    const sig = `${n}|${rest}`
    if (this.cst.dataset.t !== sig) {
      this.cst.dataset.t = sig
      this.cst.replaceChildren(el('b', '', String(n)), document.createTextNode(rest))
    }
    if (this.cclear.hidden === (this.cq !== '')) { this.cclear.hidden = this.cq === ''; this.ckbd.hidden = this.cq !== '' }
    const more = this.cnext !== undefined
    if (this.cmore.hidden === more) this.cmore.hidden = !more
    const none = this.clist.items.length === 0 && !this.cloading
    if (this.cnil.hidden === none) this.cnil.hidden = !none
    if (none) {
      this.cnil.replaceChildren(icon('magnifying-glass'), el('h4', '', q ? `Nada com “${q}”` : 'Nenhuma fechada'))
      if (q) this.cnil.append(btn('ip-btn', 'clearc', 'Limpar'))
    }
  }

  // ---- gestures -----------------------------------------------------------------------------

  private readonly onClick = (e: MouseEvent): void => {
    const t = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-a]')
    if (!t) return
    const row = t.closest<HTMLElement>('[data-key]')
    const id = row?.dataset.id
    switch (t.dataset.a) {
      case 'row': if (id) this.openIssue(id); break
      case 'tab': if (id) this.deps.openTab(id); break
      case 'menu': if (id) { const r = t.getBoundingClientRect(); this.deps.menu(id, r.left, r.bottom, t) } break
      case 'reopen': if (id) void this.reopen(id); break
      case 'fold': this.fold(t.dataset.g ?? row?.dataset.g ?? ''); break
      case 'more': this.more = !this.more; this.listDirty = true; this.schedule(); break
      case 'side': this.setSide(t.dataset.v === 'workflows' ? 'workflows' : 'issues'); break
      case 'by': this.setBy(t.dataset.v as By); break
      case 'delf': this.filters.splice(Number(t.dataset.n), 1); this.filtersChanged(); break
      case 'addf': { const [k, ...v] = (t.dataset.v ?? '').split('|'); this.filters.push({ k: k as Filter['k'], v: v.join('|') }); this.q = this.dropLastWord(this.q); this.input.value = this.q; this.filtersChanged(); break }
      case 'clear': this.q = ''; this.input.value = ''; this.filters = []; this.filtersChanged(); break
      case 'clearq': this.q = ''; this.input.value = ''; this.filtersChanged(); this.input.focus({ preventScroll: true }); break
      case 'clearc': this.cq = ''; this.cinput.value = ''; this.askClosed(true); this.cinput.focus({ preventScroll: true }); break
      case 'cmore': void this.loadClosed(true); break
      case 'strip': this.goToYou(); break
      case 'closed': this.openClosed(); break
      case 'new': { const title = t.dataset.v; void this.newIssue(title); break }
    }
  }

  private dropLastWord(q: string): string { return q.trim().split(/\s+/).slice(0, -1).join(' ') }

  private fold(gkey: string): void {
    if (!gkey) return
    const closed = this.mode === 'closed'
    const items = (closed ? this.clist : this.list).items
    const g = items.find((it) => it.kind === 'group' && it.gkey === gkey) as GroupItem | undefined
    const map = closed ? this.cfolds : this.foldsNow
    map[gkey] = !(g?.open ?? true)
    if (closed) { this.closedDirty = true } else { this.listDirty = true; if (!this.filtering) this.host.persist() }
    this.schedule()
  }

  private setBy(by: By): void {
    if (!BYS.some((b) => b[0] === by) || this.by === by) return
    this.by = by
    this.more = false
    this.sigs.clear()
    this.listDirty = true
    this.chromeDirty = true
    this.host.persist()
    this.host.menuChanged()
    this.schedule()
  }
  setOrder(order: Order): void {
    if (this.order === order) return
    this.order = order
    this.listDirty = true
    this.host.persist()
    this.host.menuChanged()
    this.schedule()
  }
  private setSide(side: Side): void {
    if (this.side === side) return
    this.side = side
    this.chromeDirty = true
    this.listDirty = true
    this.host.persist()
    this.schedule()
  }

  private filtersChanged(): void {
    this.listDirty = true
    this.chromeDirty = true
    this.more = false
    this.askFound()
    this.schedule()
  }

  private readonly onInput = (): void => {
    this.q = this.input.value
    this.filtersChanged()
  }
  private readonly onClosedInput = (): void => {
    this.cq = this.cinput.value
    this.askClosed(false)
  }

  /** A search of the list reaches the closed ones too: asked once the typing pauses, an old answer dropped, and let go when the search ends. */
  private askFound(): void {
    clearTimeout(this.foundTimer)
    const seq = ++this.foundSeq
    const words = parseTerms(this.q).filter((t) => !t.k).map((t) => t.w)
    const closedOk = !this.filters.some((f) => f.k === 'ask' || f.k === 'blocked')
    if (!this.filtering || !closedOk) {
      if (this.found.size > 0 || this.foundTotal > 0) { this.found.clear(); this.foundTotal = 0; this.listDirty = true }
      return
    }
    this.foundTimer = setTimeout(() => {
      void (async () => {
        try {
          const page = await this.deps.client.list(this.closedArgs(words.join(' '), SEARCH_CLOSED), { keep: false })
          if (seq !== this.foundSeq || this.disposed) return
          const terms = parseTerms(this.q)
          this.found.clear()
          for (const s of page.issues) if (passes(s, terms, this.filters, this.names)) this.found.set(s.id, s)
          this.foundTotal = page.total
          this.listDirty = true
          this.chromeDirty = true
          this.schedule()
        } catch (e) { if (seq === this.foundSeq) this.deps.say(e instanceof Error ? e.message : String(e)) }
      })()
    }, TYPE_PAUSE_MS)
  }

  /** The daemon's filters for the closed ones: the words, and the owner, desk and tag a single chip names. */
  private closedArgs(text: string, limit: number): ListArgs {
    const one = (k: Filter['k']): string | undefined => { const l = this.filters.filter((f) => f.k === k); return l.length === 1 ? l[0]!.v : undefined }
    const owner = one('owner'), desk = one('desk'), tag = one('tag')
    return { closed: true, stage: ['closed'], limit, ...(text ? { text } : {}), ...(owner ? { owner } : {}), ...(desk !== undefined ? { desk } : {}), ...(tag ? { tag } : {}) }
  }

  private goToYou(): void {
    this.by = 'moment'
    this.q = ''
    this.input.value = ''
    this.filters = []
    this.more = false
    this.askFound()
    this.listDirty = true
    this.chromeDirty = true
    this.host.persist()
    this.host.menuChanged()
    this.list.rows.scrollTop = 0
    this.list.rows.setScrollTop(0)
    this.schedule()
  }

  private async reopen(id: string): Promise<void> {
    try {
      await this.deps.client.reopen(id)
      this.deps.say('Issue reaberta: voltou para a lista.')
    } catch (e) { this.deps.say(e instanceof Error ? e.message : String(e)) }
  }

  private async newIssue(title?: string): Promise<void> {
    const id = await this.deps.create(title)
    if (id) this.openIssue(id)
  }

  /** "Nova issue" for the pad's bar. */
  create(): void { void this.newIssue() }

  // ---- keyboard -----------------------------------------------------------------------------

  private readonly onKey = (e: KeyboardEvent): void => {
    const t = e.target as HTMLElement
    const typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t.isContentEditable
    if (e.key === 'Escape' && !e.defaultPrevented) {
      if (t === this.input && (this.q !== '' || this.filters.length > 0)) { e.preventDefault(); this.q = ''; this.input.value = ''; this.filters = []; this.filtersChanged(); return }
      if (t === this.cinput && this.cq !== '') { e.preventDefault(); this.cq = ''; this.cinput.value = ''; this.askClosed(true); return }
      if (typing && (t === this.input || t === this.cinput)) { e.preventDefault(); this.focus(); return }
      if (this.mode !== 'list' && !typing) { e.preventDefault(); this.back(); return }
      return
    }
    if (e.defaultPrevented || typing || e.altKey || e.metaKey) return
    if (e.key === '/' && !e.ctrlKey) { e.preventDefault(); (this.mode === 'closed' ? this.cinput : this.input).focus(); return }
    if (this.mode === 'detail') return
    const row = t.closest<HTMLElement>('[data-key]')
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); this.moveFocus(row?.dataset.key, e.key === 'ArrowDown' ? 1 : -1); return }
    const id = row?.dataset.id
    if (!id) return
    if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); this.deps.openTab(id); return }
    if (e.key.toLowerCase() === 'm' && !e.ctrlKey) {
      e.preventDefault()
      const b = row!.querySelector<HTMLElement>('[data-a="menu"]')!
      const r = b.getBoundingClientRect()
      this.deps.menu(id, r.left, r.bottom, b)
    }
  }

  /** Arrow keys walk the rows in order (the rows in the DOM are not in order: the window moves them by a transform). */
  private moveFocus(from: string | undefined, dir: 1 | -1): void {
    const view = this.mode === 'closed' ? this.clist : this.list
    const at = from === undefined ? (dir > 0 ? -1 : view.items.length) : view.indexOf(from) ?? -1
    const next = Math.min(view.items.length - 1, Math.max(0, at + dir))
    const item = view.items[next]
    if (!item) return
    const row = view.rows.rowOf(item.key)
    if (!row) {
      // Out of the window: scroll to it, draw, then take it.
      view.rows.setScrollTop(Math.max(0, view.topOf(next) - 40))
      view.rows.render()
    }
    const r = view.rows.rowOf(item.key)
    const target = r?.querySelector<HTMLElement>('.ip-rt') ?? r
    target?.focus({ preventScroll: true })
    if (r) this.keepInView(view, next)
  }
  private keepInView(view: ListView, i: number): void {
    const top = view.topOf(i), bottom = top + heightOf(view.items[i]!)
    const st = view.rows.scrollTop, vp = view.rows.viewport
    if (top < st) view.rows.setScrollTop(top)
    else if (bottom > st + vp) view.rows.setScrollTop(bottom - vp)
  }

  // ---- inner views --------------------------------------------------------------------------

  private push(): void {
    const view = this.mode === 'closed' ? this.clist : this.list
    const focus = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-key]')?.dataset.key
    this.stack.push({ mode: this.mode, scroll: this.mode === 'detail' ? 0 : view.rows.scrollTop, focus, id: this.detailId })
  }

  openIssue(id: string): void {
    if (this.mode === 'detail' && this.detailId === id) return
    if (this.mode !== 'detail') this.push()
    else this.disposeDetail()
    this.mode = 'detail'
    this.detailId = id
    this.detailTitle = this.env.summary(id)?.title ?? 'Issue'
    this.detail = this.deps.detail(id, this.detailBox, (t) => { if (t && t !== this.detailTitle) { this.detailTitle = t; this.paintCrumb() } })
    this.detail.setVisible(this.visible)
    this.paintMode()
    this.paintCrumb()
    if (this.visible) this.focus()
  }

  openClosed(): void {
    if (this.mode === 'closed') return
    this.push()
    this.mode = 'closed'
    this.cq = ''
    this.cinput.value = ''
    this.cfolds = {}
    this.closed.clear()
    this.cnext = undefined
    this.ctotal = 0
    this.paintMode()
    this.paintCrumb()
    // The footer button that opened this view is hidden now: the keyboard goes into the view, or Esc would never reach the pad.
    if (this.visible) this.focus()
    void this.loadClosed(false)
  }

  /** Back to where the person was: the scroll, the folds (kept in the model) and the row that had the keyboard. */
  back(): void {
    const z = this.stack.pop()
    if (!z) return
    if (this.mode === 'detail') this.disposeDetail()
    const from = this.mode
    this.mode = z.mode
    if (this.mode === 'list' && from === 'closed') this.dropClosed()
    this.paintMode()
    this.paintCrumb()
    const view = this.mode === 'closed' ? this.clist : this.list
    if (this.mode === 'list') this.listDirty = true
    else this.closedDirty = true
    view.rows.scrollTop = z.scroll
    if (this.visible) { view.rows.setScrollTop(z.scroll); this.flush(); this.refocus(view, z.focus) } else this.pendingFocus = z.focus
    this.schedule()
  }
  private pendingFocus: string | undefined
  private refocus(view: ListView, key: string | undefined): void {
    const row = key ? view.rows.rowOf(key) : undefined
    const target = row?.querySelector<HTMLElement>('.ip-rt') ?? row
    if (target) target.focus({ preventScroll: true })
    else view.scroller.focus({ preventScroll: true })
  }

  private disposeDetail(): void {
    this.detail?.dispose()
    this.detail = undefined
    this.detailId = undefined
    this.detailBox.replaceChildren()
  }

  /** The closed issues are let go: nothing of them stays once the view is left. */
  private dropClosed(): void {
    this.closed.clear()
    this.cnext = undefined
    this.ctotal = 0
    this.cq = ''
    this.cinput.value = ''
    clearTimeout(this.ctimer)
    this.cseq++
    this.clist.clear()
  }

  private paintMode(): void {
    const m = this.mode
    this.element.dataset.mode = m
    this.element.dataset.side = this.side
    this.top.hidden = m !== 'list'
    this.listBox.hidden = m !== 'list' || this.side !== 'issues'
    this.closedBox.hidden = m !== 'closed'
    this.detailBox.hidden = m !== 'detail'
    this.wfBox.hidden = m !== 'list' || this.side !== 'workflows'
    if (m !== 'list') this.strip.hidden = true
    this.chromeDirty = true
  }

  private paintCrumb(): void {
    const item = this.mode === 'closed' ? 'fechadas' : this.mode === 'detail' ? this.detailTitle || '…' : undefined
    if (item === this.crumb) return
    this.crumb = item
    const c: PadCrumb | undefined = item === undefined ? undefined : { item, back: () => { this.back() } }
    this.host.setCrumb?.(c)
  }

  // ---- the closed view ---------------------------------------------------------------------

  private askClosed(now: boolean): void {
    clearTimeout(this.ctimer)
    const run = (): void => { this.cnext = undefined; this.closed.clear(); void this.loadClosed(false) }
    if (now) run(); else this.ctimer = setTimeout(run, TYPE_PAUSE_MS)
  }

  private async loadClosed(more: boolean): Promise<void> {
    if (this.disposed) return
    const seq = more ? this.cseq : ++this.cseq
    this.cloading = true
    this.chromeDirty = true
    try {
      const words = parseTerms(this.cq).filter((t) => !t.k).map((t) => t.w).join(' ')
      const args: ListArgs = { closed: true, stage: ['closed'], limit: PAGE, ...(words ? { text: words } : {}), ...(more && this.cnext ? { cursor: this.cnext } : {}) }
      const page = await this.deps.client.list(args, { keep: false })
      if (seq !== this.cseq || this.disposed || this.mode === 'list') return
      for (const s of page.issues) this.closed.set(s.id, s)
      this.cnext = page.next
      this.ctotal = page.total
      if (!words) this.closedTotal = page.counts.closed
      this.closedDirty = true
    } catch (e) {
      this.deps.say(e instanceof Error ? e.message : String(e))
    } finally {
      if (seq === this.cseq) { this.cloading = false; this.chromeDirty = true; this.schedule() }
    }
  }

  // ---- PadView ------------------------------------------------------------------------------

  focus(): void {
    if (this.mode === 'detail') this.detailBox.querySelector<HTMLElement>('.is-pane')?.focus({ preventScroll: true })
    else if (this.mode === 'closed') this.clist.scroller.focus({ preventScroll: true })
    else if (this.side === 'workflows') this.flip.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
    else this.list.scroller.focus({ preventScroll: true })
  }

  serialize(): unknown {
    const s: Saved = { by: this.by, order: this.order, folds: this.folds, side: this.side }
    return s
  }

  menu(): ContextMenuEntry[] {
    const rows: ContextMenuEntry[] = [{ id: 'issues.pad-new', icon: 'plus', label: 'Nova issue', tip: 'Criar uma issue', pin: 'primary', run: () => { this.create() } }, 'sep']
    for (const [k, t] of BYS) rows.push({ id: `issues.pad-by-${k}`, icon: 'rows', label: `Agrupar por ${t}`, checked: this.by === k, radio: true, run: () => { this.setBy(k) } })
    rows.push('sep')
    for (const [k, t] of ORDERS) rows.push({ id: `issues.pad-order-${k}`, icon: 'sliders-horizontal', label: t, checked: this.order === k, radio: true, run: () => { this.setOrder(k) } })
    return rows
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return
    this.visible = visible
    if (!visible) {
      if (this.frame) { cancelAnimationFrame(this.frame); this.frame = 0 }
      this.detail?.setVisible(false)
      return
    }
    if (!this.loaded) void this.load()
    // A scroller that was out of the layout forgets its position: it goes back to the one the list kept (a write only).
    if (this.mode === 'list') this.list.rows.setScrollTop(this.list.rows.scrollTop)
    else if (this.mode === 'closed') this.clist.rows.setScrollTop(this.clist.rows.scrollTop)
    // The ages ("há 12 min") are read at the paint: a show repaints every row in view.
    this.list.rows.markAllDirty()
    this.clist.rows.markAllDirty()
    this.listDirty = true
    this.closedDirty = this.mode === 'closed'
    this.chromeDirty = true
    this.detail?.setVisible(true)
    this.schedule()
  }

  /** What the tests read. */
  testView(): { mode: Mode; side: Side; by: By; order: Order; q: string; filters: Filter[]; open: number; closedHeld: number; foundHeld: number; closedTotal: number; rows: string[]; items: string[]; strip: string; crumb: string | undefined; stats: ResourcePadStats } {
    return {
      closedTotal: this.closedTotal,
      mode: this.mode, side: this.side, by: this.by, order: this.order, q: this.q, filters: [...this.filters], open: this.open.size, closedHeld: this.closed.size, foundHeld: this.found.size,
      rows: this.list.rows.keys(), items: this.list.items.map((i) => i.key), strip: this.strip.hidden ? '' : this.stripText.textContent ?? '', crumb: this.crumb, stats: { ...this.stats },
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.frame) cancelAnimationFrame(this.frame)
    this.frame = 0
    clearTimeout(this.foundTimer)
    clearTimeout(this.ctimer)
    this.resize.disconnect()
    this.element.removeEventListener('click', this.onClick)
    this.element.removeEventListener('keydown', this.onKey)
    this.input.removeEventListener('input', this.onInput)
    this.cinput.removeEventListener('input', this.onClosedInput)
    this.list.scroller.removeEventListener('scroll', this.onScroll)
    this.clist.scroller.removeEventListener('scroll', this.onClosedScroll)
    for (const s of this.subs) s.dispose()
    this.subs.length = 0
    this.disposeDetail()
    if (this.crumb !== undefined) this.host.setCrumb?.(undefined)
    this.list.dispose()
    this.clist.dispose()
    this.open.clear()
    this.closed.clear()
    this.found.clear()
    this.element.remove()
    this.onDispose?.()
  }
}

const hibernated = (s: Summary): boolean => s.pause?.kind === 'hibernated'

/** What the layout saved: anything that is not a known value falls back to the default. */
function savedOf(raw: unknown): Saved {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof Saved, unknown>>
  const folds: Record<string, boolean> = {}
  if (o.folds && typeof o.folds === 'object') for (const [k, v] of Object.entries(o.folds)) if (typeof v === 'boolean') folds[k] = v
  return {
    by: BYS.some((b) => b[0] === o.by) ? o.by as By : 'moment',
    order: ORDERS.some((x) => x[0] === o.order) ? o.order as Order : 'ask',
    folds, side: o.side === 'workflows' ? 'workflows' : 'issues',
  }
}
