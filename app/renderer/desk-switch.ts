// The desk switcher in the middle of the toolbar (the "capsule"): the fixed "⚡ Gaveta" pill (#btn-drawer, wired
// by the host), a divider, one segment per visible desk, and one fixed "+N" at the right listing the desks that
// do not fit. An inactive segment is the name in the desk's colour; the active one is filled with it.
//
// Click switches; double-click renames in place; right-click opens the desk's menu (built by the host). The
// switcher owns no desk state: the host calls `render` with the row as it is. It does own which desks are
// visible (desk-switch-rules.ts: whole names while they fit, the active desk never hidden, MRU on the "+N").
//
// Fitting is measured: each segment's natural width comes from an invisible copy of the row (.desk-measure),
// and the room is the toolbar minus twice the WIDER side (the capsule sits on the window's true centre, so it
// may only grow as far as the wider side lets it on both sides). A ResizeObserver watches the toolbar and its
// two sides only, never the capsule, and lays out in the next frame: repainting the capsule cannot re-trigger it.
//
// System desks (declared by extensions, outside the queue) and the panes extensions pin get a pill each, right after the
// Gaveta's and with the same look: a click always goes there, the lit one is aria-current (system-pill-rules.ts). They are not segments: no rename,
// no drag, no number, not part of the fitting; their width only counts as capsule chrome.
//
// Keyboard and a11y: the row is a tablist with a roving tabindex (the active tab is the Tab stop); Left/Right/
// Home/End move the focus, Enter/Space switch, Shift+F10 or the menu key open the desk's menu, Down on the "+N"
// opens its menu, Shift+Left/Right/Home/End move the desk itself in the queue. When the capsule is repainted with focus inside it, the focus follows the same desk. A reorder
// (the "+N" swapping who is visible) slides the surviving segments to their new places (FLIP, 320 ms) unless
// the person asked for reduced motion.
import { DESK_HUES, deskTokens, type DeskHue, type DeskInfo, MAX_DESK_NAME } from './desks.ts'
import { fitCapsule, measureKey, overflowDesks, overflowRows, paintKey, pickFromOverflow, structureKey, touchUsed, type LastUsed, type OverflowRow, type OverflowSeal, type SegView } from './desk-switch-rules.ts'
import { ICON_NAMES, icon, type IconName } from './icons.ts'
import { pillMark, type Badge } from './seal-rules.ts'
import { deskSeals, type PlacedSeal } from './door/desk-seal-rules.ts'
import { OwnerCard, ownerEmblem, ownerKey, type DeskOwner } from './desk-owner.ts'
import { clampDragX, dragTargetIndex, fullIndexAfterDrop, passedThreshold } from './desk-drag-rules.ts'
import { offers } from './afar-offer.ts'
import { hostPopup, type HostedPopup } from './phone-popup.ts'

/**
 * A desk's seal as the pill draws it: the glyph in a round chip, the label beside it, the hue, dashed when struck (door.css
 * `.desk-seal`). The pill and the "+N" menu draw the same node; the pill adds its click and hides it from the reader (its own
 * label speaks), the menu names it by its tooltip. `mark` takes the glyph's place (an owner with no engine to show).
 */
export function sealNode(seal: OverflowSeal, mark?: HTMLElement): HTMLElement {
  const el = document.createElement('span')
  el.className = `desk-seal${seal.hue === undefined ? '' : ' hued'}${seal.label ? ' labeled' : ''}${seal.variant === 'struck' ? ' struck' : ''}`
  if (seal.hue !== undefined) el.style.setProperty('--seal-hue', String(seal.hue))
  if (mark) el.append(mark)
  else if ((ICON_NAMES as readonly string[]).includes(seal.icon)) el.append(icon(seal.icon as IconName))
  if (seal.label) { const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = seal.label; el.append(nm) }
  return el
}

/** What a desk's badge says: how many panes finished (done) or wait for the user (waiting). */
import { markAttention, type DeskMark } from './desk-mark.ts'
export interface DeskAttention { done: number; waiting: number; lines?: string[] }

export interface DeskSwitchHost {
  switchTo(id: string): void
  /** The "+" at the end of the capsule: a new desk, straight away, which becomes the active one. */
  create(): void
  rename(id: string, name: string): void
  recolor(id: string, color: DeskHue): void
  menu(id: string, x: number, y: number): void
  /** The "+N" menu: one entry per hidden desk; `pick` switches to it. */
  overflowMenu(entries: OverflowRow[], x: number, y: number, pick: (id: string) => void, opener: HTMLElement): void
  /** The moon closing the desks: one entry per hibernated desk; `wake` wakes it and switches to it. */
  sleepMenu(entries: { id: string; name: string }[], x: number, y: number, wake: (id: string) => void, opener: HTMLElement): void
  /** Hint shown in a segment's tooltip ("Ctrl+1"). */
  hint(position: number): string
  /** The agent a seal stands for (DeskSeal.agent), as the app knows it now; `name` is the seal's label. */
  owner(slotId: string, name: string | undefined): DeskOwner
  /** A fixed pill (a system desk's or a pinned pane's): goes there, also when already there. */
  goToPill(id: string): void
  /** The capsule's own options menu (the "⋯" at its end). */
  optionsMenu(x: number, y: number, opener: HTMLElement): void
  /** Moves a desk to `to`, an index in the FULL queue (hidden desks count). */
  move(id: string, to: number): void
  /** The pane whose tab is being dragged (dockview's transfer), or undefined when the drag is no pane's. */
  draggedPane?(): string | undefined
  /** A pane's tab dropped on desk `deskId`'s segment (desk-pane-drop-rules.ts): opens "Mover…" with that desk in focus. */
  dropPane?(slotId: string, deskId: string): void
}

