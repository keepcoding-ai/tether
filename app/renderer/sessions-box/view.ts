// The sessions box ("Acompanhamento"): a system tab, one at a time, that answers "what exists and how do I find it". Three
// columns under a top bar: the views and the filters with their counts (filters.ts), the windowed list (list.ts) and the
// focused session's detail (detail.ts). Read-only in this milestone: going to a session and peeking are the quick menu's
// own actions; selection and bulk actions come next (the list keeps a hidden checkbox column for them).
//
// What it asks the daemon: `sessions-query` for the rows in view plus a margin (rules.ts fetchRange), again for each page
// the person scrolls to (only the latest page is held), and `sessions-summary` for the views' counts. When the daemon says
// sessions changed (`sessions-changed`, at most once a second), the list is NOT re-sorted under the person: the box asks
// the same window again, counts how many of the held rows changed (rules.ts changedCount) and offers "Atualizar a lista".
import type { DockviewPanelApi, GroupPanelPartInitParameters, IContentRenderer, ITabRenderer, TabPartInitParameters } from 'dockview-core'
import type { Reply, SlotState } from '../../../src/daemon/protocol.ts'
import type { SessionsSummary } from '../../../src/daemon/sessions-index.ts'
import type { QueryResult, SessionRow, ViewId } from '../../../src/daemon/sessions-query.ts'
import { VIEW_IDS } from '../../../src/daemon/sessions-query.ts'
import type { RequestBody } from '../../shared/api.ts'
import type { PaneLayout } from '../pane-registry.ts'
import { mountTabEmblem } from '../tab-emblems.ts'
import { createTabHeader } from '../tab-header.ts'
import { SessionsDetail } from './detail.ts'
import { SessionsFilters } from './filters.ts'
import { SessionsList } from './list.ts'
import {
  BOX_GROUPS, BOX_ORDERS, DEFAULT_VIEW, FETCH_MARGIN, changedCount, changedNotice, effectiveDir, effectiveOrder,
  facetSections, fetchRange, viewEmpty, queryFailureText, filtersActive, groupLabel, initialState, orderLabel, poolSize, queryOf, rowClickAct, summaryLine,
  withFilter, withHeaderOrder, withView, withoutFilters, type BoxState,
} from './rules.ts'

// --- identity in layout.json (never renamed once released) ------------------------------------

export const SESSIONS_BOX_COMPONENT = 'sessions-box'
export const SESSIONS_BOX_TAB = 'sessions-box-tab'
export const SESSIONS_BOX_PREFIX = 'sessions-box:'
export const SESSIONS_BOX_TITLE = 'Acompanhamento'

export const newSessionsBoxId = (now: number = Date.now()): string => `${SESSIONS_BOX_PREFIX}${now.toString(36)}`

export const sessionsBoxLayout: PaneLayout = {
  id: 'sessions-box', idPrefix: SESSIONS_BOX_PREFIX, component: SESSIONS_BOX_COMPONENT, tabComponent: SESSIONS_BOX_TAB, hasSlot: false, placement: 'main-area',
  optionsOf: p => ({ id: p.id, component: SESSIONS_BOX_COMPONENT, tabComponent: SESSIONS_BOX_TAB, title: SESSIONS_BOX_TITLE, params: p.params ?? {} }),
}

export interface SessionsBoxHost {
  request(body: RequestBody): Promise<Reply>
  /** Brings the person to the session's tab (a stopped one is reopened): the quick menu's own action. */
  openSlot(slotId: string): void
  /** The peek card on the session, anchored on `from`. */
  peekSlot(slotId: string, from: HTMLElement): void
  /** That one slot's state, as the app keeps it. */
  slot(slotId: string): SlotState | undefined
  onTabMenu(id: string, ev: MouseEvent): void
  onClose(id: string): void
}

const SEARCH_DEBOUNCE_MS = 120
const IS_MAC = /^mac/i.test(navigator.platform)
const isView = (v: unknown): v is ViewId => typeof v === 'string' && (VIEW_IDS as readonly string[]).includes(v)

