// The Workbench's pane: the header (title and count, the desk selector, the view tabs, the pill of the person's decisions, "Nova
// frente"), the filter bar and the view (Kanban or List). The state (view, desk, filter, sort) lives in the pane's params, so each
// window keeps its own. Everything is drawn from the client's cache; an event repaints in the next frame by reconciling, so a
// card that did not change keeps its node. One clock (30 s, only while the pane is on screen and the List is shown) rewrites the
// relative times; there is no timer per effort.
import { offers } from '../../../app/renderer/afar-offer.ts'
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { DrawCtx } from './card.ts'
import type { PaneWork, Pending } from '../../../app/renderer/pane-work.ts'
import { createSelect } from '../../../app/renderer/select-button.ts'
import { el } from './dom.ts'
import { EffortWork } from './effort-work.ts'
import { WORKBENCH_HINTS } from './effort-rules.ts'
import type { DoneActs } from './done-box.ts'
import { createFilterBar } from './filter-bar.ts'
import { glyph } from './glyphs.ts'
import type { WorkbenchHost } from './host.ts'
import { DESK_GONE_TEXT, deskView } from './desk-rules.ts'
import { signalOf } from './code-rules.ts'
import { usesByLabel } from './label-rules.ts'
import { tierOf, type Tier } from '../../regency/renderer/layout-rules.ts'
import { createKanban } from './kanban.ts'
import { createList } from './list-view.ts'
import { createMural } from './mural.ts'
import { muralOrder, panelData } from './mural-rules.ts'
import { createPanel } from './panel-view.ts'
import {
  anyFilter, ARCHIVE_BLOCK, barOn, boardColumns, decisionCount, decisionsLabel, deskChoices, effortsLabel, emptyFilter, foldDone, nextSort, NO_DESK, ownerOptions, ownerState, readState,
  sortList, stateParams, visible, type Filter, type Sort, type SortKey, type ViewKey, type WbState,
} from './workbench-rules.ts'
import { paintWaiting, WorkbenchForms } from './workbench-work.ts'
import type { Status } from '../rules.ts'

/** What the test reads of a pane (the E2E's hook): the text of the screen and the order of its nodes. */
export interface WorkbenchSnapshot {
  view: ViewKey
  desk: string
  title: string
  filter: Filter
  sort: Sort
  pill: string | undefined
  count: string
  columns: { status: string; count: string; ids: string[]; narrow: boolean }[]
  rows: string[]
  /** The Mural's cards in the order drawn. */
  mural: string[]
  /** The Panel's numbers and lists (the ids of each list), as drawn. */
  panel: { counts: Record<string, string>; withYou: string[]; stalled: string[]; recent: string[]; owners: string[]; barHidden: boolean }
  loaded: boolean
}

const CLOCK_MS = 30_000

export class WorkbenchPane implements IContentRenderer, PaneWork {
  readonly element = el('div', 'ef-wb')
  private readonly host: WorkbenchHost
  private state: WbState = readState(undefined)
  private api: GroupPanelPartInitParameters['api'] | undefined
  private readonly subs: IDisposable[] = []
  private frame = 0
  private clock: ReturnType<typeof setInterval> | undefined
  private resize: ResizeObserver | undefined
  /** The tier of the pane's own width (the ruler of four); the views read it from `data-tier` on the root. */
  private tier: Tier = 'desktop'