/** Breathing room between the capsule and each side, px. */
const SIDE_MARGIN = 12
/** Duration of the reorder animation, ms. */
const FLIP_MS = 320
/** A touch must rest this long before it can start a drag, ms. */
const TOUCH_HOLD_MS = 300

/** State of a press on a segment, from pointerdown until it ends. */
interface Press {
  id: string; seg: HTMLElement; pointerId: number; x0: number; y0: number
  armed: boolean; timer: number
  /** Set once the drag started: resting centres and the dragged segment's geometry. */
  drag?: { els: HTMLElement[]; centers: number[]; from: number; to: number; step: number; min: number; max: number; lo: number; hi: number; center0: number }
}

/** What a fixed pill (a system desk's or a pinned pane's) shows. */
export interface SystemPill { id: string; title: string; /** The pill is a desk (not a pinned pane): a tab dropped on it goes there. */ desk?: boolean; icon?: IconName; active: boolean; hint?: string; attention?: DeskAttention; badge?: Badge }

export class DeskSwitch {
  readonly element: HTMLElement
  private readonly host: DeskSwitchHost
  private readonly segs: HTMLElement
  private readonly more: HTMLButtonElement
  private readonly add: HTMLButtonElement
  private readonly sleep: HTMLButtonElement
  private readonly options: HTMLButtonElement
  private readonly measure: HTMLElement
  private readonly bar: HTMLElement
  private readonly sides: readonly HTMLElement[]
  private desks: readonly DeskInfo[] = []
  private active = ''
  private mark: (deskId: string) => DeskMark = () => ''
  private readonly card = new OwnerCard()
  private attention = (deskId: string): DeskAttention => markAttention(this.mark(deskId))
  private visible: string[] = []
  private lastUsed: LastUsed = {}
  private renaming: string | undefined
  private dragging: string | undefined
  private press: Press | undefined
  private swallowClick = false
  /** The segment lit by a pane's tab dragged over it. */
  private dropSeg: HTMLElement | undefined
  private frame = 0
  /** Keys of what the last passes left on screen (desk-switch-rules.ts): equal keys skip the reads and the writes. */
  private sKey: string | undefined
  private mKey: string | undefined
  private pKey: string | undefined
  private moreKey: string | undefined
  private sleepKey: string | undefined
  private sysKey: string | undefined

  constructor(element: HTMLElement, bar: HTMLElement, sides: readonly HTMLElement[], host: DeskSwitchHost) {
    this.element = element
    this.host = host
    this.bar = bar
    this.sides = sides
    this.segs = document.createElement('div')
    this.segs.className = 'desk-segs'
    this.segs.setAttribute('role', 'tablist')
    this.segs.setAttribute('aria-label', 'Mesas')
    this.segs.addEventListener('keydown', ev => this.onSegKey(ev))
    // A pane's tab dragged over a desk's segment: the segment lights up and takes the drop. Delegated on the row (the
    // segments are rebuilt on every layout); a dragover only finds the segment and toggles one class, it reads no geometry.
    // Every desk the capsule shows takes the drop, whichever row draws it (queue segment, ⚡, a system desk's pill): each one
    // carries `data-drop-desk`, so the listeners sit on the capsule itself.
    element.addEventListener('dragover', ev => this.onPaneDragOver(ev))
    element.addEventListener('dragleave',ev => { if (!this.dropSeg?.contains(ev.relatedTarget as Node | null)) this.lightDrop(undefined) })
    element.addEventListener('drop', ev => this.onPaneDrop(ev))
    this.more = document.createElement('button')
    this.more.type = 'button'
    this.more.className = 'seg desk-more'
    this.more.setAttribute('aria-haspopup', 'menu')
    this.more.setAttribute('aria-expanded', 'false')
    this.more.hidden = true
    this.more.addEventListener('mousedown', ev => ev.preventDefault())
    this.more.addEventListener('click', ev => { ev.stopPropagation(); this.openOverflow() })
    this.more.addEventListener('keydown', ev => { if (ev.key === 'ArrowDown') { ev.preventDefault(); this.openOverflow() } })
    this.add = document.createElement('button')
    this.add.type = 'button'
    this.add.className = 'seg desk-add'
    this.add.title = 'Nova mesa'
    this.add.setAttribute('aria-label', 'Nova mesa')
    this.add.append(icon('plus'))
    this.add.hidden = !offers('desk.new')
    this.add.addEventListener('mousedown', ev => ev.preventDefault())
    this.add.addEventListener('click', ev => { ev.stopPropagation(); this.host.create() })
    this.sleep = document.createElement('button')
    this.sleep.type = 'button'
    this.sleep.className = 'seg desk-sleep'
    this.sleep.setAttribute('aria-haspopup', 'menu')
    this.sleep.hidden = true
    this.sleep.addEventListener('mousedown', ev => ev.preventDefault())
    this.sleep.addEventListener('click', ev => { ev.stopPropagation(); this.openSleep() })
    this.options = document.createElement('button')
    this.options.type = 'button'
    this.options.className = 'seg desk-options'
    this.options.title = 'Opções da barra de mesas'
    this.options.setAttribute('aria-label', 'Opções da barra de mesas')
    this.options.setAttribute('aria-haspopup', 'menu')
    this.options.setAttribute('aria-expanded', 'false')
    this.options.append(icon('dots-three'))
    this.options.addEventListener('mousedown', ev => ev.preventDefault())
    this.options.addEventListener('click', ev => {
      ev.stopPropagation()
      const r = this.options.getBoundingClientRect()
      this.host.optionsMenu(r.left, r.bottom + 4, this.options)
    })
    this.measure = document.createElement('div')
    this.measure.className = 'desk-measure'
    this.measure.setAttribute('aria-hidden', 'true')
    // The moon closes the desks; the same divider as after the special pills (index.html .sw-div) opens the fixed
    // actions "+" and "⋯". The divider stays when the moon is hidden, and room() counts it as chrome.
    const actionsDiv = document.createElement('span')
    actionsDiv.className = 'sw-div'
    actionsDiv.setAttribute('aria-hidden', 'true')
    element.append(this.segs, this.more, this.sleep, actionsDiv, this.add, this.options, this.measure)
    // An extension put or took away a seal (door/desk-seal-rules.ts): the widths may change, so it paints like a mark that changed.
    deskSeals.onChange(() => { if (this.sKey !== undefined) this.render(this.desks, this.active, this.mark) })
    const ro = new ResizeObserver(() => this.schedule())
    ro.observe(bar)
    for (const s of sides) ro.observe(s)
    // The drawers' ⚡ (one, or one per drawer in use) come and go and the open one is pressed: their width is capsule chrome, fit again.
    const drawers = element.querySelector('#drawer-split')
    if (drawers) new MutationObserver(() => this.schedule()).observe(drawers, { childList: true, attributes: true, attributeFilter: ['aria-pressed'], subtree: true })
    // The agent desks' place after them (ui.desks.agent.mount) is chrome too.
    const agentSlot = element.querySelector('#agent-desk-slot')
    if (agentSlot) new MutationObserver(() => this.schedule()).observe(agentSlot, { childList: true, attributes: true, attributeFilter: ['aria-pressed', 'hidden'], subtree: true })
  }

