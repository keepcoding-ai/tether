// The pane requests on screen ("pedido da guia"): when a pane needs the person, one card docks on top of it, between its header
// and its content, and the content moves down (never over it). Several make a carousel ‹ n/m ›; "recolher" folds the card into
// a chip on the pane's header (tab-strip.ts). With the pane out of sight the same requests stand on the corner card
// (ask-card.ts) with "Ir à guia", and the tab gets the attention dot; back in sight they leave the corner. The rules are in
// pane-request-rules.ts, the styles in styles.css (.pane-request).
//
// Cost: nothing for a pane with no request. Each pane with one has a visibility report of its own while the request is open;
// a card is redrawn only when what it shows changes, and one timer runs only while a card in sight has a deadline: a tick
// writes the text of the countdown, whose box has a fixed size, so it never moves the content.
import { icon } from './icons.ts'
import { isBeingId } from '../../src/being-id.ts'
import { identityView, type IdentityInput } from './agent-identity.ts'
import { VisibilityReporter } from './panel.ts'
import type { AskCarousel } from './ask-card.ts'
import type { PaneShell } from './pane-shell.ts'
import type { AskAction, AskIdentityInput, AskItem } from '../shared/ask-rules.ts'
import {
  chipText, cornerRequests, deadlineText, isCollapsed, PaneRequestBoard, requestCount, requestShape, shownRequest, stepRequest,
  type OpenRequest, type PaneRequest,
} from './pane-request-rules.ts'

/** The corner card's own action: brings the pane forward and answers nothing. */
const GO_ACTION = 'pane-request.go'
const COLLAPSE_LABEL = 'recolher'

export interface PaneRequestsDeps {
  /** The shell of the pane's tab, while it has one. */
  shellOf(paneId: string): PaneShell | undefined
  /** The pane has a tab, or a slot behind it. */
  exists(paneId: string): boolean
  titleOf(paneId: string): string
  identityOf(slotId: string): AskIdentityInput
  openAgent(slotId: string): void
  reveal(paneId: string): void
  /** The keyboard back to the pane's content. */
  focusPane(paneId: string): void
  /** The attention dot on the pane's tab, with its line; undefined puts it out. */
  setAttention(paneId: string, message: string | undefined): void
  /** The header's chips may have changed. */
  chipsChanged(): void
  linkify(text: string): Node
  carousel: AskCarousel
}

interface PaneView {
  readonly paneId: string
  readonly root: HTMLElement
  shell: PaneShell | undefined
  reporter: VisibilityReporter | undefined
  /** The last report; undefined until the first one (then the request is on its pane and nowhere else). */
  visible: boolean | undefined
  picked: string | undefined
  readonly collapsed: Set<string>
  /** What the card and the chip draw now. */
  drawn: string
  countdown: HTMLElement | undefined
  /** The requests on the corner card, by key, and what each draws there. */
  readonly corner: Map<string, string>
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

const button = (className: string, text: string, label?: string): HTMLButtonElement => {
  const b = el('button', className, text)
  b.type = 'button'
  if (label) { b.title = label; b.setAttribute('aria-label', label) }
  return b
}

export class PaneRequests {
  private readonly board = new PaneRequestBoard()
  private readonly views = new Map<string, PaneView>()
  /** The corner items by id, to find the request an outcome is about. */
  private readonly cornerItems = new Map<string, { paneId: string; key: string }>()
  private timer: ReturnType<typeof setInterval> | undefined
  private readonly deps: PaneRequestsDeps

  constructor(deps: PaneRequestsDeps) {
    this.deps = deps
    deps.carousel.onOutcome(answer => {
      const at = this.cornerItems.get(answer.id)
      if (!at || answer.actionId === undefined) return
      if (answer.actionId === GO_ACTION) deps.reveal(at.paneId)
      else this.run(at.paneId, at.key, answer.actionId)
    })
  }

