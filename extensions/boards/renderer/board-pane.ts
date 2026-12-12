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
import { conds, lineOf, type Cond, type Filter, type Stage } from '../filter-rules.ts'
import type { Summary } from '../../issues/schema.ts'
import { byNewest, type Touched } from './board-model.ts'
import { buildCard, cardSig, cardView } from './card.ts'
import type { BoardViewKind, BoardsClient, BoardView, GroupKind, SetPatch } from './client.ts'
import { el, reconcile } from './dom.ts'
import { BoardFeed, MORE_PER, type FeedChange } from './feed.ts'
import { ADD_TITLE, COND_NAME, COND_TIP, EDITABLE, addRows, clearAll, dropCond, editorRows, keepWord, missing, sameFilter, type EditorCtx } from './filter-edit.ts'
import { choose, openStages, railWidth, readingOrder } from './fit.ts'
import { followsPlace } from '../desk-rules.ts'
import { boardParams, boardTitle, noticeOf } from './pane-rules.ts'
import type { PlaceDesks } from './place-desks.ts'
import { BY, ListView } from './list-view.ts'
import { PanelView } from './panel-view.ts'
import { ViewWatcher } from './visibility.ts'
import { GROUP_LABEL, MENU_MAX, foldKey, listOf, panelOf, type Grouping, type NumberKey, type SortKey, type SortState } from '../view-rules.ts'
import { adoptSort, fullOrder, joinsRun, moveInOrder, positionText, sameOrder, stepOf, trimOrder, type Place } from '../order-rules.ts'

/** What the pane needs of the app. */
export interface BoardHost {
  client: BoardsClient
  copyLink(board: string): void
  menu(x: number, y: number, rows: readonly ContextMenuRow[], opener?: HTMLElement): void
  /** The header's action bar (the base's: its pins and its ⋯). */
  bar(o: { entries(): ContextMenuEntry[]; label: string }): ActionBar
  pick<T>(spec: PickSpec<T>): Promise<T | undefined>
  /** The agents of the window, by slot id. */
  agents(): readonly { slot: string; name: string }[]
  nameOf(slot: string): string
  say(text: string): void
  /** Opens an issue (the app's own link, with its gestures). */
  follow(issue: string): void
  close(paneId: string): void
  now(): number
  /** The desk of each place (a tab, a pad); absent where the app gives none. */
  desks?: PlaceDesks
}

interface Column {
  stage: Stage
  section: HTMLElement
  rail: HTMLElement
  railCount: HTMLElement
  ticks: HTMLElement
  count: HTMLElement
  cards: HTMLElement
  empty: HTMLElement
  more: HTMLButtonElement
  tickSig: string
  slim: boolean
}

type NoteKind = 'empty' | 'nothing'

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

const VIEWS: readonly { key: BoardViewKind; icon: 'columns' | 'list-bullets' | 'squares-four'; label: string }[] = [
  { key: 'kanban', icon: 'columns', label: 'kanban' }, { key: 'list', icon: 'list-bullets', label: 'lista' }, { key: 'panel', icon: 'squares-four', label: 'painel' },
]

/** How the board is looked at: the record's, until the person changes it here and the daemon has it (then the record says it). */
interface Layout { view?: BoardViewKind; grp?: GroupKind; fold?: string[] }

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
}

export class BoardPane {
  readonly element = el('div', 'bd-pane')
  private readonly host: BoardHost
  private readonly boardId: string
  private readonly feed: BoardFeed
  private readonly subs: IDisposable[] = []
  private api: GroupPanelPartInitParameters['api'] | undefined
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
  private kanban: HTMLElement | undefined
  private listV: ListView | undefined
  private panelV: PanelView | undefined
  private readonly flip = el('span', 'bd-flip')
  /** What the person changed in how to look, until the record has it. */
  private lay: Layout | undefined
  private layBusy = false
  private layAgain = false
  /** The way of looking last drawn, to see another tab change it. */
  private drawnLay = ''
  /** While a word is typed every group is open, so no hit hides; what is folded then lasts as long as the word. */
  private passingShut = new Set<string>()
  private cols = new Map<Stage, Column>()
  private noteKind: NoteKind | undefined
  // the state of the view (this tab's own)
  private word = ''
  private open = false
  private renaming: HTMLInputElement | undefined
  private chosen: Stage[] = []
  private order: Stage[] = []
  private width = 0
  private rail = 0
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