  private readonly sub = el('span', 'ef-sub')
  private readonly deskSel = createSelect({ label: 'Mesa', className: 'ef-sel ef-desksel', rows: [], value: '' })
  private readonly viewBtns = new Map<ViewKey, HTMLButtonElement>()
  private readonly pill = el('button', 'ef-pill')
  private readonly newBtn = el('button', 'ef-btn pri')
  private readonly main = el('div', 'ef-main')
  private readonly notice = el('div', 'ef-notice')
  /** How much of the archive "Ver todos" has loaded; this window's only, back to one block on "Mostrar só 5". */
  private archiveLimit = ARCHIVE_BLOCK
  private readonly doneActs: DoneActs = {
    open: (id, how) => { this.host.openEffort(id, how) },
    reopen: id => { this.change(`reopen:${id}`, 'reabertura em andamento', 'reopen', { effort: id }) },
    toggle: () => { this.archiveLimit = ARCHIVE_BLOCK; this.set({ allDone: !this.state.allDone }) },
    more: () => { this.archiveLimit += ARCHIVE_BLOCK; this.schedule() },
  }
  private readonly kanban = createKanban((id, how) => { this.host.openEffort(id, how) }, this.doneActs, tab => { this.set({ tab }) })
  private readonly list = createList((id, how) => { this.host.openEffort(id, how) }, key => { this.sortBy(key) }, this.doneActs)
  private readonly mural = createMural({
    open: (id, how) => { this.host.openEffort(id, how) },
    setStatus: (id, status) => { this.change('status', 'mudança de estado em andamento', 'set', { effort: id, status }) },
  }, this.doneActs)
  private readonly panel = createPanel((id, how) => { this.host.openEffort(id, how) }, status => { this.set({ view: 'kanban', filter: { ...emptyFilter(), status } }) })
  private readonly bar = createFilterBar(filter => { this.set({ filter }) }, {
    create: opener => { this.forms.label(undefined, opener) },
    edit: (id, opener) => { this.forms.label(id, opener) },
    pin: (id, pinned) => { this.pinLabel(id, pinned) },
  })
  private deskSig = ''
  private readonly work = new EffortWork(() => { this.paintLeft() })
  private readonly forms: WorkbenchForms
  /** What could not go back to its place. */
  private readonly left = el('section', 'ef-ep-sec ef-ep-left')
  private leftDrawn = ''

  private readonly onDispose: (() => void) | undefined

  constructor(host: WorkbenchHost, onDispose?: () => void) {
    this.host = host
    this.onDispose = onDispose
    this.forms = new WorkbenchForms({
      root: this.element, work: this.work, client: host.client,
      choices: () => ({ agents: host.agents(), desks: host.desks(), labels: host.client.labels() }),
      desk: () => (this.state.desk !== '' && this.state.desk !== NO_DESK ? this.state.desk : host.currentDesk()),
      // It is gone from the bar's filter too.
      removed: id => {
        const { filter } = this.state
        if (filter.labels.includes(id)) this.set({ filter: { ...filter, labels: filter.labels.filter(x => x !== id) } })
      },
    })
    this.work.add(this.forms)
  }

  init(p: GroupPanelPartInitParameters): void {
    this.api = p.api
    this.state = readState(p.params)
    this.buildHeader()
    this.element.append(this.bar.element, this.main, this.hints())
    this.left.hidden = true
    this.main.append(this.left, this.notice, this.kanban.element, this.list.element, this.mural.element, this.panel.element)
    this.subs.push(
      this.host.client.onDidChange(() => { this.schedule() }),
      this.host.onDidChangeWorld(() => { this.schedule() }),
    )
    this.resize = new ResizeObserver(() => {
      const w = this.element.clientWidth
      if (w > 0) { this.applyTier(w); this.kanban.refit(); this.list.refit(); this.mural.refit() }
    })
    this.resize.observe(this.element)
    this.resize.observe(this.main)
    this.clock = setInterval(() => {
      if (this.element.offsetParent === null || document.hidden) return
      const now = new Date()
      if (this.state.view === 'list') this.list.tick(now)
      else if (this.state.view === 'mural') this.mural.tick(now)
      else if (this.state.view === 'panel') this.panel.tick(now)
    }, CLOCK_MS)
    this.render()
  }

  /** The pane's own width (never the window's) decides the tier; the views read `data-tier` on the root. */
  private applyTier(width: number): void {
    const next = tierOf(width)
    if (this.element.dataset.tier === next) return
    this.element.dataset.tier = next
    this.tier = next
    this.bar.refit()
    this.schedule()
  }