  /** `owner`'s requests on a pane, in place of the ones it had there. */
  set(owner: string, paneId: string, requests: readonly PaneRequest[] | undefined): void {
    const view = this.views.get(paneId)
    // The person is on the card: what arrives does not take it from under her.
    if (view && view.picked === undefined && view.root.matches(':hover, :focus-within')) view.picked = this.shown(view)?.key
    if (this.board.set(owner, paneId, requests ?? [])) this.sync(paneId)
  }

  removeOwner(owner: string): void {
    for (const paneId of this.board.removeOwner(owner)) this.sync(paneId)
  }

  /** The pane's shell was born, lent, given back or disposed, or its slot came or went. One lookup for a pane with no request. */
  paneChanged(paneId: string): void {
    // Deferred: a pane that moves to another desk is disposed and born again in one go.
    if (this.board.of(paneId).length) queueMicrotask(() => this.sync(paneId))
  }

  /** The chip of the pane's header: only while its card is folded. */
  chip(paneId: string): { text: string; title: string } | undefined {
    const view = this.views.get(paneId)
    const open = this.board.of(paneId)
    if (!view?.shell || !isCollapsed(open, view.collapsed)) return undefined
    return { text: chipText(open), title: `Abrir: ${open.map(r => this.line(r)).join(' · ')}` }
  }

  has(paneId: string): boolean { return this.board.of(paneId).length > 0 }

  /** Unfolds the card; `focus` gives the keyboard to its main action. */
  open(paneId: string, focus: boolean): void {
    const view = this.views.get(paneId)
    if (!view) return
    view.collapsed.clear()
    this.sync(paneId)
    if (focus) view.root.querySelector<HTMLElement>('.preq-act.pri, .preq-act')?.focus()
  }

  // ---------------------------------------------------------------- one pane

  private shown(view: PaneView): OpenRequest | undefined { return shownRequest(this.board.of(view.paneId), view.picked) }

  private inSight(view: PaneView): boolean { return view.shell !== undefined && view.visible !== false && view.shell.loanState === 'home' }

  /** Puts a pane's requests where they belong now; writes only what differs. */
  private sync(paneId: string): void {
    const open = this.board.of(paneId)
    let view = this.views.get(paneId)
    if (!open.length) {
      if (view) this.drop(view)
      return
    }
    if (!view) {
      view = { paneId, root: el('section', 'pane-request'), shell: undefined, reporter: undefined, visible: undefined, picked: undefined, collapsed: new Set(), drawn: '', countdown: undefined, corner: new Map() }
      this.wire(view)
      this.views.set(paneId, view)
    }
    const keys = new Set(open.map(r => r.key))
    for (const key of view.collapsed) if (!keys.has(key)) view.collapsed.delete(key)
    if (view.picked !== undefined && !keys.has(view.picked)) view.picked = undefined
    this.attach(view)
    this.paint(view)
    this.paintCorner(view)
    this.deps.setAttention(paneId, this.deps.exists(paneId) && !this.inSight(view) ? cornerRequests(open, false).map(r => this.line(r))[0] : undefined)
    this.armTimer()
  }

  private drop(view: PaneView): void {
    const held = view.root.contains(document.activeElement)
    this.views.delete(view.paneId)
    view.reporter?.dispose()
    if (view.shell) { view.shell.dock(undefined); view.root.remove() }
    for (const key of [...view.corner.keys()]) this.dropCorner(view, key)
    this.deps.setAttention(view.paneId, undefined)
    this.deps.chipsChanged()
    this.armTimer()
    if (held) this.deps.focusPane(view.paneId)
  }

  /** Docks the card in the shell the pane has now and listens to whether that shell is on screen. */
  private attach(view: PaneView): void {
    const shell = this.deps.shellOf(view.paneId)
    if (shell === view.shell) return
    view.reporter?.dispose()
    view.reporter = undefined
    view.visible = undefined
    view.shell = shell
    if (!shell) { view.root.remove(); return }
    shell.dock(view.root)
    view.reporter = new VisibilityReporter(shell.element, visible => {
      if (view.shell !== shell || view.visible === visible) return
      view.visible = visible
      if (this.views.get(view.paneId) === view) this.sync(view.paneId)
    })
  }