  render(desks: readonly DeskInfo[], active: string, mark: (deskId: string) => DeskMark): void {
    if (active !== this.active) this.lastUsed = touchUsed(this.lastUsed, active)
    this.desks = desks
    this.active = active
    this.mark = mark
    if (this.renaming || this.dragging) return // the input in a segment is being edited: repainting would drop it
    const sKey = structureKey(desks, active)
    // Same desks, same active one: only the marks may have changed (a daemon state event, a seal).
    if (sKey === this.sKey && this.mKey !== undefined) { this.refreshMarks(); return }
    this.sKey = sKey
    this.layout()
  }

  /** The capsule's chrome changed outside it (a CSS toggle): the next pass measures and fits again. */
  invalidate(): void {
    this.sKey = undefined
    this.mKey = undefined
    this.pKey = undefined
  }

  /**
   * Marks only. Same widths: the fit cannot change, so the segments are repainted only when what they show changed, and
   * nothing is read (reading geometry here would force a synchronous layout of the whole window on every state event).
   * Different widths (a badge or busy dot came or went): fitted again in the next frame, once for every change in it.
   */
  private refreshMarks(): void {
    const views = this.views()
    if (this.measureSig(views) !== this.mKey) { this.schedule(); return }
    this.paintSegs(views)
    this.paintMore(views)
  }

