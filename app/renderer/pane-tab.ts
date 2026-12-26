// The one tab of every pane (dockview's tab renderer): its type gives data and actions (PaneType.tab), this file draws them.
// What to show and when to draw is decided without the DOM in pane-tab-rules.ts (TabLife); the look is tab.css, plus the
// rules of `.tether-tab` in styles.css, door/door.css and peek.css.
//
// Order: `.lead` (`.kind`, the icon, and on its corner `.attn`, the badge: it takes no width) · `.text` · `.ext-emblems`
// (door/tab-emblem-rules.ts fills it) · the marks · the state's dot · the fixed tab's pin · the "⋯" · the ×. The "⋯" (the pane's menu) shows only on an
// accordion's bar, on hover (styles.css `.gv-vertical`, `.gv-horizontal`): a tab has its menu on the right-click and the strip. Every write skips an unchanged value (see the rules).
// Alt+click (the quick view) is main.ts's, one listener for every tab.
import type { ITabRenderer, TabPartInitParameters } from 'dockview-core'
import { createAfarMark } from './afar-mark.ts'
import { bareMark, engineSeal, identityOf } from './agent-identity.ts'
import { letterOf } from './agent-identity-rules.ts'
import { hueOf } from './agent-hue.ts'
import { icon, ICON_NAMES, setIcon, type IconName } from './icons.ts'
import { STATUS_LABEL, unsafeBadge } from './panel.ts'
import { middleClosesTab, type PaneTabFacts, type PaneTabPane, type PaneTabStatus, renamed, TabLife, type TabPlan, type TabPlanMark, type TabType } from './pane-tab-rules.ts'
import { countLabel } from './seal-rules.ts'
import { NO_SUSPEND_TIP, SUSPENDED_TIP } from './suspend.ts'
import { mountTabEmblem, setTabLetter } from './tab-emblems.ts'

/** What the tab needs from the app. */
export interface PaneTabHost {
  /** The type of a pane by its id and params (never by the tab's name: types may share one). */
  typeOf(pane: PaneTabPane): TabType | undefined
  /** What the core knows of any pane: its attention, the quick view, an agent's letter. */
  factsOf(pane: PaneTabPane): PaneTabFacts
  /** The × of a type that declares none. */
  close(id: string): void
  showMenu(id: string, x: number, y: number): void
  /** Runs the tab menu's own "Fechar" (same confirmations, same destination). */
  closeFromMenu(id: string): void
  /** A click on the attention's seal. */
  activateSeals(id: string): void
}

const SAVING_TIP = 'Gravando…'
/** The title of an accordion bar's "⋯". */
export const TAB_MENU_LABEL = 'Menu do painel'

/** The accessible name of a state without a tooltip of its own. */
const STATUS_NAME: Record<PaneTabStatus, string> = {
  ...STATUS_LABEL, asleep: 'Guia hibernada', suspended: SUSPENDED_TIP, loading: 'Carregando…', acting: 'O agente está agindo',
}
/** How a background command ended, on the `work` mark. */
const WORK_GLYPH: Partial<Record<Extract<TabPlanMark, { kind: 'work' }>['state'], IconName>> = {
  completed: 'check-circle', failed: 'x-circle', killed: 'stop-circle', unknown: 'question',
}
/** The states drawn with an icon of their own instead of the dot. */
const STATUS_GLYPH: Partial<Record<PaneTabStatus, IconName>> = { asleep: 'eye-closed', suspended: 'leaf' }

const iconName = (name: string): IconName => ((ICON_NAMES as readonly string[]).includes(name) ? name as IconName : 'question')

function setText(el: HTMLElement, text: string): void { if (el.textContent !== text) el.textContent = text }
function setClass(el: HTMLElement, value: string): void { if (el.className !== value) el.className = value }
function setAttr(el: HTMLElement, name: string, value: string | undefined): void {
  if (value === undefined || value === '') { if (el.hasAttribute(name)) el.removeAttribute(name) } else if (el.getAttribute(name) !== value) el.setAttribute(name, value)
}
function setVar(el: HTMLElement, name: string, value: string): void {
  if (el.style.getPropertyValue(name) === value) return
  if (value) el.style.setProperty(name, value); else el.style.removeProperty(name)
}