  dispose(): void {
    this.work.end()
    if (this.frame) cancelAnimationFrame(this.frame)
    if (this.clock) clearInterval(this.clock)
    this.resize?.disconnect()
    this.bar.dispose()
    for (const s of this.subs) s.dispose()
    this.element.remove()
    this.onDispose?.()
  }

  /** Reads the screen for the tests. */
  snapshot(): WorkbenchSnapshot {
    this.render()
    const ids = (box: string): string[] => Array.from(this.panel.element.querySelectorAll<HTMLElement>(`${box} .ef-prow`)).map(x => x.dataset.effort ?? '')
    const cols =Array.from(this.kanban.element.querySelectorAll<HTMLElement>('.ef-col')).map(c => ({
      status: c.dataset.status ?? '',
      count: c.querySelector('.ef-col-n')?.textContent ?? '',
      ids: Array.from(c.querySelectorAll<HTMLElement>('.ef-card')).map(x => x.dataset.effort ?? ''),
      narrow: c.classList.contains('empty'),
    }))
    return {
      view: this.state.view, desk: this.state.desk, title: this.element.querySelector('.ef-wb-title')?.textContent ?? '', filter: this.state.filter, sort: this.state.sort,
      pill: this.pill.hidden ? undefined : this.pill.textContent ?? '', count: this.element.querySelector('.ef-fcount')?.textContent ?? '',
      columns: cols, rows: Array.from(this.list.element.querySelectorAll<HTMLElement>('tr.ef-row')).map(x => x.dataset.effort ?? ''), loaded: this.host.client.loaded,
      mural: Array.from(this.mural.element.querySelectorAll<HTMLElement>('.ef-mc')).map(x => x.dataset.effort ?? ''),
      panel: {
        counts: Object.fromEntries(Array.from(this.panel.element.querySelectorAll<HTMLElement>('.ef-stat')).map(x => [x.dataset.status ?? '', x.querySelector('b')?.textContent ?? ''])),
        withYou: ids('.ef-p-you'), stalled: ids('.ef-p-stalled'), recent: ids('.ef-p-recent'),
        owners: Array.from(this.panel.element.querySelectorAll<HTMLElement>('.ef-pown')).map(x => `${x.querySelector('.ef-who-nm')?.textContent ?? ''}: ${x.querySelector('.ef-pown-cs')?.textContent ?? ''}`),
        barHidden: this.bar.element.hidden,
      },
    }
  }

  // ---- what would be lost with this pane (pane-work.ts) ------------------------------------------
  // No `leaving`: no field here saves when it loses the focus.

  pending(): Pending { return this.work.pending() }
  capture(): unknown { return this.work.capture() }
  /** Before the lists load too: the draft waits for them, pending and captured meanwhile. */
  restore(draft: unknown): boolean { return this.work.restore(draft) }

  /** The box of what could not go back to its place, shown once the lists were read (or could not be). */
  private paintLeft(): void {
    const c = this.host.client
    if (this.work.ended || (!c.loaded && c.error === undefined)) return
    const rows = this.work.rows()
    const drawn = rows.map(r => r.id).join('\n')
    if (drawn === this.leftDrawn) return
    this.leftDrawn = drawn
    paintWaiting(this.left, rows)
  }

  /** A change that has no form: it is in progress until the daemon answers; refused, the next change's event shows the truth. */
  private change(kind: string, label: string, name: string, args: Record<string, unknown>): void {
    this.work.run(kind, label, () => this.host.client.request(name, args)).catch(() => {})
  }

  private pinLabel(id: string, pinned: boolean): void {
    const l = this.host.client.label(id)
    if (l) this.change('pin', 'mudança de etiqueta em andamento', 'label', { id, text: l.text, fg: l.fg, bg: l.bg, ...(l.icon ? { icon: l.icon } : {}), ...(pinned ? { pinned: true } : {}) })
  }

  // ---- state -------------------------------------------------------------------------------------