  /** Paints the fixed pills after the Gaveta's (and after the agent desks' place). Without any, the capsule is exactly what it was. */
  renderSystem(pills: readonly SystemPill[]): void {
    const anchor = this.element.querySelector('#agent-desk-slot') ?? this.element.querySelector('#drawer-split')
    const sysKey = JSON.stringify([!!anchor, pills])
    // The same pills (the common case: a state event repaints the whole strip): nothing to rebuild, no room to re-measure.
    if (sysKey === this.sysKey) return
    this.sysKey = sysKey
    this.element.querySelectorAll('.seg.sys').forEach(el => el.remove())
    if (!anchor) return
    let after: Element = anchor
    for (const p of pills) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'seg gav sys'
      b.dataset.system = p.id
      if (p.desk) b.dataset.dropDesk = p.id
      b.setAttribute('aria-current', String(p.active))
      b.title = `${p.title}${p.hint ? ` (${p.hint})` : ''}${p.active ? ' — ativa' : ''}`
      b.setAttribute('aria-label', p.title) // the name may be hidden (icon-only pills): it stays for the screen reader
      let glyph: SVGSVGElement
      try { glyph = icon(p.icon ?? 'cards') } catch { glyph = icon('cards') } // an unknown icon name must not take the capsule down
      const name = document.createElement('span'); name.className = 'pill-name'; name.textContent = p.title
      b.append(glyph, name)
      const mark = pillMark(p.attention, p.badge)
      if (mark) {
        const el = document.createElement('span')
        el.className = `cnt sys-badge ${mark.tone}${mark.text ? '' : ' pip'}`
        el.textContent = mark.text
        b.append(el)
        b.title += mark.lines.map(l => `\n${l}`).join('')
      }
      b.addEventListener('mousedown', ev => ev.preventDefault())
      b.addEventListener('click', ev => { ev.stopPropagation(); this.host.goToPill(p.id) })
      after.after(b)
      after = b
    }
    this.schedule()
  }

  /** What the capsule shows now (test hook). */
  state(): { visible: string[]; hidden: string[]; active: string } {
    const order = this.awake.map(d => d.id)
    return { visible: [...this.visible], hidden: overflowDesks(order, this.visible), active: this.active }
  }

  private schedule(): void {
    if (this.frame) return
    this.frame = requestAnimationFrame(() => { this.frame = 0; if (!this.renaming && !this.dragging) this.layout() })
  }

  /** Each awake desk with its mark, read once per pass (the host's mark walks every pane of the desk). */
  private views(): SegView[] {
    return this.awake.map(d => {
      const m = this.mark(d.id)
      const a: DeskAttention = typeof m === 'object' ? m.attention : { done: 0, waiting: 0 }
      return { id: d.id, name: d.name, color: d.color, active: d.id === this.active, ...(d.default ? { isDefault: true } : {}), done: a.done, waiting: a.waiting, busy: m === 'busy' || (typeof m === 'object' && m.busy === true), lines: a.lines ?? [], ...(typeof m === 'object' && m.routedHue !== undefined ? { routedHue: m.routedHue } : {}) }
    })
  }

  /**
   * Measures every segment's natural width, decides who is visible, and paints. Every geometry read comes before this
   * pass writes anything but the hidden measuring copy, so the pass costs two layouts (three when the row moved), not one
   * per read.
   */
  private layout(): void {
    this.sKey = structureKey(this.desks, this.active)
    const order = this.awake.map(d => d.id)
    const views = this.views()
    this.paintSleep()
    const before = this.segRects()
    // The room under both looks of the fixed pills, read back to back (no repaint in between that depends on the result).
    this.element.classList.remove('pills-compact')
    const avail = this.room()
    this.element.classList.add('pills-compact')
    const availCompact = this.room()
    this.element.classList.remove('pills-compact')
    this.measure.replaceChildren(...this.awake.map((d, i) => this.segment(d, i, true, views[i]!)))
    const probe = document.createElement('span')
    probe.className = 'seg desk-more'
    probe.textContent = `+${Math.max(order.length, 10)}`
    this.measure.append(probe)
    const widths: Record<string, number> = {}
    for (const el of this.measure.querySelectorAll<HTMLElement>('.seg[data-desk]')) widths[el.dataset.desk!] = Math.ceil(el.getBoundingClientRect().width)
    const plusWidth = Math.ceil(probe.getBoundingClientRect().width)
    // Hidden window (nothing laid out): the widths are not real, so the next pass measures again.
    this.mKey = avail === undefined ? undefined : this.measureSig(views)
    if (avail === undefined || availCompact === undefined) {
      this.visible = order.filter(id => this.visible.includes(id) || id === this.active)
    } else {
      const fit = fitCapsule({ order, active: this.active, visible: this.visible.filter(id => order.includes(id)), widths, avail, availCompact, plusWidth, gap: this.gap(), lastUsed: this.lastUsed })
      this.visible = fit.visible
      this.element.classList.toggle('pills-compact', fit.compactPills)
    }
    if (this.visible.length === 0) this.visible = [...order]
    this.measure.replaceChildren()
    if (this.paintSegs(views)) this.flip(before)
    this.paintMore(views)
  }

  /** Repaints the visible segments when what they show changed; true when it wrote. */
  private paintSegs(views: readonly SegView[]): boolean {
    const hints = views.map((_, i) => i < 9 ? this.host.hint(i + 1) : '')
    const owners = this.visible.flatMap(id => deskSeals.of(id).flatMap(({ seal }) => seal.agent ? [ownerKey(this.host.owner(seal.agent, seal.label))] : []))
    const pKey = `${paintKey(this.visible, views, hints)}|${deskSeals.signature}|${owners.join()}`
    if (pKey === this.pKey && this.segs.childElementCount === this.visible.length) return false
    this.pKey = pKey
    const shown = new Set(this.visible)
    const active = this.segs.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined
    const focused = active?.dataset.desk
    const focusedOwner = active?.dataset.ownerOf
    const open = this.card.desk
    this.card.hide()
    this.segs.replaceChildren(...this.awake.flatMap((d, i) => shown.has(d.id) ? [this.segment(d, i, false, views[i]!, hints[i]!)] : []))
    if (focused) this.segs.querySelector<HTMLElement>(`.seg[data-desk="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true })
    // The repaint replaced the emblem that had the focus or the open card: both follow the desk (focusing opens the card).
    const emblem = (desk: string): HTMLElement | null => this.segs.querySelector<HTMLElement>(`[data-owner-of="${CSS.escape(desk)}"]`)
    if (focusedOwner) emblem(focusedOwner)?.focus({ preventScroll: true })
    if (open && open !== this.card.desk) emblem(open)?.dispatchEvent(new MouseEvent('mouseenter'))
    return true
  }

  /** The "+N": how many desks it lists and whether one of them asks for attention. Writes only on a change. */
  private paintMore(views: readonly SegView[]): void {
    const hidden = overflowDesks(views.map(v => v.id), this.visible)
    const byId = new Map(views.map(v => [v.id, v]))
    const waiting = hidden.reduce((n, id) => { const v = byId.get(id); return n + (v ? v.done + v.waiting : 0) }, 0)
    const moreKey = `${hidden.length}/${waiting}`
    if (moreKey === this.moreKey) return
    this.moreKey = moreKey
    this.more.hidden = hidden.length === 0
    this.more.replaceChildren(document.createTextNode(`+${hidden.length}`))
    if (waiting > 0) { const dot = document.createElement('span'); dot.className = 'more-dot'; this.more.append(dot) }
    this.more.title = `Mais ${hidden.length === 1 ? '1 mesa' : `${hidden.length} mesas`}${waiting > 0 ? ` (${waiting} com atenção)` : ''}`
    this.more.setAttribute('aria-label', this.more.title)
  }

  /** What changes a segment's width: the marks, and the seals of the desks (a seal adds a glyph). */
  private measureSig(views: readonly SegView[]): string { return `${measureKey(views)}|${deskSeals.signature}` }

  /** Room for the segments and the "+N", px; undefined when the toolbar is not laid out (hidden window). */
  private room(): number | undefined {
    const barStyle = getComputedStyle(this.bar)
    const inner = this.bar.clientWidth - parseFloat(barStyle.paddingLeft) - parseFloat(barStyle.paddingRight)
    if (inner <= 0) return undefined
    const side = Math.max(...this.sides.map(s => s.getBoundingClientRect().width))
    // The capsule's own chrome: its padding, the pill, the divider, and the gaps between them.
    const cs = getComputedStyle(this.element)
    let chrome = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)
    const gap = this.gap()
    for (const el of this.element.children) {
      if (el === this.segs || el === this.more || el === this.measure) continue
      chrome += (el as HTMLElement).getBoundingClientRect().width + gap
    }
    chrome += gap // between the segments and the "+N"
    return inner - 2 * (side + SIDE_MARGIN) - chrome
  }

  private gap(): number {
    return parseFloat(getComputedStyle(this.element).columnGap) || 0
  }

  /** The desk segment under a drag event, when the drag is a pane's tab. */
  private paneDropTarget(ev: DragEvent): { seg: HTMLElement; deskId: string; pane: string } | undefined {
    const seg = (ev.target as Element | null)?.closest?.<HTMLElement>('.seg[data-drop-desk]')
    const deskId = seg?.dataset.dropDesk
    if (!seg || !deskId || !this.element.contains(seg)) return undefined
    const pane = this.host.draggedPane?.()
    return pane ? { seg, deskId, pane } : undefined
  }

  private lightDrop(seg: HTMLElement | undefined): void {
    if (seg === this.dropSeg) return
    this.dropSeg?.classList.remove('pane-drop')
    this.dropSeg = seg
    seg?.classList.add('pane-drop')
  }

  private onPaneDragOver(ev: DragEvent): void {
    const t = this.paneDropTarget(ev)
    if (!t) { this.lightDrop(undefined); return }
    ev.preventDefault() // accepts the drop
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move'
    this.lightDrop(t.seg)
  }

  private onPaneDrop(ev: DragEvent): void {
    const t = this.paneDropTarget(ev)
    this.lightDrop(undefined)
    if (!t) return
    ev.preventDefault()
    ev.stopPropagation()
    this.host.dropPane?.(t.pane, t.deskId)
  }

  private segment(d: DeskInfo, index: number, measuring: boolean, v: SegView, hint = ''): HTMLElement {
    const active = d.id === this.active
    const seg = document.createElement('div')
    seg.className = 'seg'
    seg.classList.toggle('on', active)
    seg.dataset.desk = d.id
    seg.dataset.dropDesk = d.id
    const t = deskTokens(d.color)
    seg.style.setProperty('--seg-fill', t.fill)
    seg.style.setProperty('--seg-fg', t.foreground)
    seg.style.setProperty('--seg-text', t.text)
    const name = document.createElement('span'); name.className = 'seg-name'; name.textContent = d.name
    seg.append(name)
    if (d.default) {
      const star = icon('star-fill')
      star.classList.add('desk-default')
      seg.append(star)
    }
    const seals = deskSeals.of(d.id)
    const state = v.done + v.waiting > 0 ? undefined : v.busy ? 'busy' as const : 'idle' as const
    for (const p of seals) seg.append(p.seal.agent ? this.ownerGlyph(p, d, state, measuring) : this.sealGlyph(p, d.id, measuring))
    const att = v
    const total = att.done + att.waiting
    if (total > 0) {
      const badge = document.createElement('span')
      badge.className = `cnt desk-badge ${att.waiting > 0 ? 'waiting' : 'done'}`
      badge.textContent = String(total)
      seg.append(badge)
    } else if (v.busy && !seals.some(p => p.seal.agent)) { // the owner's emblem carries this dot on its corner
      const dot = document.createElement('span')
      dot.className = 'busy-dot'
      dot.setAttribute('aria-label', 'em andamento')
      seg.append(dot)
    }
    if (v.routedHue !== undefined) {
      const dia = document.createElement('span')
      dia.className = 'desk-routed'
      dia.style.setProperty('--attn-hue', String(v.routedHue))
      dia.setAttribute('aria-label', 'tem guia esperando um agente')
      seg.append(dia)
    }
    if (measuring) return seg
    seg.setAttribute('role', 'tab')
    seg.setAttribute('aria-selected', String(active))
    seg.tabIndex = active ? 0 : -1
    seg.setAttribute('aria-label', `${d.name}${d.default ? ', mesa padrão' : ''}${total === 0 ? '' : `, ${total} com atenção`}`)
    const go = index < 9 ? ` (${hint})` : ''
    const what = total === 0 ? (v.busy ? '\nEm andamento' : '') : `${att.lines.map(l => `\n${l}`).join('')}\n${[att.waiting ? `${att.waiting} esperando você` : '', att.done ? `${att.done} terminou` : ''].filter(Boolean).join(', ')}`
    const sealLines = seals.map(p => p.seal.tooltip).filter(Boolean).map(l => `\n${l}`).join('')
    const routedLine = v.routedHue !== undefined ? '\nTem guia esperando um agente' : ''
    seg.title = `${d.name}${d.default ? ' · padrão' : ''}${go}${what}${routedLine}${sealLines}\nDuplo clique renomeia; clique direito: mais opções. Arraste para reordenar.`
    seg.addEventListener('mousedown', ev => { if (ev.button === 0 && !(ev.target as Element).closest('input')) ev.preventDefault() })
    seg.addEventListener('click', () => { if (this.swallowClick) return; this.host.switchTo(d.id) })
    seg.addEventListener('dblclick', ev => { ev.preventDefault(); if (this.swallowClick) return; this.startRename(d.id) })
    seg.addEventListener('pointerdown', ev => this.pressStart(ev, d.id, seg))
    seg.addEventListener('pointermove', ev => this.pressMove(ev))
    seg.addEventListener('pointerup', ev => this.pressEnd(ev, true))
    seg.addEventListener('pointercancel', ev => this.pressEnd(ev, false))
    seg.addEventListener('contextmenu', ev => { ev.preventDefault(); ev.stopPropagation(); this.card.hide(); this.host.menu(d.id, ev.clientX, ev.clientY) })
    return seg
  }

  /**
   * An extension's seal on a pill: a small glyph, with the label beside it when there is one, in the seal's hue (its tooltip joins
   * the pill's own). Not a count, never orange. 'struck' draws it dashed and struck through. With `onActivate` a click on the seal
   * is the extension's (the handler in force at the click), not the pill's: it neither shows the desk nor starts a drag.
   */
  private sealGlyph({ ext, seal }: PlacedSeal, deskId: string, measuring: boolean, el: HTMLElement = sealNode(seal)): HTMLElement {
    if (seal.onActivate) el.classList.add('act')
    el.dataset.ext = ext
    el.setAttribute('aria-hidden', 'true')
    if (seal.onActivate && !measuring) {
      if (seal.tooltip) el.title = seal.tooltip
      el.addEventListener('pointerdown', ev => ev.stopPropagation())
      el.addEventListener('dblclick', ev => ev.stopPropagation())
      el.addEventListener('click', ev => {
        ev.stopPropagation()
        const now = deskSeals.of(deskId).find(p => p.ext === ext)?.seal.onActivate
        try { now?.() } catch (err) { console.error('desks.setSeal onActivate', err) }
      })
    }
    return el
  }

  /**
   * The seal of an agent that owns the desk: its emblem alone (desk-owner.ts), the same click as any seal, focusable, with
   * the identity card on hover and focus. The right click is the pill's.
   */
  private ownerGlyph(placed: PlacedSeal, d: DeskInfo, state: 'busy' | 'idle' | undefined, measuring: boolean): HTMLElement {
    const { seal } = placed
    const owner = this.host.owner(seal.agent!, seal.label)
    const el = document.createElement('span')
    el.className = `desk-seal agent${seal.variant === 'struck' ? ' struck' : ''}`
    el.append(...ownerEmblem(owner, state))
    this.sealGlyph(placed, d.id, measuring, el)
    if (measuring) return el
    el.title = '' // no native tooltip, the pill's included
    el.removeAttribute('aria-hidden')
    el.setAttribute('role', seal.onActivate ? 'button' : 'img')
    el.setAttribute('aria-label', seal.tooltip)
    el.tabIndex = 0
    el.dataset.ownerOf = d.id
    const show = (): void => {
      if (this.dragging) return
      this.card.show(d.id, el, this.host.owner(seal.agent!, seal.label), { desk: d.name, hint: seal.onActivate ? `Clique para ir para ${owner.identity.name}` : seal.tooltip })
    }
    const hide = (): void => this.card.hide()
    el.addEventListener('mouseenter', show)
    el.addEventListener('focus', show)
    el.addEventListener('mouseleave', hide)
    el.addEventListener('blur', hide)
    el.addEventListener('click', hide)
    el.addEventListener('keydown', ev => {
      if (ev.key === 'Escape') { hide(); return }
      if (ev.key !== 'Enter' && ev.key !== ' ') return
      ev.preventDefault()
      ev.stopPropagation() // not the tablist's Enter
      el.click()
    })
    return el
  }

  /** The desks in the capsule: every queue desk but the hibernated ones (the active desk always shows). */
  private get awake(): readonly DeskInfo[] { return this.desks.filter(d => !d.asleep || d.id === this.active) }

  private get asleep(): readonly DeskInfo[] { return this.desks.filter(d => d.asleep && d.id !== this.active) }

  private paintSleep(): void {
    const n = this.asleep.length
    if (this.sleepKey === String(n)) return // unchanged: no write (it would dirty the layout this pass reads next)
    this.sleepKey = String(n)
    this.sleep.hidden = n === 0 || !offers('desk.wake')
    this.sleep.replaceChildren(icon('moon'), document.createTextNode(String(n)))
    this.sleep.title = n === 1 ? '1 mesa hibernada' : `${n} mesas hibernadas`
    this.sleep.setAttribute('aria-label', this.sleep.title)
  }

  private openSleep(): void {
    const r = this.sleep.getBoundingClientRect()
    this.host.sleepMenu(this.asleep.map(d => ({ id: d.id, name: d.name })), r.left, r.bottom + 4, id => this.host.switchTo(id), this.sleep)
  }

  private openOverflow(): void {
    const order = this.awake.map(d => d.id)
    const hidden = overflowDesks(order, this.visible)
    const r = this.more.getBoundingClientRect()
    const entries = overflowRows(hidden, id => this.desks.find(d => d.id === id)?.name ?? id, id => { const a = this.attention(id); return a.done + a.waiting }, id => deskSeals.of(id).map(p => p.seal))
    this.host.overflowMenu(entries, r.left, r.bottom + 4, id => {
      // The picked desk takes the place of the visible desk used longest ago; the others stay.
      this.visible = pickFromOverflow(order, this.visible, id, this.active, this.lastUsed)
      this.host.switchTo(id)
    }, this.more)
  }

  /** Keys of the tablist: Left/Right/Home/End move the focus, Enter/Space switch, the menu key opens the desk's menu. */
  private onSegKey(ev: KeyboardEvent): void {
    const target = ev.target as HTMLElement
    if (target.closest('input')) return // renaming: the input owns its keys
    const tabs = [...this.segs.querySelectorAll<HTMLElement>('.seg[data-desk]')]
    const i = tabs.indexOf(target.closest<HTMLElement>('.seg[data-desk]')!)
    if (i < 0) return
    if (ev.shiftKey && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight' || ev.key === 'Home' || ev.key === 'End')) {
      // Reorders the focused desk in the full queue; layout() puts the focus back on it after the repaint.
      ev.preventDefault()
      if (!offers('desk.move-left')) return
      const id = tabs[i]!.dataset.desk!
      const at = this.desks.findIndex(d => d.id === id)
      const to = ev.key === 'ArrowLeft' ? at - 1 : ev.key === 'ArrowRight' ? at + 1 : ev.key === 'Home' ? 0 : this.desks.length - 1
      if (at >= 0 && to >= 0 && to < this.desks.length && to !== at) this.host.move(id, to)
      return
    }
    const go = (n: number): void => { ev.preventDefault(); const t = tabs[(n + tabs.length) % tabs.length]; if (t) { for (const s of tabs) s.tabIndex = s === t ? 0 : -1; t.focus() } }
    if (ev.key === 'ArrowRight') go(i + 1)
    else if (ev.key === 'ArrowLeft') go(i - 1)
    else if (ev.key === 'Home') go(0)
    else if (ev.key === 'End') go(tabs.length - 1)
    else if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); this.host.switchTo(tabs[i]!.dataset.desk!) }
    else if (ev.key === 'ContextMenu' || (ev.key === 'F10' && ev.shiftKey)) {
      ev.preventDefault()
      const r = tabs[i]!.getBoundingClientRect()
      this.host.menu(tabs[i]!.dataset.desk!, r.left, r.bottom + 4)
    }
  }

  private pressStart(ev: PointerEvent, id: string, seg: HTMLElement): void {
    if (!offers('desk.move-left')) return
    if (ev.button !== 0 || this.renaming || this.dragging || this.press || (ev.target as Element).closest('input')) return
    const touch = ev.pointerType === 'touch'
    const press: Press = { id, seg, pointerId: ev.pointerId, x0: ev.clientX, y0: ev.clientY, armed: !touch, timer: 0 }
    if (touch) press.timer = window.setTimeout(() => { press.armed = true }, TOUCH_HOLD_MS)
    this.press = press
    try { seg.setPointerCapture(ev.pointerId) } catch { /* the pointer is already gone */ }
  }

  private pressMove(ev: PointerEvent): void {
    const p = this.press
    if (!p || ev.pointerId !== p.pointerId) return
    if (!p.drag) {
      if (!passedThreshold(ev.clientX - p.x0, ev.clientY - p.y0)) return
      if (!p.armed) { this.endPress(p); return } // a touch that moved before resting long enough is not a drag
      if (!this.dragStart(p)) return
    }
    this.dragMove(p, ev.clientX)
  }

  private pressEnd(ev: PointerEvent, commit: boolean): void {
    const p = this.press
    if (!p || ev.pointerId !== p.pointerId) return
    this.finishDrag(p, commit)
  }

  private dragStart(p: Press): boolean {
    const els = [...this.segs.querySelectorAll<HTMLElement>('.seg[data-desk]')]
    const from = els.indexOf(p.seg)
    if (from < 0) { this.endPress(p); return false }
    const rects = els.map(el => el.getBoundingClientRect())
    const row = this.segs.getBoundingClientRect()
    const w = rects[from]!.width
    p.drag = { els, centers: rects.map(r => r.left + r.width / 2), from, to: from, step: w + this.segGap(), min: row.left + w / 2, max: row.right - w / 2, lo: row.left, hi: row.right, center0: rects[from]!.left + w / 2 }
    this.dragging = p.id
    this.swallowClick = true
    p.seg.classList.add('dragging')
    this.segs.classList.add('drag-live')
    document.addEventListener('keydown', this.onDragKey, true)
    return true
  }

  private dragMove(p: Press, clientX: number): void {
    const d = p.drag!
    const raw = d.center0 + (clientX - p.x0)
    const center = clampDragX(raw, d.min, d.max)
    p.seg.style.transform = `translateX(${center - d.center0}px) scale(1.04)`
    // The place follows the unclamped centre (kept inside the row): a segment wider than the first one could never
    // reach that place if the visual clamp, which keeps it inside the capsule, decided.
    d.to = dragTargetIndex(d.centers, d.from, clampDragX(raw, d.lo, d.hi))
    d.els.forEach((el, i) => {
      if (i === d.from) return
      const shift = d.to > d.from && i > d.from && i <= d.to ? -d.step : d.to < d.from && i >= d.to && i < d.from ? d.step : 0
      el.style.transform = shift ? `translateX(${shift}px)` : ''
    })
  }

  private readonly onDragKey = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape' || !this.press?.drag) return
    ev.preventDefault()
    ev.stopPropagation()
    this.finishDrag(this.press, false)
  }

  /** Ends the press; a started drag commits the new place (when it changed) or puts everything back. */
  private finishDrag(p: Press, commit: boolean): void {
    const d = p.drag
    this.endPress(p)
    if (!d) return
    p.seg.classList.remove('dragging')
    this.segs.classList.remove('drag-live')
    document.removeEventListener('keydown', this.onDragKey, true)
    this.dragging = undefined
    // The click that follows the release belongs to the gesture: it is dropped, then the flag clears.
    window.setTimeout(() => { this.swallowClick = false }, 0)
    const order = this.desks.map(x => x.id)
    if (commit && d.to !== d.from) {
      // The transforms stay on while the host repaints: layout() measures the visual positions (FLIP), so the segment
      // slides from where it was dropped. The old elements left the DOM by then; clearing them is harmless.
      this.host.move(p.id, fullIndexAfterDrop(order, this.visible, p.id, d.to))
      for (const el of d.els) el.style.transform = ''
    } else {
      for (const el of d.els) el.style.transform = ''
      // Repaint what was held back while dragging, always with new segments: the pressed one leaves the DOM, so the
      // release that follows an Esc lands on another element and makes no click (no switch).
      this.pKey = undefined
      this.layout()
    }
  }

  private endPress(p: Press): void {
    window.clearTimeout(p.timer)
    try { p.seg.releasePointerCapture(p.pointerId) } catch { /* already released */ }
    if (this.press === p) this.press = undefined
  }

  private segGap(): number {
    return parseFloat(getComputedStyle(this.segs).columnGap) || 0
  }

  /** The left edge of every visible segment inside the row, by desk id. */
  private segRects(): Map<string, number> {
    const m = new Map<string, number>()
    const base = this.segs.getBoundingClientRect().left // relative to the row: a window resize recentres the capsule, which is not a reorder
    for (const el of this.segs.querySelectorAll<HTMLElement>('.seg[data-desk]')) m.set(el.dataset.desk!, el.getBoundingClientRect().left - base)
    return m
  }

  /**
   * FLIP: the segments that were visible before and still are slide from where they were to where they are now.
   * Segments that appear fade in. Nothing runs under prefers-reduced-motion, nor before the first paint.
   */
  private flip(before: Map<string, number>): void {
    if (before.size === 0 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const base = this.segs.getBoundingClientRect().left
    for (const el of this.segs.querySelectorAll<HTMLElement>('.seg[data-desk]')) {
      const was = before.get(el.dataset.desk!)
      if (typeof el.animate !== 'function') return
      if (was === undefined) { el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FLIP_MS, easing: 'ease-out' }); continue }
      const dx = was - (el.getBoundingClientRect().left - base)
      if (Math.abs(dx) < 1) continue
      el.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { duration: FLIP_MS, easing: 'cubic-bezier(.2, .8, .2, 1)' })
    }
  }

  /** Puts an input in the desk's segment: Enter keeps the name, Esc or an empty name keeps the old one. */
  startRename(id: string): void {
    const seg = this.segs.querySelector<HTMLElement>(`.seg[data-desk="${CSS.escape(id)}"]`)
    const name = seg?.querySelector<HTMLElement>('.seg-name')
    if (!seg || !name || this.renaming || !offers('desk.rename')) return
    this.renaming = id
    this.pKey = undefined // the segment now holds an input: the next paint must rebuild the row whatever the keys say
    const input = document.createElement('input')
    input.className = 'desk-rename'
    input.value = name.textContent ?? ''
    input.maxLength = MAX_DESK_NAME
    input.spellcheck = false
    input.setAttribute('aria-label', 'Nome da mesa')
    name.replaceWith(input)
    let done = false
    const finish = (commit: boolean): void => {
      if (done) return
      done = true
      this.renaming = undefined
      if (commit) this.host.rename(id, input.value)
      else this.host.rename(id, name.textContent ?? '') // repaints with the old name
    }
    input.addEventListener('keydown', ev => {
      ev.stopPropagation()
      if (ev.key === 'Enter') { ev.preventDefault(); finish(true) }
      else if (ev.key === 'Escape') { ev.preventDefault(); finish(false) }
    })
    input.addEventListener('blur', () => finish(true))
    input.addEventListener('click', ev => ev.stopPropagation())
    input.focus()
    input.select()
  }

  /** The 12 hues at (x, y): picking a swatch recolours the desk; a click elsewhere or Esc closes it. */
  pickColor(id: string, current: DeskHue, x: number, y: number): void {
    document.getElementById('desk-colors')?.remove()
    const pop = document.createElement('div')
    pop.id = 'desk-colors'
    pop.className = 'desk-colors'
    pop.setAttribute('role', 'listbox')
    pop.setAttribute('aria-label', 'Cor da mesa')
    let hosted: HostedPopup | undefined
    const close = (): void => { if (hosted) { hosted.close(); return } pop.remove(); document.removeEventListener('click', onDoc, true); document.removeEventListener('keydown', onKey, true) }
    const onDoc = (ev: Event): void => { if (!pop.contains(ev.target as Node)) close() }
    const onKey = (ev: KeyboardEvent): void => { if (ev.key === 'Escape') { ev.preventDefault(); close() } }
    for (const { hue, label } of DESK_HUES) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'swatch'
      b.dataset.color = hue
      b.style.setProperty('--desk-color', `var(--x-${hue})`)
      b.style.setProperty('--desk-color-fg', `var(--x-${hue}-foreground)`)
      b.title = label
      b.setAttribute('role', 'option')
      b.setAttribute('aria-label', label)
      b.setAttribute('aria-selected', String(hue === current))
      if (hue === current) b.append(icon('check'))
      b.addEventListener('click', ev => { ev.stopPropagation(); close(); this.host.recolor(id, hue) })
      pop.append(b)
    }
    hosted = hostPopup(pop, { title: 'Cor da mesa', key: 'desk-colors', closed: () => { hosted = undefined; close() } })
    if (hosted) return
    document.body.append(pop)
    const r = pop.getBoundingClientRect()
    pop.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 4))}px`
    pop.style.top = `${Math.max(4, Math.min(y, window.innerHeight - r.height - 4))}px`
    document.addEventListener('click', onDoc, true)
    document.addEventListener('keydown', onKey, true)
    pop.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()
  }
}