export class SessionsBoxPanel implements IContentRenderer {
  readonly element: HTMLElement
  id = ''
  private api: DockviewPanelApi | undefined
  private state: BoxState = initialState()
  private summary: SessionsSummary | undefined
  private readonly list: SessionsList
  private readonly filters: SessionsFilters
  private readonly detail: SessionsDetail
  private readonly search: HTMLInputElement
  private readonly orderSel: HTMLSelectElement
  private readonly groupSel: HTMLSelectElement
  private readonly sumEl: HTMLElement
  private readonly banner: HTMLElement
  /** The query identity: a new view, filter, text, order or grouping bumps it; replies of an older one are dropped. */
  private seq = 0
  private total = 0
  private pageBusy = false
  private pageWant: { from: number; to: number } | undefined
  private searchTimer: ReturnType<typeof setTimeout> | undefined
  /** sessions-changed arrived while the tab was hidden: checked when it shows. */
  private stale = false
  private checking = false
  private applied = 0
  private disposers: (() => void)[] = []
  private readonly host: SessionsBoxHost

  constructor(host: SessionsBoxHost) {
    this.host = host
    this.element = document.createElement('div')
    this.element.className = 'sb-pane'
    this.element.dataset.sessionsBox = 'pane'

    const top = document.createElement('div')
    top.className = 'sb-top'
    const h = document.createElement('h2')
    h.textContent = SESSIONS_BOX_TITLE
    this.search = document.createElement('input')
    this.search.type = 'search'
    this.search.className = 'sb-q'
    this.search.placeholder = 'Buscar em todas as sessões…'
    this.search.setAttribute('aria-label', 'Buscar em todas as sessões')
    this.search.autocomplete = 'off'
    this.search.spellcheck = false
    const ctl = (label: string, sel: HTMLSelectElement): HTMLLabelElement => { const l = document.createElement('label'); l.className = 'sb-ctl'; l.append(label, sel); return l }
    this.orderSel = document.createElement('select')
    this.orderSel.className = 'sb-order'
    for (const o of BOX_ORDERS) this.orderSel.append(new Option(orderLabel(o), o))
    this.groupSel = document.createElement('select')
    this.groupSel.className = 'sb-group'
    for (const g of BOX_GROUPS) this.groupSel.append(new Option(groupLabel(g), g))
    this.sumEl = document.createElement('span')
    this.sumEl.className = 'sb-sum'
    top.append(h, this.search, ctl('Ordenar por', this.orderSel), ctl('Agrupar por', this.groupSel), this.sumEl)

    this.filters = new SessionsFilters({
      onView: v => this.apply(withView(this.state, v)),
      onFilter: (f, b, on) => this.apply(withFilter(this.state, f, b, on)),
      onClear: () => { this.search.value = ''; this.apply(withoutFilters(this.state)) },
    })
    this.list = new SessionsList({
      onNeed: (from, to) => this.needPage(from, to),
      onFocus: row => this.detail.show(row),
      onAct: (act, row, el) => this.act(act, row, el),
      actOf: ev => rowClickAct(ev, IS_MAC),
    })
    this.detail = new SessionsDetail({
      slot: id => host.slot(id),
      calling: id => this.summary?.calling.find(c => c.slotId === id),
      onAct: (act, row, el) => this.act(act, row, el),
    })
    this.banner = document.createElement('div')
    this.banner.className = 'sb-banner'
    this.banner.hidden = true
    this.list.element.prepend(this.banner)

    const body = document.createElement('div')
    body.className = 'sb-body'
    body.append(this.filters.element, this.list.element, this.detail.element)
    this.element.append(top, body)

    this.search.addEventListener('input', () => {
      clearTimeout(this.searchTimer)
      this.searchTimer = setTimeout(() => this.apply({ ...this.state, text: this.search.value }), SEARCH_DEBOUNCE_MS)
    })
    this.orderSel.addEventListener('change', () => this.apply({ ...this.state, order: this.orderSel.value as BoxState['order'], reversed: false }))
    this.groupSel.addEventListener('change', () => this.apply({ ...this.state, group: this.groupSel.value as BoxState['group'] }))
    this.list.head.addEventListener('click', ev => {
      const b = (ev.target as HTMLElement).closest<HTMLElement>('.hc')
      if (b?.dataset.order) this.apply(withHeaderOrder(this.state, b.dataset.order as NonNullable<BoxState['order']>))
    })
    this.banner.addEventListener('click', ev => {
      if ((ev.target as HTMLElement).closest('button')) void this.reload(true)
    })
  }