  constructor(host: BoardHost, boardId: string) {
    this.host = host
    this.boardId = boardId
    this.feed = new BoardFeed({ id: boardId, client: host.client, record: () => host.client.board(boardId), wide: () => this.view() !== 'kanban', change: (c) => { this.draw(c) } })
    this.element.tabIndex = -1
    const bar = host.bar({ label: 'Ações do quadro', entries: () => this.menuRows().filter((r): r is ContextMenuEntry => typeof r === 'string' || 'run' in r) })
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
    this.qin.title = 'Acha no nome, na tarefa em curso, no agente e na tag do que está na tela'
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
    const client = this.host.client
    this.subs.push(client.onBoard(this.boardId, (b) => { this.recordChanged(b) }))
    this.subs.push(client.onIssue(this.boardId, (e) => { this.feed.heard(e) }))
    const click = (e: MouseEvent): void => { this.onClick(e) }
    const key = (e: KeyboardEvent): void => { this.onKey(e) }
    const input = (e: Event): void => { this.onInput(e) }
    this.element.addEventListener('click', click)
    this.element.addEventListener('keydown', key)
    this.element.addEventListener('input', input)
    this.subs.push({ dispose: () => { this.element.removeEventListener('click', click); this.element.removeEventListener('keydown', key); this.element.removeEventListener('input', input) } })
    // The one observer of the pane: it hands over the width, which is all the fit needs.
    const ro = new ResizeObserver((entries) => { const e = entries[entries.length - 1]; if (e) this.resized(Math.floor(e.contentRect.width)) })
    ro.observe(this.body)
    this.subs.push({ dispose: () => { ro.disconnect() } })
    this.subs.push(new ViewWatcher(this.element, (v) => { this.feed.setVisible(v) }))
    this.api.setTitle?.(boardTitle(client.board(this.boardId)?.name ?? this.api.title))
    this.paintName()
    this.paintBar()
    this.paintFlip()
    if (!client.board(this.boardId)) {
      // The record is not known yet (the pane was restored): read it. A reading of the issues that asks first hears `no-board`.
      void client.read(this.boardId).then((b) => { this.recordChanged(b) }, (e: unknown) => { if ((e as { code?: string }).code === 'no-board') this.recordChanged(undefined) })
    }
    this.api.updateParameters?.(boardParams(this.boardId))
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const s of this.subs) s.dispose()
    this.listV?.dispose()
    this.deskWatch?.dispose()
    this.deskWatch = undefined
    this.feed.dispose()
    this.element.remove()
  }

  // ---- what the tab says of itself -------------------------------------------------------

  /** The renaming field holds text that is not saved: the tab must not be closed by someone else (the type's `settle`). */
  hasDraft(): boolean { return this.renaming !== undefined && this.renaming.value.trim() !== (this.record()?.name ?? '') }

  /** The same acts as the header's ⋯. */
  menuRows(): ContextMenuRow[] {
    return [
      { id: 'boards.copy-link', icon: 'link', label: 'Copiar link', run: () => { this.host.copyLink(this.boardId) } },
      { id: 'boards.rename', icon: 'pencil-simple', label: 'Renomear', run: () => { this.beginRename() } },
      'sep',
      { id: 'boards.remove', icon: 'trash', label: 'Apagar o quadro', danger: true, dynamic: true, run: () => { this.removeBoard() } },
    ]
  }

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
    }
  }

  // ---- the record ------------------------------------------------------------------------

  private record(): BoardView | undefined { return this.host.client.board(this.boardId) }
  private filterNow(): Filter { return this.local ?? this.record()?.filter ?? {} }

  /** The board's current desk in this place. */
  private deskNow(): string | undefined { return this.api ? this.host.desks?.now(this.api.id, this.record()?.pinDesk) : undefined }

  /** The pane listens to desks only while its cut follows the place; a pin, or no such condition, lets the listener go. */
  private syncDesk(): void {
    const want = this.api !== undefined && this.host.desks !== undefined && followsPlace(this.filterNow(), this.record()?.pinDesk)
    if (want && !this.deskWatch && this.api && this.host.desks) {
      this.deskWatch = this.host.desks.follow(this.api.id, () => this.record()?.pinDesk, () => { if (!this.disposed && this.feed.visible && this.feed.data.loaded) this.paintBody() })
    } else if (!want && this.deskWatch) { this.deskWatch.dispose(); this.deskWatch = undefined }
  }

  private recordChanged(b: BoardView | undefined): void {
    if (this.disposed) return
    // The title costs nothing and the tab shows it even when the content is not in sight.
    if (b) this.api?.setTitle?.(boardTitle(b.name))
    this.feed.recordChanged(b)
    this.syncDesk()
  }

  // ---- drawing ---------------------------------------------------------------------------

  private draw(c: FeedChange): void {
    if (this.disposed) return
    switch (c.kind) {
      case 'all': this.fresh.clear(); this.paintName(); this.paintBar(); this.paintNotice(); this.paintFlip(); this.paintBody(); break
      case 'head': this.paintName(); this.paintBar(); this.paintNotice(); this.layoutChanged(); break
      case 'state': this.paintNotice(); this.paintBody(); break
      case 'stages': this.paintStages(c.touched); break
    }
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

  private piece(k: Cond, f: Filter): string { return lineOf({ [k]: f[k] } as Filter, this.names) }

  private countText(): string {
    const d = this.feed.data
    if (!d.loaded) return '…'
    if (this.word.trim() !== '') return `${d.hits(this.word, this.host.now())} de ${d.totalAll()}`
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
    if (d.totalAll() === 0 && !word) return 'empty'
    if (word && d.all().length > 0 && d.hits(this.word, this.host.now()) === 0) return 'nothing'
    return undefined
  }

  /** The body after a reading: the kanban, or the words that say why there is none. */
  private paintBody(): void {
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
  private grouping(): Grouping { return this.lay?.grp ?? this.record()?.grp ?? 'none' }
  private shutNow(): ReadonlySet<string> { return this.word.trim() !== '' ? this.passingShut : new Set(this.lay?.fold ?? this.record()?.fold ?? []) }
  private layKey(): string { const v = this.view(); return v === 'list' ? `${v}|${this.grouping()}|${[...this.shutNow()].join(',')}` : v }

  /** Only the active view is kept: the other two are let go when the way of looking changes (their nodes cost memory, never time). */
  private dropOthers(): void {
    const v = this.view()
    if (v !== 'kanban' && this.kanban) { this.kanban.remove(); this.kanban = undefined; this.cols = new Map() }
    if (v !== 'list' && this.listV) { this.viewBuilt += this.listV.built; this.listV.dispose(); this.listV.element.remove(); this.listV = undefined }
    if (v !== 'panel' && this.panelV) { this.viewBuilt += this.panelV.built; this.panelV.element.remove(); this.panelV = undefined }
  }

  private items(): Summary[] { return this.feed.data.shownAll(this.word, this.host.now()) }

  private paintList(): void {
    if (!this.listV) {
      this.listV = new ListView()
      this.listV.onDrop = (id, group, to) => { this.moveRows([id], to, group) }
      this.body.append(this.listV.element)
    }
    this.listV.element.hidden = false
    const order = this.orderNow()
    this.listV.paint({ items: this.items(), now: this.host.now(), grouping: this.grouping(), shut: this.shutNow(), order, fresh: this.fresh })
    this.drawnOrder = order
    this.paintLine()
    this.listV.paintUndo(this.undoNote?.t)
    this.drawnLay = this.layKey()
  }

  // ---- the board's own order ---------------------------------------------------------------

  private orderNow(): readonly string[] | undefined { return this.ordLocal ?? this.record()?.order }

  /** The one quiet line above the rows: a state the person entered (sorted) takes it, else the news; the rest is behind "mais". */
  private paintLine(): void {
    const lv = this.listV
    if (!lv) return
    const n = lv.news.length
    const sort = lv.sorted()
    const news = `${n} ${n === 1 ? 'nova' : 'novas'} no fim`
    if (sort) lv.paintLine({ text: BY[sort.sort], icon: 'sort-ascending', acts: [{ act: 'lback', label: 'Voltar à minha ordem' }], more: n > 0 ? 1 : 0 })
    else if (n > 0) lv.paintLine({ text: news, icon: 'arrow-line-down', acts: [{ act: 'lnew', label: 'Ir até lá' }], more: 0 })
    else lv.paintLine(undefined)
  }

  /** Moves rows to a place in the board's own order: one write for the gesture, the screen answering at once. */
  private moveRows(ids: readonly string[], to: Place, group: string | undefined, run?: string): boolean {
    const lv = this.listV
    if (!lv || lv.sorted() || this.disposed) return false
    const all = this.feed.data.all()
    const loose = [...all].sort(byNewest).map((s) => s.id)
    const full = fullOrder(this.orderNow(), loose)
    const scope = lv.scopeOf(group)
    const next = moveInOrder(full, ids, to, scope)
    if (!next) return false
    const rank = new Map(next.map((x, i) => [x, i]))
    const after = [...scope].sort((a, b) => (rank.get(a) ?? 1e9) - (rank.get(b) ?? 1e9))
    const first = all.find((s) => s.id === ids[0])
    const word = this.word.trim() !== ''
    const pos = positionText(after, ids, word)
    const t = `${pos[0]!.toUpperCase()}${pos.slice(1)}: ${ids.length > 1 ? `${ids.length} issues` : `“${first?.title ?? ids[0]}”`}`
    const at = this.host.now()
    const join = joinsRun(this.undoNote, run, at)
    this.undoNote = { t, was: join && this.undoNote ? this.undoNote.was : [...(this.orderNow() ?? [])], ...(run ? { run } : {}), at }
    for (const id of ids) lv.ensure(group, after.indexOf(id))
    this.writeOrder(trimOrder(next, new Set(loose)))
    lv.focusRow(ids[0]!, group)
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

  private openRowMenu(row: HTMLElement, a: HTMLElement, e: MouseEvent | undefined): void {
    const lv = this.listV
    const id = row.dataset.key
    if (!lv || !id) return
    const gk = lv.groupOfRow(row)
    const scope = lv.scopeOf(gk)
    const rows: ContextMenuRow[] = []
    if (lv.sorted()) {
      rows.push({ id: 'boards.keep-sort', icon: 'sort-ascending', label: 'Guardar como minha ordem', dynamic: true, run: () => { this.keepSort() } })
      rows.push({ id: 'boards.back-own', icon: 'arrow-line-up', label: 'Voltar à minha ordem', dynamic: true, run: () => { lv.setSort(undefined); this.paintList() } })
    } else {
      if (stepOf(scope, id, 'top')) rows.push({ id: 'boards.put-first', icon: 'arrow-line-up', label: 'Pôr em primeiro', dynamic: true, run: () => { this.moveRows([id], { top: true }, gk) } })
      if (stepOf(scope, id, 'end')) rows.push({ id: 'boards.put-last', icon: 'arrow-line-down', label: 'Pôr no fim', dynamic: true, run: () => { this.moveRows([id], { end: true }, gk) } })
    }
    if (rows.length === 0) return
    const at = e && (e.clientX || e.clientY) ? { x: e.clientX, y: e.clientY } : (() => { const r = a.getBoundingClientRect(); return { x: r.left, y: r.bottom } })()
    this.host.menu(at.x, at.y, rows, a)
  }

  private openLineMore(a: HTMLElement, e: MouseEvent): void {
    const n = this.listV?.news.length ?? 0
    if (n === 0) return
    const at = this.menuAt(a, e)
    this.host.menu(at.x, at.y, [{ id: 'boards.go-new', icon: 'arrow-line-down', label: `${n} ${n === 1 ? 'nova' : 'novas'} no fim`, dynamic: true, run: () => { this.goNew() } }], a)
  }

  /** The keys of the list: Ctrl+Z, and Alt with the arrows (or Home and End) to carry the row; the focus stays on it. */
  private listKey(e: KeyboardEvent, t: HTMLElement | null): boolean {
    const lv = this.listV
    if (!lv || this.view() !== 'list' || !t) return false
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
      if (typing || !this.undoNote) return false
      e.preventDefault(); e.stopPropagation()
      this.undoOrder()
      return true
    }
    const row = typing ? null : t.closest<HTMLElement>('.bd-lr')
    if (!row || !lv.element.contains(row) || !row.dataset.key) return false
    if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
      const m = ({ ArrowUp: 'up', ArrowDown: 'down', Home: 'top', End: 'end' } as const)[e.key as 'ArrowUp']
      if (!m) return false
      e.preventDefault(); e.stopPropagation()
      if (lv.sorted()) return true
      const gk = lv.groupOfRow(row)
      const to = stepOf(lv.scopeOf(gk), row.dataset.key, m)
      if (to) this.moveRows([row.dataset.key], to, gk, `alt:${row.dataset.key}`)
      return true
    }
    if (e.key.toLowerCase() === 'm' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault()
      this.openRowMenu(row, row.querySelector<HTMLElement>('.bd-rm') ?? row, undefined)
      return true
    }
    return false
  }

  private panelNow(): ReturnType<typeof panelOf> { return panelOf(this.items(), this.feed.data.stages, this.host.now()) }

  private paintPanel(): void {
    if (!this.panelV) { this.panelV = new PanelView(); this.body.append(this.panelV.element) }
    this.panelV.element.hidden = false
    // With a word typed the numbers count what the word leaves; else the daemon's totals (not all of a very large stage is loaded).
    const totals = this.word.trim() === '' ? this.feed.data.totals() : {}
    this.panelV.paint(this.panelNow(), this.feed.data.stages, totals, this.host.now())
    this.drawnLay = this.layKey()
  }

  private paintFlip(): void {
    const v = this.view()
    for (const b of this.flip.children as HTMLCollectionOf<HTMLElement>) {
      const on = b.dataset.v === v
      if (b.classList.contains('on') !== on) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)) }
    }
  }

  /** Another tab (or an agent) changed how the board is looked at: the active view is drawn once. */
  private layoutChanged(): void {
    this.paintFlip()
    if (!this.feed.data.loaded) return
    const ordChanged = this.view() === 'list' && !sameOrder(this.drawnOrder, this.orderNow())
    if (this.layKey() === this.drawnLay && !ordChanged) return
    const was = this.drawnLay.split('|', 1)[0]
    this.paintBody()
    if (was !== this.view()) this.feed.widen()
  }

  /** The person changes how to look: the screen answers at once, and `set` carries it to every tab of the board. */
  private commitLayout(patch: Layout): void {
    if (this.disposed) return
    this.lay = { ...this.lay, ...patch }
    this.paintFlip()
    if (this.feed.visible && this.feed.data.loaded) {
      const was = this.drawnLay.split('|', 1)[0]
      this.paintBody()
      if (was !== this.view()) this.feed.widen()
    }
    if (this.layBusy) { this.layAgain = true; return }
    this.saveLayout()
  }

  private saveLayout(): void {
    const p = this.lay
    if (!p) return
    this.layBusy = true
    const patch: SetPatch = { ...(p.view ? { view: p.view } : {}), ...(p.grp ? { grp: p.grp } : {}), ...(p.fold ? { fold: p.fold } : {}) }
    this.host.client.set(this.boardId, patch).then((b) => {
      this.layBusy = false
      if (this.layAgain) { this.layAgain = false; this.saveLayout(); return }
      this.lay = undefined
      this.recordChanged(b)
    }, (e: unknown) => {
      this.layBusy = false
      this.layAgain = false
      this.lay = undefined
      this.host.say(e instanceof Error ? e.message : String(e))
      this.paintFlip()
      if (this.feed.visible && this.feed.data.loaded) this.paintBody()
    })
  }

  private openGroupMenu(a: HTMLElement, e: MouseEvent): void {
    const at = this.menuAt(a, e)
    const cur = this.grouping()
    const rows: ContextMenuRow[] = (['none', 'agent', 'tag', 'tidy'] as const).map((g) => ({
      id: `boards.group.${g}`, icon: g === 'agent' ? 'robot' : g === 'tag' ? 'tag' : g === 'tidy' ? 'broom' : 'list-bullets',
      label: g === 'none' ? 'Sem grupos' : GROUP_LABEL[g], checked: cur === g, radio: true, dynamic: true,
      run: () => { if (g !== cur) { this.listV?.regrouped(); this.commitLayout({ grp: g }) } },
    }))
    this.host.menu(at.x, at.y, rows, a)
  }

  private foldGroup(key: string): void {
    const by = this.grouping()
    const k = foldKey(by, key)
    if (this.word.trim() !== '') {
      if (!this.passingShut.delete(k)) this.passingShut.add(k)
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
    const rows: ContextMenuRow[] = xs.slice(0, MENU_MAX).map((s) => ({ id: `boards.open.${s.id}`, icon: 'circle-half', label: s.title, dynamic: true, run: () => { this.host.follow(s.id) } }))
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
      box.append(icon('magnifying-glass'), head, el('p', 'bd-dim', `Procurei ${all === 1 ? 'na única issue' : `nas ${all} issues`} que estão na tela: nome, tarefa em curso, agente e tag.`), b)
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
      if (!this.kanban) { this.kanban = kb; this.body.append(kb) }
      this.rail = 0
    }
    this.order = readingOrder(stages, (s) => this.feed.data.stage(s)?.total ?? 0, this.chosen)
    if (this.kanban) this.kanban.hidden = false
  }

  private buildColumn(stage: Stage): Column {
    const section = el('section', 'bd-kc')
    section.dataset.stage = stage
    const rail = el('button', 'bd-kr')
    rail.type = 'button'; rail.dataset.act = 'rail'; rail.dataset.stage = stage
    rail.title = `Abrir ${stage}`
    const railCount = el('b', '', '0')
    const rl = el('span', 'bd-rl')
    rl.append(el('span', `bd-md ${stage}`), el('span', '', stage))
    const ticks = el('span', 'bd-tk')
    ticks.setAttribute('aria-hidden', 'true')
    rail.append(railCount, rl, ticks)
    const h = el('h3', 'bd-kh')
    const count = el('span', 'bd-kn', '0')
    h.append(el('span', `bd-md ${stage}`), stage, count)
    const scroll = el('div', 'bd-scroll')
    const cards = el('div', 'bd-cards')
    const empty = el('p', 'bd-kz', 'nenhuma agora')
    const more = el('button', 'bd-more')
    more.type = 'button'; more.dataset.act = 'more'; more.dataset.stage = stage
    more.hidden = true
    scroll.append(cards, empty, more)
    section.append(rail, h, scroll)
    return { stage, section, rail, railCount, ticks, count, cards, empty, more, tickSig: '', slim: false }
  }

  private paintStages(t: Touched): void {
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

  private paintStage(stage: Stage): void {
    const c = this.cols.get(stage)
    const data = this.feed.data.stage(stage)
    if (!c || !data) return
    const now = this.host.now()
    const shown = this.feed.data.shown(stage, this.word, now)
    const word = this.word.trim() !== ''
    const n = word ? shown.length : data.total
    c.count.textContent = String(n)
    c.railCount.textContent = String(n)
    c.section.setAttribute('aria-label', `${stage}, ${n}`)
    const views = shown.map((s) => cardView(s, now))
    this.built += reconcile(c.cards, views, (v) => v.id, cardSig, buildCard).length
    c.empty.hidden = views.length > 0
    const left = this.feed.data.left(stage)
    c.more.hidden = left <= 0
    if (left > 0) {
      c.more.replaceChildren(icon('caret-down'), el('span', '', left > MORE_PER ? `mais ${MORE_PER} de ${left}` : `mais ${left}`))
      c.more.disabled = this.feed.loadingMore(stage)
    }
    const sig = shown.slice(0, 16).map((s) => (s.withYou > 0 ? '1' : '0')).join('')
    if (sig !== c.tickSig) {
      c.tickSig = sig
      c.ticks.replaceChildren(...[...sig].map((w) => el('i', w === '1' ? 'w' : '')))
    }
    c.rail.title = `Abrir ${stage}: ${plural(n, 'issue', 'issues')}`
  }

  private resized(width: number): void {
    if (width <= 0 || width === this.width || this.disposed) return
    this.width = width
    if (this.feed.visible) this.applyFit()
  }

  /** Which columns stay open in this width: writes only (classes); the width came from the observer. */
  private applyFit(): void {
    if (!this.kanban || this.width <= 0) return
    const open = openStages(this.width, this.order)
    const rail = railWidth(this.width)
    if (rail !== this.rail) { this.rail = rail; this.kanban.style.setProperty('--rw', `${rail}px`) }
    for (const [s, c] of this.cols) {
      const slim = !open.has(s)
      if (slim === c.slim) continue
      c.slim = slim
      c.section.classList.toggle('slim', slim)
    }
  }

  // ---- gestures --------------------------------------------------------------------------

  private onClick(e: MouseEvent): void {
    const t = e.target as HTMLElement | null
    if (!t || typeof t.closest !== 'function') return
    const a = t.closest<HTMLElement>('[data-act]')
    if (a) { this.act(a, e); return }
    const card = t.closest<HTMLElement>('[data-open]')
    if (card?.dataset.open) this.host.follow(card.dataset.open)
  }

  private act(a: HTMLElement, e: MouseEvent): void {
    const k = a.dataset.k as Cond | undefined
    const stage = a.dataset.stage as Stage | undefined
    switch (a.dataset.act) {
      case 'rename': this.beginRename(); break
      case 'view': { const v = a.dataset.v as BoardViewKind | undefined; if (v && v !== this.view()) this.commitLayout({ view: v }); break }
      case 'sort': if (this.listV && a.dataset.k) { this.listV.sortBy(a.dataset.k as SortKey); this.paintList() } break
      case 'grip': break
      case 'rmenu': { const row = a.closest<HTMLElement>('.bd-lr'); if (row) this.openRowMenu(row, a, e); break }
      case 'lback': if (this.listV) { this.listV.setSort(undefined); this.paintList() } break
      case 'lnew': this.goNew(); break
      case 'lqmore': this.openLineMore(a, e); break
      case 'lundo': this.undoOrder(); break
      case 'loff': this.undoNote = undefined; this.listV?.paintUndo(undefined); break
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
      case 'more': if (stage) { this.feed.loadMore(stage); this.paintStage(stage) } break
      case 'rail':
        if (stage) {
          this.chosen = choose(this.chosen, stage)
          this.order = readingOrder(this.feed.data.stages, (x) => this.feed.data.stage(x)?.total ?? 0, this.chosen)
          this.applyFit()
        }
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
    if (this.listKey(e, t)) return
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && t && !/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !t.isContentEditable) {
      e.preventDefault()
      this.qin.focus()
    }
  }

  private onInput(e: Event): void {
    if (e.target === this.qin) this.setWord(this.qin.value)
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