/** A sign of the tab: `named` makes it a small image for whoever reads the screen. */
function sign(className: string, glyph?: IconName): HTMLElement {
  const el = document.createElement('span')
  el.className = className
  if (glyph) el.append(icon(glyph))
  return el
}

/** The tooltip and the accessible name (the same text by default); an image only while it has a name. */
function named(el: HTMLElement, tip: string | undefined, name = tip): void {
  setAttr(el, 'title', tip)
  setAttr(el, 'aria-label', name)
  setAttr(el, 'role', name ? 'img' : undefined)
}

/** A mark on the tab; `paint` is only called with a mark that differs from the last. */
interface MarkView { readonly element: HTMLElement; paint(mark: TabPlanMark): void; key: string }

function createMark(kind: TabPlanMark['kind']): MarkView {
  const view = (element: HTMLElement, paint: (mark: TabPlanMark) => void): MarkView => ({ element, paint, key: '' })
  const tipped = (element: HTMLElement): MarkView => view(element, m => { if ('tip' in m) named(element, m.tip) })
  const fixed = (element: HTMLElement, tip: string): MarkView => { named(element, tip); return view(element, () => {}) }
  switch (kind) {
    case 'unsafe': {
      const el = unsafeBadge(false)
      el.setAttribute('role', 'img')
      el.hidden = false
      return view(el, () => {})
    }
    case 'ronda': return tipped(sign('ronda-mark', 'timer'))
    case 'pause': {
      const el = sign('tab-pause', 'pause')
      return view(el, m => { if (m.kind === 'pause') { setAttr(el, 'data-state', m.state); named(el, m.tip) } })
    }
    case 'no-suspend': return fixed(sign('pin-mark', 'lock-simple'), NO_SUSPEND_TIP)
    case 'lent': return tipped(sign('peek-mark', 'eye'))
    case 'unread': return tipped(sign('tab-unread'))
    case 'saving': return fixed(sign('tab-saving'), SAVING_TIP)
    case 'afar': {
      const mark = createAfarMark()
      return view(mark.element, m => { if (m.kind === 'afar') mark.show(m.badge) })
    }
    case 'count': {
      const el = sign('tab-count')
      return view(el, m => { if (m.kind === 'count') { setText(el, countLabel(m.count)); named(el, m.tip) } })
    }
    case 'process': {
      const el = sign('tab-process')
      return view(el, m => {
        if (m.kind !== 'process') return
        setAttr(el, 'data-state', m.state)
        named(el, m.tip)
        el.replaceChildren(...(m.state === 'warn' ? [icon('warning')] : []))
      })
    }
    case 'work': {
      const el = sign('tab-work')
      return view(el, m => {
        if (m.kind !== 'work') return
        const glyph = WORK_GLYPH[m.state]
        // The numbers are an attribute the style writes (`attr()`), in a room for the total's digits: a step is no mutation
        // the strip observes. It observes `data-mark`, which changes only with the room, and then it measures.
        const room = m.state === 'steps' ? Math.max(String(m.done).length, String(m.total).length) + 1 + String(m.total).length : 0
        setAttr(el, 'data-state', m.state)
        setAttr(el, 'data-steps', m.state === 'steps' ? `${m.done}/${m.total}` : undefined)
        setVar(el, '--work-room', room ? `${room}ch` : '')
        setAttr(el, 'data-mark', room ? `work-${room}` : 'work')
        named(el, m.tip)
        if (glyph) setIcon(el, glyph)
        else if (el.firstChild) { el.replaceChildren(); delete el.dataset.icon } // setIcon's "already there"
      })
    }
    case 'owner': case 'person': {
      const el = sign('tab-owner')
      return view(el, m => {
        if (m.kind === 'person') { setAttr(el, 'data-mark', 'person'); el.replaceChildren(letterOf(m.name)) }
        else if (m.kind === 'owner') {
          // Too tight for the pair: the owner's emblem (else its letter), with the engine as a seal on the corner.
          const id = identityOf({ kind: m.engine, name: m.name, seed: m.agent, emblem: m.emblem, hue: m.hue })
          setAttr(el, 'data-mark', id.mark.type)
          setAttr(el, 'data-ended', m.ended ? 'true' : undefined)
          setVar(el, '--owner-hue', String(m.hue ?? hueOf(m.agent)))
          el.replaceChildren(id.mark.type === 'emblem' ? bareMark(id.mark) : id.mark.letter, ...(m.engine ? [engineSeal(id)] : []))
        } else return
        named(el, m.tip)
      })
    }
  }
}