  init(params: GroupPanelPartInitParameters): void {
    this.api = params.api
    this.id = params.api.id
    this.element.dataset.sessionsBoxId = this.id
    const v = (params.params as { view?: unknown } | undefined)?.view
    this.state = initialState(isView(v) ? v : DEFAULT_VIEW)
    const vis = params.api.onDidVisibilityChange(e => { if (e.isVisible && this.stale) { this.stale = false; void this.checkChanged() } })
    this.disposers.push(() => vis.dispose())
    this.paintControls()
    void this.askSummary()
    void this.reload(false)
  }

  /** Another view from outside (the quick menu's lines): the box shows it from the top. */
  setView(view: ViewId): void {
    if (view !== this.state.view) this.apply(withView(this.state, view))
  }

  focus(): void { this.list.scroller.focus({ preventScroll: true }) }

  private act(act: 'go' | 'peek', row: SessionRow, el: HTMLElement): void {
    if (act === 'peek') this.host.peekSlot(row.slotId, el)
    else this.host.openSlot(row.slotId)
  }

  private apply(next: BoxState): void {
    this.state = next
    this.paintControls()
    void this.reload(false)
  }

  private paintControls(): void {
    this.filters.setView(this.state.view)
    this.orderSel.value = effectiveOrder(this.state)
    this.groupSel.value = this.state.group
    const order = effectiveOrder(this.state)
    const up = effectiveDir(this.state) === 'asc'
    for (const b of this.list.head.querySelectorAll<HTMLElement>('.hc')) {
      const on = b.dataset.order === order
      b.classList.toggle('on', on)
      b.classList.toggle('up', on && up)
    }
    this.element.dataset.view = this.state.view
  }

  /** How many rows the first page asks: the viewport's rows and the margin below. */
  private firstLimit(): number {
    return poolSize(this.list.scroller.clientHeight) + FETCH_MARGIN
  }

  /** A fresh query of the window in view (from the top unless `keepScroll`): total, groups, facets and rows. */
  private async reload(keepScroll: boolean): Promise<void> {
    const mine = ++this.seq
    const { offset, limit } = keepScroll ? fetchRange(this.list.inView().from, this.list.inView().to) : { offset: 0, limit: this.firstLimit() }
    this.element.dataset.busy = 'true'
    let r: QueryResult | undefined
    let failure: string | undefined
    try {
      const reply = await this.host.request({ t: 'sessions-query', query: queryOf(this.state, offset, limit) })
      if (reply.t === 'error') failure = reply.message
      else r = reply.sessions
    } catch (err) { failure = err instanceof Error ? err.message : undefined }
    if (mine !== this.seq) return
    delete this.element.dataset.busy
    if (!r) {
      this.total = 0
      this.list.setResult(0, undefined, 0, [], false)
      this.list.setEmpty(queryFailureText(failure))
      this.sumEl.textContent = ''
      this.element.dataset.failed = 'true'
      this.element.dataset.results = String(++this.applied)
      return
    }
    delete this.element.dataset.failed
    this.total = r.total
    this.pageWant = undefined
    this.list.setResult(r.total, r.groups, r.offset, r.rows, keepScroll)
    this.list.setEmpty(r.total === 0 ? (filtersActive(this.state) ? `Nenhuma sessão com estes filtros nesta vista. ${viewEmpty(this.state.view)}` : viewEmpty(this.state.view)) : undefined)
    this.filters.setFacets(facetSections(r.facets, this.state), filtersActive(this.state))
    const live = r.facets.byState.calling + r.facets.byState.working + r.facets.byState.idle
    this.sumEl.textContent = summaryLine(r.total, r.memoryMB, live === 0)
    this.banner.hidden = true
    this.element.dataset.total = String(r.total)
    this.element.dataset.results = String(++this.applied)
    const f = this.list.focused()
    this.detail.show(f)
  }

