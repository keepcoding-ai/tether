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
import type { ContextMenuEntry, ContextMenuItem, PadCrumb, PadHost, PadView } from '../../../app/renderer/ext-api.ts'
import { icon } from '../../../app/renderer/icons.ts'
import { VirtualRows, type ResourcePadStats } from '../../../app/renderer/resource-pad.ts'
import type { RowLayout } from '../../../app/renderer/resource-pad-rules.ts'
import type { PauseKind, Summary } from '../schema.ts'
import { issueTitled } from '../words.ts'
import { ownerHere } from '../away-rules.ts'
import { newerSummary } from './doc-rules.ts'
import { paneTitle } from './pane-rules.ts'
import type { IssueListPage, IssuesClient, ListArgs, PauseAsk } from './client.ts'
import type { LinkHow } from '../../../app/renderer/link-gesture-rules.ts'
import type { ActMenuRow } from './acts.ts'
import { everyDesk, type DeskSource } from './desk-names.ts'
import { dragHold, dragIssue } from './drag-hold.ts'
import { WorkflowSide } from './pad-wf.ts'
import { closedChip } from './pad-wf-rules.ts'
import { bandOf, emptyOf, hasView, MOVING, TRAVEL } from './travel-rules.ts'
import { bandEl, farEl, TravelView } from './travel-view.ts'
import type { TravelWatch } from './travel-watch.ts'
import { WorkflowUses } from './workflow-uses.ts'
import { cutWords, headCount, hiddenOf, MAX_PAGES, movedBy, PAGE, searchArgs } from './pad-cut-rules.ts'
import { bindRow, createRow, fileGesture, heightOf, type BoxItem, type BoxView, type GroupItem, type IssueItem, type MoreItem, type PadItem, type RowEnv } from './pad-rows.ts'
import {
  applies, BATCH_ACTS, BATCH_LABEL, chosenWords, doneWords, oneWords, groupToggle, groupAllChosen, ownerFollows, rangeIds, reachOf, reachTitle, reachWords, suggests, undoPlan,
  type BatchAct, type UndoStep,
} from './pad-batch-rules.ts'
import {
  askWords, BYS, byStep, plainKey, searchKeyOf, chipName, contextOf, deskKey, closedAt, cutOldest, daemonWords, FILTER_WORD, fold, groupsOf, hit, isBlocked, isFiltering, isOpen, momentOf, monthOpen, monthsOf, namedNext, numberAsked, numberFirst, ORDERS, outcomeOf, parseTerms, withoutChips,
  filterEntryOf, filterMenuOf, foldAllTo, heldRow, passes, placeNamed, rowAt, SHUT, sortGroup, stripShows, stripWords, suggest, TOP, topsOf, touchedAt, waitAt, waitsAgain, waitsForYou, waitsIn, inList, type By, type Filter, type FilterRow, type Names, type Order, type Suggestion, type Term,
  flipCount,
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
  desks: DeskSource & { nameOf(id: string): string | undefined; onDidChange(listener: () => void): IDisposable }
  /** The agents: a change of one's name or mark (the slot), and how to draw the mark. */
  agents: { onDidChange(listener: (slot: string) => void): IDisposable; chip: OwnerChip }
  /** Which issues have their tab open, and when that changes for some (the ids). */
  openTabs: { isOpen(id: string): boolean; onDidChange(listener: (issues: readonly string[]) => void): () => void }
  /** Told at the first connection and on every reconnection to tetherd. */
  onConnected?(listener: () => void): IDisposable
  /** The issue as a tab. */
  openTab(id: string): void
  /** From a `dragstart`: the drag of the issue's tab (`ui.panes.beginDragOf`); false when it cannot start. */
  beginDrag(id: string, ev: DragEvent): boolean
  /** The issue's own menu under `opener` (the same rows as the tab's ⋯). */
  menu(id: string, x: number, y: number, opener: HTMLElement, extra: readonly ActMenuRow[], via: PadVia): void
  /** The creation gesture ("Nova issue"): the dialog, which starts with the title given, and the request. Answers the issue made, or undefined when the person left. */
  create(title?: string): Promise<string | undefined>
  /** The form of "Suspender…" / "Hibernar…" (the reason, when it may come back); undefined when the person left. */
  askPause(kind: PauseKind, title: string): Promise<PauseAsk | undefined>
  /** A menu of the app under `opener` (the batch bar's "Levar para"). */
  menuAt(x: number, y: number, rows: ContextMenuEntry[], opener: HTMLElement): void
  /** The issue inside `host`; `onTitle` is told when its title is read or changes. */
  detail(id: string, host: HTMLElement, onTitle: (title: string) => void): PadDetail
  /** The shared workflows inside the pad: one workflow's text (the tab's own pane), the pick that applies one to an issue, and the question "Apagar" asks. */
  workflows: {
    detail(id: string, host: HTMLElement, hooks: { onTitle(title: string): void; openAll(): void }): PadDetail
    apply(w: { id: string; name: string }): void
    confirmRemove(name: string): Promise<boolean>
  }
  /** How the going of the issues to the folder that travels is; absent, the pad says nothing of it. */
  travel?: TravelWatch
  say(text: string): void
  /** The app's `ui.links.linkify`. */
  linkify(text: string): Node
  /** Opening a file of this machine as the app opens a file link (a delivery's file in a row); absent, the file only shows. `mac`: Cmd is the link key. */
  files?: { open(path: string, how: LinkHow): void; mac?: boolean }
  /** A delivery with no attachment, pressed in a row: the issue at that item in the quick view (`peek`) or in a tab (`open`). Absent, the press does nothing. */
  openItem?(issue: string, item: string, how: 'peek' | 'open'): void
  now(): number
}

/** The most closed issues a search of the list brings (the closed view pages through the rest). */
const SEARCH_CLOSED = 50
const TYPE_PAUSE_MS = 250