/** The tab of each element, for the keyboard: dockview gives the focus to the element around the tab, which changes when the tab moves. */
const tabOf = new WeakMap<Element, PaneTab>()
let followsFocus = false
function followFocus(): void {
  if (followsFocus) return
  followsFocus = true
  const tell = (on: boolean) => (ev: FocusEvent): void => {
    const t = ev.target
    if (!(t instanceof Element)) return
    const el = t.closest('.tether-tab') ?? (t.classList.contains('dv-tab') ? t.querySelector('.tether-tab') : null)
    if (el) tabOf.get(el)?.lookBy('focus', on && t.matches(':focus-visible'))
  }
  document.addEventListener('focusin', tell(true))
  document.addEventListener('focusout', tell(false))
}

export class PaneTab implements ITabRenderer {
  readonly element = document.createElement('div')
  private readonly host: PaneTabHost
  private readonly life: TabLife
  private readonly kind = sign('kind')
  private readonly text = sign('text')
  private readonly seal = sign('attn')
  /** The `.ext-emblems`: what the painter places comes after it. */
  private readonly emblems: HTMLElement
  private readonly dot = sign('dot')
  private readonly pin = sign('tab-fixed', 'push-pin')
  private readonly closeButton = document.createElement('button')
  private readonly menuButton = document.createElement('button')
  private readonly marks = new Map<string, MarkView>()
  /** The favicon, made by the first view that has one, and the address that did not load. */
  private image: HTMLImageElement | undefined
  private failedImage: string | undefined
  /** Ends the rename being typed (saving it or not). */
  private endRename: ((save: boolean) => void) | undefined
  /** What looks at the tab now. */
  private readonly lookers = new Set<'pointer' | 'focus'>()

  constructor(host: PaneTabHost) {
    this.host = host
    this.element.className = 'tether-tab'
    const extEmblems = sign('ext-emblems')
    extEmblems.hidden = true // hidden while empty: no gap
    this.emblems = extEmblems
    // The seal is the badge on the corner of the icon: out of the line's flow, so the marks and the × never move for it.
    const lead = sign('lead')
    lead.append(this.kind, this.seal)
    this.element.append(lead, this.text, extEmblems)
    this.element.addEventListener('contextmenu', ev => {
      ev.preventDefault(); ev.stopPropagation()
      if (this.id !== undefined) host.showMenu(this.id, ev.clientX, ev.clientY)
    })
    this.element.addEventListener('pointerenter', () => this.lookBy('pointer', true))
    this.element.addEventListener('pointerleave', () => this.lookBy('pointer', false))
    tabOf.set(this.element, this)
    followFocus()
    // The middle button closes the tab as the menu's "Fechar" does; pressing it must not start the browser's autoscroll.
    this.element.addEventListener('mousedown', ev => { if (middleClosesTab(ev.button, true)) ev.preventDefault() })
    this.element.addEventListener('auxclick', ev => {
      if (!middleClosesTab(ev.button, true) || this.id === undefined) return
      ev.preventDefault(); ev.stopPropagation()
      host.closeFromMenu(this.id)
    })
    this.closeButton.className = 'close'
    this.closeButton.append(icon('x'))
    // Pressing the × neither activates nor drags the tab.
    this.closeButton.addEventListener('pointerdown', ev => ev.stopPropagation())
    this.closeButton.addEventListener('click', ev => { ev.stopPropagation(); this.life.close(id => host.close(id)) })
    this.seal.addEventListener('click', () => { if (this.id !== undefined) host.activateSeals(this.id) })
    this.menuButton.className = 'tab-menu'
    this.menuButton.type = 'button'
    this.menuButton.title = TAB_MENU_LABEL
    this.menuButton.setAttribute('aria-label', TAB_MENU_LABEL)
    this.menuButton.append(icon('dots-three'))
    // Pressing the "⋯" neither activates nor drags the bar.
    this.menuButton.addEventListener('pointerdown', ev => ev.stopPropagation())
    this.menuButton.addEventListener('click', ev => {
      ev.stopPropagation()
      const r = this.menuButton.getBoundingClientRect()
      if (this.id !== undefined) host.showMenu(this.id, r.left, r.bottom + 2)
    })
    this.element.addEventListener('dblclick', ev => { if (this.startRename()) { ev.preventDefault(); ev.stopPropagation() } })
    this.life = new TabLife({ mount: pane => this.mount(pane), paint: plan => this.paint(plan) }, pane => host.factsOf(pane))
  }