  /** Rows [from, to) came into view: one page at a time; a newer want replaces a waiting one. */
  private needPage(from: number, to: number): void {
    this.pageWant = { from, to }
    if (!this.pageBusy) void this.fetchPage()
  }

  private async fetchPage(): Promise<void> {
    const want = this.pageWant
    if (!want) return
    this.pageWant = undefined
    this.pageBusy = true
    const mine = this.seq
    const { offset, limit } = fetchRange(want.from, want.to)
    let r: QueryResult | undefined
    try {
      const reply = await this.host.request({ t: 'sessions-query', query: queryOf(this.state, offset, limit) })
      r = reply.t === 'error' ? undefined : reply.sessions
    } catch { r = undefined }
    this.pageBusy = false
    if (mine === this.seq && r) this.list.setPage(r.offset, r.rows)
    if (this.pageWant) void this.fetchPage()
  }

  private async askSummary(): Promise<void> {
    try {
      const r = await this.host.request({ t: 'sessions-summary' })
      if (r.t === 'error' || !r.summary) return
      this.summary = r.summary
      this.filters.setSummary(r.summary)
    } catch { /* the connection went away: the next change asks again */ }
  }

  /** The daemon said sessions changed: the views' counts follow; the list waits for "Atualizar a lista". */
  onSessionsChanged(): void {
    void this.askSummary()
    if (this.api && !this.api.isVisible) { this.stale = true; return }
    void this.checkChanged()
  }

  /** The same window asked again, compared with the rows held: "N sessões mudaram · Atualizar a lista" when any did. */
  private async checkChanged(): Promise<void> {
    if (this.checking) return
    this.checking = true
    const mine = this.seq
    const held = this.list.held()
    try {
      const reply = await this.host.request({ t: 'sessions-query', query: queryOf(this.state, held.loaded.offset, Math.max(1, held.loaded.count)) })
      if (mine !== this.seq || reply.t === 'error' || !reply.sessions) return
      const n = changedCount(held.rows, reply.sessions.rows, this.total, reply.sessions.total)
      if (n === 0) return
      const text = document.createElement('span')
      text.textContent = `${changedNotice(n)} · `
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'sb-link'
      b.textContent = 'Atualizar a lista'
      this.banner.replaceChildren(text, b)
      this.banner.hidden = false
      this.element.dataset.changed = String(n)
    } catch { /* the next change tries again */ } finally { this.checking = false }
  }

  /** What the e2e reads. */
  snapshot(): { id: string; view: ViewId; total: number; domRows: number } {
    return { id: this.id, view: this.state.view, total: this.total, domRows: this.list.domRows() }
  }

  dispose(): void {
    clearTimeout(this.searchTimer)
    this.seq++
    for (const d of this.disposers) d()
  }
}

export class SessionsBoxTab implements ITabRenderer {
  readonly element: HTMLElement
  private unmountEmblem: (() => void) | undefined
  private api: DockviewPanelApi | undefined

  constructor(host: Pick<SessionsBoxHost, 'onTabMenu' | 'onClose'>) {
    const h = createTabHeader({
      className: 'sessions-box', glyph: 'tray',
      close: { label: 'Fechar', aria: 'Fechar o acompanhamento', onClose: () => { if (this.api) host.onClose(this.api.id) } },
      onMenu: ev => { if (this.api) host.onTabMenu(this.api.id, ev) },
    })
    this.element = h.element
    h.text.textContent = SESSIONS_BOX_TITLE
    this.element.title = SESSIONS_BOX_TITLE
  }

  init(params: TabPartInitParameters): void {
    this.api = params.api
    this.unmountEmblem?.()
    this.unmountEmblem = mountTabEmblem(this.element.querySelector<HTMLElement>('.kind')!, params.api, params.params)
    this.element.dataset.slot = params.api.id
  }

  dispose(): void {
    this.unmountEmblem?.()
    this.unmountEmblem = undefined
  }
}