type Mode = 'list' | 'closed' | 'detail'
type Side = 'issues' | 'workflows'
interface Back { mode: Mode; scroll: number; focus: string | undefined; id: string | undefined; /** The workflow open as the detail when the view was left (it is made again on the way back). */ wf: string | undefined; /** The view of the travel was the detail. */ travel?: true }
interface Saved { by: By; order: Order; folds: Record<string, boolean>; side: Side; /** She saw that the issues travel now. */ travelSeen?: true }
/** The box under a row of "Esperam você": reading, ready, writing, or done (the note stays until the list is left). */
interface Resolve {
  kind: 'q' | 'd'
  /** Since when the issue waited as the box opened (ms): where its row stays while the box is there. */
  since: number
  /** "Desfazer" was done: the pin goes once the summary says the question is open again. */
  undone?: boolean
  phase: 'loading' | 'ready' | 'busy' | 'done'
  item: string | undefined
  /** The suggestion of a question, or the text of the delivery. */
  suggestion: string | undefined
  text: string
  draft: string
  ver: number
  note: string
  undoItem: string | undefined
}
/** The note that follows a batch: what it did, and the plan that reverses exactly that. */
interface BatchNote { text: string; plan: UndoStep[]; busy: boolean; /** The issue the note's "Ver na lista" goes to (a reopened one). */ go?: string }
/** An act of the row's menu, taken through the batch path with that one issue. */
export type PadVia = (act: BatchAct, desk?: string) => void
const BOX_GROUP = 'moment.you'
/** The key of an issue's row in that group. */
const youKey = (id: string): string => `${BOX_GROUP}|${id}`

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
  /** The issue ids of each group, in order (what "escolher grupo" takes), and the group of each issue row. */
  readonly groupIds = new Map<string, string[]>()
  readonly groupOf = new Map<string, string>()
  /** What she pressed (a row, a group): the next `set` holds it where it is, whatever comes in around it. */
  hold: string | undefined
  private moved = false

  constructor(env: RowEnv, stats: ResourcePadStats) {
    this.scroller.tabIndex = -1
    const layout: RowLayout = {
      total: () => this.tops[this.tops.length - 1]!,
      top: (i) => this.tops[i]!,
      at: (px, count) => Math.min(Math.max(0, count - 1), rowAt(this.tops, px)),
    }
    this.rows = new VirtualRows(this.scroller, {
      count: () => this.items.length, keyAt: (i) => this.items[i]!.key, kindAt: (i) => this.items[i]!.kind,
      // Only an issue's row is dragged (a header, "mais N" and the answer box are not).
      create: (kind) => { const r = createRow(kind); if (kind === 'issue') r.draggable = true; return r }, bind: (row, i) => { bindRow(row, this.items[i]!, env) },
    }, layout, 6, stats)
  }

  /** The items again. What is in sight stays where it is (the heights are fixed: it is arithmetic, and the page is read only when it must move). */
  set(items: PadItem[]): void {
    const { scrollTop, viewport } = this.rows
    const seen: [string, number][] = []
    const held = this.hold === undefined ? undefined : this.index.get(this.hold)
    this.hold = undefined
    if (scrollTop > 0 && held !== undefined) seen.push([this.items[held]!.key, this.tops[held]!])
    else if (scrollTop > 0) for (let i = Math.max(0, rowAt(this.tops, scrollTop)); i < this.items.length && this.tops[i]! < scrollTop + viewport; i++) seen.push([this.items[i]!.key, this.tops[i]!])
    this.items = items
    this.tops = topsOf(items.map(heightOf))
    this.index.clear()
    this.keysOf.clear()
    this.groupIds.clear()
    this.groupOf.clear()
    let gkey = ''
    items.forEach((it, i) => {
      this.index.set(it.key, i)
      if (it.kind === 'group') { gkey = it.gkey; this.groupIds.set(gkey, []) }
      if (it.kind === 'issue') {
        const l = this.keysOf.get(it.id)
        if (l) l.push(it.key); else this.keysOf.set(it.id, [it.key])
        this.groupOf.set(it.key, gkey)
        this.groupIds.get(gkey)?.push(it.id)
      }
    })
    const by = movedBy(seen, (key) => { const i = this.index.get(key); return i === undefined ? undefined : this.tops[i] })
    if (by !== 0) {
      // A scroll of hers may be ahead of the last event heard.
      this.rows.scrollTop = Math.min(Math.max(0, this.tops[this.tops.length - 1]! - viewport), Math.max(0, (this.scroller.scrollTop || scrollTop) + by))
      this.moved = true
    }
    this.rows.markAllDirty()
  }
  /** Draws the rows, and then the scroll that `set` asked for (the list has its new height only now). */
  render(): void {
    this.rows.render()
    if (this.moved) { this.moved = false; this.rows.setScrollTop(this.rows.scrollTop) }
  }
  /** The other issues by how near they are to a row: after it, then before it. */
  near(key: string): IssueItem[] {
    const at = this.index.get(key)
    return at === undefined ? [] : [...this.items.slice(at + 1), ...this.items.slice(0, at).reverse()].filter((i): i is IssueItem => i.kind === 'issue')
  }
  /** The keyboard on a row in the window, without a scroll; false when it is not there. */
  focusKey(key: string): boolean {
    const row = this.rows.rowOf(key)
    ;(row?.querySelector<HTMLElement>('.ip-rt') ?? row)?.focus({ preventScroll: true })
    return row !== undefined
  }
  indexOf(key: string): number | undefined { return this.index.get(key) }
  topOf(i: number): number { return this.tops[i] ?? 0 }
  clear(): void { this.set([]); this.render() }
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
  private tally = { n: 0, q: 0, d: 0, c: 0 }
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
  /** The groups whose "mais N" the person opened (key `gkey|more`), while the pad lives. */
  private readonly moreOpen = new Set<string>()
  /** A search of the list also reaches the closed ones: they are here only while it lasts. */
  private found = new Map<string, Summary>()
  private foundTotal = 0
  private foundSeq = 0
  private foundTimer: ReturnType<typeof setTimeout> | undefined
  /** The number a `#16` search names, and that issue whatever its moment (hibernated and closed too), followed by the events while the search lasts. */
  private number: number | undefined
  private named: readonly Summary[] = []
  /** How many at sight are out of the totals (the named one, when hibernated). */
  private uncounted = 0
  /** How many open issues the daemon counted that the first read left out (the list holds the CAP touched last). */
  private beyond = 0
  /** While the list is cut and the person searches, the daemon's answer (open issues only; paged, at most CAP), asked once the typing pauses. */
  private readonly hits = new Map<string, Summary>()
  private hitsReady = false
  private hitsTotal = 0
  private hitsSeq = 0
  private hitsTimer: ReturnType<typeof setTimeout> | undefined
  /** After "Reabrir" the row is gone and the keyboard with it: the rows near it, to give the keyboard to one of them. */
  private afterReopen: { mode: Mode; near: string[]; gone: string } | undefined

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
  /** What the detail holds: an issue, or a shared workflow (with its "Em uso" under the text). */
  private detailKind: 'issue' | 'workflow' | 'travel' = 'issue'
  private travelView: TravelView | undefined
  /** The band over the list: made the first time it has something to say. */
  private band: HTMLElement | undefined
  private bandSig = ''
  private travelSeen: boolean
  private travelRow = false
  private detailTitle = ''
  private uses: WorkflowUses | undefined
  /** The closed view lists only the issues that followed this workflow (its id and name), until it is left. */
  private cwf: { id: string; name: string } | undefined
  private readonly wf: WorkflowSide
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
  private readonly cutLine = el('div', 'ip-cut')
  private readonly foot = btn('ip-foot', 'closed')
  private readonly footCount = el('span', 'ip-gn')
  private readonly closedBox = el('div', 'ip-closed')
  private readonly cinput = el('input', 'ip-q')
  private readonly cclear = btn('ip-qx', 'clearc', undefined, 'Limpar a busca (Esc)')
  private readonly ckbd = el('kbd', '', '/')
  private readonly cst = el('div', 'ip-cst')
  private readonly cmore = btn('ip-cmore', 'cmore', 'Mais encerradas')
  private readonly cnil = el('div', 'ip-nil')
  private readonly detailBox = el('div', 'ip-detail')
  private readonly wfBox = el('div', 'ip-wf')

  // ---- the multi-select and the box (nothing here is made until the person chooses a row or opens a box)
  private readonly sel = new Set<string>()
  private anchor: string | undefined
  private note: BatchNote | undefined
  private batching = false
  private barDirty = false
  private readonly bar = el('div', 'ip-bar')
  private readonly barHead = el('span', 'ip-bh')
  private readonly barN = el('b', 'ip-bn')
  private readonly barOut = el('span', 'ip-bo')
  private readonly barActs = el('span', 'ip-ba')
  private readonly barNote = el('span', 'ip-bnote')
  private readonly resolving = new Map<string, Resolve>()
  /** The issues whose row keeps its room in "Esperam você" after the act, until the list is left. */
  private readonly kept = new Set<string>()
  private focusBox: string | undefined
  /** The issue just answered in the list: its neighbour takes the keyboard at the next frame. */
  private answered: string | undefined
  private resolveVer = 0
  private lastDone: string | undefined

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
    this.travelSeen = saved.travelSeen === true
    this.menuWf = saved.side === 'workflows'
    this.env = {
      summary: (id) => {
        const s = this.open.get(id) ?? this.hits.get(id) ?? this.named.find((n) => n.id === id) ?? this.found.get(id) ?? this.closed.get(id)
        const r = this.resolving.get(id)
        return s && r ? { ...s, askSince: new Date(r.since).toISOString() } : s
      },
      now: () => deps.now(),
      terms: () => this.terms,
      loose: () => this.by !== 'moment' || this.number !== undefined,
      twin: (id) => this.named.length > 1 && this.named.some((n) => n.id === id),
      chip: (slot, name, bare) => deps.agents.chip(slot, name, bare),
      picked: (id) => this.sel.has(id),
      tabOpen: (id) => deps.openTabs.isOpen(id),
      groupPicked: (gkey) => this.sel.size > 0 && groupAllChosen((this.mode === 'closed' ? this.clist : this.list).groupIds.get(gkey) ?? [], this.sel),
      box: (id) => this.boxView(id),
      linkify: (t) => deps.linkify(t),
      mac: deps.files?.mac === true,
    }
    this.list = new ListView(this.env, this.stats)
    this.clist = new ListView(this.env, this.stats)
    this.wf = new WorkflowSide({
      client: deps.client, open: (id) => { this.openWorkflow(id) }, apply: (w) => { deps.workflows.apply(w) }, confirmRemove: (name) => deps.workflows.confirmRemove(name),
      menuAt: (x, y, rows, opener) => { deps.menuAt(x, y, rows, opener) }, say: (t) => { deps.say(t) },
    })
    this.build()
    this.subs.push(
      deps.client.onSeen((id, s) => { this.seen(id, s) }),
      deps.client.onWorkflowsChanged(() => { this.wf.workflowsChanged() }),
      deps.desks.onDidChange(() => { this.listDirty = true; this.chromeDirty = true; this.schedule() }),
      deps.agents.onDidChange((slot) => { this.agentChanged(slot) }),
      { dispose: deps.openTabs.onDidChange((ids) => { this.tabsChanged(ids) }) },
    )
    if (deps.onConnected) this.subs.push(deps.onConnected(() => { if (this.loaded || this.loading) { this.loaded = false; if (this.visible) void this.load() } }))
    if (deps.travel) this.subs.push(deps.travel.onDidChange(() => { this.travelChanged() }), deps.travel.onOpened(() => { this.openedAgain() }))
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
    this.input.setAttribute('aria-label', 'Buscar nas abertas e nas encerradas')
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
    this.foot.append(icon('check'), el('span', '', 'Encerradas'), this.footCount, el('span', 'ip-sp'), icon('caret-right'))
    this.foot.hidden = true
    this.cutLine.hidden = true
    this.cutLine.setAttribute('role', 'note')
    this.listBox.append(this.byBar, this.flt, this.list.scroller, this.cutLine, this.nil, this.foot)
    // The batch bar: takes the footer's place while some row is chosen, then holds the note that undoes the batch.
    const release = btn('ip-lnk', 'unsel', 'Soltar', 'Soltar a escolha (Esc)')
    this.barHead.append(this.barN, this.barOut, release)
    for (const act of BATCH_ACTS) {
      const b = btn('ip-bb', `ba-${act}`)
      b.append(el('span', 'ip-bl', BATCH_LABEL[act]), el('i', 'ip-bk'))
      this.barActs.append(b)
    }
    const undo = btn('ip-lnk', 'bundo', 'Desfazer', 'Desfazer (Ctrl+Z)')
    const go = btn('ip-lnk', 'bgo', 'Ver na lista')
    go.hidden = true
    this.barNote.append(el('span', 'ip-bt'), undo, go, btn('ip-lnk', 'bnote-x', 'Fechar'))
    this.bar.hidden = true
    this.bar.append(this.barHead, this.barActs, this.barNote)
    this.listBox.append(this.bar)
    // The closed view.
    this.cinput.type = 'text'
    this.cinput.setAttribute('role', 'searchbox')
    this.cinput.autocomplete = 'off'
    this.cinput.spellcheck = false
    this.cinput.placeholder = 'Buscar nas encerradas'
    this.cinput.setAttribute('aria-label', 'Buscar nas encerradas')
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
    this.wfBox.append(this.wf.element)
    root.append(this.strip, this.top, this.listBox, this.closedBox, this.detailBox, this.wfBox)

    root.addEventListener('click', this.onClick)
    root.addEventListener('auxclick', this.onAux)
    root.addEventListener('keydown', this.onKey)
    root.addEventListener('contextmenu', this.onContext)
    root.addEventListener('dragstart', this.onDragStart)
    root.addEventListener('input', this.onBoxInput)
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
    if (this.disposed) return
    if (this.loading) { this.reload = true; return }
    this.loading = true
    this.reload = false
    try {
      const got: Summary[] = []
      let cursor: string | undefined
      let counts: IssueListPage['counts'] | undefined
      let total: number | undefined
      for (let i = 0; i < MAX_PAGES; i++) {
        const page = await this.deps.client.list({ limit: PAGE, ...(cursor ? { cursor } : {}) })
        got.push(...page.issues)
        counts = page.counts
        total ??= page.total
        cursor = page.next
        if (!cursor) break
      }
      const held = got.length
      // The closed ones that wait for a choice of hers stand with the others that wait.
      got.push(...(await this.deps.client.list({ with_you: true, stage: ['closed'], limit: PAGE })).issues.filter(inList))
      if (this.disposed) return
      this.open.clear()
      this.sigs.clear()
      for (const s of got) this.open.set(s.id, s)
      // What came while the reading was out is newer than, or the same as, what it brought.
      for (const [id, s] of this.pending) {
        if (!s || !inList(s)) this.open.delete(id)
        else if (newerSummary(this.open.get(id), s)) this.open.set(id, s)
      }
      this.pending.clear()
      this.beyond = hiddenOf(held, total)
      this.hits.clear()
      this.hitsReady = false
      this.askHits()
      // A new connection: what happened to the named issue meanwhile was not heard.
      if (this.named.length > 0) this.askFound()
      this.closedTotal = counts?.closed ?? 0
      this.retally()
      this.loaded = true
      this.listDirty = true
      this.chromeDirty = true
      this.schedule()
    } catch (e) {
      // While the issues are being carried the pad says so in the place of the list, and reads it when they open.
      if ((e as { code?: unknown } | null)?.code !== MOVING || !this.deps.travel) this.deps.say(e instanceof Error ? e.message : String(e))
      // Not loaded: the next show asks again.
      this.loaded = false
      this.chromeDirty = true
      this.schedule()
    } finally {
      this.loading = false
      if (this.reload && this.visible) void this.load()
    }
  }
  /** Asked again while a reading was out: that one may have been refused, or be of what was there before. */
  private reload = false

  /** The issues opened, maybe from another record: the lists are read again. What she typed, chose or folded is not of the lists, and stays. */
  private openedAgain(): void {
    if (this.disposed) return
    // What is on screen stays while the new reading is out; hidden, the next show reads.
    if (this.visible) void this.load(); else this.loaded = false
    if (this.mode === 'closed') this.askClosed(true)
  }

  private travelChanged(): void {
    if (this.disposed) return
    const row = hasView(this.deps.travel?.brief())
    if (row !== this.travelRow) { this.travelRow = row; this.host.menuChanged() }
    this.chromeDirty = true
    this.schedule()
  }

  /** The band, or none: nothing is made while there is nothing to say. */
  private paintBand(): void {
    const e = this.deps.travel?.brief()
    const now = this.deps.now()
    const b = this.mode === 'detail' ? undefined : bandOf(e, { now, seen: this.travelSeen })
    // With no list on screen the same words stand in its place.
    const said = b && (b.kind === 'moving' || b.kind === 'stopped') && this.emptyNow(now) !== undefined ? undefined : b
    const sig = said ? JSON.stringify(said) : ''
    if (sig === this.bandSig) return
    this.bandSig = sig
    const held = this.band?.contains(document.activeElement)
    const old = this.band
    this.band = said && bandEl(said)
    if (this.band) this.element.insertBefore(this.band, old ?? this.strip)
    old?.remove()
    if (held) (this.band?.querySelector<HTMLElement>('[data-a]') ?? this.view.scroller).focus({ preventScroll: true })
  }
  private emptyNow(now: number): ReturnType<typeof emptyOf> {
    return this.loaded || this.list.items.length > 0 || this.mode !== 'list' || this.side !== 'issues' ? undefined : emptyOf(this.deps.travel?.brief(), now)
  }

  /** She saw that the issues travel: the band does not come back. */
  private sawTravel(): void {
    if (this.travelSeen || this.deps.travel?.brief()?.record !== 'new') return
    this.travelSeen = true
    this.host.persist()
  }

  private retally(): void {
    this.tally = { n: 0, q: 0, d: 0, c: 0 }
    this.closedHere = 0
    for (const s of this.open.values()) this.count(s, 1)
  }
  private count(s: Summary, sign: 1 | -1): void {
    if (waitsForYou(s)) this.tally.n += sign
    const { q, d, c } = waitsIn(s)
    this.tally.q += sign * q
    this.tally.d += sign * d
    this.tally.c += sign * (c ?? 0)
    if (s.stage === 'closed') this.closedHere += sign
  }
  /** How many of `open` are closed ones that wait for her: the totals count them among the closed. */
  private closedHere = 0

  /** What decides where an issue stands in the list: a change of it moves the issue; any other change redraws only its row. */
  private sigOf(s: Summary): string {
    const sort = this.order === 'name' ? s.title : String(touchedAt(s))
    const shown = this.filtering ? passes(s, this.terms, this.filters, this.names) : true
    return [momentOf(s, this.deps.now()), s.owner ?? '', deskKey(s), JSON.stringify(s.away ?? ''), s.tags.join('\u0002'), s.withYou > 0, s.pause?.kind ?? '', isBlocked(s), sort, this.by === 'moment' && s.withYou > 0 ? waitAt(s) : '', shown].join('\u0001')
  }

  /** An event of the daemon: the summary of an issue (undefined: it is gone). */
  private seen(id: string, s: Summary | undefined): void {
    if (this.disposed) return
    if (this.sel.has(id)) { this.barDirty = true; this.schedule() }
    // An issue that joined or left a shared workflow (or closed) changes the counts of uses: the list of workflows is read again when it is in sight.
    const was = this.open.get(id)?.wfFrom?.join('\u0001') ?? ''
    const now = s && s.stage !== 'closed' ? s.wfFrom?.join('\u0001') ?? '' : ''
    if (was !== now) this.wf.mark()
    const named = this.named.find((n) => n.id === id)
    const heldClosed = this.closed.has(id) || this.found.has(id) || named?.stage === 'closed'
    this.touchNamed(id, s)
    this.touchClosed(id, s)
    this.touchHits(id, s)
    if (this.loading) { this.pending.set(id, s); return }
    if (!this.loaded) return
    const prev = this.open.get(id)
    if (!s || !inList(s)) {
      if (!prev) {
        // A hibernated one the search shows was closed: the footer's count follows.
        if (s?.stage === 'closed' && named && named.stage !== 'closed') { this.closedTotal++; this.chromeDirty = true; this.schedule() }
        return
      }
      this.count(prev, -1)
      this.open.delete(id)
      this.sigs.delete(id)
      this.recount(prev, s)
      this.listDirty = true
      this.chromeDirty = true
      this.schedule()
      return
    }
    if (prev && !newerSummary(prev, s)) return
    if (prev) { this.count(prev, -1); this.recount(prev, s) }
    // One the view or the search held as closed and that is open now was reopened: the footer's count follows.
    else if (heldClosed && s.stage !== 'closed') this.closedTotal = Math.max(0, this.closedTotal - 1)
    this.count(s, 1)
    this.open.set(id, s)
    this.settleUndo(id)
    const sig = this.sigOf(s)
    if (this.sigs.get(id) !== sig) { this.sigs.set(id, sig); this.listDirty = true }
    else for (const k of this.list.keysOf.get(id) ?? []) this.dirtyKeys.add(k)
    this.chromeDirty = true
    this.schedule()
  }

  /** The footer's count follows an issue of the list that closed, was reopened, or is gone. */
  private recount(prev: Summary, s: Summary | undefined): void {
    this.closedTotal = Math.max(0, this.closedTotal + Number(s?.stage === 'closed') - Number(prev.stage === 'closed'))
  }

  /** A tab of these issues opened or closed: only their rows (in both lists, in every group they stand in) are drawn again. */
  private tabsChanged(ids: readonly string[]): void {
    if (this.disposed) return
    for (const id of ids) {
      for (const k of this.list.keysOf.get(id) ?? []) this.dirtyKeys.add(k)
      for (const k of this.clist.keysOf.get(id) ?? []) this.dirtyKeys.add(k)
    }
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

  /** The issue a `#16` search names changed: it stays in sight in its new moment; one that is gone leaves. */
  private touchNamed(id: string, s: Summary | undefined): void {
    const next = s ? namedNext(this.named, this.number, s) : this.named.some((n) => n.id === id) ? this.named.filter((n) => n.id !== id) : this.named
    if (next === this.named) return
    this.named = next
    this.listDirty = true
    this.schedule()
  }

  /** An issue of the daemon's answer to a search changed: its row follows, one that closed leaves, one that now fits joins. */
  private touchHits(id: string, s: Summary | undefined): void {
    if (!this.hitsReady) return
    const held = this.hits.get(id)
    if (!s || !inList(s)) {
      if (held) { this.hits.delete(id); this.hitsTotal = Math.max(0, this.hitsTotal - 1); this.listDirty = true; this.schedule() }
      return
    }
    if (held) {
      if (!newerSummary(held, s)) return
      this.hits.set(id, s)
      if (this.sigOf(held) !== this.sigOf(s)) this.listDirty = true
      else for (const k of this.list.keysOf.get(id) ?? []) this.dirtyKeys.add(k)
      this.schedule()
    } else if (passes(s, this.terms, this.filters, this.names)) {
      this.hits.set(id, s)
      this.hitsTotal++
      this.listDirty = true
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
    // An issue the person is answering, or just answered, keeps its place in "Esperam você" until the list is left.
    // A cut list that is searched shows the daemon's answer (all the open ones), not only the ones it holds.
    const hitsMode = this.hitsMode
    const listed = [...(hitsMode ? this.hits : this.open).values()].filter((s) => !filt || passes(s, this.terms, this.filters, this.names))
    const placed = placeNamed(this.named, listed, this.terms, this.filters, this.names)
    const open = placed.open
      .map((s) => this.held(s))
    const items: PadItem[] = []
    const groups = groupsOf(this.by, open, now, this.names).filter((g) => g.items.length > 0)
    for (const g of groups) sortGroup(this.by, g.key, g.items, this.order)
    for (const g of numberFirst(groups, this.terms)) {
      const gkey = `${this.by}.${g.key}`
      const isOpened = isOpen(this.foldsNow, gkey, this.by === 'moment' && SHUT.has(g.key), filt)
      const you = this.by === 'moment' && g.key === 'you'
      const mkey = `${gkey}|more`
      const opened = this.moreOpen.has(mkey)
      const cut = !filt ? cutOldest(g.items, TOP, opened, (s) => this.pinned(s.id), you ? waitAt : touchedAt) : { shown: g.items, extra: 0, cut: false }
      let q = 0, d = 0, c = 0, blocked = 0
      for (const s of g.items) { const a = waitsIn(s); q += a.q; d += a.d; c += a.c ?? 0; if (isBlocked(s)) blocked++ }
      const note = you ? askWords({ q, d, c }) || 'tudo resolvido' : this.by === 'moment' && g.key === 'stale' ? 'sem mudança há 5 dias ou mais' : ''
      const head: GroupItem = {
        kind: 'group', key: gkey, gkey, title: g.title, count: g.items.length, open: isOpened, you, asks: q + d + c, blocked, note, more: this.listCut,
        owner: this.by === 'owner' && g.key && ownerHere(g.items[0]!) !== undefined ? { slot: g.key, name: g.items[0]!.ownerName ?? g.key } : undefined,
      }
      items.push(head)
      if (!isOpened) continue
      for (const s of cut.shown) {
        items.push({ kind: 'issue', key: `${gkey}|${s.id}`, id: s.id, you, closed: s.stage === 'closed' } satisfies IssueItem)
        const rz = you ? this.resolving.get(s.id) : undefined
        if (rz) items.push({ kind: 'box', key: this.boxKey(s.id), id: s.id, done: rz.phase === 'done' } satisfies BoxItem)
      }
      if (cut.cut) items.push({ kind: 'more', key: mkey, gkey: mkey, open: opened, extra: cut.extra, keep: TOP } satisfies MoreItem)
    }
    // The closed ones a search reached: a group of their own at the end.
    const found = placed.closed.length > 0 ? [...placed.closed] : [...this.found.values()].filter((s) => !open.some((o) => o.id === s.id))
    if (filt && found.length > 0) {
      const gkey = 'x.closed'
      const list = found.sort((a, b) => touchedAt(b) - touchedAt(a))
      const isOpened = isOpen(this.qfolds, gkey, false, true)
      items.push({ kind: 'group', key: gkey, gkey, title: 'Encerradas', count: placed.closed.length || this.foundTotal, open: isOpened, you: false, asks: 0, blocked: 0, note: '', owner: undefined })
      if (isOpened) for (const s of list) items.push({ kind: 'issue', key: `${gkey}|${s.id}`, id: s.id, you: false, closed: true })
    }
    this.list.set(items)
    // Where every open issue stands now, to tell later whether an event moves it (a scan once per rebuild, never per event).
    this.sigs.clear()
    for (const s of this.open.values()) this.sigs.set(s.id, this.sigOf(s))
    this.shownCount = open.length + (hitsMode ? Math.max(0, this.hitsTotal - this.hits.size) : 0) + placed.closed.length
    this.uncounted = placed.uncounted
  }
  private shownCount = 0

  /** The open issues it holds. */
  private get openHeld(): number { return this.open.size - this.closedHere }

  /** Searching a cut list, with the daemon's answer in. */
  private get hitsMode(): boolean { return this.hitsReady && this.filtering }
  /** The list holds less than there is: a group's count is "N+". */
  private get listCut(): boolean { return this.hitsMode ? this.hitsTotal > this.hits.size : this.beyond > 0 }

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
      if (!isOpened) return
      const mkey = `${gkey}|more`
      const opened = this.moreOpen.has(mkey)
      const cut = searching ? { shown: m.items, extra: 0, cut: false } : cutOldest(m.items, TOP, opened, undefined, closedAt)
      for (const s of cut.shown) items.push({ kind: 'issue', key: `${gkey}|${s.id}`, id: s.id, you: false, closed: true })
      if (cut.cut) items.push({ kind: 'more', key: mkey, gkey: mkey, open: opened, extra: cut.extra, keep: TOP })
    })
    this.clist.set(items)
    this.closedShown = all.length
  }
  private closedShown = 0

  // ---- the frame ----------------------------------------------------------------------------

  // While a drag of a row is on the lists are not drawn (see drag-hold.ts): what is due stays marked, and the end draws once.
  private readonly drag = dragHold(document, () => {
    for (const r of this.element.querySelectorAll('.ip-row.dragging')) r.classList.remove('dragging')
    this.schedule()
  })

  /** From the pad's root: a drag of an issue's row carries that one issue, even with a batch chosen. */
  private readonly onDragStart = (e: DragEvent): void => {
    const t = e.target
    const el = t instanceof HTMLElement ? t : undefined
    const row = el?.closest<HTMLElement>('.ip-row')
    const mine = row && (this.list.scroller.contains(row) || this.clist.scroller.contains(row)) ? row : undefined
    const id = dragIssue({
      element: el !== undefined,
      field: el?.closest('input, textarea, select, [contenteditable], .ip-bx') != null,
      link: el?.closest('a[href]') != null,
      id: mine?.dataset.id,
    })
    if (id === undefined || !mine) return
    if (!this.deps.beginDrag(id, e)) { e.preventDefault(); return }
    this.drag.begin()
    mine.classList.add('dragging')
  }

  private schedule(): void {
    if (this.frame || this.disposed || !this.visible || this.drag.active) return
    this.frame = requestAnimationFrame(() => { this.flush() })
  }

  private flush(): void {
    this.frame = 0
    if (this.disposed || !this.visible || this.drag.active) return
    if (this.mode === 'list' && this.side === 'issues') {
      if (this.listDirty && this.loaded) {
        this.listDirty = false
        const held = this.list.scroller.contains(document.activeElement) && document.activeElement !== this.list.scroller
        const key = held ? document.activeElement?.closest<HTMLElement>('[data-key]')?.dataset.key : undefined
        const near = key === undefined ? [] : this.list.near(key)
        this.rebuildList()
        if (this.sel.size > 0) this.barDirty = true
        this.dirtyKeys.clear()
        this.rendering = false
        this.list.render()
        // The row that held the keyboard may be gone (folded, moved out, scrolled out): a neighbour takes it, else the list keeps it.
        if (held && !this.list.scroller.contains(document.activeElement)) {
          const to = key === undefined || this.list.indexOf(key) !== undefined ? undefined : near.find((i) => this.list.rows.rowOf(i.key))
          if (!to || !this.list.focusKey(to.key)) this.list.scroller.focus({ preventScroll: true })
        }
        this.chromeDirty = true
      } else if (this.dirtyKeys.size > 0 || this.rendering) {
        for (const k of this.dirtyKeys) this.list.rows.markDirty(k)
        this.dirtyKeys.clear()
        this.rendering = false
        this.list.rows.render()
      }
    }
    if (this.mode === 'closed' && (this.closedDirty || this.dirtyKeys.size > 0 || this.rendering)) {
      if (this.closedDirty) { this.closedDirty = false; this.rebuildClosed(); if (this.sel.size > 0) this.barDirty = true }
      for (const k of this.dirtyKeys) this.clist.rows.markDirty(k)
      this.dirtyKeys.clear()
      this.rendering = false
      this.clist.render()
      this.chromeDirty = true
    }
    if (this.chromeDirty) { this.chromeDirty = false; this.paintChrome() }
    if (this.barDirty) { this.barDirty = false; this.paintBar() }
    if (this.focusBox) this.takeFocusBox()
    if (this.answered) this.takeNext()
    if (this.afterReopen) this.takeRefocus()
    if (this.showId) this.takeShow()
  }
  private rendering = false

  private onScroll = (): void => { this.list.rows.scrollTop = this.list.scroller.scrollTop; this.rendering = true; this.schedule() }
  private onClosedScroll = (): void => { this.clist.rows.scrollTop = this.clist.scroller.scrollTop; this.rendering = true; this.schedule() }

  // ---- the chrome: strip, chips, counts, footer, the bar's words ---------------------------------

  private paintChrome(): void {
    this.host.setContext(contextOf(this.tally.n))
    this.paintBand()
    if (this.mode === 'list') this.paintList(stripWords(this.tally.n, this.tally.q, this.tally.d, this.tally.c), this.tally.n)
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
      if (b.dataset.v === 'issues') {
        const n = flipCount(this.side, waiting)
        const cnt = b.querySelector('.ip-cnt') as HTMLElement | null
        if (n === 0) cnt?.remove()
        else if (cnt === null) b.append(el('span', 'ip-cnt', String(n)))
        else if (cnt.textContent !== String(n)) cnt.textContent = String(n)
      }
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
    const gone = this.emptyNow(this.deps.now())
    const none = gone !== undefined || (this.list.items.length === 0 && this.loaded)
    if (this.nil.hidden === none) this.nil.hidden = !none
    if (gone) this.nil.replaceChildren(icon('arrows-left-right'), el('h4', '', gone.title), ...gone.lines.map((l) => el('p', '', l)), ...(gone.far ? [farEl(gone.far)] : []))
    else if (none) this.paintNil(filt)
    // The cut: one line at the end of the list says how many are shown of how many there are.
    const words = this.loaded ? cutWords({ held: this.hitsMode ? this.hits.size : this.openHeld, total: this.openHeld + this.beyond, searching: this.hitsMode, matches: this.hitsTotal }) : ''
    if (this.cutLine.textContent !== words) this.cutLine.textContent = words
    if (this.cutLine.hidden === (words !== '')) this.cutLine.hidden = words === ''
    // The footer: the closed ones, one line (only a count here: the list of them is not read until it is asked).
    const closedN = this.closedTotal
    const showFoot = closedN > 0 && this.loaded && this.bar.hidden
    if (this.foot.hidden === showFoot) this.foot.hidden = !showFoot
    if (showFoot && this.footCount.textContent !== String(closedN)) this.footCount.textContent = String(closedN)
  }

  private paintChips(filt: boolean): void {
    const sg: Suggestion[] = this.q.trim() ? suggest(this.q, [...this.open.values()], this.pool(), this.filters) : []
    const all = this.openHeld + this.beyond + this.closedTotal + this.uncounted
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
    return { owners, desks: new Map(everyDesk(this.deps.desks).map((d) => [d.id, d.name])), tags: [...tags].sort((a, b) => a.localeCompare(b, 'pt')) }
  }

  private paintNil(filt: boolean): void {
    const q = this.q.trim()
    const box = this.nil
    box.replaceChildren()
    const h = el('h4', '', filt ? (q ? `Nada com “${q}”` : 'Nada com estes filtros') : 'Tudo encerrado')
    const p = el('p', '', filt ? `Procurei em ${this.openHeld + this.beyond} ${this.openHeld + this.beyond === 1 ? 'aberta' : 'abertas'} e ${this.closedTotal} ${this.closedTotal === 1 ? 'encerrada' : 'encerradas'}${this.filters.length ? ', com os filtros de cima' : ': título, etiqueta, dono e mesa'}.` : 'Nenhuma issue aberta. As antigas estão no rodapé.')
    box.append(icon(filt ? 'magnifying-glass' : 'check'), h, p)
    if (filt) {
      const alt = this.filters.length > 0 && q ? withoutChips(this.open.values(), this.terms, this.names) : 0
      box.append(alt > 0 ? btn('ip-btn', 'dropf', `Sem os filtros aparecem ${alt}`) : btn('ip-btn', 'clear', 'Limpar'))
      if (q) { const b = btn('ip-btn quiet', 'new'); b.dataset.v = q; b.append(icon('plus'), document.createTextNode('Criar issue com este título')); box.append(b) }
    } else { const b = btn('ip-btn', 'new'); b.append(icon('plus'), document.createTextNode('Nova issue')); box.append(b) }
  }

  private paintClosed(): void {
    const q = this.cq.trim()
    const all = this.closedTotal
    const wf = this.cwf
    const n = wf ? this.closed.size : q ? this.ctotal : all
    const rest = wf ? ' ' : q ? ` à vista, ${Math.max(0, all - n)} de fora` : ' ao todo. Nenhuma se apaga sozinha.'
    const sig = `${n}|${rest}|${wf?.name ?? ''}${wf && this.cnext !== undefined ? '+' : ''}`
    if (this.cst.dataset.t !== sig) {
      this.cst.dataset.t = sig
      const kids: Node[] = [el('b', '', `${n}${wf && this.cnext !== undefined ? '+' : ''}`), document.createTextNode(rest)]
      if (wf) {
        const chip = btn('ip-chip on', 'cwf-off', undefined, 'Ver todas as encerradas')
        chip.append(document.createTextNode(`${closedChip('').trim()} `), el('b', '', wf.name), icon('x'))
        kids.push(chip)
      }
      this.cst.replaceChildren(...kids)
    }
    if (this.cclear.hidden === (this.cq !== '')) { this.cclear.hidden = this.cq === ''; this.ckbd.hidden = this.cq !== '' }
    const more = this.cnext !== undefined
    if (this.cmore.hidden === more) this.cmore.hidden = !more
    const none = this.clist.items.length === 0 && !this.cloading
    if (this.cnil.hidden === none) this.cnil.hidden = !none
    if (none) {
      this.cnil.replaceChildren(icon('magnifying-glass'), el('h4', '', q ? `Nada com “${q}”` : 'Nenhuma encerrada'))
      if (q) this.cnil.append(btn('ip-btn', 'clearc', 'Limpar'))
    }
  }

  // ---- gestures -----------------------------------------------------------------------------

  /** A delivery's button in a row: the gestures of an attachment's name (its file, or the issue at the delivery when it has none). */
  private fileGesture(e: MouseEvent): boolean {
    const f = this.deps.files
    const { client } = this.deps
    return fileGesture(e, {
      pathOf: (issue, name) => client.pathOf(issue, name),
      open: (path, how) => { f?.open(path, how) },
      item: (issue, item, how) => { this.deps.openItem?.(issue, item, how) },
      say: (text) => { this.deps.say(text) },
      mac: f?.mac === true,
    })
  }

  /** The middle button (a click event never comes of it). */
  private readonly onAux = (e: MouseEvent): void => { if (e.button === 1) this.fileGesture(e) }

  private readonly onClick = (e: MouseEvent): void => {
    const t = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-a]')
    if (!t) return
    const row = t.closest<HTMLElement>('[data-key]')
    const id = row?.dataset.id
    switch (t.dataset.a) {
      case 'file': this.fileGesture(e); break
      case 'row':
        if (!id) break
        if (e.ctrlKey || e.metaKey) this.pickToggle(id)
        else if (e.shiftKey) this.pickRange(id)
        else this.openIssue(id)
        break
      case 'selgrp': this.pickGroup(row?.dataset.g ?? ''); break
      case 'unsel': this.unpickAll(); break
      case 'resolve': if (id) this.openResolve(id); break
      case 'bxok': { const bid = row?.dataset.id; if (bid) void this.submitBox(bid, 'ok'); break }
      case 'bxback': { const bid = row?.dataset.id; if (bid) void this.submitBox(bid, 'back'); break }
      case 'bxundo': { const bid = row?.dataset.id; if (bid) void this.undoBox(bid); break }
      case 'bxx': { const bid = row?.dataset.id; if (bid) this.closeBox(bid); break }
      case 'bundo': void this.undoBatch(); break
      case 'bgo': { const g = this.note?.go; if (g) this.showInList(g); break }
      case 'bnote-x': this.note = undefined; this.barDirty = true; this.schedule(); break
      case 'tab': if (id) this.deps.openTab(id); break
      case 'menu': if (id) this.rowMenu(id, t); break
      case 'reopen': if (id) void this.reopen(id, row?.dataset.key); break
      case 'fold': this.fold(t.dataset.g ?? row?.dataset.g ?? ''); break
      case 'more': this.toggleMore(row?.dataset.g ?? ""); break
      case 'side': this.setSide(t.dataset.v === 'workflows' ? 'workflows' : 'issues'); break
      case 'by': this.setBy(t.dataset.v as By); break
      case 'delf': this.filters.splice(Number(t.dataset.n), 1); this.filtersChanged(); break
      case 'addf': { const [k, ...v] = (t.dataset.v ?? '').split('|'); this.filters.push({ k: k as Filter['k'], v: v.join('|') }); this.q = this.dropLastWord(this.q); this.input.value = this.q; this.filtersChanged(); break }
      case 'clear': this.q = ''; this.input.value = ''; this.filters = []; this.filtersChanged(); break
      case 'dropf': this.filters = []; this.filtersChanged(); break
      case 'clearq': this.q = ''; this.input.value = ''; this.filtersChanged(); this.input.focus({ preventScroll: true }); break
      case 'clearc': this.cq = ''; this.cinput.value = ''; this.askClosed(true); this.cinput.focus({ preventScroll: true }); break
      case 'cmore': void this.loadClosed(true); break
      case 'cwf-off': this.cwf = undefined; this.askClosed(true); break
      case 'strip': this.goToYou(); break
      case 'travel': this.openTravel(); break
      case 'travel-x': this.sawTravel(); this.chromeDirty = true; this.schedule(); break
      case 'closed': this.openClosed(); break
      case 'new': { const title = t.dataset.v; void this.newIssue(title); break }
      default:
        if (t.dataset.a?.startsWith('ba-')) void this.runBatch(t.dataset.a.slice(3) as BatchAct, t)
    }
  }

  private dropLastWord(q: string): string { return q.trim().split(/\s+/).slice(0, -1).join(' ') }

  private toggleMore(key: string): void {
    if (!key) return
    if (!this.moreOpen.delete(key)) this.moreOpen.add(key)
    this.view.hold = key
    if (this.mode === 'closed') this.closedDirty = true; else this.listDirty = true
    this.schedule()
  }

  private fold(gkey: string): void {
    if (!gkey) return
    const closed = this.mode === 'closed'
    const items = (closed ? this.clist : this.list).items
    const g = items.find((it) => it.kind === 'group' && it.gkey === gkey) as GroupItem | undefined
    const map = closed ? this.cfolds : this.foldsNow
    map[gkey] = !(g?.open ?? true)
    this.view.hold = gkey
    if (closed) { this.closedDirty = true } else { this.listDirty = true; if (!this.filtering) this.host.persist() }
    this.schedule()
  }

  private setBy(by: By): void {
    if (!BYS.some((b) => b[0] === by) || this.by === by) return
    this.by = by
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
    this.syncWf()
    this.schedule()
  }

  private filtersChanged(): void {
    this.listDirty = true
    this.chromeDirty = true
    this.askFound()
    this.askHits()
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

  /** A search of the list reaches the closed ones too (and `#16` the issue 16, whatever its moment): asked once the typing pauses, an old answer dropped, and let go when the search ends. */
  private askFound(): void {
    clearTimeout(this.foundTimer)
    const seq = ++this.foundSeq
    const asked = parseTerms(this.q)
    const words = daemonWords(asked), number = numberAsked(asked)
    const closedOk = number !== undefined || !this.filters.some((f) => f.k === 'ask' || f.k === 'blocked')
    if (number !== this.number) {
      this.number = number
      this.named = []
      this.listDirty = true
      // The group the number brings shows open, even one she folded in another search.
      if (number !== undefined) this.qfolds = {}
    }
    if (number !== undefined && this.found.size + this.foundTotal > 0) { this.found.clear(); this.foundTotal = 0; this.listDirty = true }
    if (!this.filtering || !closedOk) {
      if (this.found.size > 0 || this.foundTotal > 0) { this.found.clear(); this.foundTotal = 0; this.listDirty = true }
      return
    }
    this.foundTimer = setTimeout(() => {
      void (async () => {
        try {
          // `#16` names one issue: it is read by its number, for a page of the words may be cut before it.
          if (number !== undefined) {
            const read = await this.deps.client.readNumber(number)
            if (seq !== this.foundSeq || this.disposed) return
            // What an event brought meanwhile stays when it is the newer; one that is no longer read is gone.
            const held = this.named.filter((n) => read.some((s) => s.id === n.id))
            this.named = read.reduce<readonly Summary[]>((all, s) => namedNext(all, number, s), held)
            this.listDirty = true
            this.schedule()
            return
          }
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

  /**
   * A cut list searched: the held issues are only the last touched, so the daemon answers the search (the words and the owner, desk, tag a single chip names),
   * a page of 200 at a time up to the CAP, and the list shows that answer. Until it comes the held ones are filtered, as before. Not cut, or not searching: nothing asked.
   */
  private askHits(): void {
    clearTimeout(this.hitsTimer)
    const seq = ++this.hitsSeq
    if (!this.filtering || this.beyond === 0) {
      if (this.hitsReady || this.hits.size > 0) { this.hits.clear(); this.hitsReady = false; this.hitsTotal = 0; this.listDirty = true; this.chromeDirty = true }
      return
    }
    const args = searchArgs(daemonWords(parseTerms(this.q)), this.filters)
    this.hitsTimer = setTimeout(() => {
      void (async () => {
        try {
          const got: Summary[] = []
          let cursor: string | undefined
          let total = 0
          for (let i = 0; i < MAX_PAGES; i++) {
            const page = await this.deps.client.list({ ...args, limit: PAGE, ...(cursor ? { cursor } : {}) }, { keep: false })
            if (seq !== this.hitsSeq || this.disposed) return
            got.push(...page.issues)
            if (i === 0) total = page.total
            cursor = page.next
            if (!cursor) break
          }
          this.hits.clear()
          for (const s of got) this.hits.set(s.id, s)
          this.hitsTotal = total
          this.hitsReady = true
          this.listDirty = true
          this.chromeDirty = true
          this.schedule()
        } catch (e) { if (seq === this.hitsSeq) this.deps.say(e instanceof Error ? e.message : String(e)) }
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
    this.askFound()
    this.askHits()
    this.listDirty = true
    this.chromeDirty = true
    this.host.persist()
    this.host.menuChanged()
    this.list.rows.scrollTop = 0
    this.list.rows.setScrollTop(0)
    this.schedule()
  }

  /** The row that reopens goes away from this view (the issue leaves for the list): the keyboard goes to the next issue row, else the one before, else the list itself. */
  private async reopen(id: string, key?: string): Promise<void> {
    const view = this.view
    const at = key === undefined ? undefined : view.indexOf(key)
    if (key !== undefined && at !== undefined && this.element.contains(document.activeElement)) {
      const near: string[] = []
      for (let i = at + 1; i < view.items.length && near.length < 1; i++) if (view.items[i]!.kind === 'issue') near.push(view.items[i]!.key)
      for (let i = at - 1; i >= 0 && near.length < 2; i--) if (view.items[i]!.kind === 'issue') near.push(view.items[i]!.key)
      this.afterReopen = { mode: this.mode, near, gone: key }
    }
    if (!(await this.runOne('reopen', id))) this.afterReopen = undefined
  }

  /** Once the reopened row is gone (the event came, the view was rebuilt) and nothing in the pad holds the keyboard, give it to the row that took its place. */
  private takeRefocus(): void {
    const r = this.afterReopen
    if (!r) return
    if (this.mode !== r.mode) { this.afterReopen = undefined; return }
    const view = this.view
    if (view.indexOf(r.gone) !== undefined) return
    this.afterReopen = undefined
    const active = document.activeElement
    // Typing somewhere else (a search, a box): that keeps the keyboard. A recycled row, a hidden button or the body: it goes to the next row.
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return
    for (const k of r.near) {
      const i = view.indexOf(k)
      if (i !== undefined) { this.focusAt(view, i); return }
    }
    view.scroller.focus({ preventScroll: true })
  }

  private async newIssue(title?: string): Promise<void> {
    const id = await this.deps.create(title)
    if (id) this.openIssue(id)
  }

  /** "Nova issue" for the pad's bar. */
  create(): void { void this.newIssue() }

  // ---- the multi-select and the batch bar ----------------------------------------------------

  private get view(): ListView { return this.mode === 'closed' ? this.clist : this.list }

  /** A change of the choice draws again only the rows it reaches (their issue rows and group heads) and the bar. */
  private pickChanged(ids: Iterable<string>): void {
    const view = this.view
    for (const id of ids) {
      for (const k of view.keysOf.get(id) ?? []) {
        this.dirtyKeys.add(k)
        const g = view.groupOf.get(k)
        if (g) this.dirtyKeys.add(g)
      }
    }
    this.barDirty = true
    this.schedule()
  }

  private pickToggle(id: string): void {
    if (this.mode === 'detail') return
    this.note = undefined
    if (this.sel.has(id)) this.sel.delete(id); else this.sel.add(id)
    this.anchor = id
    this.pickChanged([id])
  }

  private pickRange(id: string): void {
    if (this.mode === 'detail') return
    this.note = undefined
    const order = [...new Set(this.view.items.flatMap((it) => (it.kind === 'issue' ? [it.id] : [])))]
    const added: string[] = []
    for (const x of rangeIds(order, this.anchor, id)) if (!this.sel.has(x)) { this.sel.add(x); added.push(x) }
    this.anchor ??= id
    this.pickChanged(added)
  }

  private pickGroup(gkey: string): void {
    const ids = this.view.groupIds.get(gkey) ?? []
    const { add, drop } = groupToggle(ids, this.sel)
    this.note = undefined
    for (const id of add) this.sel.add(id)
    for (const id of drop) this.sel.delete(id)
    this.anchor = ids[ids.length - 1]
    this.pickChanged([...add, ...drop])
  }

  private unpickAll(): void {
    if (this.sel.size === 0) return
    const ids = [...this.sel]
    this.sel.clear()
    this.anchor = undefined
    this.pickChanged(ids)
  }

  private chosen(): Summary[] {
    const out: Summary[] = []
    for (const id of this.sel) { const s = this.env.summary(id); if (s) out.push(s) }
    return out
  }

  /** The bar: how many are chosen (and how many are out of view), what each act reaches; or the note that follows a batch. */
  private paintBar(): void {
    for (const id of [...this.sel]) if (!this.env.summary(id)) this.sel.delete(id)
    const n = this.sel.size
    const picking = n > 0
    const noting = !picking && this.note !== undefined
    const show = picking || noting
    if (this.bar.hidden === show) { this.bar.hidden = !show; this.chromeDirty = true; this.schedule() }
    this.element.classList.toggle('picking', picking)
    this.barHead.hidden = !picking
    this.barActs.hidden = !picking
    this.barNote.hidden = !noting
    if (picking) {
      const view = this.view
      let out = 0
      for (const id of this.sel) if (!view.keysOf.has(id)) out++
      const w = chosenWords(n, out)
      if (this.barN.textContent !== w.head) this.barN.textContent = w.head
      if (this.barOut.textContent !== w.out) { this.barOut.textContent = w.out; this.barOut.hidden = w.out === '' }
      const chosen = this.chosen()
      const buttons = Array.from(this.barActs.children) as HTMLButtonElement[]
      BATCH_ACTS.forEach((act, i) => {
        const b = buttons[i]!
        const r = reachOf(act, chosen)
        const [, count] = Array.from(b.children) as HTMLElement[]
        const words = reachWords(r)
        if (count!.textContent !== words) count!.textContent = words
        const title = reachTitle(act, r)
        if (b.title !== title) { b.title = title; b.setAttribute('aria-label', `${BATCH_LABEL[act]}. ${title}`) }
        b.disabled = r.c === 0
      })
    } else if (noting) {
      const [text, undo, go] = Array.from(this.barNote.children) as HTMLElement[]
      if (text!.textContent !== this.note!.text) text!.textContent = this.note!.text
      go!.hidden = this.note!.go === undefined
      ;(undo as HTMLButtonElement).disabled = this.note!.busy
    }
  }

  private apply(act: BatchAct, id: string, ask?: PauseAsk, desk?: string): Promise<unknown> {
    const c = this.deps.client
    switch (act) {
      case 'resume': return c.resume(id)
      case 'suspend': return c.suspend(id, ask ?? {})
      case 'hibernate': return c.hibernate(id, ask ?? {})
      case 'close': return c.close(id)
      case 'reopen': return c.reopen(id)
      case 'desk': return c.setDesk(id, desk ?? '')
    }
  }

  /** The desk menu of "Levar para": the pick, or undefined when the menu closes without one. */
  private askDesk(opener: HTMLElement): Promise<string | undefined> {
    return new Promise((resolve) => {
      const rows: ContextMenuEntry[] = []
      for (const d of everyDesk(this.deps.desks)) {
        if (d.drawer && rows.length > 0 && !rows.includes('sep')) rows.push('sep')
        rows.push({ id: `issues.batch-desk-${d.id}`, icon: d.drawer ? 'lightning' : 'squares-four', label: d.name, run: () => { resolve(d.id) } })
      }
      rows.push('sep', { id: 'issues.batch-desk-none', icon: 'x', label: 'Sem mesa', run: () => { resolve('') } })
      const r = opener.getBoundingClientRect()
      this.deps.menuAt(r.left, r.top, rows, opener)
    })
  }

  /** One act over the chosen it reaches; the others stay as they are. A refusal of one never stops the rest. */
  private async runBatch(act: BatchAct, opener: HTMLElement): Promise<void> {
    if (this.batching || !(BATCH_ACTS as readonly string[]).includes(act)) return
    const chosen = this.chosen()
    let target: string | undefined
    if (act === 'desk') {
      target = await this.askDesk(opener)
      if (target === undefined || this.disposed) return
    }
    await this.perform(act, chosen, target, false)
  }

  /** An act from one row's menu: the batch path with a one-item choice, so the note and the undo are the same. True when it was done. */
  private async runOne(act: BatchAct, id: string, desk?: string): Promise<boolean> {
    const s = this.env.summary(id)
    if (!s || this.batching) return false
    return this.perform(act, [s], act === 'desk' ? desk ?? '' : undefined, true)
  }

  private async perform(act: BatchAct, chosen: Summary[], target: string | undefined, one: boolean): Promise<boolean> {
    const hit = chosen.filter((s) => applies(act, s, target))
    if (hit.length === 0) { this.deps.say(one ? `${BATCH_LABEL[act]}: não vale para esta issue agora.` : `${BATCH_LABEL[act]}: nenhuma das ${chosen.length} escolhidas se aplica.`); return false }
    let ask: PauseAsk | undefined
    if (act === 'suspend' || act === 'hibernate') {
      ask = await this.deps.askPause(act === 'suspend' ? 'suspended' : 'hibernated', hit.length === 1 ? issueTitled(hit[0]!) : `${hit.length} issues`)
      if (ask === undefined || this.disposed) return false
    }
    this.batching = true
    const results = await Promise.allSettled(hit.map((s) => this.apply(act, s.id, ask, target)))
    this.batching = false
    if (this.disposed) return false
    const done = hit.filter((_, i) => results[i]!.status === 'fulfilled')
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    if (failed.length > 0) {
      const why = failed[0]!.reason
      const reason = why instanceof Error ? why.message : String(why)
      this.deps.say(one ? reason : `${BATCH_LABEL[act]}: ${failed.length} de ${hit.length} não foram. ${reason}`)
    }
    if (done.length === 0) return false
    const plan = undoPlan(act, done, target)
    const ids = [...this.sel]
    this.sel.clear()
    this.anchor = undefined
    const first = done[0]!
    const text = one
      ? oneWords(act, first.title, { lost: first.withYou, ...(first.away?.used ? { usedAway: first.away.used } : {}), desk: target ? this.deps.desks.nameOf(target) ?? target : '', drawer: everyDesk(this.deps.desks).some((d) => d.drawer && d.id === target) })
      : doneWords(act, done.length, act === 'close' ? done.reduce((n, s) => n + (s.away?.used ?? 0), 0) : 0)
    this.note = { text, plan, busy: false, ...(one && act === 'reopen' ? { go: first.id } : {}) }
    this.pickChanged(ids)
    this.barDirty = true
    this.schedule()
    return true
  }

  /** "Ver na lista": the list (leaving the closed view or a detail), the row brought into sight. */
  private showInList(id: string): void {
    if (this.mode === 'detail') this.disposeDetail()
    if (this.mode === 'closed') this.dropClosed()
    this.stack.length = 0
    this.mode = 'list'
    this.side = 'issues'
    this.showId = id
    this.listDirty = true
    this.host.persist()
    this.paintMode()
    this.paintCrumb()
    this.schedule()
  }
  private showId: string | undefined

  private takeShow(): void {
    const id = this.showId
    if (!id || this.mode !== 'list') { this.showId = undefined; return }
    const at = this.list.items.findIndex((i) => i.kind === 'issue' && i.id === id)
    this.showId = undefined
    if (at < 0) return
    this.list.rows.setScrollTop(this.list.topOf(at))
    this.rendering = true
    this.schedule()
  }

  /** Reverses exactly the last batch: each issue goes back to what it was before it. */
  private async undoBatch(): Promise<void> {
    const note = this.note
    if (!note || note.busy || this.batching) return
    note.busy = true
    this.barDirty = true
    this.schedule()
    const results = await Promise.allSettled(note.plan.map((st) => this.apply(st.act, st.id, st.act === 'suspend' || st.act === 'hibernate' ? st.ask : undefined, st.act === 'desk' ? st.desk : undefined)))
    if (this.disposed) return
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    if (failed.length > 0) {
      const why = failed[0]!.reason
      this.deps.say(`Desfazer: ${failed.length} de ${note.plan.length} não voltaram. ${why instanceof Error ? why.message : String(why)}`)
    } else this.deps.say(`Desfeito: ${note.plan.length === 1 ? '1 issue voltou' : `${note.plan.length} issues voltaram`} ao que era.`)
    if (this.note === note) this.note = undefined
    this.barDirty = true
    this.schedule()
  }

  /** What the person chose and what follows is let go once the list is left. */
  private dropWork(): void {
    this.sel.clear()
    this.anchor = undefined
    this.note = undefined
    this.resolving.clear()
    this.kept.clear()
    this.focusBox = undefined
    this.lastDone = undefined
    this.barDirty = true
    this.schedule()
  }

  // ---- the answer inside the list ------------------------------------------------------------

  private boxKey(id: string): string { return `${BOX_GROUP}|${id}|box` }
  private pinned(id: string): boolean { return this.resolving.has(id) || this.kept.has(id) }

  private held(s: Summary): Summary {
    const r = this.resolving.get(s.id)
    return r ? heldRow(s, r.since) : s
  }

  private boxView(id: string): BoxView | undefined {
    const r = this.resolving.get(id)
    if (!r) return undefined
    const owner = this.env.summary(id)?.ownerName
    const typed = r.draft.trim() !== ''
    const base = { typed, draft: r.draft, ver: r.ver, undo: false, busy: false, note: r.note }
    if (r.phase === 'done') return { ...base, mode: 'done', lead: '', text: r.note, placeholder: '', ok: '', typed: false, draft: '', undo: r.undoItem !== undefined, note: '' }
    const busy = r.phase !== 'ready'
    if (r.kind === 'q') {
      const sug = r.suggestion
      return {
        ...base, mode: 'q', busy, lead: r.phase === 'loading' ? '' : sug ? suggests(owner) : 'Pergunta:', text: r.phase === 'loading' ? 'Lendo a issue…' : sug ?? r.text,
        placeholder: 'Sua resposta', ok: typed || !sug ? 'Responder' : 'Seguir a sugestão',
      }
    }
    return {
      ...base, mode: 'd', busy, lead: r.phase === 'loading' ? '' : 'Entrega:', text: r.phase === 'loading' ? 'Lendo a issue…' : r.text,
      placeholder: 'Se for devolver, diga o que falta', ok: 'Aprovar',
    }
  }

  private touchBox(id: string): void { this.dirtyKeys.add(this.boxKey(id)); this.schedule() }

  /** Opens the box under a row of "Esperam você": the issue's own acts (resolve, approve, return) are the ones the box runs. */
  private openResolve(id: string): void {
    const s = this.env.summary(id)
    if (!s || this.mode !== 'list' || this.by !== 'moment' || !(this.list.keysOf.get(id) ?? []).some((k) => k.startsWith(`${BOX_GROUP}|`))) return
    if (s.questions === 0 && s.delivered === 0) return
    if (this.resolving.has(id)) { this.focusBox = id; this.schedule(); return }
    const kind = s.questions > 0 ? 'q' : 'd'
    this.resolving.set(id, { kind, since: waitAt(s), phase: 'loading', item: undefined, suggestion: undefined, text: '', draft: '', ver: ++this.resolveVer, note: '', undoItem: undefined })
    this.focusBox = id
    this.list.hold = youKey(id)
    this.listDirty = true
    this.schedule()
    void (async () => {
      try {
        const doc = await this.deps.client.readOnce(id)
        const r = this.resolving.get(id)
        if (!r || r.phase !== 'loading' || this.disposed) return
        if (kind === 'q') { const q = doc.questions.find((x) => x.state === 'open'); if (q) { r.item = q.id; r.text = q.text; r.suggestion = q.suggestion } }
        else { const d = doc.deliverables.find((x) => x.state === 'delivered'); if (d) { r.item = d.id; r.text = d.text } }
        if (r.item === undefined) { this.deps.say('Nada espera você nesta issue agora.'); this.resolving.delete(id); this.focusBox = undefined; this.listDirty = true; this.schedule(); return }
        r.phase = 'ready'
        this.touchBox(id)
      } catch (e) {
        if (this.resolving.delete(id)) { this.focusBox = undefined; this.listDirty = true; this.schedule() }
        this.deps.say(e instanceof Error ? e.message : String(e))
      }
    })()
  }

  private closeBox(id: string, refocus = false): void {
    this.list.hold = youKey(id)
    this.resolving.delete(id)
    this.kept.delete(id)
    if (this.lastDone === id) this.lastDone = undefined
    this.focusBox = undefined
    this.listDirty = true
    this.schedule()
    if (refocus && !this.list.focusKey(youKey(id))) this.list.scroller.focus({ preventScroll: true })
  }

  /** The box's act: a question is answered (the text, else the suggestion); a delivery is approved, or returned with what is missing. */
  private async submitBox(id: string, how: 'ok' | 'back'): Promise<void> {
    const r = this.resolving.get(id)
    if (!r || r.phase !== 'ready' || r.item === undefined) return
    const owner = this.env.summary(id)?.ownerName
    const draft = r.draft.trim()
    if (r.kind === 'd' && how === 'back' && draft === '') {
      r.note = 'Escreva o que falta ou está errado: sem isso quem entregou não sabe o que refazer.'
      this.focusBox = id
      this.touchBox(id)
      return
    }
    r.phase = 'busy'
    r.note = ''
    this.touchBox(id)
    const c = this.deps.client
    try {
      let said: string
      if (r.kind === 'q') { await c.resolve(id, r.item, draft || r.suggestion || undefined); r.undoItem = r.item; said = 'Respondida.' }
      else if (how === 'ok') { await c.approve(id, [r.item]); said = 'Aprovada.' }
      else { await c.returnDeliverable(id, r.item, draft); said = 'Devolvida.' }
      if (this.resolving.get(id) !== r || this.disposed) return
      r.phase = 'done'
      r.note = `${said} ${ownerFollows(owner)}`
      r.draft = ''
      this.kept.add(id)
      if (r.undoItem !== undefined) this.lastDone = id
      this.listDirty = true
      this.list.hold = youKey(id)
      if (this.visible) this.answered = id
      this.schedule()
    } catch (e) {
      if (this.resolving.get(id) !== r || this.disposed) return
      r.phase = 'ready'
      r.note = e instanceof Error ? e.message : String(e)
      this.focusBox = id
      this.touchBox(id)
    }
  }

  /** Once the note of the answer is drawn, the keyboard goes to the next issue that waits (else the one before), unless she took it somewhere else. */
  private takeNext(): void {
    const id = this.answered
    this.answered = undefined
    if (id === undefined || this.mode !== 'list') return
    const held = document.activeElement
    const ours = !held || held === document.body || held === this.list.scroller || !held.isConnected || held.closest<HTMLElement>('[data-key]')?.dataset.id === id
    if (!ours) return
    const next = this.list.near(youKey(id)).find((i) => i.you && (this.open.get(i.id)?.withYou ?? 0) > 0)
    if (next) this.focusAt(this.list, this.list.indexOf(next.key)!)
    else this.list.scroller.focus({ preventScroll: true })
  }

  /** "Desfazer" of an answered question: it is open again, and the row is as it was. */
  private async undoBox(id: string): Promise<void> {
    const r = this.resolving.get(id)
    if (!r || r.phase !== 'done' || r.undoItem === undefined) return
    try {
      await this.deps.client.reopenQuestion(id, r.undoItem)
      if (this.resolving.get(id) !== r) return
      r.undone = true
      this.settleUndo(id)
    } catch (e) { this.deps.say(e instanceof Error ? e.message : String(e)) }
  }

  private settleUndo(id: string): void {
    const r = this.resolving.get(id), s = this.open.get(id) ?? this.hits.get(id)
    if (!r?.undone || (s && !waitsAgain(s, r.since))) return
    this.resolving.delete(id)
    this.kept.delete(id)
    if (this.lastDone === id) this.lastDone = undefined
    this.listDirty = true
    this.schedule()
  }

  private readonly onBoxInput = (e: Event): void => {
    const t = e.target as HTMLInputElement
    if (!t.classList.contains('ip-bx-in')) return
    const id = t.closest<HTMLElement>('[data-key]')?.dataset.id
    const r = id ? this.resolving.get(id) : undefined
    if (!id || !r) return
    const before = r.draft.trim() !== ''
    r.draft = t.value
    if ((r.draft.trim() !== '') !== before) this.touchBox(id)
  }

  /** Once the box is in the list, the keyboard goes into its field (scrolled to first if the window does not hold it). */
  private takeFocusBox(): void {
    const id = this.focusBox
    if (!id || this.mode !== 'list') return
    const key = this.boxKey(id)
    const i = this.list.indexOf(key)
    if (i === undefined) return
    const row = this.list.rows.rowOf(key)
    if (!row) { this.keepInView(this.list, i); this.list.rows.render() }
    const input = this.list.rows.rowOf(key)?.querySelector<HTMLInputElement>('.ip-bx-in')
    if (input && !input.hidden && !input.disabled) { input.focus({ preventScroll: true }); this.focusBox = undefined }
  }

  // ---- keyboard -----------------------------------------------------------------------------

  private readonly onKey = (e: KeyboardEvent): void => {
    const t = e.target as HTMLElement
    const typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t.isContentEditable
    if (t.classList.contains('ip-bx-in')) {
      const bid = t.closest<HTMLElement>('[data-key]')?.dataset.id
      if (bid && e.key === 'Enter') { e.preventDefault(); void this.submitBox(bid, 'ok') }
      else if (bid && e.key === 'Escape') { e.preventDefault(); this.closeBox(bid, true) }
      return
    }
    if (e.key === 'Escape' && !e.defaultPrevented && !typing && this.sel.size > 0) { e.preventDefault(); this.unpickAll(); return }
    if ((e.key === 'z' || e.key === 'Z') && e.ctrlKey && !e.shiftKey && !e.altKey && !typing) {
      if (this.note || this.lastDone) { e.preventDefault(); if (this.note) void this.undoBatch(); else if (this.lastDone) void this.undoBox(this.lastDone) }
      return
    }
    if (e.key === 'Escape' && !e.defaultPrevented) {
      if (t === this.input && (this.q !== '' || this.filters.length > 0)) { e.preventDefault(); this.q = ''; this.input.value = ''; this.filters = []; this.filtersChanged(); return }
      if (t === this.cinput && this.cq !== '') { e.preventDefault(); this.cq = ''; this.cinput.value = ''; this.askClosed(true); return }
      if (typing && (t === this.input || t === this.cinput)) { e.preventDefault(); this.focus(); return }
      if (this.mode !== 'list' && !typing) { e.preventDefault(); this.back(); return }
      return
    }
    if (t === this.input && !e.isComposing && !e.defaultPrevented && plainKey(e)) {
      const act = searchKeyOf(e.key, this.input.value === '', this.filters.length)
      if (act === 'chip-pop') { e.preventDefault(); this.filters.pop(); this.filtersChanged(); return }
      if (act) {
        const at = this.list.items.findIndex((i) => i.kind === 'issue')
        const first = this.list.items[at]
        if (first?.kind === 'issue') { e.preventDefault(); if (act === 'first-focus') this.focusAt(this.list, at); else this.openIssue(first.id) }
        return
      }
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const radio = t.closest<HTMLElement>('.ip-by [role="radio"]')
      const next = radio && !e.isComposing && plainKey(e) ? byStep(e.key, this.by) : undefined
      if (next) { e.preventDefault(); this.setBy(next); this.byBar.querySelector<HTMLElement>(`[data-v="${next}"]`)?.focus(); return }
    }
    if (e.defaultPrevented || typing || e.altKey || e.metaKey) return
    if (e.key === '/' && !e.ctrlKey) {
      e.preventDefault()
      if (this.mode === 'list' && this.side === 'workflows') this.wf.focus()
      else if (this.mode !== 'detail') (this.mode === 'closed' ? this.cinput : this.input).focus()
      return
    }
    if (this.mode === 'detail' || (this.mode === 'list' && this.side === 'workflows')) return
    const row = t.closest<HTMLElement>('[data-key]')
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); this.moveFocus(row?.dataset.key, e.key === 'ArrowDown' ? 1 : -1); return }
    const id = row?.dataset.id
    if (!id) return
    if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); this.deps.openTab(id); return }
    if (e.key.toLowerCase() === 'e' && plainKey(e) && this.mode === 'list') {
      const fb = row!.querySelector<HTMLElement>('.ip-fb[data-file]')
      if (fb && !fb.hidden) { e.preventDefault(); fb.click(); return }
    }
    if (e.key.toLowerCase() === 'r' && !e.ctrlKey && this.mode === 'list') { e.preventDefault(); this.openResolve(id); return }
    if (e.key === ' ' && e.ctrlKey) { e.preventDefault(); this.pickToggle(id); return }
    if (e.key.toLowerCase() === 'm' && !e.ctrlKey) {
      e.preventDefault()
      const b = row!.querySelector<HTMLElement>('[data-a="menu"]')!
      this.rowMenu(id, b)
    }
  }

  /**
   * The row's "⋯": the issue's own rows, led by the rows of the row's hover buttons that are showing (Responder / Conferir, Reabrir, Abrir em guia),
   * so no button of a row is the only way to its act. They follow the buttons' own `hidden`, read from the DOM the row was bound with.
   */
  private rowMenu(id: string, opener: HTMLElement, at?: { x: number; y: number }): void {
    const row = opener.closest<HTMLElement>('.ip-row')
    const shown = (a: string): HTMLElement | undefined => {
      const b = row?.querySelector<HTMLElement>(`[data-a="${a}"]`) ?? undefined
      return b && !b.hidden ? b : undefined
    }
    const extra: ActMenuRow[] = []
    const res = shown('resolve')
    if (res) extra.push({ id: 'issues.pad-answer', icon: 'chat-circle-dots', label: res.textContent || 'Responder', run: () => { this.openResolve(id) } })
    if (shown('reopen')) extra.push({ id: 'issues.pad-reopen', icon: 'arrow-counter-clockwise', label: 'Reabrir', run: () => { void this.reopen(id, row?.dataset.key) } })
    extra.push({ id: 'issues.pad-open-tab', icon: 'arrow-square-out', label: 'Abrir em guia', run: () => { this.deps.openTab(id) } }, 'sep')
    const r = opener.getBoundingClientRect()
    this.deps.menu(id, at?.x ?? r.left, at?.y ?? r.bottom, opener, extra, (act, desk) => { void this.runOne(act, id, desk) })
  }

  /**
   * The right click on an issue's row (open list and closed months) opens the menu of its ⋯ at the pointer. The key (ContextMenu,
   * Shift+F10) arrives here too, with no pointer: the menu then hangs from the row. Text fields and the answer box keep the system's menu.
   */
  private readonly onContext = (e: MouseEvent): void => {
    if (e.defaultPrevented) return
    const t = e.target as HTMLElement | null
    if (!t || t.closest('input, textarea, select, [contenteditable]')) return
    const row = t.closest<HTMLElement>('.ip-row')
    const id = row?.dataset.id
    if (!row || !id || !(this.list.scroller.contains(row) || this.clist.scroller.contains(row))) return
    e.preventDefault()
    const opener = row.querySelector<HTMLElement>('[data-a="menu"]') ?? row
    if (e.button === 2) { this.rowMenu(id, opener, { x: e.clientX, y: e.clientY }); return }
    const r = row.getBoundingClientRect()
    this.rowMenu(id, opener, { x: r.left + 24, y: r.bottom })
  }

  /** Arrow keys walk the rows in order (the rows in the DOM are not in order: the window moves them by a transform). */
  private moveFocus(from: string | undefined, dir: 1 | -1): void {
    const view = this.mode === 'closed' ? this.clist : this.list
    const at = from === undefined ? (dir > 0 ? -1 : view.items.length) : view.indexOf(from) ?? -1
    this.focusAt(view, Math.min(view.items.length - 1, Math.max(0, at + dir)))
  }
  private focusAt(view: ListView, next: number): void {
    const item = view.items[next]
    if (!item || this.drag.active) return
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
    this.dropWork()
    const view = this.mode === 'closed' ? this.clist : this.list
    const focus = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-key]')?.dataset.key
    this.stack.push({ mode: this.mode, scroll: this.mode === 'detail' ? 0 : view.rows.scrollTop, focus, id: this.detailId, wf: this.mode === 'detail' && this.detailKind === 'workflow' ? this.detailId : undefined, ...(this.mode === 'detail' && this.detailKind === 'travel' ? { travel: true as const } : {}) })
  }

  openIssue(id: string): void {
    if (this.mode === 'detail' && this.detailKind === 'issue' && this.detailId === id) return
    // From one issue to another the way back stays where it was; from a workflow the workflow is what comes back.
    if (this.mode === 'detail' && this.detailKind === 'issue') this.disposeDetail()
    else { this.push(); if (this.mode === 'detail') this.disposeDetail() }
    this.mode = 'detail'
    this.detailKind = 'issue'
    this.detailId = id
    const s = this.env.summary(id)
    this.detailTitle = paneTitle(s?.title, s?.number)
    this.detail = this.deps.detail(id, this.detailBox, (t) => { if (t && t !== this.detailTitle) { this.detailTitle = t; this.paintCrumb() } })
    this.detail.setVisible(this.visible)
    this.paintMode()
    this.paintCrumb()
    if (this.visible) this.focus()
  }

  /** A shared workflow as the detail: its text (the tab's own pane) and, under it, who uses it. */
  openWorkflow(id: string): void {
    if (this.mode === 'detail' && this.detailKind === 'workflow' && this.detailId === id) return
    if (this.mode !== 'detail' || this.detailKind === 'travel') this.push()
    if (this.mode === 'detail') this.disposeDetail()
    this.mountWorkflow(id)
  }

  /** How the issues travel, as the detail: what waits for an answer, how far it is, the summary. */
  openTravel(): void {
    if (!this.deps.travel || (this.mode === 'detail' && this.detailKind === 'travel')) return
    this.push()
    if (this.mode === 'detail') this.disposeDetail()
    this.mountTravel()
  }

  private mountTravel(): void {
    const watch = this.deps.travel!
    this.mode = 'detail'
    this.detailKind = 'travel'
    this.detailId = undefined
    this.detailTitle = TRAVEL.crumb
    const view = this.travelView = new TravelView({
      watch, now: () => this.deps.now(),
      title: async (kind, id) => (kind === 'workflow' ? (await this.deps.client.workflowList()).find((w) => w.id === id)?.name : (this.env.summary(id) ?? this.deps.client.summary(id) ?? (await this.deps.client.readOnce(id)).summary).title),
      // The issue as a tab, so the list of what to answer stays; the workflow in the pad, with the way back to it.
      open: (kind, id, item) => { if (kind === 'workflow') this.openWorkflow(id); else if (item !== undefined && this.deps.openItem) this.deps.openItem(id, item, 'open'); else this.deps.openTab(id) },
    })
    this.detailBox.append(view.element)
    this.detail = view
    view.setVisible(this.visible)
    this.sawTravel()
    this.paintMode()
    this.paintCrumb()
    this.schedule()
    if (this.visible) this.focus()
  }

  private mountWorkflow(id: string): void {
    this.mode = 'detail'
    this.detailKind = 'workflow'
    this.detailId = id
    this.detailTitle = ''
    const box = el('div', 'ip-wdet')
    this.detailBox.append(box)
    this.detail = this.deps.workflows.detail(id, box, {
      onTitle: (t) => { if (t && t !== this.detailTitle) { this.detailTitle = t; this.paintCrumb() } },
      openAll: () => { this.showWorkflows() },
    })
    this.uses = new WorkflowUses(id, {
      client: this.deps.client, say: (t) => { this.deps.say(t) },
      openIssue: (issue) => { this.openIssue(issue) },
      openClosed: (wf) => { this.openClosed({ id: wf, name: this.detailTitle || wf }) },
    })
    box.append(this.uses.element)
    this.detail.setVisible(this.visible)
    this.uses.setVisible(this.visible)
    this.paintMode()
    this.paintCrumb()
    if (this.visible) this.focus()
  }

  /** The closed view; with `workflow`, only the closed issues that followed it (a chip says so and takes the filter away). */
  openClosed(workflow?: { id: string; name: string }): void {
    if (this.mode === 'closed') return
    this.push()
    if (this.mode === 'detail') this.disposeDetail()
    this.mode = 'closed'
    this.cwf = workflow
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
    if (from === 'closed' && z.mode !== 'closed') this.dropClosed()
    // The workflow that was open (its text, its uses) is made again: nothing of it was kept while the view was elsewhere.
    if (z.wf !== undefined) { this.mountWorkflow(z.wf); return }
    if (z.travel) { this.mountTravel(); return }
    this.mode = z.mode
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
    this.uses?.dispose()
    this.uses = undefined
    this.travelView = undefined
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
    this.cwf = undefined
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
    const home = m === 'closed' ? this.closedBox : this.listBox
    if (this.bar.parentElement !== home) home.append(this.bar)
    if (m !== 'list') this.strip.hidden = true
    this.chromeDirty = true
    this.syncWf()
  }

  /** The workflows side reads (and listens for what makes it old) only while it is the view on screen. */
  private syncWf(): void {
    const on = this.mode === 'list' && this.side === 'workflows'
    this.wf.setActive(this.visible && on)
    // The header's menu has "Novo workflow" only there.
    if (on !== this.menuWf) { this.menuWf = on; this.host.menuChanged() }
  }
  private menuWf = false

  /** The pad on the workflows side, in its list (a link, "Ver todos", the end of a workflow that was removed). */
  showWorkflows(): void {
    if (this.disposed) return
    if (this.mode === 'detail') this.disposeDetail()
    if (this.mode === 'closed') this.dropClosed()
    this.stack.length = 0
    this.mode = 'list'
    this.side = 'workflows'
    this.listDirty = true
    this.host.persist()
    this.paintMode()
    this.paintCrumb()
    if (this.visible) this.focus()
    this.schedule()
  }

  /** The pad on the issues side, in its list, with only the issues of this tag (a press on a tag in an issue). */
  showTag(tag: string): void {
    if (this.disposed) return
    if (this.mode === 'detail') this.disposeDetail()
    if (this.mode === 'closed') this.dropClosed()
    this.stack.length = 0
    this.mode = 'list'
    this.side = 'issues'
    this.q = ''
    this.input.value = ''
    this.filters = [{ k: 'tag', v: tag }]
    this.list.rows.scrollTop = 0
    this.list.rows.setScrollTop(0)
    this.filtersChanged()
    this.host.persist()
    this.paintMode()
    this.paintCrumb()
    if (this.visible) this.focus()
    this.schedule()
  }

  /** The pad on this workflow, with "workflows" behind it (Esc and ‹ come back to the list). */
  showWorkflow(id: string): void {
    this.showWorkflows()
    this.openWorkflow(id)
  }

  private paintCrumb(): void {
    const item = this.mode === 'closed' ? 'encerradas' : this.mode === 'detail' ? (this.detailKind === 'workflow' ? `workflows / ${this.detailTitle || '…'}` : this.detailTitle || '…') : undefined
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
      const words = daemonWords(parseTerms(this.cq)).join(' ')
      const wf = this.cwf?.id
      let cursor = more ? this.cnext : undefined
      const args: ListArgs = { closed: true, stage: ['closed'], limit: PAGE, ...(words ? { text: words } : {}), ...(wf !== undefined ? { workflow: wf } : {}), ...(cursor ? { cursor } : {}) }
      const page: IssueListPage = await this.deps.client.list(args, { keep: false })
      if (seq !== this.cseq || this.disposed || this.mode === 'list') return
      for (const s of page.issues) this.closed.set(s.id, s)
      this.cnext = page.next
      this.ctotal = page.total
      if (!words && wf === undefined) this.closedTotal = page.counts.closed
      this.closedDirty = true
    } catch (e) {
      this.deps.say(e instanceof Error ? e.message : String(e))
    } finally {
      if (seq === this.cseq) { this.cloading = false; this.chromeDirty = true; this.schedule() }
    }
  }

  // ---- PadView ------------------------------------------------------------------------------

  focus(): void {
    if (this.travelView) this.travelView.focus()
    else if (this.mode === 'detail') this.detailBox.querySelector<HTMLElement>('.is-pane')?.focus({ preventScroll: true })
    else if (this.mode === 'closed') this.clist.scroller.focus({ preventScroll: true })
    else if (this.side === 'workflows') this.wf.focus()
    else this.list.scroller.focus({ preventScroll: true })
  }

  serialize(): unknown {
    const s: Saved = { by: this.by, order: this.order, folds: this.folds, side: this.side, ...(this.travelSeen ? { travelSeen: true } : {}) }
    return s
  }

  menu(): ContextMenuEntry[] {
    // On the workflows side the one thing to make is a workflow; the grouping and the order are the issues'.
    if (this.side === 'workflows' && this.mode === 'list') {
      return [
        { id: 'issues.pad-wf-new', icon: 'plus', label: 'Novo workflow', tip: 'Escrever um workflow compartilhado', pin: 'primary', run: () => { this.wf.startCreate() } },
        { id: 'issues.pad-new', icon: 'plus', label: 'Nova issue', tip: 'Criar uma issue', run: () => { this.create() } },
        ...this.travelRows(),
      ]
    }
    const rows: ContextMenuEntry[] = [{ id: 'issues.pad-new', icon: 'plus', label: 'Nova issue', tip: 'Criar uma issue', pin: 'primary', run: () => { this.create() } }, 'sep']
    for (const [k, t] of BYS) rows.push({ id: `issues.pad-by-${k}`, icon: 'rows', label: `Agrupar por ${t}`, checked: this.by === k, radio: true, run: () => { this.setBy(k) } })
    rows.push('sep', ...this.filterRows(), 'sep')
    for (const [k, t] of ORDERS) rows.push({ id: `issues.pad-order-${k}`, icon: 'sliders-horizontal', label: t, checked: this.order === k, radio: true, run: () => { this.setOrder(k) } })
    const groups = this.list.items.filter((it): it is GroupItem => it.kind === 'group')
    if (this.mode === 'list' && groups.length > 0) {
      const all = foldAllTo(groups.map((g) => g.open))
      rows.push('sep', { id: 'issues.pad-fold-all', icon: all.open ? 'caret-down' : 'caret-right', label: all.label, run: () => { this.foldAll(all.open) } })
    }
    return [...rows, ...this.travelRows()]
  }

  /** The summary again, once the issues travel (or what waits for an answer). */
  private travelRows(): ContextMenuEntry[] {
    return hasView(this.deps.travel?.brief()) ? ['sep', { id: 'issues.pad-travel', icon: 'arrows-left-right', label: TRAVEL.menu, run: () => { this.openTravel() } }] : []
  }

  /** The "Filtrar" block of the ⋯: the two quick filters and a submenu each for tag, owner and desk, all kept as chips like the typed ones. */
  private filterRows(): ContextMenuEntry[] {
    const m = filterMenuOf([...this.open.values()], this.filters, this.pool())
    const one = (r: FilterRow, n: string): ContextMenuItem => ({ id: `issues.pad-filter-${r.k}-${n}`, icon: r.k === 'ask' ? 'warning' : r.k === 'blocked' ? 'prohibit' : '', label: r.k === 'ask' || r.k === 'blocked' ? r.label : `${r.label} (${r.count})`, checked: r.on, run: () => { this.toggleFilter(r.k, r.v) } })
    const sub = (id: string, icon: string, label: string, list: FilterRow[]): ContextMenuItem => {
      const e = filterEntryOf(id, icon, label, list)
      if (e.shape === 'row') return { ...one(e.row, '0'), icon: e.icon, label: e.label }
      return { id: `issues.pad-filter-${e.id}`, icon: e.icon, label: e.label, run: () => {}, children: e.rows.map((r, n) => one(r, String(n))) }
    }
    return [...m.quick.map((r) => one(r, 'quick')), sub('tag', 'tag', 'Por tag', m.tags), sub('owner', 'robot', 'Por dono', m.owners), sub('desk', 'cards', 'Por mesa', m.desks)]
  }

  private toggleFilter(k: Filter['k'], v: string): void {
    const on = this.filters.some((f) => f.k === k && f.v === v)
    this.filters = on ? this.filters.filter((f) => f.k !== k || f.v !== v) : [...this.filters, { k, v }]
    this.filtersChanged()
    this.host.menuChanged()
  }

  private foldAll(open: boolean): void {
    const map = this.foldsNow
    for (const it of this.list.items) if (it.kind === 'group') map[it.gkey] = open
    this.listDirty = true
    if (!this.filtering) this.host.persist()
    this.schedule()
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return
    this.visible = visible
    if (!visible) {
      this.drag.end()
      if (this.frame) { cancelAnimationFrame(this.frame); this.frame = 0 }
      this.detail?.setVisible(false)
      this.uses?.setVisible(false)
      this.syncWf()
      return
    }
    this.deps.travel?.look()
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
    this.uses?.setVisible(true)
    this.syncWf()
    this.schedule()
  }

  /** What the tests read. */
  testView(): { picked: string[]; note: string | undefined; resolving: string[]; mode: Mode; side: Side; by: By; order: Order; q: string; filters: Filter[]; open: number; closedHeld: number; foundHeld: number; closedTotal: number; cut: string; hitsHeld: number; groupCounts: string[]; rows: string[]; items: string[]; strip: string; crumb: string | undefined; stats: ResourcePadStats; wf: ReturnType<WorkflowSide['view']>; uses: ReturnType<WorkflowUses['view']> | undefined; detail: { kind: 'issue' | 'workflow' | 'travel'; id: string | undefined } | undefined; closedWf: string | undefined } {
    return {
      picked: [...this.sel], note: this.note?.text, resolving: [...this.resolving.keys()],
      closedTotal: this.closedTotal, cut: this.cutLine.hidden ? '' : this.cutLine.textContent ?? '', hitsHeld: this.hits.size,
      groupCounts: this.list.items.flatMap((i) => (i.kind === 'group' ? [headCount(i.count, i.more === true)] : [])),
      mode: this.mode, side: this.side, by: this.by, order: this.order, q: this.q, filters: [...this.filters], open: this.open.size, closedHeld: this.closed.size, foundHeld: this.found.size + this.named.filter((n) => n.stage === 'closed').length,
      rows: this.list.rows.keys(), items: this.list.items.map((i) => i.key), strip: this.strip.hidden ? '' : this.stripText.textContent ?? '', crumb: this.crumb, stats: { ...this.stats },
      wf: this.wf.view(), uses: this.uses?.view(), detail: this.mode === 'detail' ? { kind: this.detailKind, id: this.detailId } : undefined, closedWf: this.cwf?.name,
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.frame) cancelAnimationFrame(this.frame)
    this.frame = 0
    clearTimeout(this.foundTimer)
    clearTimeout(this.hitsTimer)
    clearTimeout(this.ctimer)
    this.resize.disconnect()
    this.element.removeEventListener('click', this.onClick)
    this.element.removeEventListener('auxclick', this.onAux)
    this.element.removeEventListener('keydown', this.onKey)
    this.element.removeEventListener('contextmenu', this.onContext)
    this.element.removeEventListener('dragstart', this.onDragStart)
    this.drag.dispose()
    this.element.removeEventListener('input', this.onBoxInput)
    this.input.removeEventListener('input', this.onInput)
    this.cinput.removeEventListener('input', this.onClosedInput)
    this.list.scroller.removeEventListener('scroll', this.onScroll)
    this.clist.scroller.removeEventListener('scroll', this.onClosedScroll)
    for (const s of this.subs) s.dispose()
    this.subs.length = 0
    this.disposeDetail()
    this.wf.dispose()
    if (this.crumb !== undefined) this.host.setCrumb?.(undefined)
    this.list.dispose()
    this.clist.dispose()
    this.open.clear()
    this.closed.clear()
    this.found.clear()
    this.named = []
    this.hits.clear()
    this.element.remove()
    this.onDispose?.()
  }
}


/** What the layout saved: anything that is not a known value falls back to the default. */
function savedOf(raw: unknown): Saved {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof Saved, unknown>>
  const folds: Record<string, boolean> = {}
  if (o.folds && typeof o.folds === 'object') for (const [k, v] of Object.entries(o.folds)) if (typeof v === 'boolean') folds[k] = v
  return {
    by: BYS.some((b) => b[0] === o.by) ? o.by as By : 'moment',
    order: ORDERS.some((x) => x[0] === o.order) ? o.order as Order : 'ask',
    folds, side: o.side === 'workflows' ? 'workflows' : 'issues', ...(o.travelSeen === true ? { travelSeen: true } : {}),
  }
}