  get id(): string | undefined { return this.life.id }

  /** The icon the tab shows, for a list that names the pane (the strip's "+N"). */
  get icon(): IconName | undefined { return this.life.plan ? iconName(this.life.plan.icon) : undefined }

  /** `api.title` is not set yet here (dockview sets it right after): the title comes in the parameters, then by its event. */
  init(params: TabPartInitParameters): void {
    const pane: PaneTabPane = { id: params.api.id, title: params.api.title ?? params.title, params: params.params ?? {} }
    const type = this.host.typeOf(pane) ?? { id: 'unknown', icon: 'question' }
    this.life.init(type, pane, listener => params.api.onDidTitleChange(listener))
  }

  /** dockview: the pane's params changed (all of them, as they are now). */
  update(event: { params: Record<string, unknown> }): void { this.life.setParams(event.params) }

  refresh(): void { this.life.refresh() }

  dispose(): void { this.life.dispose() }

  /** The pointer or the keyboard's focus came or left; the tab is looked at while either is on it. */
  lookBy(by: 'pointer' | 'focus', on: boolean): void {
    if (on) this.lookers.add(by); else this.lookers.delete(by)
    this.life.look(this.lookers.size > 0)
  }

  /** Whether `startRename` would have a field to open (or it is open); changes nothing. */
  canRename(): boolean {
    const id = this.id
    return id !== undefined && (!!this.endRename || this.life.spec?.rename?.begin(id) !== undefined)
  }

  /**
   * Inline rename: an input takes the title's place. Enter saves, Esc cancels, leaving the field saves. It swallows pointer
   * and key events, so dockview does not drag the tab and the app's shortcuts stay quiet. False when the type has no rename.
   */
  startRename(): boolean {
    const id = this.id
    const rename = this.life.spec?.rename
    if (id === undefined || !rename) return false
    if (this.endRename) return true
    const from = rename.begin(id)
    if (!from) return false
    const input = document.createElement('input')
    input.className = 'rename'
    input.type = 'text'
    input.value = from.value
    if (from.placeholder) input.placeholder = from.placeholder
    input.title = from.hint ?? 'Enter salva, Esc cancela'
    input.setAttribute('aria-label', from.aria)
    this.endRename = save => {
      this.endRename = undefined
      const value = renamed(from, input.value, save)
      input.replaceWith(this.text)
      if (value !== undefined) rename.commit(id, value)
    }
    for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick'] as const) input.addEventListener(type, ev => ev.stopPropagation())
    input.addEventListener('keydown', ev => {
      ev.stopPropagation()
      if (ev.key === 'Enter') { ev.preventDefault(); this.endRename?.(true) }
      else if (ev.key === 'Escape') { ev.preventDefault(); this.endRename?.(false) }
    })
    input.addEventListener('blur', () => this.endRename?.(true))
    this.text.replaceWith(input)
    input.focus()
    if (from.select) input.setSelectionRange(...from.select); else input.select()
    return true
  }

  private mount(pane: PaneTabPane): () => void {
    // How the strip (tab-strip.ts) and the painter of the extensions' emblems find the pane of a tab, with a slot or not.
    this.element.dataset.slot = pane.id
    const unmount = mountTabEmblem(this.kind, pane)
    return () => { this.endRename?.(false); this.lookers.clear(); unmount() }
  }

