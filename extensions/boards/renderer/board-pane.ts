// The board's pane: the name, the line of what the board shows (the filter, folded as one sentence or open as a table), the word
// box, and the kanban. It draws what the feed says (feed.ts) and nothing else: out of sight nothing is drawn, and the feed's one
// reading draws everything once when the pane is back. A card changes in place by the id (the reconcile keeps the other nodes), a
// card that changes column moves, one that leaves goes. One click listener, one key listener and one input listener for the whole
// pane; one ResizeObserver, which hands over the width (nothing is measured from the DOM). The record is the daemon's: every
// change of the filter or the name is a `set`, and every tab of the board follows through the `board` event.
import type { GroupPanelPartInitParameters } from 'dockview-core'
import type { ActionBar } from '../../../app/renderer/action-bar.ts'
import type { ContextMenuEntry, ContextMenuRow, PickSpec } from '../../../app/renderer/ext-api.ts'
import { icon } from '../../../app/renderer/icons.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { conds, lineOf, onlyThisDesk, type Cond, type Filter, type Stage } from '../filter-rules.ts'
import { COLUMN_NAME, issueTitled } from '../../issues/words.ts'
import type { Summary } from '../../issues/schema.ts'
import { byNewest, type Touched } from './board-model.ts'
import { DrawnOwners, type OwnerLinks } from './agent-piece.ts'
import { buildCard, cardSig, cardView } from './card.ts'
import { CardActs, type OwnRows } from './card-acts.ts'
import type { IssueActsFeed } from '../../issues/renderer/issue-acts-feed.ts'
import type { BoardViewKind, BoardsClient, BoardView, LookKind } from './client.ts'
import { el, reconcile } from './dom.ts'
import { LayoutSave, type Layout } from './layout-save.ts'
import { BoardFeed, MORE_PER, WIDE_MAX, WIDE_PER, type FeedChange } from './feed.ts'
import { ADD_TITLE, COND_NAME, COND_TIP, EDITABLE, addRows, clearAll, dropCond, editorRows, keepWord, missing, sameFilter, type EditorCtx } from './filter-edit.ts'
import { choose, isNarrow, KN_CHOICES, KN_LABEL, knIcon, knNow, knOf, openStages, readingOrder, type KnMode } from './fit.ts'
import { followsPlace, passesDesk } from '../desk-rules.ts'
import { boardParams, boardTitle, noticeOf, seenWide } from './pane-rules.ts'
import type { PlaceDesks } from './place-desks.ts'
import { BY, ListView, type QuietLine } from './list-view.ts'
import { syncTake } from './answer-view.ts'
import { ARCHIVE_BLOCK, closedView, type ClosedView } from '../closed-rules.ts'
import { createDoneBox, type DoneBox } from './done-box.ts'
import { OneFlow } from './one-flow.ts'
import { offerLine, offers, passLine, waitingIds, waitsForYou } from '../one-rules.ts'
import {
  asksFirst, batchView, blockStep, canSuspend, deskRows, groupChosen, keepKnown, landing, orderLine, ownerRows, planClose, planDesk, planOwner, planSuspend, planTag, rangeOf, tagOf, tagRows, tidyCount, tidyText,
  toggled, togetherOf, type ActPlan, type LineKind, type PickRow, type TidyCount,
} from '../many-rules.ts'
import { ManyFlow, type RunHook } from './many-flow.ts'
import { handAllLabel, handLine, handSay, lateOf, lateText, lookOf, planHand, sameHands, splitHand, without, withLate, type Hand, type HandLook } from '../hand-rules.ts'
import { PickView } from './pick-view.ts'
import { PanelView } from './panel-view.ts'
import { DeadlineTimer } from './deadline.ts'
import { ViewWatcher } from './visibility.ts'
import { grouped } from './menu-groups.ts'
import { ownRows, rowMenuRows, type RowMenuActs, type RowMenuView } from './menu-rows.ts'
import { GROUP_LABEL, MENU_MAX, foldKey, listOf, nextReview, panelOf, type Grouping, type NumberKey, type SortKey, type SortState } from '../view-rules.ts'
import { adoptSort, fullOrder, joinsRun, moveInOrder, positionText, sameOrder, stepOf, trimOrder, type Place } from '../order-rules.ts'

/** What the pane needs of the app. */
export interface BoardHost {
  client: BoardsClient
  copyLink(board: string): void
  menu(x: number, y: number, rows: readonly ContextMenuRow[], opener?: HTMLElement): void
  /** The header's action bar (the base's: its pins and its ⋯). */
  bar(o: { entries(): ContextMenuEntry[]; label: string; tabRows?(): readonly ContextMenuEntry[] }): ActionBar
  /** The tab menu of the board's guide (`ui.panes.tabMenuEntries`): the header's bar and its ⋯ list it after their own rows. */
  tabRows?(paneId: string): ContextMenuEntry[]
  pick<T>(spec: PickSpec<T>): Promise<T | undefined>
  /** The agents of the window, by slot id. */
  agents(): readonly { slot: string; name: string }[]
  nameOf(slot: string): string
  /** What an owner on a card or a row needs to be drawn as the agent and to lead to it; absent: plain text. */
  agentLinks?: OwnerLinks
  /** An agent's state, name or marks may have changed: its slot, or undefined for any of them. */
  onOwnerChange?(listener: (slot: string | undefined) => void): IDisposable
  say(text: string): void
  /** The issues' acts on one issue (the card's strip, menu and peek); absent or inactive: Abrir and Copiar link. */
  issueActs?: IssueActsFeed
  /** Copies an issue's link and says so, for when the issues' acts are off. */
  copyIssue(issue: string): void
  /** Opens an issue (the app's own link, with its gestures). */
  follow(issue: string): void
  close(paneId: string): void
  /** The app's "Mover…" of a pane (`ui.panes.move`). */
  move(paneId: string): void
  now(): number
  /** The desk of each place (a tab, a pad); absent where the app gives none. */
  desks?: PlaceDesks
  /** The desks an issue can be in: the queue desks, then the four drawers (names and choices). */
  deskList?(): readonly { id: string; name: string }[]
}

const NOPIN = Symbol('nopin')
const followsOrHasDesk = (f: Filter): boolean => (f.desk?.length ?? 0) > 0

/** One thing the quiet line can say; the first shows, the rest are behind "mais" and run their own act from there. */
type Say = QuietLine & { run: () => void; kind: LineKind }

interface Column {
  stage: Stage
  section: HTMLElement
  rail: HTMLElement
  railCount: HTMLElement
  /** The orange sign of the rail (and of the bar of the vertical accordion): how many issues wait for the person here. */
  railWait: WaitSign
  /** The tab of the guias mode: built the first time that mode is on, and never for a board that does not use it. */
  tab?: { button: HTMLElement; count: HTMLElement; wait: WaitSign }
  count: HTMLElement
  cards: HTMLElement
  empty: HTMLElement
  more: HTMLButtonElement
  done: DoneBox | undefined
  /** What the rail and the tab say now (so a repaint with the same words writes nothing). */
  said: string
  n: number
  w: number
  /** How the column stands: a rail (`slim`), the one open (`on`) or plain. */
  st: '' | 'slim' | 'on'
}

/** The orange sign "espera você" with its number. */
interface WaitSign { root: HTMLElement; num: HTMLElement; n: number }

type NoteKind = 'empty' | 'nothing'