  private wire(view: PaneView): void {
    const { root, paneId } = view
    // A click on the card never takes the keyboard from where the person is typing.
    root.addEventListener('mousedown', ev => ev.preventDefault())
    root.addEventListener('keydown', ev => {
      if (ev.key !== 'Escape') return
      ev.preventDefault(); ev.stopPropagation()
      this.collapse(view)
    })
    root.addEventListener('click', ev => {
      const b = ev.target instanceof Element ? ev.target.closest<HTMLElement>('button[data-act]') : null
      const shown = this.shown(view)
      if (!b || !shown) return
      const act = b.dataset.act
      if (act === 'answer') this.run(paneId, shown.key, b.dataset.action!)
      else if (act === 'collapse') this.collapse(view)
      else if (act === 'who') { if (shown.request.from) this.deps.openAgent(shown.request.from) }
      else { view.picked = stepRequest(this.board.of(paneId), shown.key, act === 'previous' ? -1 : 1); this.sync(paneId) }
    })
  }

  private collapse(view: PaneView): void {
    const held = view.root.contains(document.activeElement)
    for (const r of this.board.of(view.paneId)) view.collapsed.add(r.key)
    this.sync(view.paneId)
    if (held) this.deps.focusPane(view.paneId)
  }

  private run(paneId: string, key: string, actionId: string): void {
    const action = this.board.of(paneId).find(r => r.key === key)?.request.actions.find(a => a.id === actionId)
    try { action?.run() } catch (err) { console.error('panes.setRequests action', err) }
  }

  // ---------------------------------------------------------------- drawing

  private nameOf(r: OpenRequest): string { return r.request.from ? this.deps.identityOf(r.request.from).name : 'tether' }
  private line(r: OpenRequest): string { return `${this.nameOf(r)}: ${r.request.text}` }

  private paint(view: PaneView): void {
    const open = this.board.of(view.paneId)
    const shown = this.shown(view)!
    const folded = isCollapsed(open, view.collapsed)
    const count = requestCount(open, shown.key)
    const drawn = JSON.stringify([shown.key, requestShape(shown.request), this.nameOf(shown), count, folded, folded && open.map(r => requestShape(r.request))])
    if (drawn === view.drawn) return
    view.drawn = drawn
    const { root } = view
    // The button that had the keyboard keeps it through a redraw.
    const focused = root.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined
    const again = focused?.dataset.act ? `[data-act="${focused.dataset.act}"]${focused.dataset.action ? `[data-action="${CSS.escape(focused.dataset.action)}"]` : ''}` : undefined
    view.countdown = undefined
    root.hidden = folded
    root.replaceChildren(...(folded ? [] : [this.card(view, shown, count, open)]))
    if (focused && !folded) (root.querySelector<HTMLElement>(`${again ?? '.preq-act'}:not(:disabled)`) ?? root.querySelector<HTMLElement>('.preq-act'))?.focus()
    this.deps.chipsChanged()
  }