  private paint(plan: TabPlan): void {
    const el = this.element
    setAttr(el, 'data-pane-type', plan.type)
    setAttr(el, 'data-muted', plan.muted ? 'true' : undefined)
    setAttr(el, 'data-spied', plan.marks.some(m => m.kind === 'lent') ? 'true' : undefined)
    // Empty rather than absent: the strip observes it, and measures again for the "+N".
    if (el.dataset.attention !== plan.level) el.dataset.attention = plan.level
    setAttr(el, 'title', plan.tooltip)
    this.paintIcon(plan)
    if (this.id !== undefined) setTabLetter(this.id, plan.letter)
    setText(this.text, plan.title)
    this.paintSeal(plan)
    this.place([...this.paintMarks(plan), ...this.paintStatus(plan), ...this.paintEnd(plan)])
  }

  private paintIcon(plan: TabPlan): void {
    if (!plan.image || plan.image === this.failedImage) { setIcon(this.kind, iconName(plan.icon)); return }
    if (!this.image) {
      const img = this.image = document.createElement('img')
      img.alt = ''
      img.addEventListener('error', () => {
        const now = this.life.plan
        if (!now?.image || img.getAttribute('src') !== now.image) return // an older image
        this.failedImage = now.image
        this.paintIcon(now)
      })
    }
    setAttr(this.image, 'src', plan.image)
    if (this.kind.firstChild === this.image) return
    this.kind.replaceChildren(this.image)
    delete this.kind.dataset.icon // setIcon's "already there"
  }

  private paintSeal({ seal }: TabPlan): void {
    setClass(this.seal, seal.kind ? `attn ${seal.kind}` : 'attn')
    const mark = seal.kind === 'done' || seal.kind === 'waiting' ? 'attention' : seal.kind
    if (this.seal.dataset.mark !== mark) this.seal.dataset.mark = mark
    setVar(this.seal, '--attn-hue', seal.hue === undefined ? '' : String(seal.hue))
    named(this.seal, seal.tip)
  }

  private paintMarks(plan: TabPlan): HTMLElement[] {
    const kinds = new Set<string>(plan.marks.map(m => m.kind))
    for (const kind of [...this.marks.keys()]) if (!kinds.has(kind)) this.marks.delete(kind)
    return plan.marks.map(m => {
      let view = this.marks.get(m.kind)
      if (!view) this.marks.set(m.kind, view = createMark(m.kind))
      const key = JSON.stringify(m)
      if (view.key !== key) { view.key = key; view.paint(m) }
      return view.element
    })
  }

  private paintStatus({ status }: TabPlan): HTMLElement[] {
    if (!status) return []
    const glyph = STATUS_GLYPH[status.kind]
    setIcon(this.dot, glyph ?? 'circle-fill')
    // The strip observes `data-glyph`: a pane that fell asleep or woke goes to the moon or comes back.
    if ((this.dot.dataset.glyph ?? '') !== (glyph ?? '')) this.dot.dataset.glyph = glyph ?? ''
    setClass(this.dot, `dot ${status.kind}`)
    named(this.dot, status.tip, status.tip || STATUS_NAME[status.kind])
    return [this.dot]
  }

  private paintEnd(plan: TabPlan): HTMLElement[] {
    const out: HTMLElement[] = []
    if (plan.fixed) { named(this.pin, plan.fixed.tip); out.push(this.pin) }
    out.push(this.menuButton)
    if (plan.close) {
      setAttr(this.closeButton, 'title', plan.close.label)
      setAttr(this.closeButton, 'aria-label', plan.close.aria)
      out.push(this.closeButton)
    }
    return out
  }

  /** Puts `nodes` after the emblems, in order, touching only what came, went or moved (the × keeps the focus and the hover). */
  private place(nodes: readonly HTMLElement[]): void {
    const keep = new Set<Element>(nodes)
    for (let el = this.emblems.nextElementSibling; el;) {
      const next = el.nextElementSibling
      if (!keep.has(el)) el.remove()
      el = next
    }
    let at = this.emblems.nextElementSibling
    for (const node of nodes) {
      if (node === at) at = at.nextElementSibling
      else this.element.insertBefore(node, at)
    }
  }
}