  private set(patch: Partial<WbState>): void {
    this.state = { ...this.state, ...patch }
    this.api?.updateParameters(stateParams(this.state))
    this.schedule()
  }
  private sortBy(key: SortKey): void { this.set({ sort: nextSort(this.state.sort, key) }) }

  private schedule(): void {
    if (this.frame || this.work.ended) return
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.render() })
  }

  /** The footer's strip of gestures (what a click, Alt, Ctrl, Space and Esc do on a card). */
  private hints(): HTMLElement {
    const foot = el('div', 'ef-hints')
    for (const h of WORKBENCH_HINTS) {
      const item = el('span', 'ef-hint')
      h.keys.forEach((k, i) => {
        if (i > 0) item.append(document.createTextNode(' + '))
        item.append(el('kbd', 'ef-kbd', k))
      })
      item.append(document.createTextNode(` ${h.text}`))
      foot.append(item)
    }
    return foot
  }

  // ---- header ------------------------------------------------------------------------------------

  private buildHeader(): void {
    const head = el('div', 'ef-head')
    const title = el('div', 'ef-wb-title')
    title.append(glyph('kanban'), el('span', 'ef-wb-name', 'Bancada'), this.sub)
    this.deskSel.element.dataset.keepTitle = '1'
    this.deskSel.element.title = 'Ver a bancada de uma mesa'
    this.deskSel.onChange = v => { this.set({ desk: v }) }
    const seg = el('div', 'ef-seg')
    seg.setAttribute('role', 'group')
    seg.setAttribute('aria-label', 'Vista')
    const views: { key: ViewKey; text: string; icon: 'kanban' | 'rows' | 'wall' | 'squares-four' }[] = [
      { key: 'kanban', text: 'Kanban', icon: 'kanban' }, { key: 'list', text: 'Lista', icon: 'rows' },
      { key: 'mural', text: 'Mural', icon: 'wall' }, { key: 'panel', text: 'Painel', icon: 'squares-four' },
    ]
    for (const v of views) {
      const b = el('button')
      b.type = 'button'
      b.title = v.text
      b.append(glyph(v.icon), el('span', 'ef-vt', v.text))
      b.dataset.view = v.key
      b.addEventListener('click', () => { this.set({ view: v.key }) })
      this.viewBtns.set(v.key, b)
      seg.append(b)
    }
    this.pill.type = 'button'
    this.pill.hidden = true
    this.pill.addEventListener('click', () => { this.set({ filter: { ...this.state.filter, decisions: !this.state.filter.decisions } }) })
    this.newBtn.type = 'button'
    this.newBtn.title = 'Nova frente'
    this.newBtn.append(glyph('plus'), el('span', 'ef-nt', 'Nova frente'))
    this.newBtn.addEventListener('click', () => { this.forms.create(this.newBtn) })
    const right = el('div', 'ef-head-r')
    right.append(this.pill, ...(offers('efforts.create') ? [this.newBtn] : []))
    head.append(title, this.deskSel.element, seg, right)
    this.element.append(head)
    this.notice.hidden = true
  }

  // ---- drawing -----------------------------------------------------------------------------------

  private ctx(): DrawCtx {
    const c = this.host.client
    const desks = new Map(this.host.desks().map(d => [d.id, d.name]))
    return {
      labelOf: id => c.label(id),
      ownerState: s => ownerState(this.host.agentState(s.owner)),
      deskOf: s => deskView(s, desks),
      codeSignalOf: s => signalOf(c.codeStates(s.id)),
    }
  }

  private render(): void {
    const c = this.host.client
    const all = c.list()
    const now = new Date()
    const ctx = this.ctx()
    const known = this.host.desks()
    const deskMap = new Map(known.map(d => [d.id, d.name]))

    // The desk selector: its options are redrawn only when the names or counts changed.
    const choices = deskChoices(all, known)
    if (this.state.desk !== '' && this.state.desk !== NO_DESK && !choices.desks.some(d => d.id === this.state.desk)) {
      this.state = { ...this.state, desk: '' }
      this.api?.updateParameters(stateParams(this.state))
    }
    const sig = JSON.stringify(choices)
    if (sig !== this.deskSig) {
      this.deskSig = sig
      this.deskSel.setOptions([
        { value: '', label: `Todas as mesas · ${choices.total}` },
        ...choices.desks.map(d => ({ value: d.id, label: `${deskMap.has(d.id) ? d.name : DESK_GONE_TEXT} · ${d.count}` })),
        { value: NO_DESK, label: `Sem mesa · ${choices.none}` },
      ])
    }
    this.deskSel.value = this.state.desk
    this.deskSel.element.classList.toggle('on', this.state.desk !== '')

    const { base, shown } = visible(all, this.state)
    this.sub.textContent = effortsLabel(base.length)
    this.bar.update(this.state.filter, ownerOptions(all, this.host.agents(), this.host.nameOf?.bind(this.host)), c.labels(), shown.length, base.length, usesByLabel(all))

    const n = decisionCount(all, this.state.desk)
    const on = this.state.filter.decisions
    this.pill.hidden = n === 0 && !on
    this.pill.setAttribute('aria-pressed', String(on))
    this.pill.title = on ? 'Mostrar todas as frentes' : 'Mostrar só as frentes com decisão sua'
    this.pill.replaceChildren(el('span', 'ef-pill-n', String(n)), el('span', 'ef-pill-t', decisionsLabel(n)))

    for (const [key, b] of this.viewBtns) b.setAttribute('aria-pressed', String(this.state.view === key))
    const view = this.state.view
    const kanban = view === 'kanban'
    this.kanban.element.hidden = !kanban
    this.list.element.hidden = view !== 'list'
    this.mural.element.hidden = view !== 'mural'
    this.panel.element.hidden = view !== 'panel'
    // The Panel is the summary of the desk: the bar and its filter do not apply to it.
    this.bar.element.hidden = view === 'panel'

    // The notice stands in for the board while nothing was read, or when reading failed.
    const waiting = !c.loaded
    this.notice.hidden = !waiting
    if (waiting) this.drawNotice(c.error)
    if (kanban) {
      const columns = boardColumns(all, this.state, now, this.archiveLimit)
      this.kanban.update(columns, anyFilter(this.state.filter), on && !barOn(this.state.filter), ctx, { tier: this.tier, tab: this.state.tab }, now)
      c.wantCode(columns.flatMap(col => col.cards.map(s => s.id)))
    } else if (view === 'mural') {
      const { rest, done } = foldDone(shown, now, this.state.allDone, this.archiveLimit)
      const cards = muralOrder(rest)
      this.mural.update(cards, ctx, all.length === 0 ? 'Nenhuma frente ainda.' : 'Nenhuma frente com esse filtro', now, done)
      c.wantCode(cards.map(s => s.id))
    } else if (view === 'panel') {
      this.panel.update(panelData(base), ctx, now)
    } else {
      const names = { desk: (id: string | undefined) => (id ? deskView({ desk: id }, deskMap)?.text ?? '' : ''), label: (id: string) => c.label(id)?.text ?? '' }
      const { rest, done } = foldDone(shown, now, this.state.allDone, this.archiveLimit)
      const rows = sortList(rest, this.state.sort, names)
      this.list.update(rows, this.state.sort, ctx, all.length === 0 ? 'Nenhuma frente ainda.' : 'Nenhuma frente com esse filtro', now, done)
      c.wantCode(rows.map(s => s.id))
    }

    // The forms stand over all of this, and no painting touches what is written in them.
    this.forms.update()
    this.work.painted(c.loaded)
    this.paintLeft()
  }

  private drawNotice(error: string | undefined): void {
    this.notice.replaceChildren()
    if (error === undefined) { this.notice.append(el('p', '', 'Lendo as frentes…')); return }
    const retry = el('button', 'ef-btn', 'Tentar de novo')
    retry.type = 'button'
    retry.addEventListener('click', () => { void this.host.client.load() })
    this.notice.append(el('p', '', `Não foi possível ler as frentes: ${error}`), retry)
  }
}