  private card(view: PaneView, { key, request }: OpenRequest, count: string | undefined, open: readonly OpenRequest[]): HTMLElement {
    const card = el('div', 'preq-card')
    card.setAttribute('role', 'group')
    card.setAttribute('aria-label', 'Pedido da guia')
    const head = el('header', 'preq-head')
    head.append(el('span', 'preq-tag', 'SUA VEZ'))
    // A being has no pane to open.
    const leads = request.from !== undefined && !isBeingId(request.from)
    const who = request.from && leads ? button('preq-who', '', `Abrir o painel de ${this.deps.identityOf(request.from).name}`) : el('span', 'preq-who')
    if (leads) who.dataset.act = 'who'
    if (request.from) who.append(identityView(this.deps.identityOf(request.from) as IdentityInput))
    else who.append(icon('link', 'preq-seal'), el('span', '', 'tether'))
    head.append(who, el('span', 'preq-sp'))
    if (request.deadline !== undefined) {
      view.countdown = el('span', 'preq-left', deadlineText(request.deadline, Date.now()))
      view.countdown.title = 'Prazo para responder'
      head.append(view.countdown)
    }
    if (count) {
      const at = open.findIndex(r => r.key === key)
      const previous = button('preq-step', '‹', 'Pedido anterior'); previous.dataset.act = 'previous'; previous.disabled = at === 0
      const next = button('preq-step', '›', 'Próximo pedido'); next.dataset.act = 'next'; next.disabled = at === open.length - 1
      const nav = el('span', 'preq-nav')
      nav.append(previous, el('span', 'preq-count', count), next)
      head.append(nav)
    }
    const fold = button('preq-fold', COLLAPSE_LABEL, 'Recolher para o cabeçalho (Esc)'); fold.dataset.act = 'collapse'
    head.append(fold)
    const text = el('p', 'preq-text')
    text.setAttribute('role', 'alert')
    text.append(this.deps.linkify(request.text))
    const foot = el('footer', 'preq-foot')
    for (const a of request.actions) {
      const b = button(a.primary ? 'preq-act pri' : 'preq-act', a.label)
      b.dataset.act = 'answer'; b.dataset.action = a.id
      foot.append(b)
    }
    card.append(head, text, foot)
    return card
  }

  private paintCorner(view: PaneView): void {
    const { paneId } = view
    const want = this.deps.exists(paneId) ? cornerRequests(this.board.of(paneId), this.inSight(view)) : []
    const keys = new Set(want.map(r => r.key))
    for (const key of [...view.corner.keys()]) if (!keys.has(key)) this.dropCorner(view, key)
    for (const { key, request: r } of want) {
      const title = this.deps.titleOf(paneId)
      const shape = JSON.stringify([requestShape(r), title])
      if (view.corner.get(key) === shape) continue
      view.corner.set(key, shape)
      const actions: AskAction[] = [{ id: GO_ACTION, label: 'Ir à guia' }, ...r.actions.map(a => ({ id: a.id, label: a.label, ...(a.primary ? { primary: true } : {}) }))]
      const item: AskItem = {
        id: cornerId(key), kind: 'question', mirror: true, title: r.text, body: `Na guia ${title}`, actions,
        ...(r.from ? { agent: { identity: this.deps.identityOf(r.from), slotId: r.from } } : {}),
        ...(r.deadline !== undefined ? { until: r.deadline } : {}),
      }
      this.cornerItems.set(item.id, { paneId, key })
      this.deps.carousel.add(item)
    }
  }

  private dropCorner(view: PaneView, key: string): void {
    view.corner.delete(key)
    this.cornerItems.delete(cornerId(key))
    this.deps.carousel.remove(cornerId(key))
  }

  // ---------------------------------------------------------------- the countdown

  private armTimer(): void {
    const counting = [...this.views.values()].some(v => v.countdown && this.inSight(v))
    if (counting && !this.timer) this.timer = setInterval(() => this.tick(), 1000)
    else if (!counting && this.timer) { clearInterval(this.timer); this.timer = undefined }
  }

  private tick(): void {
    const now = Date.now()
    for (const v of this.views.values()) {
      const deadline = v.countdown && this.inSight(v) ? this.shown(v)?.request.deadline : undefined
      if (deadline === undefined) continue
      const text = deadlineText(deadline, now)
      if (v.countdown!.textContent !== text) v.countdown!.textContent = text
    }
  }

  /** What a test reads. */
  snapshot(): { panes: { id: string; inSight: boolean; corner: number }[]; counting: boolean } {
    return { panes: [...this.views.values()].map(v => ({ id: v.paneId, inSight: this.inSight(v), corner: v.corner.size })), counting: this.timer !== undefined }
  }
}

const cornerId = (key: string): string => `pane-request:${key}`