/** The chooser while it is open: what it is about, what is typed, the row lit, and whether this opening's changes are one act. */
interface PickState { kind: 'tag' | 'owner' | 'desk'; ids: string[]; query: string; hl: number; opener: HTMLElement | undefined; batch: boolean; join: boolean; one: boolean; hand?: boolean }

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`
const waitSign = (): WaitSign => {
  const root = el('span', 'bd-kw')
  root.hidden = true
  const num = el('span', 'bd-kwn', '0')
  root.append(el('span', 'bd-dotm'), num)
  return { root, num, n: 0 }
}
const setWait = (w: WaitSign, n: number): void => {
  if (n === w.n) return
  w.n = n
  w.root.hidden = n <= 0
  w.num.textContent = String(n)
  w.root.title = `${n} com você`
}
const tabLabel = (stage: Stage, n: number, w: number): string => `${COLUMN_NAME[stage]}, ${plural(n, 'issue', 'issues')}${w > 0 ? `, ${w} com você` : ''}`

const VIEWS: readonly { key: BoardViewKind; icon: 'columns' | 'list-bullets' | 'squares-four'; label: string }[] = [
  { key: 'kanban', icon: 'columns', label: 'kanban' }, { key: 'list', icon: 'list-bullets', label: 'lista' }, { key: 'panel', icon: 'squares-four', label: 'painel' },
]

export interface BoardSnapshot {
  boardId: string
  name: string
  visible: boolean
  stale: boolean
  watching: boolean
  reads: number
  draws: number
  /** Cards built since the pane was born. */
  built: number
  stages: Record<string, string[]>
  open: boolean
  word: string
  notice: string | undefined
  /** The way of looking now, and what the active one holds (rows per group, panel numbers per key, the lines per section). */
  view: BoardViewKind
  listRows: Record<string, string[]>
  panelNumbers: Record<string, number>
  panelRows: Record<string, string[]>
  /** Rows and panel parts built since the views were made. */
  viewBuilt: number
  /** The board's current desk in this place (the pinned one, else the pane's, else the active), and whether the pane listens to desks. */
  desk: string | undefined
  followingDesk: boolean
  /** The one-by-one pass: where it is, what waits, the act held for 5 s and the note at the foot. */
  many: { chosen: string[]; acts: string[]; note: string | undefined; canUndo: boolean; busy: boolean; ask: string | undefined; pick: { kind: string; rows: string[]; hl: number } | undefined; tidy: boolean; tidyCount: TidyCount }
  one: { on: boolean; end: boolean; left: number; waiting: string[]; done: string[]; skip: string[]; open: string | undefined; asks: number; holding: boolean; note: string | undefined; canUndo: boolean }
}

export class BoardPane {
  readonly element = el('div', 'bd-pane')
  private readonly host: BoardHost
  private readonly boardId: string
  private readonly feed: BoardFeed
  /** The host's links, noting what each owner's piece shows in `drawn`. */
  private readonly links: OwnerLinks | undefined
  private readonly drawn = new DrawnOwners()
  /** An owner may have changed while the pane was out of sight. */
  private ownersOld = false
  private readonly subs: IDisposable[] = []
  private api: GroupPanelPartInitParameters['api'] | undefined
  private headBar: ActionBar | undefined
  private disposed = false
  // the parts
  private readonly nameBox = el('h2', 'bd-title')
  private readonly bar = el('div', 'bd-bar')
  private readonly table = el('div', 'bd-ft')
  private readonly qbox = el('label', 'bd-q')
  private readonly qin = el('input')
  private readonly qkbd = el('kbd', '', '/')
  private readonly qkeep = el('button', 'bd-lnk', 'guardar')
  private readonly qoff = el('button', 'bd-qx')
  private readonly notice = el('div', 'bd-notice')
  private readonly body = el('div', 'bd-body')
  private readonly note = el('div', 'bd-bz')
  private readonly cardActs: CardActs
  private kanban: HTMLElement | undefined
  private listV: ListView | undefined
  /** "Ver todos" of the closed ones, and how much of the archive it shows: this pane's alone. */
  private closedOpen = false
  private closedLimit = ARCHIVE_BLOCK
  private readonly reopening = new Set<string>()
  private panelV: PanelView | undefined
  private readonly flip = el('span', 'bd-flip')
  private readonly laySave = new LayoutSave<BoardView>((patch) => this.host.client.set(this.boardId, patch), {
    saved: (b) => { this.recordChanged(b) },
    failed: (e) => {
      this.host.say(e instanceof Error ? e.message : String(e))
      this.paintFlip()
      if (this.feed.visible && this.feed.data.loaded) this.paintBody()
    },
  })
  /** What the person changed in how to look, until the record has it. */
  private get lay(): Layout | undefined { return this.laySave.overlay }
  /** The way of looking last drawn, to see another tab change it. */
  private drawnLay = ''
  /** The cards' look on screen ('' out of the kanban), to follow a flip once. */
  private drawnLook: LookKind | '' = ''
  /** While a word is typed every group is open, so no hit hides; what is folded then lasts as long as the word. */
  private passingShut = new Set<string>()
  private cols = new Map<Stage, Column>()
  private noteKind: NoteKind | undefined
  // the state of the view (this tab's own)
  private word = ''
  private open = false
  private renaming: HTMLInputElement | undefined
  private railChosen: Stage[] = []
  private order: Stage[] = []
  private width = 0
  /** The strip of tabs of the guias mode (built the first time it is on) and how the kanban is laid out now (the classes written last). */
  private ktabs: HTMLElement | undefined
  private fitMode = ''
  /** The board is too narrow for all its columns: only then the menu offers "Mostrar colunas como". */
  private narrowNow = false
  /** The column the phone's kanban was last taken to (one at a time, side by side: a swipe goes to the next). */
  private phoneAt: Stage | undefined
  /** The filter the person just made, until the daemon's record has it (so the line answers at once). */
  private local: Filter | undefined
  private saving = false
  private again = false
  /** The board's own order, as the person just made it here until the daemon says it is kept (the same pattern as the filter's `local`). */
  private ordLocal: string[] | undefined
  private ordBusy = false
  private ordAgain = false
  /** The order the list was last drawn with (a record that brings another one repaints the list; the same one does not). */
  private drawnOrder: readonly string[] | undefined
  /** Issues that entered the cut after this pane read it: "novas no fim" while the order does not know them. */
  private readonly fresh = new Set<string>()
  /** The way back of the last act on the order: the order before it (and the sort, when keeping a sort). Alt presses within RUN_MS share one. */
  private undoNote: { t: string; was: string[]; run?: string; at: number; sort?: SortState } | undefined
  private built = 0
  private viewBuilt = 0
  private noticeSig = ''
  /** Listening to desks: only while the filter holds "esta mesa" and the board is not pinned. */
  private deskWatch: IDisposable | undefined
  /** "One by one": the pass, the issue open and the act held for 5 s (one-flow.ts). */
  private readonly flow: OneFlow
  /** "Many at once" and "change on the row": the acts on the issues' own properties, with their way back (many-flow.ts). */
  private readonly many: ManyFlow
  /** The choice of this tab (issue ids), and where a Shift range starts. It is the tab's alone: never in the record. */
  private chosen: ReadonlySet<string> = new Set()
  /** The choice the daemon was last told (so a verb can mean "essas"): told at a change of the choice, never at a repaint. */
  private toldChoice: ReadonlySet<string> = new Set()
  private anchor: string | undefined
  /** The chooser of a tag or of who directs, while it is open (pick-view.ts draws it). */
  private pick: PickState | undefined
  private pickV: PickView | undefined
  /** The question before an act on more than 20 issues. */
  private sure: { text: string; detail: string; go: string; input?: string; toggle?: { label: string; on: boolean }; run: (value: string) => void } | undefined
  /** The words of the hand-over's question, said again when its toggle changes. */
  private sureFill: (() => void) | undefined
  /** Delivered issues that left the cut, as the daemon told (null: it did not know them): asked when the line misses them, forgotten at each full reading. */
  private readonly handSeen = new Map<string, HandLook | null>()
  private handAsking = false
  /** The deliveries the quiet line was last drawn with. */
  private drawnHands: readonly Hand[] | undefined
  /** The tidy-up, while it is on: where the list was (the way back goes to the same point). A passing state of this tab, never the record. */
  private tidy: { top: number; caps: ReadonlyMap<string, number>; focus: string | undefined } | undefined
  private readonly tidyShut = new Set<string>()
  private tidyN: TidyCount = { tag: 0, owner: 0, stale: 0, issues: 0 }
  /** The row to take the keyboard when the one that was fixed leaves the tidy groups. */
  private altFocus: string | undefined
  /** What the list shows, by id, and who of it waits for the person, in the list's order: set at each paint of the list. */
  private shownById = new Map<string, Summary>()
  private waitIds: string[] = []

  /** The nearest deadline of an impeded issue: when it passes, its card says another turn. */
  private readonly deadline = new DeadlineTimer(() => { this.paintStages({ stages: new Set(['impeded']), ids: new Set() }) })

  constructor(host: BoardHost, boardId: string) {
    this.host = host
    this.boardId = boardId
    this.links = host.agentLinks && { ...host.agentLinks, drew: (slot, key) => { this.drawn.note(slot, key) } }
    this.many = new ManyFlow({
      client: host.client, say: (t) => { host.say(t) }, changed: () => { this.manyChanged() }, restore: (set) => { this.choose(set) },
    })
    this.feed = new BoardFeed({ id: boardId, client: host.client, record: () => host.client.board(boardId), wide: () => seenWide(this.view(), this.record()?.filter ?? {}), change: (c) => { this.draw(c) } })
    this.flow = new OneFlow({
      client: host.client, waiting: () => this.waitIds, ownerOf: (id) => this.shownById.get(id)?.ownerName || 'O agente', reach: (id) => { this.reachRow(id) },
      seen: (id) => { this.fresh.delete(id) }, say: (t) => { host.say(t) }, focusAsk: () => { this.listV?.focusAsk() }, changed: () => { this.flowChanged() },
      timers: { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => { clearTimeout(h as ReturnType<typeof setTimeout>) } },
    })
    this.element.tabIndex = -1
    this.cardActs = new CardActs({
      root: this.body, acts: host.issueActs, menu: (x, y, rows, opener) => { host.menu(x, y, rows, opener) },
      open: (id) => { host.follow(id) }, copy: (id) => { host.copyIssue(id) }, say: (t) => { host.say(t) },
      visible: () => !this.disposed && this.feed.visible, busy: () => this.pick !== undefined || this.sure !== undefined || this.renaming !== undefined,
      own: (id, row) => this.rowOwn(id, row),
    })
    const bar = host.bar({
      // The bar's ⋯ reads the tab's menu (tabRows) for these same rows, already in the core's groups: the own rows would come first and
      // flat, so they are only the bar's until the pane is known (the same rows, never another list, for the pins).
      label: 'Ações do quadro', entries: () => (this.api ? [] : this.menuRows().filter((r): r is ContextMenuEntry => typeof r === 'string' || 'run' in r)),
      tabRows: () => (this.api ? host.tabRows?.(this.api.id) ?? [] : []),
    })
    this.headBar = bar
    this.subs.push({ dispose: () => { bar.dispose() } })
    const top = el('div', 'bd-h1')
    this.flip.setAttribute('role', 'group')
    this.flip.setAttribute('aria-label', 'Jeito de olhar')
    for (const v of VIEWS) {
      const b = el('button')
      b.type = 'button'
      b.dataset.act = 'view'
      b.dataset.v = v.key
      b.title = `Ver como ${v.label}`
      b.setAttribute('aria-label', v.label)
      b.append(icon(v.icon), el('span', 'bd-hide-s', v.label))
      this.flip.append(b)
    }
    top.append(this.nameBox, el('span', 'bd-sp'), this.flip, bar.element)
    this.qin.type = 'text'
    this.qin.setAttribute('role', 'searchbox')
    this.qin.autocomplete = 'off'
    this.qin.spellcheck = false
    this.qin.placeholder = 'Filtrar'
    this.qin.setAttribute('aria-label', 'Filtrar por palavra, só neste lugar')
    this.qin.title = 'Acha no nome, na tarefa em curso, no agente e na etiqueta do que está na tela'
    this.qkeep.type = 'button'
    this.qkeep.dataset.act = 'keep'
    this.qkeep.title = 'Guardar no filtro deste quadro, em todo lugar onde ele aparece (Ctrl+Enter)'
    this.qoff.type = 'button'
    this.qoff.dataset.act = 'qoff'
    this.qoff.title = 'Limpar a palavra (Esc)'
    this.qoff.setAttribute('aria-label', 'Limpar a palavra')
    this.qoff.append(icon('x'))
    this.qbox.append(icon('magnifying-glass'), this.qin, this.qkbd, this.qkeep, this.qoff)
    const fw = el('div', 'bd-fw')
    fw.append(this.bar, this.qbox)
    const head = el('div', 'bd-head')
    head.append(top, fw, this.table)
    this.notice.setAttribute('role', 'status')
    this.notice.hidden = true
    this.table.hidden = true
    this.note.hidden = true
    this.body.append(this.note)
    this.element.append(head, this.notice, this.body)
    this.syncWord()
  }

  init(p: GroupPanelPartInitParameters): void {
    this.api = p.api
    // The bar was drawn before the guide was known: now it reads the guide's tab menu too.
    this.headBar?.changed()
    const client = this.host.client
    this.subs.push(client.onBoard(this.boardId, (b) => { this.recordChanged(b) }))
    this.subs.push(client.onIssue(this.boardId, (e) => { this.feed.heard(e) }))
    const click = (e: MouseEvent): void => { this.onClick(e) }
    const key = (e: KeyboardEvent): void => { this.onKey(e) }
    const input = (e: Event): void => { this.onInput(e) }
    this.element.addEventListener('click', click)
    this.element.addEventListener('keydown', key)
    this.element.addEventListener('input', input)
    // Space chooses a row: a button would also take it as a click when the key comes up.
    const keyup = (e: KeyboardEvent): void => { if (e.key === ' ' && (e.target as HTMLElement | null)?.closest?.('.bd-lr .bd-lt, .bd-gb')) e.preventDefault() }
    this.element.addEventListener('keyup', keyup)
    this.subs.push({ dispose: () => { this.element.removeEventListener('click', click); this.element.removeEventListener('keydown', key); this.element.removeEventListener('input', input); this.element.removeEventListener('keyup', keyup) } })
    // The one observer of the pane: it hands over the width, which is all the fit needs.
    const ro = new ResizeObserver((entries) => { const e = entries[entries.length - 1]; if (e) this.resized(Math.floor(e.contentRect.width)) })
    ro.observe(this.body)
    this.subs.push({ dispose: () => { ro.disconnect() } })
    this.subs.push(new ViewWatcher(this.element, (v) => {
      this.feed.setVisible(v)
      if (!v) this.deadline.dispose() // back in sight, the reading draws and aims again
      if (v && this.kanban && this.view() === 'kanban') this.applyFit() // a change of the way made while it was out of sight is drawn now (classes, and only if it differs)
      // The desk changed while the board was out of sight: it was only marked old, and pays now.
      if (v && this.deskOld) { this.deskOld = false; if (this.feed.data.loaded) { this.syncDeskPass(); this.paintBody(); this.paintBar() } }
      if (v && this.ownersOld) { this.ownersOld = false; this.ownersChanged(undefined) }
    }))
    const owners = this.host.onOwnerChange?.((slot) => { this.ownersChanged(slot) })
    if (owners) this.subs.push(owners)
    this.api.setTitle?.(boardTitle(client.board(this.boardId)?.name ?? this.api.title))
    this.paintName()
    this.paintBar()
    this.paintFlip()
    if (!client.board(this.boardId)) {
      // The record is not known yet (the pane was restored): read it. A reading of the issues that asks first hears `no-board`.
      void client.read(this.boardId).then((b) => { this.recordChanged(b) }, (e: unknown) => { if ((e as { code?: string }).code === 'no-board') this.recordChanged(undefined) })
    }
    this.api.updateParameters?.(boardParams(this.boardId))
    this.syncDesk() // a board that was born with "esta mesa" follows its place from the first sight
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.chosen = new Set()
    this.tellChoice()
    for (const s of this.subs) s.dispose()
    this.deadline.dispose()
    this.cardActs.dispose()
    this.flow.dispose()
    this.many.dispose()
    this.listV?.dispose()
    this.deskWatch?.dispose()
    this.deskWatch = undefined
    this.feed.dispose()
    this.element.remove()
  }

  // ---- what the tab says of itself -------------------------------------------------------

  /** The renaming field holds text that is not saved: the tab must not be closed by someone else (the type's `settle`). */
  hasDraft(): boolean { return this.renaming !== undefined && this.renaming.value.trim() !== (this.record()?.name ?? '') }

  /**
   * The same acts as the header's ⋯ and the tab's right click. Each row's place is the table's (menu-groups.ts): the core lays them
   * out with its own rows: Renomear, Emblema, Espiar, Mover, "Mostrar colunas como ›" | Entregar a… | "Pasta e link ›" | Apagar, Fechar.
   */
  menuRows(): ContextMenuRow[] {
    return [
      grouped({ id: 'boards.copy-link', icon: 'link', label: 'Copiar link', run: () => { this.host.copyLink(this.boardId) } }),
      // The board's own form of the core's rename: one row, in the identity block.
      { id: 'boards.rename', sameAs: 'pane.rename', icon: 'pencil-simple', label: 'Renomear…', run: () => { this.beginRename() } },
      // "Mover…" is the core's row too (sameAs): the core adds none for a type, so the board gives its own.
      { id: 'boards.move', sameAs: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run: () => { if (this.api) this.host.move(this.api.id) } },
      ...this.lookRows(),
      ...this.knRows(),
      ...this.handRows().map(grouped),
      { id: 'boards.remove', icon: 'trash', label: 'Apagar o quadro', danger: true, dynamic: true, run: () => { this.removeBoard() } },
    ]
  }

  /** One row that names what the click brings; the compact form is of the card, so only the kanban has it. */
  private lookRows(): ContextMenuEntry[] {
    if (this.view() !== 'kanban') return []
    const compact = this.lookNow() === 'compact'
    return [{
      id: 'boards.look', icon: compact ? 'arrows-out-line-vertical' : 'arrows-in-line-vertical', label: compact ? 'Visão expandida' : 'Visão compacta',
      run: () => { this.commitLayout({ look: this.lookNow() === 'compact' ? 'expanded' : 'compact' }) },
    }]
  }

  private lookNow(): LookKind { return this.lay?.look ?? this.record()?.look ?? 'expanded' }

  /** The pane's class follows the cards, and the bar (a pinned row) gets the new word. */
  private syncLook(): void {
    const look = this.view() === 'kanban' ? this.lookNow() : ''
    if (look === this.drawnLook) return
    this.drawnLook = look
    this.element.classList.toggle('v-compact', look === 'compact')
    this.headBar?.changed()
  }

  /** "Mostrar colunas como": the panes' three choices (same names, same icons), only while the kanban is too narrow for all its columns. */
  private knRows(): ContextMenuEntry[] {
    if (!this.narrowNow || this.view() !== 'kanban') return []
    const now = this.knChoice()
    const children: ContextMenuEntry[] = KN_CHOICES.map((c) => ({
      id: `boards.kn-${c.view}`, icon: knIcon(c.view), label: c.label, checked: now === c.view, radio: true, run: () => { this.commitLayout({ kn: c.view }) },
    }))
    return [{ id: 'boards.kn', icon: 'rows', label: KN_LABEL, run: () => {}, children }]
  }

  /** The mode the board keeps: what the person just chose here, else the record's. */
  private knChoice(): KnMode { return this.lay?.kn ?? knOf(this.record()?.kn) }

  /** "Entregar a…" for the whole list in sight, in its order: only while the list shows an open issue and there is an agent to give it to. */
  private handRows(): ContextMenuEntry[] {
    const lv = this.view() === 'list' ? this.listV : undefined
    if (!lv || !this.canHand()) return []
    const ids = lv.shownIds()
    if (ids.length === 0 || !this.summariesOf(ids).some((s) => s.stage !== 'closed')) return []
    return [{ id: 'boards.hand', icon: 'robot', label: 'Entregar a…', dynamic: true, run: () => { this.openPick('owner', ids, undefined, false, true) } }]
  }

  private canHand(): boolean { return this.agentsToChoose().some((a) => a.slot !== 'user') }

  snapshot(): BoardSnapshot {
    const stages: Record<string, string[]> = {}
    for (const [s, c] of this.cols) stages[s] = [...c.cards.children].map((n) => (n as HTMLElement).dataset.key ?? '')
    return {
      boardId: this.boardId, name: this.record()?.name ?? '', visible: this.feed.visible, stale: this.feed.stale, watching: this.feed.watching,
      reads: this.feed.reads, draws: this.feed.draws, built: this.built, stages, open: this.open, word: this.word,
      notice: this.noticeSig === '' ? undefined : this.noticeSig.split('|')[0],
      view: this.view(), listRows: this.listV?.rowsByGroup() ?? {}, panelNumbers: this.panelV?.numbers() ?? {}, panelRows: this.panelV?.rowsOf() ?? {},
      viewBuilt: this.viewBuilt + (this.listV?.built ?? 0) + (this.panelV?.built ?? 0),
      desk: this.deskNow(), followingDesk: this.deskWatch !== undefined,
      many: {
        chosen: [...this.chosen], acts: this.chosen.size > 0 ? batchView(this.summariesOf([...this.chosen]), 0).acts.map((a) => `${a.kind}${a.fit ? `:${a.fit}` : ''}`) : [],
        note: this.many.note?.text, canUndo: this.many.note?.undo !== undefined, busy: this.many.busy, ask: this.sure?.text,
        pick: this.pick ? { kind: this.pick.kind, rows: this.pickRowsNow().map((r) => `${r.t}:${r.on}${r.make ? ':new' : ''}`), hl: this.pick.hl } : undefined,
        tidy: this.tidy !== undefined, tidyCount: this.tidyN,
      },
      one: { on: this.flow.pass.on, end: this.flow.pass.end, left: this.waitIds.filter((x) => !this.flow.pass.skip.includes(x) && !this.flow.pass.done.includes(x)).length, waiting: [...this.waitIds], done: [...this.flow.pass.done], skip: [...this.flow.pass.skip], open: this.flow.cur?.issue, asks: this.flow.view() ? (this.flow.view()?.view.ask ? this.flow.view()!.view.of : 0) : 0, holding: this.flow.holding, note: this.flow.note?.text, canUndo: this.flow.note?.undo !== undefined },
    }
  }

  // ---- the record ------------------------------------------------------------------------

  private record(): BoardView | undefined { return this.host.client.board(this.boardId) }
  private filterNow(): Filter { return this.local ?? this.record()?.filter ?? {} }

  /** The board's current desk in this place. */
  private deskNow(): string | undefined { return this.api ? this.host.desks?.now(this.api.id, this.record()?.pinDesk) : undefined }

  /** What the mesa condition lets in, resolved once for the drawing about to be made (the desk of the place is read once, not per issue). */
  private syncDeskPass(): void {
    const f = this.filterNow()
    if ((f.desk?.length ?? 0) === 0) { this.feed.data.deskPass = undefined; return }
    const here = this.deskNow()
    this.feed.data.deskPass = (s) => passesDesk(f, s, here)
  }

  /** The pane listens to desks only while its cut follows the place; a pin, or no such condition, lets the listener go. */
  private syncDesk(): void {
    const want = this.api !== undefined && this.host.desks !== undefined && followsPlace(this.filterNow(), this.record()?.pinDesk)
    if (want && !this.deskWatch && this.api && this.host.desks) {
      this.deskWatch = this.host.desks.follow(this.api.id, () => this.record()?.pinDesk, () => { if (this.disposed) return; if (!this.feed.visible) { this.deskOld = true; return } if (this.feed.data.loaded) { this.syncDeskPass(); this.paintBody(); this.paintBar() } })
    } else if (!want && this.deskWatch) { this.deskWatch.dispose(); this.deskWatch = undefined }
  }

  private recordChanged(b: BoardView | undefined): void {
    if (this.disposed) return
    // The title costs nothing and the tab shows it even when the content is not in sight.
    if (b) this.api?.setTitle?.(boardTitle(b.name))
    this.feed.recordChanged(b)
    if (!sameHands(b?.hands, this.drawnHands) && this.feed.visible && this.feed.data.loaded && this.view() === 'list' && this.listV) this.paintLine()
    this.syncDesk()
    // A pin put or taken away changes the desk of the place without touching the filter (the feed rereads only for a new filter).
    if (b?.pinDesk !== this.lastPin) {
      const first = this.lastPin === NOPIN
      this.lastPin = b?.pinDesk
      if (!first && !this.disposed && followsOrHasDesk(this.filterNow())) {
        if (!this.feed.visible) this.deskOld = true
        else if (this.feed.data.loaded) { this.syncDeskPass(); this.paintBody(); this.paintBar() }
      }
    }
  }
  private lastPin: string | undefined | typeof NOPIN = NOPIN
  /** The desk of the place changed while the pane was out of sight. */
  private deskOld = false

  // ---- drawing ---------------------------------------------------------------------------

  private draw(c: FeedChange): void {
    if (this.disposed) return
    this.syncDeskPass()
    switch (c.kind) {
      case 'all': this.fresh.clear(); this.handSeen.clear(); this.paintName(); this.paintBar(); this.paintNotice(); this.paintFlip(); this.paintBody(); break
      case 'head': this.paintName(); this.paintBar(); this.paintNotice(); this.layoutChanged(); break
      case 'state': this.paintNotice(); this.paintBody(); break
      case 'stages': this.paintStages(c.touched); break
    }
  }

  /**
   * The app's agents or marks changed. Agents change state all the time: one that owns nothing drawn costs a lookup, and a
   * repaint happens only when a piece would read differently (the reconcile then rebuilds only that agent's cards).
   */
  private ownersChanged(slot: string | undefined): void {
    if (this.disposed || (slot !== undefined && !this.drawn.has(slot))) return
    if (!this.feed.visible) { this.ownersOld = true; return }
    if (!this.feed.data.loaded || !this.drawn.stale(slot, this.host.agentLinks)) return
    this.paintStages({ stages: new Set(this.feed.data.stages), ids: new Set() })
  }

  private paintName(): void {
    if (this.renaming) return
    const name = this.record()?.name ?? boardTitle(this.api?.title)
    const b = el('button', 'bd-name', name)
    b.type = 'button'
    b.dataset.act = 'rename'
    b.title = `${name}\nClique: mudar o nome`
    this.nameBox.replaceChildren(b)
  }

  private beginRename(): void {
    if (this.renaming || this.disposed) return
    const input = el('input', 'bd-name-in')
    input.type = 'text'
    input.value = this.record()?.name ?? ''
    input.placeholder = 'Nome do quadro'
    input.setAttribute('aria-label', 'Nome do quadro')
    this.renaming = input
    this.nameBox.replaceChildren(input)
    input.focus()
    input.select()
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); this.endRename(true) } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.endRename(false) }
    })
    input.addEventListener('blur', () => { this.endRename(true) })
  }

  private endRename(save: boolean): void {
    const input = this.renaming
    if (!input) return
    this.renaming = undefined
    const name = input.value.trim()
    this.paintName()
    if (save && name !== '' && name !== this.record()?.name) {
      this.host.client.set(this.boardId, { name }).then((b) => { this.recordChanged(b) }, (e: unknown) => { this.host.say(e instanceof Error ? e.message : String(e)) })
    }
  }

  private names = (slot: string): string => (slot === 'user' ? 'você' : this.host.nameOf(slot))

  private deskName = (id: string): string => this.host.deskList?.().find((d) => d.id === id)?.name ?? id

  private piece(k: Cond, f: Filter): string { return lineOf({ [k]: f[k] } as Filter, this.names, this.deskName) }

  private countText(): string {
    const d = this.feed.data
    if (!d.loaded) return '…'
    if (this.word.trim() !== '') return `${d.hits(this.word, this.host.now())} de ${d.totalAll()}`
    if (d.byDesk) return String(d.shownAll('', this.host.now()).length)
    const n = d.totalAll()
    return n === 0 ? 'nenhuma issue' : plural(n, 'issue', 'issues')
  }

  private whoSays(): string { return `que ${this.feed.data.totalAll() === 1 ? 'cumpre' : 'cumprem'} todas as linhas` }

  private paintBar(): void {
    const f = this.filterNow()
    const on = conds(f)
    const fold = el('button', 'bd-x', this.open ? '▾' : '▸')
    fold.type = 'button'
    fold.dataset.act = 'fold'
    fold.setAttribute('aria-expanded', String(this.open))
    fold.setAttribute('aria-label', 'Todas as condições')
    fold.title = this.open ? 'Recolher' : 'Ver todas as condições'
    const count = el('b', 'bd-fn', this.countText())
    count.setAttribute('role', 'status')
    const parts: HTMLElement[] = [fold, count]
    if (this.open) {
      parts.push(el('span', 'bd-pn', this.whoSays()), el('span', 'bd-sp'))
      if (on.length > 0) { const b = el('button', 'bd-lnk', 'Limpar'); b.type = 'button'; b.dataset.act = 'clear'; parts.push(b) }
    } else {
      const pv = el('span', 'bd-pv')
      if (on.length === 0) {
        const none = el('span', 'bd-fx none')
        const b = el('button', '', 'sem filtro: todas aparecem')
        b.type = 'button'; b.dataset.act = 'add'; b.setAttribute('aria-haspopup', 'menu')
        none.append(b)
        pv.append(none)
      }
      for (const k of on) {
        const fx = el('span', 'bd-fx')
        const t = this.piece(k, f)
        const b = el('button')
        b.type = 'button'; b.dataset.act = 'cond'; b.dataset.k = k
        b.title = `${t}\nClique: mudar`
        b.setAttribute('aria-haspopup', 'menu')
        b.append(el('span', '', t))
        fx.append(b)
        pv.append(fx)
      }
      parts.push(pv)
      if (missing(f).length > 0) {
        const plus = el('button', 'bd-act')
        plus.type = 'button'; plus.dataset.act = 'add'
        plus.title = 'Somar uma condição'
        plus.setAttribute('aria-label', 'Somar uma condição')
        plus.setAttribute('aria-haspopup', 'menu')
        plus.append(icon('plus'))
        parts.push(plus)
      }
      parts.push(el('span', 'bd-sp'))
    }
    this.bar.classList.toggle('open', this.open)
    this.bar.replaceChildren(...parts)
    this.paintTable(f, on)
    this.syncWord()
  }

  private paintTable(f: Filter, on: readonly Cond[]): void {
    this.table.hidden = !this.open
    if (!this.open) { if (this.table.firstChild) this.table.replaceChildren(); return }
    const rows = EDITABLE.map((k) => {
      const active = on.includes(k)
      const row = el('div', `bd-fr ${active ? 'on' : ''}`)
      const v = el('button', 'bd-fv')
      v.type = 'button'; v.dataset.act = 'cond'; v.dataset.k = k
      v.title = COND_TIP[k]
      v.setAttribute('aria-haspopup', 'menu')
      v.append(el('span', '', active ? this.piece(k, f) : 'qualquer'), icon('caret-down'))
      row.append(el('span', 'bd-fl', COND_NAME[k]), v)
      if (active) {
        const x = el('button', 'bd-act')
        x.type = 'button'; x.dataset.act = 'drop'; x.dataset.k = k
        x.title = 'Tirar esta condição'
        x.setAttribute('aria-label', `Tirar a condição ${COND_NAME[k]}`)
        x.append(icon('x'))
        row.append(x)
      }
      return row
    })
    this.table.replaceChildren(...rows)
  }

  private syncWord(): void {
    const typed = this.word.trim() !== ''
    this.qkbd.hidden = typed
    this.qkeep.hidden = !typed
    this.qoff.hidden = !typed
  }

  private paintNotice(): void {
    const n = noticeOf(this.boardId, this.feed.state)
    const sig = n ? `${n.kind}|${n.text}|${n.next}|${n.retry}` : ''
    if (sig === this.noticeSig) return
    this.noticeSig = sig
    this.notice.hidden = n === undefined
    this.notice.dataset.kind = n?.kind ?? ''
    if (!n) { this.notice.replaceChildren(); return }
    const out: HTMLElement[] = [el('p', 'bd-nt', n.text)]
    if (n.next) out.push(el('p', 'bd-nx', n.next))
    if (n.retry) { const b = el('button', 'bd-retry', 'Tentar de novo'); b.type = 'button'; b.dataset.act = 'retry'; out.push(b) }
    if (n.kind === 'gone') { const b = el('button', 'bd-retry', 'Fechar a guia'); b.type = 'button'; b.dataset.act = 'close'; out.push(b) }
    this.notice.replaceChildren(...out)
  }

  // ---- the body --------------------------------------------------------------------------

  /** Which words stand in the place of the kanban: none (show it), the empty board's, or "Nada com…". */
  private wantedNote(): NoteKind | undefined {
    const d = this.feed.data
    const word = this.word.trim() !== ''
    if (!word && d.isEmpty(this.host.now(), WIDE_MAX)) return 'empty'
    if (word && d.all().length > 0 && d.hits(this.word, this.host.now()) === 0) return 'nothing'
    return undefined
  }

  /** The body after a reading: the kanban, or the words that say why there is none. */
  private paintBody(): void { this.cardActs.keep(() => { this.drawBody() }); this.aimDeadline() }

  /** Called after each drawing of what the daemon says: the next deadline is the one of what is loaded now. Out of sight nothing waits. */
  private aimDeadline(): void {
    const now = this.host.now()
    this.deadline.aim(this.feed.visible && !this.disposed ? nextReview(this.feed.data.stage('impeded')?.issues ?? [], now) : undefined, now)
  }

  private drawBody(): void {
    const d = this.feed.data
    const blocked = noticeOf(this.boardId, this.feed.state)?.blocks ?? false
    if (blocked || !d.loaded) { this.setNote(undefined, true); return }
    const kind = this.wantedNote()
    this.setNote(kind, false)
    if (kind === 'empty') return
    this.dropOthers()
    const v = this.view()
    if (v === 'list') this.paintList()
    else if (v === 'panel') this.paintPanel()
    else {
      this.ensureKanban()
      for (const s of d.stages) this.paintStage(s)
      this.applyFit()
      this.drawnLay = this.layKey()
    }
  }

  // ---- the way of looking ------------------------------------------------------------------

  /** The way of looking now: what the person just chose here, else the record's. */
  private view(): BoardViewKind { return this.lay?.view ?? this.record()?.view ?? 'kanban' }
  /** The grouping the person keeps; the tidy-up, while it is on, is not it. */
  private keptGrouping(): Grouping { return this.lay?.grp ?? this.record()?.grp ?? 'none' }
  private grouping(): Grouping { return this.tidy ? 'tidy' : this.keptGrouping() }
  private shutNow(): ReadonlySet<string> { return this.tidy ? this.tidyShut : this.word.trim() !== '' ? this.passingShut : new Set(this.lay?.fold ?? this.record()?.fold ?? []) }
  private layKey(): string { const v = this.view(); return v === 'list' ? `${v}|${this.grouping()}|${[...this.shutNow()].join(',')}` : v === 'kanban' ? `${v}|${this.lookNow()}` : v }

  /** Only the active view is kept: the other two are let go when the way of looking changes (their nodes cost memory, never time). */
  private dropOthers(): void {
    const v = this.view()
    if (v !== 'kanban' && this.kanban) { this.kanban.remove(); this.kanban = undefined; this.cols = new Map(); this.dropTabs(); this.fitMode = ''; this.narrowNow = false }
    if (v !== 'list' && this.listV) { this.flow.stop(); this.resetMany(); this.viewBuilt += this.listV.built; this.listV.dispose(); this.listV.element.remove(); this.listV = undefined }
    if (v !== 'panel' && this.panelV) { this.viewBuilt += this.panelV.built; this.panelV.element.remove(); this.panelV = undefined }
  }

  private items(): Summary[] { return this.feed.data.shownAll(this.word, this.host.now()) }

  private paintList(): void {
    this.cardActs.keep(() => { this.drawList() })
    this.takeAltFocus() // after: a focus taken during the repaint would not bring the strip along
  }

  private drawList(): void {
    if (!this.listV) {
      this.listV = new ListView()
      this.listV.onDrop = (id, group, to) => { const lv = this.listV; this.moveRows(lv ? togetherOf(lv.scopeOf(group), this.chosen, id) : [id], to, group, undefined, id) }
      this.body.append(this.listV.element)
    }
    this.listV.element.hidden = false
    const order = this.orderNow()
    const all = this.items()
    const now = this.host.now()
    this.tidyN = tidyCount(all, now)
    // The closed ones past the latest five leave the rows (and all of them while "Ver todos" is open): the box under the list has them.
    const closed = this.tidy ? undefined : this.closedNow()
    const rows = new Set(closed && !closed.open ? closed.shown.map((s) => s.id) : [])
    const items = closed ? all.filter((s) => s.stage !== 'closed' || rows.has(s.id)) : all
    this.listV.paint({
      items, closed, now, grouping: this.grouping(), shut: this.shutNow(), order, fresh: this.fresh, tidy: this.tidy !== undefined,
      deskName: this.deskName,
      ...(this.links ? { agentLinks: this.links } : {}),
      peeks: this.host.issueActs?.active === true,
      empty: this.tidy ? 'Nada mais a arrumar: todas têm etiqueta e dono, e nenhuma está parada.' : 'nenhuma agora',
    })
    this.drawnOrder = order
    this.shownById = new Map(items.map((x) => [x.id, x]))
    this.waitIds = waitingIds(this.listV.shownIds().flatMap((id) => { const x = this.shownById.get(id); return x ? [x] : [] }))
    this.syncMany()
    this.paintLine()
    this.paintFoot()
    this.paintAsk()
    this.drawnLay = this.layKey()
  }

  // ---- the closed ones ---------------------------------------------------------------------

  /** What the closed stage shows (closed-rules.ts), undefined when the board does not list it. */
  private closedNow(): ClosedView | undefined {
    const d = this.feed.data
    const data = d.stage('closed')
    if (!data) return undefined
    const now = this.host.now()
    return closedView({
      items: d.shown('closed', this.word, now), loaded: data.issues, total: data.total, narrowed: this.word.trim() !== '' || d.byDesk,
      open: this.closedOpen, limit: this.closedLimit, now,
    })
  }

  private repaintClosed(): void {
    if (this.view() === 'list') this.paintList()
    else if (this.view() === 'kanban') this.paintStage('closed')
  }

  private reopen(id: string): void {
    if (this.reopening.has(id)) return
    this.reopening.add(id)
    this.host.client.act({ issue: id, do: 'reopen' })
      .catch((e: unknown) => { this.host.say(e instanceof Error ? e.message : String(e)) })
      .finally(() => { this.reopening.delete(id) })
  }

  // ---- the board's own order ---------------------------------------------------------------

  private orderNow(): readonly string[] | undefined { return this.ordLocal ?? this.record()?.order }

  /** What the quiet line can say, first the one that takes it (many-rules.ts `orderLine`): a state the person entered, then what waits for her, the news, what is to tidy. */
  private lineSays(): Say[] {
    const lv = this.listV
    if (!lv) return []
    const out: Say[] = []
    const w = this.waitIds
    const pl = passLine(this.flow.pass, w)
    if (pl && this.flow.pass.on) out.push({ kind: 'pass', text: pl.text, ...(pl.dim ? { dim: pl.dim } : {}), icon: 'hand', acts: [{ act: 'oneoff', label: 'Parar', title: 'Parar aqui (Esc). Depois continua daqui' }], more: 0, run: () => { this.startFlow() } })
    else if (pl) out.push({ kind: 'passEnd', text: pl.text, icon: 'checks', acts: [...(pl.back ? [{ act: 'oneon', label: pl.back }] : []), { act: 'oneend', label: 'Dispensar', title: 'Dispensar' }], more: 0, run: () => { this.startFlow() } })
    const sort = lv.sorted()
    if (sort) out.push({ kind: 'sort', text: BY[sort.sort], icon: 'sort-ascending', acts: [{ act: 'lback', label: 'Voltar à minha ordem' }], more: 0, run: () => { lv.setSort(undefined); this.paintList() } })
    if (this.tidy) out.push({ kind: 'tidyOn', text: tidyText(this.tidyN.issues), icon: 'broom', acts: [{ act: 'tidyoff', label: 'Voltar', title: 'Voltar à lista, no mesmo ponto (Esc)' }], more: 0, run: () => { this.tidyOff() } })
    if (offers(this.flow.pass, w)) {
      const o = offerLine(w.length)
      out.push({ kind: 'waits', text: o.text, icon: 'hand', acts: [{ act: 'oneon', label: o.act, title: 'Responder e aprovar aqui mesmo, uma depois da outra' }], more: 0, run: () => { this.startFlow() } })
    }
    const hl = this.handCtx()
    if (hl) {
      const stop = hl.say.over ? 'Dispensar' : hl.say.many ? 'Tirar…' : `Tirar do ${this.handName(hl.hands[0]!)}`
      out.push({
        kind: 'hand', text: hl.say.text, ...(hl.say.dim ? { dim: hl.say.dim } : {}), icon: 'robot', more: 0, run: () => { this.handSee(undefined, undefined) },
        acts: [{ act: 'handsee', label: 'Ver', title: 'Ver todas as entregues, com as que já foram marcadas' }, ...(hl.say.late > 0 ? [{ act: 'handadd', label: lateText(hl.say.late), title: 'Incluir na entrega o que entrou depois' }] : []),
          { act: 'handstop', label: stop, title: hl.say.over ? 'Dispensar a entrega' : 'Tirar a lista dele. Quem dirige cada uma continua' }],
      })
    }
    const n = lv.news.length
    if (n > 0) out.push({ kind: 'news', text: `${n} ${n === 1 ? 'nova' : 'novas'} no fim`, icon: 'arrow-line-down', acts: [{ act: 'lnew', label: 'Ir até lá' }], more: 0, run: () => { this.goNew() } })
    if (!this.tidy && this.tidyN.issues > 0) out.push({ kind: 'tidy', text: tidyText(this.tidyN.issues), icon: 'broom', acts: [{ act: 'tidyon', label: 'Arrumar', title: 'Juntar as sem etiqueta, as sem dono e as paradas' }], more: 0, run: () => { this.tidyOnNow() } })
    return orderLine(out)
  }

  /** The deliveries and what the screen knows of the issues in them (the cut's own, or what the daemon said); undefined when nothing was handed over. */
  private handCtx(): { hands: readonly Hand[]; say: NonNullable<ReturnType<typeof handLine>>; look: (id: string) => HandLook | undefined } | undefined {
    const hands = this.hands()
    if (hands.length === 0) return undefined
    const all = this.feed.data.all()
    const cut = new Map(all.map((s) => [s.id, s]))
    const look = (id: string): HandLook | undefined => { const s = cut.get(id); return s ? lookOf(s) : this.handSeen.get(id) ?? undefined }
    this.askHandState(cut, hands)
    const say = handLine(hands, look, lateOf(hands, all).length, (slot) => this.host.nameOf(slot))
    return say ? { hands, say, look } : undefined
  }

  private hands(): readonly Hand[] { return this.record()?.hands ?? [] }
  private handName(h: Hand): string { return this.host.nameOf(h.agent) || h.name }

  /** Delivered issues that are not in the cut: one request for the ones not known yet (never a timer), and the line is drawn again with the answer. */
  private askHandState(cut: ReadonlyMap<string, Summary>, hands: readonly Hand[]): void {
    for (const id of [...this.handSeen.keys()]) if (cut.has(id)) this.handSeen.delete(id)
    if (this.handAsking) return
    const unknown = [...new Set(hands.flatMap((h) => h.ids).filter((id) => !cut.has(id) && !this.handSeen.has(id)))].slice(0, 200)
    if (unknown.length === 0) return
    this.handAsking = true
    const done = (): void => { this.handAsking = false; if (!this.disposed && this.feed.visible && this.view() === 'list') this.paintLine() }
    this.host.client.handState(unknown).then((list) => {
      for (const id of unknown) this.handSeen.set(id, null)
      for (const x of list) this.handSeen.set(x.id, { number: x.number, title: x.title, stage: x.stage, ...(x.owner ? { owner: x.owner } : {}), withYou: x.withYou, paused: x.paused })
      done()
    }, () => { for (const id of unknown) this.handSeen.set(id, null); done() })
  }

  /** One click shows all of the delivery, the ones that already went marked. */
  private handSee(a: HTMLElement | undefined, e: MouseEvent | undefined): void {
    const c = this.handCtx()
    if (!c) return
    const rows: ContextMenuRow[] = []
    for (const h of c.hands) {
      const gone = h.ids.filter((id) => c.look(id)?.stage === 'closed').length
      rows.push({ heading: `Com ${this.handName(h)}: ${gone} de ${h.ids.length}` })
      for (const [i, id] of h.ids.slice(0, MENU_MAX).entries()) {
        const l = c.look(id)
        const g = l?.stage === 'closed'
        rows.push({ id: `boards.hand.${h.agent}.${i}`, icon: g ? 'check' : 'circle-half', label: `${l ? issueTitled(l) : id}${g ? ' (já foi)' : ''}`, dynamic: true, run: () => { this.host.follow(id) } })
      }
      if (h.ids.length > MENU_MAX) rows.push({ heading: `e mais ${h.ids.length - MENU_MAX}` })
    }
    const at = a && e ? this.menuAt(a, e) : (() => { const r = this.element.getBoundingClientRect(); return { x: r.left + 24, y: r.top + 96 } })()
    this.host.menu(at.x, at.y, rows, a)
  }

  /** "Tirar do knot": the delivery ends (his part of it, when several hold the list); who directs each issue stays. Undo puts it back. */
  private handStop(a: HTMLElement, e: MouseEvent): void {
    const c = this.handCtx()
    if (!c) return
    if (c.say.over) { this.changeHands('Entrega dispensada', [], [], c.hands); return }
    if (c.hands.length === 1) { this.endHand(c.hands[0]!); return }
    const at = this.menuAt(a, e)
    this.host.menu(at.x, at.y, c.hands.map((h) => ({ id: `boards.hand.stop.${h.agent}`, icon: 'x' as const, label: `Tirar do ${this.handName(h)}`, dynamic: true, run: () => { this.endHand(h) } })), a)
  }

  private endHand(h: Hand): void {
    this.changeHands(`Lista tirada do ${this.handName(h)}. Quem dirige cada uma continua`, [], without(this.hands(), h.agent), this.hands())
  }

  /** The record of the deliveries put as `next` (the owners' acts `steps` go first); the foot offers the way back to `was`. */
  private changeHands(text: string, steps: ActPlan['steps'], next: Hand[], was: readonly Hand[], more?: (done: readonly ActPlan['steps'][number][]) => Hand[]): void {
    if (this.many.busy) return
    const hook: RunHook = {
      after: async (done) => { await this.host.client.hands(this.boardId, more ? more(done) : next) },
      undo: async () => { await this.host.client.hands(this.boardId, [...was]) },
    }
    void this.doPlan({ text, who: text, steps, of: steps.length }, { batch: false, join: false }, hook)
  }

  /** "1 nova: incluir": what entered the cut after the hand-over joins the last delivery, with the same rule for who directs it. */
  private handInclude(): void {
    const hands = this.hands()
    const last = hands[hands.length - 1]
    if (!last) return
    const late = lateOf(hands, this.feed.data.all())
    if (late.length === 0) return
    const n = late.length
    const split = splitHand(late, last.agent, false)
    const steps = split.pass.map((s) => ({ issue: s.id, fwd: { issue: s.id, do: 'owner' as const, owner: last.agent }, back: { issue: s.id, do: 'owner' as const, owner: s.owner ?? '' } }))
    this.changeHands(`${n} ${n === 1 ? 'issue incluída' : 'issues incluídas'} na entrega ao ${this.handName(last)}`, steps, [], hands,
      (done) => withLate(hands, late, done.map((x) => ({ id: x.issue, ...(x.back.owner ? { from: x.back.owner } : {}) }))))
  }

  /** The question before handing over, in words: how many pass, how many stay with who is working on them; one gesture, off, passes those too. */
  private askHand(ids: readonly string[], agent: string, name: string, batch: boolean): void {
    if (this.many.busy) return
    const split = (all: boolean): ReturnType<typeof splitHand> => splitHand(this.summariesOf(ids), agent, all)
    const stay = split(false).stay.length
    const q: NonNullable<typeof this.sure> = { text: '', detail: '', go: 'Entregar', run: () => { void this.doHand(ids, agent, name, q.toggle?.on ?? false, batch) } }
    if (stay > 0) q.toggle = { label: handAllLabel(stay), on: false }
    let n = 0
    const fill = (): void => {
      const sp = split(q.toggle?.on ?? false)
      n = sp.pass.length + sp.stay.length + sp.mine.length
      q.text = `Entregar ${n === 1 ? '1 issue' : `${n} issues`} ao ${name}?`
      q.detail = `${handSay(sp, name, (slot) => this.host.nameOf(slot))}. Ele segue a ordem da lista.`
    }
    fill()
    if (n === 0) return
    this.sure = q
    this.sureFill = fill
    this.listV?.paintSure(q)
  }

  private handToggle(): void {
    const q = this.sure
    if (!q?.toggle || !this.sureFill) return
    q.toggle = { ...q.toggle, on: !q.toggle.on }
    this.sureFill()
    this.listV?.paintSure(q)
  }

  /**
   * The hand-over: the owners change by the issues' door (only the ones that pass), then the delivery is recorded and the agent is told
   * once. The way back takes the owners back, the record away and the notice with it while it still waits. No issue changes stage.
   */
  private async doHand(ids: readonly string[], agent: string, name: string, all: boolean, batch: boolean): Promise<void> {
    const built = planHand(this.summariesOf(ids), agent, name, all)
    if (!built) return
    const had = this.feed.data.all().map((s) => s.id)
    let was: Hand[] = []
    let handId = ''
    const hook: RunHook = {
      after: async (done) => {
        const r = await this.host.client.hand({ id: this.boardId, agent, name, items: built.items, had, moved: done.map((s) => ({ id: s.issue, ...(s.back.owner ? { from: s.back.owner } : {}) })) })
        was = r.was
        handId = r.hand.id
        if (r.told === 'dropped') this.host.say(`${name} não recebeu o aviso: o painel dele não existe mais. A lista ficou registrada.`)
      },
      undo: async () => { await this.host.client.hands(this.boardId, was, handId) },
    }
    await this.doPlan(built.plan, { batch, join: false }, hook)
  }

  /** The one quiet line above the rows: the first thing there is to say; the rest is behind "mais". */
  private paintLine(): void {
    const lv = this.listV
    if (!lv) return
    this.drawnHands = this.record()?.hands
    const [first, ...rest] = this.lineSays()
    if (!first) { lv.paintLine(undefined); return }
    lv.paintLine({ text: first.text, icon: first.icon, acts: first.acts, more: rest.length, ...(first.dim ? { dim: first.dim } : {}) })
  }

  /** The foot: the act of the one-by-one pass, or what was done to the order, with the way back while there is one. */
  private paintFoot(): void {
    const n = this.flow.note ?? this.many.note
    if (n) this.listV?.paintUndo(n.text, n.undo !== undefined)
    else this.listV?.paintUndo(this.undoNote?.t)
  }

  /** The panel of the issue being answered goes under its row; when it goes, the keyboard stays in the list. */
  private paintAsk(): void {
    const lv = this.listV
    if (!lv) return
    const had = lv.askedIssue()
    lv.paintAsk(this.flow.view())
    if (!had || lv.askedIssue() !== undefined) return
    const on = document.activeElement
    if (on && on !== document.body) return
    const at = lv.reveal(had)
    if (at && lv.rowEl(had, at.group)) lv.focusRow(had, at.group); else this.element.focus({ preventScroll: true })
  }

  /** The flow changed what the screen shows: drawn now when the list is in sight, else when it comes back. */
  private flowChanged(): void {
    if (this.flow.note) this.many.dismissNote()
    if (this.disposed || !this.feed.visible || !this.feed.data.loaded || this.view() !== 'list' || !this.listV) return
    this.paintList()
  }

  /** The row of an issue is made reachable: its group is open and its rows are built up to it. */
  private reachRow(id: string): void {
    const lv = this.listV
    const at = lv?.reveal(id)
    if (!lv || !at) return
    lv.ensure(at.group, lv.scopeOf(at.group).indexOf(id))
    if (at.group === undefined) return
    const k = foldKey(this.grouping(), at.group)
    if (!this.shutNow().has(k)) return
    if (this.tidy) this.tidyShut.delete(k)
    else if (this.word.trim() !== '') this.passingShut.delete(k)
    else this.commitLayout({ fold: [...(this.lay?.fold ?? this.record()?.fold ?? [])].filter((x) => x !== k) })
  }

  /** Moves rows to a place in the board's own order: one write for the gesture, the screen answering at once. */
  private moveRows(ids: readonly string[], to: Place, group: string | undefined, run?: string, focus?: string): boolean {
    const lv = this.listV
    if (!lv || lv.passing() || this.disposed) return false
    const all = this.feed.data.all()
    const loose = [...all].sort(byNewest).map((s) => s.id)
    const full = fullOrder(this.orderNow(), loose)
    const scope = lv.scopeOf(group)
    const place = ids.length > 1 ? landing(scope, ids, to) : to
    const next = place && moveInOrder(full, ids, place, scope)
    if (!next) return false
    const rank = new Map(next.map((x, i) => [x, i]))
    const after = [...scope].sort((a, b) => (rank.get(a) ?? 1e9) - (rank.get(b) ?? 1e9))
    const first = all.find((s) => s.id === ids[0])
    const word = this.word.trim() !== ''
    const pos = positionText(after, ids, word)
    const t = `${pos[0]!.toUpperCase()}${pos.slice(1)}: ${ids.length > 1 ? `${ids.length} issues` : `“${first ? issueTitled(first) : ids[0]}”`}`
    const at = this.host.now()
    this.flow.dismissNote()
    this.many.dismissNote()
    const join = joinsRun(this.undoNote, run, at)
    this.undoNote = { t, was: join && this.undoNote ? this.undoNote.was : [...(this.orderNow() ?? [])], ...(run ? { run } : {}), at }
    for (const id of ids) lv.ensure(group, after.indexOf(id))
    this.writeOrder(trimOrder(next, new Set(loose)))
    lv.focusRow(focus ?? ids[0]!, group)
    return true
  }

  /** The order, kept: painted now, written once (a second gesture while one is out goes after it, the last one wins). */
  private writeOrder(next: string[]): void {
    this.ordLocal = next
    const have = new Set(next)
    for (const id of [...this.fresh]) if (have.has(id)) this.fresh.delete(id)
    if (this.feed.visible && this.feed.data.loaded) this.paintList()
    if (this.ordBusy) { this.ordAgain = true; return }
    this.sendOrder()
  }

  private sendOrder(): void {
    const o = this.ordLocal
    if (!o) return
    this.ordBusy = true
    this.host.client.set(this.boardId, { order: o }).then((b) => {
      this.ordBusy = false
      if (this.ordAgain) { this.ordAgain = false; this.sendOrder(); return }
      this.ordLocal = undefined
      this.recordChanged(b)
    }, (e: unknown) => {
      this.ordBusy = false
      this.ordAgain = false
      this.ordLocal = undefined
      this.undoNote = undefined
      this.host.say(e instanceof Error ? e.message : String(e))
      if (this.feed.visible && this.feed.data.loaded) this.paintList()
    })
  }

  /** Ctrl+Z and "Desfazer" at the foot: the last act of the pass if it has a way back, else the order. */
  private undoLast(): void {
    if (this.flow.undo() || this.many.undo()) return
    this.undoOrder()
  }

  private undoOrder(): void {
    const u = this.undoNote
    if (!u || !this.listV) return
    this.undoNote = undefined
    if (u.sort) this.listV.setSort(u.sort)
    this.writeOrder(u.was)
  }

  /** "Guardar como minha ordem": what the column shows becomes the board's order (with the way back, sort included). */
  private keepSort(): void {
    const lv = this.listV
    const sort = lv?.sorted()
    if (!lv || !sort) return
    const loose = [...this.feed.data.all()].sort(byNewest).map((s) => s.id)
    const next = adoptSort(fullOrder(this.orderNow(), loose), lv.cutIds())
    this.flow.dismissNote()
    this.many.dismissNote()
    this.undoNote = { t: `Agora é a sua ordem: ${BY[sort.sort].toLowerCase()}`, was: [...(this.orderNow() ?? [])], at: this.host.now(), sort }
    lv.setSort(undefined)
    if (next) this.writeOrder(trimOrder(next, new Set(loose)))
    else this.paintList()
  }

  /** Brings the first new row into sight (the line goes: it was seen). */
  private goNew(): void {
    const lv = this.listV
    const id = lv?.news[0]
    if (!lv || id === undefined) return
    const at = lv.reveal(id)
    if (!at) return
    lv.ensure(at.group, lv.scopeOf(at.group).indexOf(id))
    this.fresh.clear()
    this.paintList()
    lv.scrollToRow(id, at.group)
  }

  /**
   * What a row of the list adds to the issue's menu (card-acts.ts). `whole`: today's menu instead, with several chosen (it acts
   * on all of them, the issue's on one) or with the issues' acts off. A card and a line of the panel add nothing.
   */
  private rowOwn(id: string, row: HTMLElement): OwnRows | undefined {
    const lv = this.listV
    if (!lv || !row.classList.contains('bd-lr')) return undefined
    // The menu takes over from the chooser, which would else count as the board being busy.
    if (this.pick) this.closePick(false)
    const gk = lv.groupOfRow(row)
    const scope = lv.scopeOf(gk)
    const waits = this.shownById.get(id)
    const batch = this.chosen.has(id)
    const together = batch ? [...this.chosen] : [id]
    const view: RowMenuView = {
      ...(waits && waitsForYou(waits) ? { waits: { questions: waits.questions } } : {}),
      sorted: !!lv.sorted(), canTop: !!stepOf(scope, id, 'top'), canEnd: !!stepOf(scope, id, 'end'),
      batch, n: batch ? this.chosen.size : 1, canSuspend: this.summariesOf(together).some(canSuspend),
    }
    const acts: RowMenuActs = {
      answer: () => { this.flow.openSingle(id) }, keepSort: () => { this.keepSort() }, backOwn: () => { lv.setSort(undefined); this.paintList() },
      putFirst: () => { this.moveRows([id], { top: true }, gk) }, putLast: () => { this.moveRows([id], { end: true }, gk) },
      choose: () => { this.chooseRow(id, false) }, suspend: () => { this.askSuspend(together) },
      // The chooser hangs from the title: always on screen, which the narrow list's tags and desk cells are not.
      pick: (kind) => { const r = lv.rowEl(id, gk) ?? row; this.openPickFor(kind, id, r.querySelector<HTMLElement>('.bd-lt') ?? r) },
    }
    const whole = !this.host.issueActs?.active || view.n > 1
    return { whole, rows: whole ? rowMenuRows(view, acts) : ownRows(view, acts) }
  }

  private openLineMore(a: HTMLElement, e: MouseEvent): void {
    const rest = this.lineSays().slice(1)
    if (rest.length === 0) return
    const at = this.menuAt(a, e)
    this.host.menu(at.x, at.y, rest.map((r, i) => ({ id: `boards.line.${i}`, icon: r.icon, label: r.text, dynamic: true, run: r.run })), a)
  }

  /** The keys of the list: Ctrl+Z, and Alt with the arrows (or Home and End) to carry the row; the focus stays on it. */
  private listKey(e: KeyboardEvent, t: HTMLElement | null): boolean {
    const lv = this.listV
    if (!lv || this.view() !== 'list' || !t) return false
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
      if (typing || (!this.undoNote && !this.flow.note?.undo && !this.many.note?.undo)) return false
      e.preventDefault(); e.stopPropagation()
      this.undoLast()
      return true
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a' && !typing && lv.element.contains(t)) {
      e.preventDefault(); e.stopPropagation()
      this.choose(new Set(lv.shownIds()), undefined)
      return true
    }
    const head = typing ? null : t.closest<HTMLElement>('.bd-gb')
    if (head && e.key === ' ' && !e.ctrlKey && !e.altKey && !e.metaKey && head.dataset.g !== undefined) {
      e.preventDefault(); e.stopPropagation()
      this.chooseGroup(head.dataset.g)
      return true
    }
    const row = typing ? null : t.closest<HTMLElement>('.bd-lr')
    if (!row || !lv.element.contains(row) || !row.dataset.key) return false
    // On a button of the strip (or of the open answer) Space presses the button.
    if (e.key === ' ' && !e.ctrlKey && !e.altKey && !e.metaKey && !t.closest('.bd-qa, .bd-ra')) {
      e.preventDefault(); e.stopPropagation()
      this.chooseRow(row.dataset.key, e.shiftKey)
      return true
    }
    if (!e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && !t.closest('.bd-ra')) {
      const k = e.key.toLowerCase()
      if (k === 't' || k === 'o' || k === 'd') { e.preventDefault(); e.stopPropagation(); this.openPickFor(k === 't' ? 'tag' : k === 'd' ? 'desk' : 'owner', row.dataset.key, row.querySelector<HTMLElement>(k === 't' ? '.bd-tg' : k === 'd' ? '.bd-dk' : '.bd-oc, .bd-gap') ?? row); return true }
    }
    if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
      const m = ({ ArrowUp: 'up', ArrowDown: 'down', Home: 'top', End: 'end' } as const)[e.key as 'ArrowUp']
      if (!m) return false
      e.preventDefault(); e.stopPropagation()
      if (lv.passing()) return true
      const gk = lv.groupOfRow(row)
      const scope = lv.scopeOf(gk)
      const ids = togetherOf(scope, this.chosen, row.dataset.key)
      const to = ids.length > 1 ? blockStep(scope, ids, m) : stepOf(scope, row.dataset.key, m)
      if (to) this.moveRows(ids, to, gk, `alt:${row.dataset.key}`, row.dataset.key)
      return true
    }
    if (e.key.toLowerCase() === 'r' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      const s = this.shownById.get(row.dataset.key)
      if (!s || !waitsForYou(s)) return false
      e.preventDefault()
      this.flow.openSingle(row.dataset.key)
      return true
    }
    return false
  }

  // ---- many at once, change on the row, tidy up ------------------------------------------------------

  /** "Uma por uma": the tidy-up, if on, ends first (the pass walks the list as it is). */
  private startFlow(): void {
    if (this.tidy) this.tidyOff()
    this.flow.start()
  }

  /** The list went away (another way of looking): what only made sense in it goes too. */
  private resetMany(): void {
    this.chosen = new Set()
    this.tellChoice()
    this.anchor = undefined
    this.closePick(false)
    this.sure = undefined
    this.tidy = undefined
    this.tidyShut.clear()
    this.altFocus = undefined
  }

  /** Tells the daemon what is chosen when (and only when) it differs from what it was last told: the count, and the ids in the order of the list while they are few. */
  private tellChoice(): void {
    const now = this.chosen, was = this.toldChoice
    if (now === was || (now.size === was.size && [...now].every((x) => was.has(x)))) return
    this.toldChoice = now
    const shown = now.size > 0 && now.size <= 20 ? (this.listV?.shownIds().filter((x) => now.has(x)) ?? []) : []
    this.host.client.choice(this.boardId, now.size > 0 && now.size <= 20 ? (shown.length > 0 ? shown : [...now]) : [], now.size)
  }

  /** The summaries of these ids, those the board holds (in the order given). */
  private summariesOf(ids: readonly string[]): Summary[] {
    const by = new Map(this.feed.data.all().map((s) => [s.id, s]))
    return ids.flatMap((id) => { const x = by.get(id); return x ? [x] : [] })
  }

  /** The choice, drawn on the rows that changed and in the batch bar. Choosing stops the pass (the keyboard is for the choosing). */
  private choose(next: ReadonlySet<string>, anchor?: string): void {
    if (anchor !== undefined) this.anchor = anchor
    if (next.size === 0) this.anchor = undefined
    this.chosen = next
    this.tellChoice()
    if (next.size > 0 && (this.flow.cur || this.flow.pass.on)) this.stopFlow()
    this.listV?.setChosen(next)
    this.paintBatchBar()
  }

  private chooseRow(id: string, range: boolean): void {
    const lv = this.listV
    if (!lv) return
    if (range) this.choose(rangeOf(lv.shownIds(), this.anchor, id, this.chosen), this.anchor === undefined ? id : undefined)
    else this.choose(toggled(this.chosen, id), id)
  }

  private chooseGroup(g: string): void {
    const lv = this.listV
    if (lv) this.choose(groupChosen(this.chosen, lv.scopeOf(g)))
  }

  private release(): void {
    this.altFocus = undefined
    this.choose(new Set())
  }

  /** After a paint: what is chosen and gone is let go, and the bar, the question and the chooser say what is true now. */
  private syncMany(): void {
    const lv = this.listV
    if (!lv) return
    if (this.chosen.size > 0) {
      const known = new Set(this.feed.data.all().map((s) => s.id))
      this.chosen = keepKnown(this.chosen, (id) => known.has(id))
      if (this.chosen.size === 0) this.anchor = undefined
      this.tellChoice()
    }
    lv.setChosen(this.chosen)
    this.paintBatchBar()
    lv.paintSure(this.sure)
    if (this.pick) this.drawPick()
  }

  private paintBatchBar(): void {
    const lv = this.listV
    if (!lv) return
    if (this.chosen.size === 0) { lv.paintBatch(undefined); return }
    const xs = this.summariesOf([...this.chosen])
    const shown = new Set(lv.shownIds())
    lv.paintBatch(batchView(xs, xs.filter((s) => !shown.has(s.id)).length, this.canHand()))
  }

  /** The many-flow changed the note at the foot: drawn if the list is in sight. */
  private manyChanged(): void {
    if (this.disposed || !this.feed.visible || this.view() !== 'list' || !this.listV) return
    this.paintFoot()
    this.paintBatchBar()
  }

  /** A button of the batch bar. Tag and who directs open the chooser; close goes, asking first above 20. */
  private batchAct(kind: string | undefined, a: HTMLElement): void {
    const xs = this.summariesOf([...this.chosen])
    if (xs.length === 0) return
    if (kind === 'tag' || kind === 'owner' || kind === 'desk') { this.openPick(kind, xs.map((s) => s.id), a, true); return }
    if (kind === 'hand') { const sh = this.listV?.shownIds() ?? []; const at = new Map(sh.map((x, i) => [x, i])); this.openPick('owner', xs.map((s) => s.id).sort((a, b) => (at.get(a) ?? 1e9) - (at.get(b) ?? 1e9)), a, true, true); return }
    if (kind === 'suspend') { this.askSuspend(xs.map((s) => s.id)); return }
    if (kind !== 'close') return
    const plan = planClose(xs)
    if (!plan) return
    const n = plan.steps.length
    this.runPlan(plan, { batch: true, join: false, ask: { text: `Fechar ${n} issues?`, detail: 'Elas vão para as fechadas. Dá para desfazer logo depois, ou reabrir quando quiser.', go: `Fechar ${n}` } })
  }

  /**
   * Suspend asks first, always: the question has the field for the reason (the person may leave it empty). What it fits is read again
   * when she confirms, so the plan is of the issues as they are then.
   */
  private askSuspend(ids: readonly string[]): void {
    if (this.many.busy) return
    const fit = this.summariesOf([...ids]).filter(canSuspend).length
    if (fit === 0) return
    this.closePick(false)
    const w = fit === 1 ? '1 issue' : `${fit} issues`
    this.sure = {
      text: `Suspender ${w}?`, detail: 'Elas ficam à vista, marcadas. Dá para desfazer logo depois.', go: `Suspender ${fit}`, input: 'Por quê? (pode deixar em branco)',
      run: (why) => { const plan = planSuspend(this.summariesOf([...ids]), why); if (plan) this.runPlan(plan, { batch: ids.every((x) => this.chosen.has(x)), join: false }) },
    }
    this.listV?.paintSure(this.sure)
  }

  /** The act goes now, or after the question when it reaches more than 20 issues. */
  private runPlan(plan: ActPlan, o: { batch: boolean; join: boolean; ask?: { text: string; detail: string; go: string } }): void {
    if (this.many.busy) return
    const go = (): void => { void this.doPlan(plan, o) }
    if (o.ask && asksFirst(plan.steps.length)) {
      this.closePick(false)
      this.sure = { ...o.ask, run: go }
      this.listV?.paintSure(this.sure)
      return
    }
    go()
  }

  private async doPlan(plan: ActPlan, o: { batch: boolean; join: boolean }, hook?: RunHook): Promise<void> {
    this.flow.dismissNote()
    if (!o.join) this.undoNote = undefined
    const keep = new Set(this.chosen)
    if (o.batch) this.choose(new Set())
    const n = await this.many.run(plan, o.batch ? keep : new Set(this.chosen), o.join, hook)
    if (this.disposed) return
    if (n === 0 && o.batch) this.choose(keep)
    if (this.feed.visible && this.view() === 'list') { this.paintFoot(); if (this.pick) this.drawPick() }
  }

  private askNo(): void {
    this.sure = undefined
    this.sureFill = undefined
    this.listV?.paintSure(undefined)
    this.element.focus({ preventScroll: true })
  }

  // ---- the chooser ----

  /** T and O, and the cells: for the row, or for all the chosen when the row is one of them. */
  private openPickFor(kind: 'tag' | 'owner' | 'desk', id: string, opener: HTMLElement | undefined): void {
    const batch = this.chosen.has(id)
    this.openPick(kind, batch ? [...this.chosen] : [id], opener, batch)
  }

  private openPick(kind: 'tag' | 'owner' | 'desk', ids: string[], opener: HTMLElement | undefined, batch: boolean, hand = false): void {
    const lv = this.listV
    if (!lv || this.many.busy) return
    if (this.pick) this.closePick(false)
    this.pick = { kind, ids, query: '', hl: 0, opener, batch, join: false, one: this.tidy !== undefined, ...(hand ? { hand: true } : {}) }
    this.pickV ??= new PickView()
    this.pickV.open(lv.host, opener, kind === 'tag')
    this.drawPick()
    this.pickV.field.focus({ preventScroll: true })
  }

  private pickRowsFor(p: PickState, xs: readonly Summary[]): PickRow[] {
    return p.kind === 'tag' ? tagRows(xs, p.query, [...new Set(this.feed.data.all().flatMap((s) => s.tags))]) : p.kind === 'desk' ? deskRows(xs, p.query, this.deskChoices()) : ownerRows(xs, p.query, this.agentsToChoose())
  }

  private pickRowsNow(): PickRow[] { return this.pick ? this.pickRowsFor(this.pick, this.summariesOf(this.pick.ids)) : [] }

  private drawPick(): void {
    const p = this.pick
    if (!p || !this.pickV) return
    const xs = this.summariesOf(p.ids)
    const rows = this.pickRowsFor(p, xs)
    p.hl = Math.max(0, Math.min(p.hl, rows.length - 1))
    this.pickV.draw({
      kind: p.kind, title: p.kind === 'tag' ? 'Etiquetas' : p.kind === 'desk' ? 'Mesa' : p.hand ? 'Entregar a' : 'Quem dirige', sub: xs.length === 1 ? issueTitled(xs[0]!) : plural(xs.length, 'issue', 'issues'),
      placeholder: p.kind === 'tag' ? 'Achar ou criar uma etiqueta' : p.kind === 'desk' ? 'Achar uma mesa' : 'Achar um agente', rows, hl: p.hl, query: p.query,
    })
  }

  /** Closes the chooser; the keyboard goes back to where it came from (the cell, else the row, else the one that takes its place). */
  private closePick(restore: boolean): void {
    const p = this.pick
    this.pick = undefined
    this.pickV?.close()
    if (!restore || !p) return
    const lv = this.listV
    if (p.opener?.isConnected) { p.opener.focus({ preventScroll: true }); return }
    if (this.altFocus && lv?.focusAny(this.altFocus)) { this.altFocus = undefined; return }
    if (p.ids[0] && lv?.focusAny(p.ids[0])) return
    this.element.focus({ preventScroll: true })
  }

  private pickKey(e: KeyboardEvent, t: HTMLElement | null): boolean {
    const p = this.pick
    if (!p || !t || !this.pickV?.element.contains(t) || e.ctrlKey || e.altKey || e.metaKey) return false
    const n = this.pickRowsNow().length
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (n > 0) p.hl = (p.hl + (e.key === 'ArrowDown' ? 1 : n - 1)) % n
      this.drawPick()
    } else if (e.key === 'Enter') { if (!e.isComposing) this.pickGo(p.hl) } else if (e.key === 'Escape') this.closePick(true)
    else return false
    e.preventDefault(); e.stopPropagation()
    return true
  }

  /** A row of the chooser: a tag is put in (or taken off, when all have it) and the chooser stays; who directs goes and it closes. */
  private pickGo(n: number): void {
    const p = this.pick
    if (!p || this.many.busy) return
    const xs = this.summariesOf(p.ids)
    const r = this.pickRowsFor(p, xs)[n]
    if (!r) return
    if (p.hand) { const ids = p.ids, batch = p.batch; this.closePick(true); this.askHand(ids, r.v, r.t, batch); return }
    if (p.kind === 'tag') {
      const add = r.on !== 1
      const tag = r.make ? tagOf(r.v) : r.v
      const plan = planTag(xs, tag, add)
      if (!plan) return
      const w = plan.steps.length
      const few = this.tidy !== undefined && !p.batch && xs.length === 1 && xs[0]!.tags.length === 0 && add
      const join = p.join
      p.join = true
      p.query = ''
      p.hl = 0
      if (few) this.altFocus = this.neighbour(xs[0]!.id)
      const ask = { text: `${add ? 'Pôr' : 'Tirar'} “${tag}” ${add ? 'em' : 'de'} ${w} issues?`, detail: 'Os donos são avisados. Dá para desfazer logo depois.', go: `${add ? 'Pôr' : 'Tirar'} em ${w}` }
      if (few) this.closePick(true)
      this.runPlan(plan, { batch: p.batch, join, ask })
      return
    }
    if (p.kind === 'desk') {
      const plan = planDesk(xs, r.v, r.t)
      const batch = p.batch
      this.closePick(true)
      if (!plan) return
      const w = plan.steps.length
      this.runPlan(plan, { batch, join: false, ask: { text: `${r.v === '' ? 'Tirar' : 'Pôr'} ${w} issues ${r.v === '' ? 'de toda mesa' : `na mesa ${r.t}`}?`, detail: 'Nada muda de momento: só a mesa. Dá para desfazer logo depois.', go: `Mudar ${w}` } })
      return
    }
    const plan = planOwner(xs, r.v, r.t)
    const batch = p.batch
    if (xs.length === 1 && this.tidy && xs[0]!.owner === undefined) this.altFocus = this.neighbour(xs[0]!.id)
    this.closePick(true)
    if (!plan) return
    const w = plan.steps.length
    this.runPlan(plan, { batch, join: false, ask: { text: `${r.t} dirige ${w} issues?`, detail: 'Os donos são avisados. Dá para desfazer logo depois.', go: `Mudar ${w}` } })
  }

  private deskChoices(): readonly { id: string; name: string }[] { return this.host.deskList?.() ?? [] }

  private neighbour(id: string): string | undefined {
    const ids = this.listV?.shownIds() ?? []
    const i = ids.indexOf(id)
    return i < 0 ? undefined : (ids[i + 1] ?? ids[i - 1])
  }

  /** The row that was fixed left the tidy groups: the keyboard goes to the one beside it, if it was lost. */
  private takeAltFocus(): void {
    const id = this.altFocus
    const lv = this.listV
    if (!id || !lv) return
    const on = document.activeElement
    if (on && on !== document.body && on.isConnected) return
    if (lv.focusAny(id)) this.altFocus = undefined
  }

  /** Esc: the question, then the choice, then the tidy-up (each one step out). */
  private escKey(e: KeyboardEvent, t: HTMLElement | null): boolean {
    if (e.key !== 'Escape' || e.ctrlKey || e.altKey || e.metaKey || !this.listV || this.view() !== 'list') return false
    if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return false
    if (this.sure) this.askNo()
    else if (this.chosen.size > 0) this.release()
    else if (this.tidy) this.tidyOff()
    else return false
    e.preventDefault(); e.stopPropagation()
    return true
  }

  // ---- tidy up ----

  /** One click gathers the sem tag, the sem dono and the paradas. A passing view of this tab: the record is not written. */
  private tidyOnNow(): void {
    const lv = this.listV
    if (!lv || this.tidy) return
    if (this.flow.cur || this.flow.pass.on) this.stopFlow()
    const here = lv.here()
    this.release()
    this.tidy = here
    this.tidyShut.clear()
    lv.regrouped()
    this.paintList()
    lv.scrollTo(0)
  }

  /** "Voltar": the list is as it was, at the same point. */
  private tidyOff(): void {
    const t = this.tidy
    const lv = this.listV
    if (!t || !lv) return
    this.tidy = undefined
    this.tidyShut.clear()
    this.altFocus = undefined
    this.closePick(false)
    lv.regrouped()
    lv.restore(t.caps)
    this.paintList()
    lv.scrollTo(t.top)
    if (t.focus) lv.focusAny(t.focus)
  }

  private panelNow(): ReturnType<typeof panelOf> { return panelOf(this.items(), this.feed.data.stages, this.host.now()) }

  private paintPanel(): void { this.cardActs.keep(() => { this.drawPanel() }) }

  private drawPanel(): void {
    if (!this.panelV) { this.panelV = new PanelView(); this.body.append(this.panelV.element) }
    this.panelV.element.hidden = false
    // With a word typed the numbers count what the word leaves; else the daemon's totals (not all of a very large stage is loaded).
    const totals = this.word.trim() === '' && !this.feed.data.byDesk ? this.feed.data.totals() : {}
    this.panelV.paint(this.panelNow(), this.feed.data.stages, totals, this.host.now(), this.links, this.host.issueActs?.active === true)
    this.drawnLay = this.layKey()
  }

  private paintFlip(): void {
    const v = this.view()
    for (const b of this.flip.children as HTMLCollectionOf<HTMLElement>) {
      const on = b.dataset.v === v
      if (b.classList.contains('on') !== on) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)) }
    }
    this.syncLook()
  }

  /** Another tab (or an agent) changed how the board is looked at: the active view is drawn once. */
  private layoutChanged(): void {
    this.paintFlip()
    if (!this.feed.data.loaded) return
    if (this.feed.visible && this.view() === 'kanban') this.applyFit() // the columns' way may have changed: classes only, and only when it did
    const ordChanged = this.view() === 'list' && !sameOrder(this.drawnOrder, this.orderNow())
    if (this.layKey() === this.drawnLay && !ordChanged) return
    const was = this.drawnLay.split('|', 1)[0]
    this.paintBody()
    if (was !== this.view()) this.feed.widen()
  }

  /** The person changes how to look: the screen answers at once, and `set` carries it to every tab of the board. */
  private commitLayout(patch: Layout): void {
    if (this.disposed) return
    this.laySave.add(patch)
    this.paintFlip()
    if (patch.kn !== undefined && patch.view === undefined && patch.grp === undefined && patch.fold === undefined) {
      // Only the way the columns give way: the kanban's classes change, nothing is drawn again.
      if (this.feed.visible && this.view() === 'kanban') this.applyFit()
    } else if (this.feed.visible && this.feed.data.loaded) {
      const was = this.drawnLay.split('|', 1)[0]
      this.paintBody()
      if (was !== this.view()) this.feed.widen()
    }
    this.laySave.flush()
  }

  private openGroupMenu(a: HTMLElement, e: MouseEvent): void {
    const at = this.menuAt(a, e)
    const cur = this.keptGrouping()
    const rows: ContextMenuRow[] = (['none', 'agent', 'tag', 'desk'] as const).map((g) => ({
      id: `boards.group.${g}`, icon: g === 'agent' ? 'robot' : g === 'tag' ? 'tag' : g === 'desk' ? 'monitor' : 'list-bullets',
      label: g === 'none' ? 'Sem grupos' : GROUP_LABEL[g], checked: cur === g, radio: true, dynamic: true,
      run: () => { if (g !== cur) { this.listV?.regrouped(); this.commitLayout({ grp: g }) } },
    }))
    this.host.menu(at.x, at.y, rows, a)
  }

  private foldGroup(key: string): void {
    const by = this.grouping()
    const k = foldKey(by, key)
    if (this.tidy || this.word.trim() !== '') {
      const local = this.tidy ? this.tidyShut : this.passingShut
      if (!local.delete(k)) local.add(k)
      this.paintList()
      return
    }
    const now = new Set(this.lay?.fold ?? this.record()?.fold ?? [])
    if (!now.delete(k)) now.add(k)
    this.commitLayout({ fold: [...now] })
  }

  private openNumber(k: NumberKey, a: HTMLElement, e: MouseEvent): void {
    const xs = listOf(this.panelNow(), k)
    if (xs.length === 0) return
    const at = this.menuAt(a, e)
    const rows: ContextMenuRow[] = xs.slice(0, MENU_MAX).map((s) => ({ id: `boards.open.${s.id}`, icon: 'circle-half', label: issueTitled(s), dynamic: true, run: () => { this.host.follow(s.id) } }))
    if (xs.length > MENU_MAX) rows.push({ heading: `e mais ${xs.length - MENU_MAX}` })
    rows.push('sep', { id: 'boards.as-list', icon: 'list-bullets', label: 'Ver como lista', dynamic: true, run: () => { this.commitLayout({ view: 'list' }) } })
    this.host.menu(at.x, at.y, rows, a)
  }

  private setNote(kind: NoteKind | undefined, hideKanban: boolean): void {
    this.noteKind = kind
    this.note.hidden = kind === undefined
    const hide = hideKanban || kind === 'empty'
    if (this.kanban) this.kanban.hidden = hide
    if (this.listV) this.listV.element.hidden = hide
    if (this.panelV) this.panelV.element.hidden = hide
    if (kind === undefined) { if (this.note.firstChild) this.note.replaceChildren(); return }
    const box = el('div')
    if (kind === 'nothing') {
      const all = this.feed.data.all().length
      const head = el('p')
      head.append(el('b', '', `Nada com “${this.word.trim()}”`))
      const b = el('button', 'bd-btn', 'Limpar a palavra')
      b.type = 'button'; b.dataset.act = 'qoff'
      box.append(icon('magnifying-glass'), head, el('p', 'bd-dim', `Procurei ${all === 1 ? 'na única issue' : `nas ${all} issues`} que estão na tela: nome, tarefa em curso, agente e etiqueta.`), b)
    } else if (onlyThisDesk(this.filterNow())) {
      // The desk alone holds nothing: the desk is just empty, so "tire uma das condições" would be a lie.
      const head = el('p')
      head.append(el('b', '', 'Esta mesa ainda não tem issues.'))
      const b = el('button', 'bd-btn', 'Ver as de todas as mesas')
      b.type = 'button'; b.dataset.act = 'clear'
      box.append(icon('columns'), head, el('p', 'bd-dim', 'Quando uma chegar, ela aparece aqui sozinha.'), b)
    } else {
      const head = el('p')
      head.append(el('b', '', 'Nenhuma issue cumpre tudo isso ao mesmo tempo.'))
      box.append(icon('columns'), head)
      if (conds(this.filterNow()).length > 0) {
        const b = el('button', 'bd-btn', 'Limpar o filtro')
        b.type = 'button'; b.dataset.act = 'clear'
        box.append(el('p', 'bd-dim', 'Tire uma das condições, e as issues que a cumprem aparecem.'), b)
      } else box.append(el('p', 'bd-dim', 'Quando alguma issue chegar, ela aparece aqui sozinha.'))
    }
    this.note.replaceChildren(box)
  }

  // ---- the kanban ------------------------------------------------------------------------

  private ensureKanban(): void {
    const stages = this.feed.data.stages
    const same = this.kanban !== undefined && stages.length === this.cols.size && stages.every((s) => this.cols.has(s))
    if (!same) {
      // A stage that came or went (the filter changed here or in another place of the board) only adds or takes away its column:
      // the columns that stay keep their cards (the same nodes), so nothing is redrawn but what changed.
      const kb = this.kanban ?? el('div', 'bd-kb')
      for (const [s, c] of [...this.cols]) if (!stages.includes(s)) { c.section.remove(); this.cols.delete(s) }
      stages.forEach((s, i) => {
        let c = this.cols.get(s)
        if (!c) { c = this.buildColumn(s); this.cols.set(s, c) }
        if (kb.children[i] !== c.section) kb.insertBefore(c.section, kb.children[i] ?? null)
      })
      if (!this.kanban) { this.kanban = kb; this.phoneAt = undefined; this.followSwipe(kb); this.body.append(kb) }
      this.fitMode = ''
      if (this.ktabs) this.syncTabs()
    }
    this.order = readingOrder(stages, (s) => this.feed.data.stage(s)?.total ?? 0, this.railChosen)
    if (this.kanban) this.kanban.hidden = false
  }

  private buildColumn(stage: Stage): Column {
    const section = el('section', 'bd-kc')
    section.dataset.stage = stage
    const rail = el('button', 'bd-kr')
    rail.type = 'button'; rail.dataset.act = 'rail'; rail.dataset.stage = stage
    rail.title = `Abrir ${COLUMN_NAME[stage]}`
    const railCount = el('b', '', '0')
    const rl = el('span', 'bd-rl')
    rl.append(el('span', `bd-md ${stage}`), el('span', '', COLUMN_NAME[stage]))
    const railWait = waitSign()
    rail.append(railCount, rl, railWait.root)
    const h = el('h3', 'bd-kh')
    const count = el('span', 'bd-kn', '0')
    h.append(el('span', `bd-md ${stage}`), COLUMN_NAME[stage], count)
    const scroll = el('div', 'bd-scroll')
    const cards = el('div', 'bd-cards')
    const empty = el('p', 'bd-kz', 'nenhuma agora')
    const more = el('button', 'bd-more')
    more.type = 'button'; more.dataset.act = 'more'; more.dataset.stage = stage
    more.hidden = true
    const done = stage === 'closed' ? createDoneBox() : undefined
    scroll.append(cards, empty, more)
    if (done) scroll.append(done.element)
    section.append(rail, h, scroll)
    return { stage, section, rail, railCount, railWait, count, cards, empty, more, done, said: '', n: 0, w: 0, st: '' }
  }

  /** A card that changes column leaves one stage and enters another: the strip is moved once, after all of them. */
  private paintStages(t: Touched): void { this.cardActs.keep(() => { this.drawStages(t) }); this.aimDeadline() }

  private drawStages(t: Touched): void {
    // The board may turn into the empty words, or come back from them: then the body is redone, once.
    if (this.wantedNote() !== this.noteKind) { this.paintBody(); this.paintBar(); return }
    if (this.noteKind === 'empty') return
    const v = this.view()
    if (v === 'list') { for (const id of t.entered ?? []) this.fresh.add(id); this.paintList() }
    else if (v === 'panel') this.paintPanel()
    else for (const s of t.stages) this.paintStage(s)
    const n = this.bar.querySelector('.bd-fn')
    if (n) n.textContent = this.countText()
    const pn = this.bar.querySelector('.bd-pn')
    if (pn) pn.textContent = this.whoSays()
  }

  private paintStage(stage: Stage): void { this.cardActs.keep(() => { this.drawStage(stage) }) }

  private drawStage(stage: Stage): void {
    const c = this.cols.get(stage)
    const data = this.feed.data.stage(stage)
    if (!c || !data) return
    const now = this.host.now()
    const closed = stage === 'closed' ? this.closedNow() : undefined
    const shown = this.feed.data.shown(stage, this.word, now)
    const word = this.word.trim() !== ''
    const n = word || this.feed.data.byDesk ? shown.length : data.total
    c.count.textContent = String(n)
    c.railCount.textContent = String(n)
    c.section.setAttribute('aria-label', `${COLUMN_NAME[stage]}, ${n}`)
    const views = (closed ? (closed.open ? [] : closed.shown) : shown).map((s) => cardView(s, now, this.links, this.host.issueActs?.active, this.lookNow() === 'compact'))
    this.built += reconcile(c.cards, views, (v) => v.id, cardSig, (v) => buildCard(v, this.links)).length
    c.done?.update(closed, now)
    c.empty.hidden = views.length > 0 || (c.done !== undefined && !c.done.element.hidden)
    // The closed column pages through its own box, and asks by itself for what the latest five and the numbers need.
    if (closed?.want && (this.feed.data.stage(stage)?.issues.length ?? 0) < WIDE_MAX && this.feed.state.status === 'ready' && !this.feed.state.offline) this.feed.loadMore(stage, WIDE_PER)
    const left = closed ? 0 : this.feed.data.left(stage)
    c.more.hidden = left <= 0
    if (left > 0) {
      c.more.replaceChildren(icon('caret-down'), el('span', '', left > MORE_PER ? `mais ${MORE_PER} de ${left}` : `mais ${left}`))
      c.more.disabled = this.feed.loadingMore(stage)
    }
    let w = 0
    for (const x of shown) if (x.withYou > 0) w++
    c.n = n; c.w = w
    this.paintSigns(c)
  }

  /** The rail's (and the tab's) count and orange sign, written only when what they say changed. */
  private paintSigns(c: Column): void {
    const said = `${c.n}|${c.w}`
    if (said === c.said) return
    c.said = said
    setWait(c.railWait, c.w)
    c.rail.title = `Abrir ${COLUMN_NAME[c.stage]}: ${plural(c.n, 'issue', 'issues')}${c.w > 0 ? `, ${c.w} com você` : ''}`
    if (c.tab) { c.tab.count.textContent = String(c.n); setWait(c.tab.wait, c.w); c.tab.button.setAttribute('aria-label', tabLabel(c.stage, c.n, c.w)) }
  }

  private resized(width: number): void {
    if (width <= 0 || width === this.width || this.disposed) return
    this.width = width
    if (this.feed.visible) this.applyFit()
  }

  /**
   * How the columns stand in this width: writes only (classes); the width came from the observer and nothing is read from the DOM.
   * Wide enough for all: every column open, whatever the board keeps. Too narrow: the board's choice (fit.ts `knNow`): rails (the
   * first columns open), one open column between thin bars, or one column behind tabs.
   */
  private applyFit(): void {
    const kb = this.kanban
    if (!kb || this.width <= 0) return
    // The phone's window (app/renderer/narrow.ts) has one way: a column at a time under the tabs, whatever the board keeps.
    const phone = document.body.classList.contains('nw') && isNarrow(this.width, this.order.length)
    const narrow = !phone && isNarrow(this.width, this.order.length)
    if (narrow !== this.narrowNow) { this.narrowNow = narrow; this.headBar?.changed() } // the header's ⋯ offers the choice only while narrow
    const mode = phone ? 'tabs' : knNow(this.width, this.order.length, this.knChoice())
    const open = mode === 'horizontal' ? openStages(this.width, this.order) : new Set(this.order.slice(0, 1))
    if (mode !== this.fitMode) {
      this.fitMode = mode
      kb.classList.toggle('vert', mode === 'vertical')
      kb.classList.toggle('tabs', mode === 'tabs')
      this.body.classList.toggle('bd-kt', mode === 'tabs')
      if (mode === 'tabs') { if (!this.ktabs) this.syncTabs(); else this.ktabs.hidden = false } else if (this.ktabs) this.ktabs.hidden = true
    }
    for (const [s, c] of this.cols) {
      const st = mode === 'horizontal' ? (open.has(s) ? '' : 'slim') : (open.has(s) ? 'on' : '')
      if (st === c.st) continue
      c.st = st
      c.section.classList.toggle('slim', st === 'slim')
      c.section.classList.toggle('on', st === 'on')
      if (mode === 'vertical') c.rail.setAttribute('aria-expanded', String(st === 'on'))
      else c.rail.removeAttribute('aria-expanded')
      if (c.tab) { c.tab.button.setAttribute('aria-selected', String(st === 'on')); c.tab.button.tabIndex = st === 'on' ? 0 : -1 }
    }
    const at = phone ? this.order[0] : undefined
    if (at === this.phoneAt) return
    this.phoneAt = at
    const c = at && this.cols.get(at)
    if (!c) return
    kb.scrollLeft = c.section.offsetLeft - ((kb.firstElementChild as HTMLElement | null)?.offsetLeft ?? 0)
    c.tab?.button.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  /** The phone: the column a swipe stopped at is the one open (its tab lights). */
  private followSwipe(kb: HTMLElement): void {
    let timer = 0
    kb.addEventListener('scroll', (e) => {
      if (e.target !== kb || this.phoneAt === undefined) return
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (this.disposed || this.phoneAt === undefined || kb.clientWidth === 0) return
        const stage = (kb.children[Math.round(kb.scrollLeft / kb.clientWidth)] as HTMLElement | undefined)?.dataset.stage as Stage | undefined
        if (stage && stage !== this.phoneAt) this.openStage(stage)
      }, 90)
    }, { passive: true })
  }

  // ---- the guias of a narrow kanban --------------------------------------------------------

  /** The strip of tabs, one per stage in the kanban's order: built the first time the guias mode is on (never for a board that does not use it). */
  private syncTabs(): void {
    const kb = this.kanban
    if (!kb) return
    const strip = this.ktabs ?? el('div', 'bd-ktabs')
    if (!this.ktabs) {
      strip.setAttribute('role', 'tablist'); strip.setAttribute('aria-label', 'Colunas do quadro')
      this.ktabs = strip
      this.body.insertBefore(strip, kb)
    }
    strip.hidden = this.fitMode !== 'tabs'
    const tabs: HTMLElement[] = []
    for (const s of this.feed.data.stages) {
      const c = this.cols.get(s)
      if (!c) continue
      if (!c.tab) {
        const button = el('button', 'bd-ktb')
        button.type = 'button'; button.dataset.act = 'rail'; button.dataset.stage = s
        button.setAttribute('role', 'tab')
        const count = el('span', 'bd-kn', '0')
        const wait = waitSign()
        button.append(el('span', `bd-md ${s}`), el('span', 'bd-kl', COLUMN_NAME[s]), count, wait.root)
        c.tab = { button, count, wait }
        c.st = ''
        c.said = ''
        this.paintSigns(c)
      }
      tabs.push(c.tab.button)
    }
    strip.replaceChildren(...tabs)
    this.applyFit()
  }

  private dropTabs(): void {
    this.ktabs?.remove()
    this.ktabs = undefined
    this.body.classList.remove('bd-kt')
    for (const c of this.cols.values()) delete c.tab
  }

  /** Arrows move along the tabs (and open the one reached), as in any tab strip. */
  private ktabKey(e: KeyboardEvent, t: HTMLElement | null): boolean {
    const cur = t?.closest<HTMLElement>('.bd-ktb')
    if (!cur || !this.ktabs || !/^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key) || e.altKey || e.ctrlKey || e.metaKey) return false
    const all = [...this.ktabs.querySelectorAll<HTMLElement>('.bd-ktb')]
    const at = all.indexOf(cur)
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (at + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length
    const next = all[to]
    if (!next?.dataset.stage) return false
    e.preventDefault()
    this.openStage(next.dataset.stage as Stage)
    next.focus({ preventScroll: true })
    return true
  }

  /** The person opened a rail, a bar or a tab: that stage goes first. */
  private openStage(stage: Stage): void {
    this.railChosen = choose(this.railChosen, stage)
    this.order = readingOrder(this.feed.data.stages, (x) => this.feed.data.stage(x)?.total ?? 0, this.railChosen)
    this.applyFit()
  }

  // ---- gestures --------------------------------------------------------------------------

  private onClick(e: MouseEvent): void {
    const t = e.target as HTMLElement | null
    if (!t || typeof t.closest !== 'function') return
    if (this.pick && !t.closest('.bd-pk')) this.closePick(false)
    // A card's own act already answered (card-acts.ts, on the body): the strip's buttons and the Alt+click that peeked.
    if (e.defaultPrevented) return
    const a = t.closest<HTMLElement>('[data-act]')
    if (a) { this.act(a, e); return }
    if (t.closest('.bd-ra') || t.closest('.bd-pk')) return
    const card = t.closest<HTMLElement>('[data-open]')
    if (card?.dataset.open && this.listV?.element.contains(card) && !card.closest('.bd-done') && (e.ctrlKey || e.metaKey || e.shiftKey)) { e.preventDefault(); this.chooseRow(card.dataset.open, e.shiftKey); return }
    if (card?.dataset.open) this.host.follow(card.dataset.open)
  }

  private act(a: HTMLElement, e: MouseEvent): void {
    const k = a.dataset.k as Cond | undefined
    const stage = a.dataset.stage as Stage | undefined
    switch (a.dataset.act) {
      case 'rename': this.beginRename(); break
      case 'issue': if (a.dataset.issue) this.host.follow(a.dataset.issue); break
      case 'view': { const v = a.dataset.v as BoardViewKind | undefined; if (v && v !== this.view()) this.commitLayout({ view: v }); break }
      case 'sort': if (this.listV && a.dataset.k) { this.listV.sortBy(a.dataset.k as SortKey); this.paintList() } break
      case 'grip': break
      case 'lback': if (this.listV) { this.listV.setSort(undefined); this.paintList() } break
      case 'lnew': this.goNew(); break
      case 'lqmore': this.openLineMore(a, e); break
      case 'lundo': this.undoLast(); break
      case 'loff': this.undoNote = undefined; this.flow.dismissNote(); this.many.dismissNote(); this.paintFoot(); break
      case 'ck': { const row = a.closest<HTMLElement>('.bd-lr'); if (row?.dataset.key) this.chooseRow(row.dataset.key, e.shiftKey); break }
      case 'gck': if (a.dataset.g !== undefined) this.chooseGroup(a.dataset.g); break
      case 'boff': this.release(); break
      case 'bmany': this.batchAct(a.dataset.k, a); break
      case 'pickat': { const id = a.closest<HTMLElement>('.bd-lr')?.dataset.key; if (id && (a.dataset.fd === 'tag' || a.dataset.fd === 'owner' || a.dataset.fd === 'desk')) this.openPickFor(a.dataset.fd, id, a); break }
      case 'pkgo': this.pickGo(Number(a.dataset.n)); break
      case 'sureyes': { const q = this.sure; const v = this.listV?.sureValue() ?? ''; this.askNo(); q?.run(v); break }
      case 'sureno': this.askNo(); break
      case 'suretoggle': this.handToggle(); break
      case 'handsee': this.handSee(a, e); break
      case 'handadd': this.handInclude(); break
      case 'handstop': this.handStop(a, e); break
      case 'tidyon': this.tidyOnNow(); break
      case 'tidyoff': this.tidyOff(); break
      case 'oneon': this.startFlow(); break
      case 'oneoff': this.stopFlow(); break
      case 'oneend': this.flow.forget(); break
      case 'askip': this.flow.skip(); break
      case 'aoff': this.stopFlow(); break
      case 'atake': this.flow.take(this.typed(a)); break
      case 'aback': this.flow.giveBack(this.typed(a)); break
      case 'aopt': { const f = a.closest('.bd-ra')?.querySelector<HTMLInputElement>('input'); if (f && a.dataset.v) { f.value = a.dataset.v; this.flow.setDraft(a.dataset.v); f.focus({ preventScroll: true }) } break }
      case 'group': this.openGroupMenu(a, e); break
      case 'gfold': if (a.dataset.g !== undefined) this.foldGroup(a.dataset.g); break
      case 'lmore': if (this.listV && a.dataset.g !== undefined) { this.listV.more(a.dataset.g); this.paintList() } break
      case 'pnum': if (a.dataset.k) this.openNumber(a.dataset.k as NumberKey, a, e); break
      case 'pmore': if (this.panelV && a.dataset.s) { this.panelV.more(a.dataset.s); this.paintPanel() } break
      case 'fold': this.open = !this.open; this.paintBar(); break
      case 'cond': if (k) this.openCond(k, a, e); break
      case 'add': this.openAdd(a, e); break
      case 'drop': if (k) this.commit(dropCond(this.filterNow(), k)); break
      case 'clear': this.commit(clearAll(this.filterNow())); break
      case 'qoff': this.setWord(''); this.qin.focus(); break
      case 'keep': this.keepWord(); break
      case 'done-all': this.closedOpen = !this.closedOpen; this.closedLimit = ARCHIVE_BLOCK; this.repaintClosed(); break
      case 'done-older': this.closedLimit += ARCHIVE_BLOCK; this.repaintClosed(); break
      case 'done-reopen': if (a.dataset.id) this.reopen(a.dataset.id); break
      case 'more': if (stage) { this.feed.loadMore(stage); this.paintStage(stage) } break
      case 'rail':
        if (stage) this.openStage(stage)
        break
      case 'retry': this.feed.retryNow(); break
      case 'close': this.host.close(this.api?.id ?? ''); break
    }
  }

  private onKey(e: KeyboardEvent): void {
    const t = e.target as HTMLElement | null
    if (t === this.qin) {
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation()
        if (this.word !== '') this.setWord(''); else this.element.focus({ preventScroll: true })
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); this.keepWord() }
      return
    }
    if (this.ktabKey(e, t)) return
    if (this.pickKey(e, t)) return
    if (this.sureKey(e, t)) return
    if (this.askKey(e, t)) return
    if (this.listKey(e, t)) return
    if (this.escKey(e, t)) return
    if (this.cardActs.key(e)) return
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && t && !/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !t.isContentEditable) {
      e.preventDefault()
      this.qin.focus()
    }
  }

  private onInput(e: Event): void {
    if (e.target === this.qin) { this.setWord(this.qin.value); return }
    if (this.pick && e.target === this.pickV?.field) { this.pick.query = this.pickV.field.value; this.pick.hl = 0; this.drawPick(); return }
    const f = e.target as HTMLInputElement | null
    const panel = f?.closest?.<HTMLElement>('.bd-ra')
    if (!f || !panel || f.tagName !== 'INPUT') return
    this.flow.setDraft(f.value)
    const a = this.flow.view()?.view.ask
    if (a) syncTake(panel, a, f.value)
  }

  private typed(a: HTMLElement): string { return a.closest('.bd-ra')?.querySelector<HTMLInputElement>('input')?.value ?? '' }

  /** Esc stops the pass (it goes on from there next time); Enter in the field takes. */
  private askKey(e: KeyboardEvent, t: HTMLElement | null): boolean {
    if (e.key === 'Escape' && (this.flow.cur || this.flow.pass.on) && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); e.stopPropagation(); this.stopFlow(); return true }
    const f = t?.closest?.('.bd-ra') && t.tagName === 'INPUT' ? (t as HTMLInputElement) : undefined
    if (f && e.key === 'Enter' && !e.isComposing && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault(); e.stopPropagation()
      if (f.dataset.ans === 'd') this.flow.giveBack(f.value); else this.flow.take(f.value)
      return true
    }
    return false
  }

  /** In the question's field: Enter confirms (with what was typed), Esc cancels. */
  private sureKey(e: KeyboardEvent, t: HTMLElement | null): boolean {
    if (!this.sure || !t?.classList.contains('bd-lsi') || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return false
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); const q = this.sure; const v = this.listV?.sureValue() ?? ''; this.askNo(); q.run(v); return true }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.askNo(); return true }
    return false
  }

  private stopFlow(): void {
    const id = this.flow.cur?.issue
    this.flow.stop()
    if (id) { const at = this.listV?.reveal(id); if (at) this.listV?.focusRow(id, at.group) }
  }

  /** The typed word is passing and only this tab's: it filters what is shown, locally. */
  private setWord(word: string): void {
    this.word = word
    if (this.qin.value !== word) this.qin.value = word
    this.syncWord()
    if (!this.feed.visible || !this.feed.data.loaded) return
    if (word.trim() === '') this.passingShut.clear()
    this.paintBody()
    const n = this.bar.querySelector('.bd-fn')
    if (n) n.textContent = this.countText()
  }

  private keepWord(): void {
    const w = this.word.trim()
    if (w === '') return
    this.commit(keepWord(this.filterNow(), w))
    this.setWord('')
  }

  // ---- the filter ------------------------------------------------------------------------

  private editorCtx(): EditorCtx {
    return {
      filter: () => this.filterNow(),
      commit: (f) => { this.commit(f) },
      agents: () => this.agentsToChoose(),
      tags: () => [...new Set(this.feed.data.all().flatMap((s) => s.tags))],
      dirs: () => this.dirChoices,
      desks: () => this.host.deskList?.() ?? [],
      pinned: () => this.record()?.pinDesk,
      pin: (desk) => { this.host.client.set(this.boardId, { pinDesk: desk }).then((b) => { this.recordChanged(b) }, (e: unknown) => { this.host.say(e instanceof Error ? e.message : String(e)) }) },
      askText: (current) => { void this.askText(current) },
    }
  }

  /** The agents of the window, plus the owners seen in the board's issues, by slot id. */
  private agentsToChoose(): { slot: string; name: string }[] {
    const by = new Map<string, string>()
    for (const a of this.host.agents()) by.set(a.slot, a.name)
    for (const s of this.feed.data.all()) if (s.owner && !by.has(s.owner)) by.set(s.owner, s.ownerName || s.owner)
    by.set('user', 'você')
    return [...by].map(([slot, name]) => ({ slot, name })).sort((a, b) => a.name.localeCompare(b.name))
  }

  private menuAt(a: HTMLElement, e: MouseEvent): { x: number; y: number } {
    if (e.clientX || e.clientY) return { x: e.clientX, y: e.clientY }
    const r = a.getBoundingClientRect()
    return { x: r.left, y: r.bottom }
  }

  /** The projects the last reading of the daemon found among the owners; read when the editor of `dir` opens (a gesture, never a timer). */
  private dirChoices: readonly string[] = []

  /** Opens the editor of a condition; the project's choices are asked first (the daemon alone knows the folders). */
  private openEditor(k: Cond, at: { x: number; y: number }, a: HTMLElement): void {
    const open = (): void => { if (!this.disposed) this.host.menu(at.x, at.y, editorRows(k, this.editorCtx()), a) }
    if (k !== 'dir') { open(); return }
    this.host.client.folders().then((d) => { this.dirChoices = d; open() }, (err: unknown) => { this.host.say(err instanceof Error ? err.message : String(err)); open() })
  }

  private openCond(k: Cond, a: HTMLElement, e: MouseEvent): void { this.openEditor(k, this.menuAt(a, e), a) }

  private openAdd(a: HTMLElement, e: MouseEvent): void {
    const at = this.menuAt(a, e)
    const rows: ContextMenuRow[] = [{ heading: ADD_TITLE }, ...addRows(this.filterNow(), (k) => {
      if (k === 'me') this.commit({ ...this.filterNow(), me: 'any' })
      else if (k === 'text') void this.askText('')
      else this.openEditor(k, at, a)
    })]
    this.host.menu(at.x, at.y, rows, a)
  }

  private async askText(current: string): Promise<void> {
    const text = await this.host.pick<string>({
      title: 'Com que palavra', placeholder: current || 'Digite a palavra', emptyText: 'Digite a palavra que as issues devem ter.', items: [],
      create: (q) => { const t = q.trim(); return t === '' ? undefined : { value: t, label: `Usar “${t}”`, icon: 'magnifying-glass' } },
    })
    if (text === undefined || this.disposed) return
    this.commit({ ...this.filterNow(), text })
  }

  /** A change of the filter: the line answers at once, and `set` carries it. Changes in a row go as one: the last wins. */
  private commit(next: Filter): void {
    if (this.disposed || sameFilter(next, this.filterNow())) return
    this.local = next
    this.paintBar()
    if (this.saving) { this.again = true; return }
    this.save()
  }

  private save(): void {
    const f = this.local
    if (!f) return
    this.saving = true
    this.host.client.set(this.boardId, { filter: f }).then((b) => {
      this.finishSave(false)
      this.recordChanged(b)
    }, (e: unknown) => {
      this.again = false
      this.finishSave(true)
      this.host.say(e instanceof Error ? e.message : String(e))
    })
  }

  private finishSave(failed: boolean): void {
    this.saving = false
    if (this.again && !failed) { this.again = false; this.save(); return }
    this.local = undefined
    if (!this.disposed) this.paintBar()
  }

  // ---- the board's own acts --------------------------------------------------------------

  private removeBoard(): void {
    const name = this.record()?.name ?? 'Quadro'
    this.host.client.remove(this.boardId).then(() => {
      this.host.say(`Quadro “${name}” apagado. As issues ficam onde estavam.`)
      this.recordChanged(undefined)
    }, (e: unknown) => { this.host.say(e instanceof Error ? e.message : String(e)) })
  }
}
