// The row of desks mounted at once: one Desk (gridview of frames) per desk, each in its own layer of the same
// size inside the container. Only the active layer is visible; the others stay mounted with
// `visibility:hidden` (and `inert`), so their terminals keep their size, stay attached and keep receiving
// output: switching desks never stops, detaches or resizes anything.
//
// The renderer keeps talking about panes (getPanel, addPanel, activePanel…) and the set routes to the desk
// that has the pane, or to the active desk. A Desk stays usable on its own (a frames pad mounts one); this file
// only adds the row. Outside the row, the set mounts the system desks (the extensions') and the drawers (the core's ⚡):
// both are desks like the others once on screen, with their own layer, frames, pads and arrangement. The special ones (the
// drawers and the listed system desks: special-desk-rules.ts) open as a popup over the desk the person is on: that desk stays
// on screen below, inert, and is the one saved as active; a popup's layer is a rounded frame with a slim header.
// An agent's desk (DeskInfo.agent) is a queue desk that opens as a popup the same way: it keeps everything a queue desk has
// (name, colour, sleep, its place in the file and in the daemon's map), but no segment, no position and never the way back.
import type { AddPanelOptions, DockviewTheme, IDockviewPanel } from 'dockview-core'
import type { Target } from './create.ts'
import { Desk, deskHolding, type DeskHost, transferFrame, transferPanel } from './desk.ts'
import { closeDesk, commonDesks, deskSeqOf, type DeskHue, type DeskInfo, insertDesk, isCommonDesk, moveCommonDesk, nextDeskId, readDeskColor, recolorDesk, renameDesk, setDeskAgent, setDeskAsleep, setDeskDefault, touchMru } from './desks.ts'
import { deskContent, emptyDesk, isSystemDeskId, queueDesks, resolveActiveDesk, type DeskLayout, type Layout, type SystemDeskLayout } from './layout.ts'
import { popupClose, type PopupClose } from './popup-head.ts'
import { layerState, opensAsPopup, popupHeadText, underAfterSwitch } from './special-desk-rules.ts'

export interface DeskSetHost {
  /** The row is someone else's (a screen afar follows the PC's): it changes by `setRow` alone, and no act here makes, changes, moves or takes away a desk or a pane. */
  followed?: boolean
  /** The host of one desk's frames (each desk gets its own, so a "+" knows its desk). */
  deskHost(deskId: () => string): DeskHost
  /** The row changed (order, names, colours, active desk): repaint the strip and save. */
  onDesksChange(): void
  /** A desk is about to be shown (before anything repaints): what a native view over the old one must do first. */
  onBeforeSwitch?(): void
  /** A desk that waited to be opened (`load` with `frontOnly`) is mounted now. */
  onDeskMounted?(desk: Desk): void
  /** A desk became the visible one. */
  onSwitch(deskId: string): void
  /** The options to re-create a pane elsewhere (component, tab, title, params). */
  paneOptions(panel: IDockviewPanel): AddPanelOptions
  /** The icon of a popup desk's header (special-desk-rules.ts), built once when its layer mounts. */
  popupIcon?(deskId: string): Node | undefined
  /** The way back of a popup's header ("‹ <desk below>") was pressed. */
  onPopupBack?(deskId: string): void
  /** The ✕ of a popup's header (the app's own close icon), built once when its layer mounts. */
  popupCloseIcon?(): Node | undefined
  /** The key that opens and closes a popup desk, as the chip of its header shows it (empty: no chip). */
  popupKey?(deskId: string): string
}

/** The header of a popup desk's layer (special-desk-rules.ts): the way back and the name, written only when they change; `icon` holds the name's icon. */
interface PopupHead { back: HTMLElement; name: HTMLElement; close: PopupClose; icon?: HTMLElement; bar?: HTMLElement }

interface Mounted { desk: Desk; layer: HTMLElement; head?: PopupHead }

/** What is known of a pane without its panel: a panel is one, and so is a pane of a desk not mounted yet. */
export type PaneFacts = Pick<IDockviewPanel, 'id' | 'title' | 'params'>

/** What an owner declares for a system desk (a desk outside the queue); the colour only tints the desk's own chrome. */
export interface SystemDeskInfo { id: string; name: string; color?: DeskHue }

/**
 * The layout fields the set reads and writes: the queue, the active desk (a queue id or a declared system id), the system desks
 * and the drawers' content by id (layout.ts drawerDesksOf: the file keeps them in its own field).
 */
export type DeskSetLayout = Pick<Layout, 'desks' | 'activeDesk'> & Partial<Pick<Layout, 'systemDesks' | 'deskSeq'>> & { drawers?: Record<string, SystemDeskLayout> }

/** A desk of a layout as the row keeps it, but for the default mark. */
const infoOf = (d: DeskLayout): DeskInfo => ({ id: d.id, name: d.name || d.id, color: readDeskColor(d.color), ...(d.asleep === true ? { asleep: true } : {}), ...(d.agent === true ? { agent: true } : {}) })

export class DeskSet {
  private readonly container: HTMLElement
  private readonly host: DeskSetHost
  private readonly theme: DockviewTheme
  private readonly mounted = new Map<string, Mounted>()
  /**
   * The desks of the row, and outside it, loaded and not mounted yet: what each holds. Reading where a pane is, or what is known of it,
   * leaves them so; asking for the desk itself or for one of its panels mounts that desk (`here`), so nothing is ever missed.
   */
  private readonly waiting = new Map<string, { content: DeskLayout; panes: Map<string, PaneFacts>; icon?: Node | undefined }>()
  /** Order, names and colours: the source of truth (each Desk's `meta` mirrors its entry). */
  private row: DeskInfo[] = []
  private activeId = ''
  /** Queue desks only: the way back from a system desk is its first entry. */
  private mru: string[] = []
  /**
   * Desks outside the queue, in declaration order: the system desks the extensions declare and the drawers of the core, both
   * mounted next to the queue and never in `row`. Every gesture that is only for the queue (rename, close, cycle) skips them.
   */
  private readonly system = new Map<string, DeskInfo>()
  /** Which of them are drawers (`declareDrawer`): saved apart (`toJSON().drawers`) and never listed as system desks. */
  private readonly drawerIds = new Set<string>()
  /** The system desks of the last loaded layout: what a desk declared later mounts with. */
  private saved: Record<string, SystemDeskLayout> = {}
  /** A system desk the file left active that nobody declared yet: it opens as soon as it is declared (until the person switches). */
  private pendingActive: string | undefined
  /** The desk below the open popup (special-desk-rules.ts underAfterSwitch): kept on screen behind it, never hidden. */
  private under: string | undefined
  /** The highest N ever handed out as `desk-N` (desks.ts deskSeqOf): a new desk never takes a closed desk's id. */
  private seq = 0
  /** The agent desk the person had in front last (lastAgentDeskId). */
  private lastAgent: string | undefined
  /** Desks are being mounted whole: what each pane that comes would tell is told once, at the end (`quietly`). */
  private quiet = false
  private untold: (() => void) | undefined

  constructor(container: HTMLElement, host: DeskSetHost, theme: DockviewTheme) {
    this.container = container
    this.host = host
    this.theme = theme
    container.classList.add('desk-set')
  }

  // ---------- the row ----------

  get desks(): readonly DeskInfo[] { return this.row }
  get activeDeskId(): string { return this.activeId }
  /** The visible desk. During a load (desks being mounted) it may be none yet: the first mounted one stands in. */
  get active(): Desk { return (this.mounted.get(this.activeId) ?? this.mounted.values().next().value)!.desk }
  private get activeOrNone(): Desk | undefined { return (this.mounted.get(this.activeId) ?? this.mounted.values().next().value)?.desk }

  desk(id: string): Desk | undefined { return this.here(id)?.desk }
  /** Desk `id` is there, mounted or not. */
  has(id: string): boolean { return this.mounted.has(id) || this.waiting.has(id) }
  /** Desk `id` was loaded and nobody opened it yet. */
  isWaiting(id: string): boolean { return this.waiting.has(id) }
  /** The desks that are mounted: none is mounted for it. */
  get mountedDesks(): Desk[] { return [...this.mounted.values()].map(m => m.desk) }

  /** Desk `id` mounted, now if it was waiting. */
  private here(id: string): Mounted | undefined {
    const late = this.waiting.get(id)
    if (!late) return this.mounted.get(id)
    this.waiting.delete(id)
    this.quietly(() => {
      const m = this.mount(late.content)
      m.desk.fromJSON(late.content)
      if (late.icon) this.setPopupIcon(id, late.icon)
      this.paint()
      this.host.onDeskMounted?.(m.desk)
    })
    return this.mounted.get(id)
  }

  private wait(info: DeskInfo, content: SystemDeskLayout): void {
    const panes = Object.values(content.frames.views).flatMap(v => Object.values(v.panels)).map((p): [string, PaneFacts] => [p.id, { id: p.id, title: p.title, params: p.params }])
    this.waiting.set(info.id, { content: { ...deskContent(content), ...info }, panes: new Map(panes), icon: this.waiting.get(info.id)?.icon })
  }

  /** What the desks still waiting hold, as it is now (a screen afar follows the PC's). */
  refreshWaiting(layout: DeskSetLayout): void {
    const outside: Record<string, SystemDeskLayout> = { ...layout.systemDesks, ...layout.drawers }
    for (const [id, { content }] of [...this.waiting]) { const now = layout.desks.find(d => d.id === id) ?? outside[id]; if (now) this.wait(infoOf(content), now) }
  }

  /** The declared system desks (the extensions'), in declaration order; the drawers are not among them. */
  get systemDesks(): readonly DeskInfo[] { return [...this.system.values()].filter(d => !this.drawerIds.has(d.id)) }
  /** The drawers, in declaration order. */
  get drawerDesks(): readonly DeskInfo[] { return [...this.system.values()].filter(d => this.drawerIds.has(d.id)) }
  /** Outside the queue: a system desk or a drawer (no rename, no close, no place in the cycle). */
  isSystem(id: string): boolean { return this.system.has(id) }
  isDrawer(id: string): boolean { return this.drawerIds.has(id) }
  /** Queue desks first, then system desks: every desk with something mounted. */
  get allDeskIds(): string[] { return [...this.row.map(d => d.id), ...this.system.keys()] }
  /** The common queue desk the person was on last (where leaving a system desk or an agent desk goes). */
  get returnDeskId(): string {
    return this.mru.find(id => this.row.some(d => d.id === id && isCommonDesk(d))) ?? commonDesks(this.row)[0]?.id ?? this.row[0]?.id ?? ''
  }

  /** The queue's common desks (desks.ts isCommonDesk), in order: the capsule's segments and the positions. */
  get commonDesks(): readonly DeskInfo[] { return commonDesks(this.row) }
  /** The queue's agent desks, in order. */
  get agentDesks(): readonly DeskInfo[] { return this.row.filter(d => !isCommonDesk(d)) }
  /** Desk `id` is an agent's desk (a queue desk marked `agent`). */
  isAgent(id: string): boolean { return this.row.some(d => d.id === id && !isCommonDesk(d)) }
  /** The agent desk in front now (open over the desk below), if any. */
  get openAgentDeskId(): string | undefined { return this.isAgent(this.activeId) ? this.activeId : undefined }
  /** The agent desk the person had in front last, while it is still an agent desk; else the first one. */
  get lastAgentDeskId(): string | undefined {
    return this.lastAgent !== undefined && this.isAgent(this.lastAgent) ? this.lastAgent : this.agentDesks[0]?.id
  }

  /** Desk `id` opens as a popup over the desk the person is on (the drawers, the listed system desks: special-desk-rules.ts; an agent desk). */
  isPopup(id: string): boolean { return this.isAgent(id) || (this.system.has(id) && opensAsPopup(id, this.drawerIds.has(id))) }
  /**
   * The desk below the open popup: on screen behind it, inert. Undefined with no popup open. A desk below that left meanwhile
   * (closed, taken back) gives way to the queue desk the person was on last.
   */
  get underDeskId(): string | undefined {
    if (!this.isPopup(this.activeId)) return undefined
    const u = this.under
    return u !== undefined && this.mounted.has(u) && !this.isPopup(u) ? u : this.returnDeskId
  }
  /** The desk the person is on, under any popup: what the layout file saves as the active desk. */
  get baseDeskId(): string { return this.underDeskId ?? this.activeId }

  /** A desk's host, silent about its panes while `quietly` runs: all of them come at once, and each telling reads every pane there is. */
  private hostOf(id: string): DeskHost {
    const host = this.host.deskHost(() => id)
    return { ...host, onPanelsChange: () => { if (this.quiet) this.untold = host.onPanelsChange; else host.onPanelsChange() } }
  }

  private quietly(run: () => void): void {
    if (this.quiet) { run(); return }
    this.quiet = true
    try { run() } finally {
      this.quiet = false
      const tell = this.untold
      this.untold = undefined
      tell?.()
    }
  }

  private mount(info: DeskInfo): Mounted {
    const layer = document.createElement('div')
    layer.className = 'desk-layer'
    layer.dataset.desk = info.id
    this.container.append(layer)
    // A popup desk: the rounded frame with its slim header; the Desk lives in the body under it. Its size never changes between
    // shown and hidden, so its terminals keep theirs.
    let head: PopupHead | undefined
    let deskEl = layer
    if (this.isPopup(info.id)) {
      layer.classList.add('popup', 'pop-frame')
      head = this.popupHead(info.id)
      deskEl = document.createElement('div')
      deskEl.className = 'popup-body'
      layer.append(head.bar!, deskEl)
    }
    const desk = new Desk(deskEl, this.hostOf(info.id), this.theme)
    desk.meta = { ...info }
    const m: Mounted = { desk, layer, ...(head ? { head } : {}) }
    this.mounted.set(info.id, m)
    return m
  }

  /** A popup's slim header: the way back, the icon and name, and the close button. */
  private popupHead(id: string): PopupHead {
    const bar = document.createElement('header')
    bar.className = 'popup-head pop-head'
    const back = document.createElement('button')
    back.type = 'button'
    back.className = 'popup-back'
    back.addEventListener('click', () => this.host.onPopupBack?.(id))
    const name = document.createElement('span')
    name.className = 'popup-name'
    // The icon's place (display: contents): an agent desk's icon is given later, from outside (setPopupIcon).
    const iconSlot = document.createElement('span')
    iconSlot.className = 'popup-icon'
    const icon = this.host.popupIcon?.(id)
    if (icon) iconSlot.append(icon)
    const title = document.createElement('span')
    name.append(iconSlot, title)
    // The one close button of the popup family (popup-head.ts): the key that closes it inside, then the ✕; it takes the way back of the pill.
    const close = popupClose(this.host.popupCloseIcon?.() ?? document.createTextNode('×'), () => this.host.onPopupBack?.(id), 'popup-x')
    bar.append(back, name, close.button)
    return { back, name: title, close, icon: iconSlot, bar }
  }

  /**
   * A mounted queue desk takes or leaves the popup's shape (its agent mark changed) without remounting: the Desk's own element
   * moves into a new frame as its body, or out of it as the layer again. `moveBefore` keeps the state of what is inside (a
   * frame of a web page does not reload); where it is missing, a plain insert.
   */
  private reshape(id: string, m: Mounted, popup: boolean): void {
    const deskEl = m.desk.element
    const move = (parent: HTMLElement, el: HTMLElement, before: Node | null): void => {
      const p = parent as HTMLElement & { moveBefore?: (n: Node, ref: Node | null) => void }
      if (typeof p.moveBefore === 'function' && el.isConnected && parent.isConnected) p.moveBefore(el, before)
      else parent.insertBefore(el, before)
    }
    if (popup && !m.head) {
      const layer = document.createElement('div')
      layer.className = 'desk-layer popup pop-frame'
      layer.dataset.desk = id
      const head = this.popupHead(id)
      this.container.insertBefore(layer, deskEl)
      layer.append(head.bar!)
      move(layer, deskEl, null)
      deskEl.classList.remove('desk-layer', 'inactive', 'under')
      deskEl.removeAttribute('inert')
      deskEl.removeAttribute('aria-hidden')
      delete deskEl.dataset.desk
      deskEl.classList.add('popup-body')
      m.layer = layer
      m.head = head
    } else if (!popup && m.head) {
      const old = m.layer
      move(this.container, deskEl, old)
      deskEl.classList.remove('popup-body')
      deskEl.classList.add('desk-layer')
      deskEl.dataset.desk = id
      old.remove()
      m.layer = deskEl
      delete m.head
    }
  }

  /** The icon of popup desk `id`'s header (an agent desk's emblem, given by whoever owns the mark); undefined clears it. */
  setPopupIcon(id: string, icon: Node | undefined): void {
    const late = this.waiting.get(id)
    if (late) late.icon = icon
    const slot = this.mounted.get(id)?.head?.icon
    if (slot) slot.replaceChildren(...(icon ? [icon] : []))
  }

  /** Disposes a mounted desk and takes its layer out (a popup's Desk is inside the layer, not the layer itself). */
  private unmount(m: Mounted): void {
    m.desk.dispose()
    m.layer.remove()
  }

  /**
   * Shows the active desk; with a popup open, the desk below stays on screen behind it (inert, stepped back), never hidden:
   * its terminals keep their output and WebGL, and closing the popup shows it as it was (special-desk-rules.ts layerState).
   */
  private paint(): void {
    const under = this.underDeskId
    for (const [id, m] of this.mounted) {
      const s = layerState(id, this.activeId, under)
      m.layer.classList.toggle('inactive', s.inactive)
      m.layer.classList.toggle('under', s.under)
      m.layer.toggleAttribute('inert', s.inert)
      const hidden = String(s.inert)
      if (m.layer.getAttribute('aria-hidden') !== hidden) m.layer.setAttribute('aria-hidden', hidden)
    }
    this.paintHead()
  }

  /** The open popup's header: the name of the desk below and its own (both may be renamed while it is open). */
  private paintHead(): void {
    const under = this.underDeskId
    const head = under !== undefined ? this.mounted.get(this.activeId)?.head : undefined
    if (!head || under === undefined) return
    const nameOf = (id: string): string => (this.row.find(d => d.id === id) ?? this.system.get(id))?.name ?? id
    const t = popupHeadText(nameOf(under), nameOf(this.activeId))
    if (head.back.textContent !== t.back) head.back.textContent = t.back
    if (head.back.title !== t.backTitle) head.back.title = t.backTitle
    if (head.name.textContent !== t.name) head.name.textContent = t.name
    const k = this.host.popupKey?.(this.activeId) ?? ''
    head.close.setKey(k)
  }

  /** The keys changed: the open popup's chip follows. */
  repaintHead(): void { this.paintHead() }

  private syncMeta(): void {
    for (const info of this.row) { const m = this.mounted.get(info.id); if (m) m.desk.meta = { ...info } }
    this.paintHead()
  }

  /** Shows desk `id`. Nothing in the other desks changes. */
  switchTo(id: string): void {
    if (!this.here(id)) return
    this.host.onBeforeSwitch?.()
    // A popup keeps the desk the person was on below it; one popup to another keeps the same desk below (only the content changes).
    this.under = underAfterSwitch({ active: this.activeId, under: this.under }, id, d => this.isPopup(d))
    this.activeId = id
    this.pendingActive = undefined
    // The way back is a common desk: neither a system desk nor an agent desk enters it.
    if (this.isAgent(id)) this.lastAgent = id
    else if (!this.system.has(id)) this.mru = touchMru(this.mru, id)
    this.paint()
    this.host.onDesksChange()
    this.host.onSwitch(id) // also when it already was the active desk: the focus goes back to its pane
  }

  /** Enters system desk `id`, or leaves it for the queue desk the person came from. */
  toggleSystem(id: string): void {
    if (!this.system.has(id)) return
    this.switchTo(this.activeId === id ? this.returnDeskId : id)
  }

  /**
   * Declares a system desk for this run: a complete desk (frames, panes) outside the queue, mounted from what the
   * layout file holds under its id. Declaring again only updates its info. If the file left it active, it opens now.
   */
  declareSystem(info: SystemDeskInfo): void {
    if (this.row.some(d => d.id === info.id)) throw new Error(`system desk id ${info.id} is a queue desk's id`)
    const full: DeskInfo = { id: info.id, name: info.name, color: readDeskColor(info.color) }
    const had = this.system.has(info.id)
    this.system.set(info.id, full)
    const m = this.mounted.get(info.id)
    const late = this.waiting.get(info.id)
    if (m) { m.desk.meta = { ...full }; this.paintHead() }
    else if (late) this.wait(full, late.content)
    else this.mountSystem(full)
    if (!had && this.pendingActive === info.id) this.switchTo(info.id)
    else this.host.onDesksChange()
  }

  /**
   * Declares a drawer: a desk of the core outside the queue, mounted like a system desk from the layout's `drawers` entry.
   * It is never taken back (the core owns it) and is saved in `toJSON().drawers`, not in `systemDesks`.
   */
  declareDrawer(info: SystemDeskInfo): void {
    this.drawerIds.add(info.id)
    this.declareSystem(info)
  }

  /**
   * Takes a declared system desk back (its owner is off): if it is the visible desk the person goes back to the queue
   * desk they came from; its panels stop being shown (the desk is disposed; slots stay in the daemon). What it held is
   * returned and kept for a later declaration; the caller keeps it in the layout file. Not declared: undefined.
   */
  undeclareSystem(id: string): SystemDeskLayout | undefined {
    const m = this.here(id)
    if (!this.system.has(id) || this.drawerIds.has(id) || !m) return undefined
    const content: SystemDeskLayout = deskContent(m.desk.toJSON())
    if (this.activeId === id) this.switchTo(this.underDeskId ?? this.returnDeskId)
    this.system.delete(id)
    this.mounted.delete(id)
    this.unmount(m)
    if (this.under === id) { this.under = undefined; this.paint() }
    this.saved = { ...this.saved, [id]: content }
    if (this.pendingActive === id) this.pendingActive = undefined
    this.host.onDesksChange()
    return content
  }

  private mountSystem(info: DeskInfo, frontOnly = false): void {
    const saved = this.saved[info.id]
    if (saved && frontOnly) { this.wait(info, saved); return }
    const m = this.mount(info)
    if (saved) m.desk.fromJSON({ ...saved, ...info })
    else m.desk.fromEmpty()
    this.paint()
  }

  /**
   * A new desk (one empty frame) before or after `relativeTo` (the active desk by default); it becomes active, or with
   * `activate: false` it is mounted hidden and the visible desk stays.
   */
  create(side: 'before' | 'after', relativeTo = this.activeId, opts?: { activate?: boolean; agent?: boolean; name?: string }): string {
    if (this.host.followed) return this.activeId
    const { desks, desk: fresh, seq } = insertDesk(this.row, relativeTo, side, this.seq)
    // An agent desk is born marked, so it mounts as a popup at once.
    const desk: DeskInfo = { ...fresh, ...(opts?.name ? { name: opts.name } : {}), ...(opts?.agent ? { agent: true } : {}) }
    this.row = desks.map(d => (d.id === desk.id ? desk : d))
    this.seq = seq
    const m = this.mount(desk)
    m.desk.fromEmpty()
    if (opts?.activate === false) { this.paint(); this.host.onDesksChange() }
    else this.switchTo(desk.id)
    return desk.id
  }

  // Queue-only: a system desk is never renamed, recoloured or reordered (its id is not in the row).
  rename(id: string, name: string): void { if (!this.mine(id)) return; this.row = renameDesk(this.row, id, name); this.syncMeta(); this.host.onDesksChange() }
  recolor(id: string, color: DeskHue): void { if (!this.mine(id)) return; this.row = recolorDesk(this.row, id, color); this.syncMeta(); this.host.onDesksChange() }
  setAsleep(id: string, asleep: boolean): void { if (!this.mine(id)) return; this.row = setDeskAsleep(this.row, id, asleep); this.syncMeta(); this.host.onDesksChange() }
  /** The default desk (desks.ts setDeskDefault): at most one in the queue, never an agent's. */
  setDefault(id: string, on: boolean): void { if (!this.mine(id) || this.isAgent(id)) return; this.row = setDeskDefault(this.row, id, on); this.syncMeta(); this.host.onDesksChange() }
  /** Moves common desk `id` to position `to` among the common desks (the capsule's order); an agent desk has no position. */
  move(id: string, to: number): void { if (!this.mine(id) || this.isAgent(id)) return; this.row = moveCommonDesk(this.row, id, to); this.host.onDesksChange() }
  private inQueue(id: string): boolean { return this.row.some(d => d.id === id) }
  /** A queue desk an act here may change. */
  private mine(id: string): boolean { return !this.host.followed && this.inQueue(id) }

  /**
   * Marks queue desk `id` as an agent's, or takes the mark away: it becomes a popup, or a common desk with its panes in it.
   * Nothing is remounted nor closed (reshape). Refused (false) when it is not a queue desk, or when marking it would leave no
   * awake common desk (the last one stays common).
   */
  setAgent(id: string, agent: boolean): boolean {
    const info = this.row.find(d => d.id === id)
    if (!info || this.host.followed) return false
    if ((info.agent === true) === agent) return true
    if (agent && !this.row.some(d => d.id !== id && isCommonDesk(d) && !d.asleep)) return false
    this.row = setDeskAgent(this.row, id, agent)
    const m = this.mounted.get(id)
    if (m) this.reshape(id, m, agent)
    if (this.activeId === id) {
      // In front: as a popup it opens over the way back; as a common desk it is simply the desk the person is on.
      this.under = undefined
      if (agent) this.lastAgent = id
      else this.mru = touchMru(this.mru, id)
    }
    this.syncMeta()
    this.paint()
    this.host.onDesksChange()
    return true
  }

  /**
   * Removes desk `id` and everything mounted in it. The caller moves or closes its panes first: a pane still
   * in it is closed with it (its slot stays in the daemon, under "Slots fechados"). The last desk never goes.
   */
  remove(id: string): boolean {
    if (!this.mine(id)) return false
    // The last common desk never goes (an agent desk does not count).
    if (!this.isAgent(id) && this.commonDesks.length <= 1) return false
    // Closing a queue desk while a system desk or another agent desk is showing leaves it showing.
    const inSystem = this.system.has(this.activeId) || (this.isAgent(this.activeId) && this.activeId !== id)
    const next = closeDesk(this.row, id, inSystem ? this.returnDeskId : this.activeId, this.mru)
    if (!next) return false
    const m = this.mounted.get(id)
    this.row = next.desks
    this.mru = next.mru
    this.mounted.delete(id)
    if (m) this.unmount(m)
    if (inSystem) { this.paint(); this.host.onDesksChange() }
    else this.switchTo(next.active)
    return true
  }

  /**
   * The row becomes this one at once (a screen afar follows the PC's): the desks that are new are mounted with one empty frame,
   * the ones that left go with what is in them, the others keep theirs. A desk in front that left gives way to the last one used.
   */
  setRow(row: readonly DeskInfo[]): void {
    if (!row.some(isCommonDesk)) return
    const was = this.row
    this.row = row.map(d => ({ ...d }))
    this.seq = deskSeqOf(this.row, this.seq)
    for (const d of this.row) {
      const m = this.mounted.get(d.id)
      const late = this.waiting.get(d.id)
      if (late) this.wait(d, late.content)
      else if (!m) this.mount(d).desk.fromEmpty()
      else if ((m.head !== undefined) === isCommonDesk(d)) this.reshape(d.id, m, !isCommonDesk(d))
    }
    for (const { id } of was) {
      if (!this.inQueue(id)) this.waiting.delete(id)
      const m = this.mounted.get(id)
      if (!m || this.inQueue(id)) continue
      this.mounted.delete(id)
      this.unmount(m)
    }
    this.mru = this.mru.filter(id => this.inQueue(id))
    this.syncMeta()
    if (!this.mounted.has(this.activeId)) { this.switchTo(this.returnDeskId); return }
    this.paint()
    this.host.onDesksChange()
  }

  // ---------- panes (the surface the renderer uses) ----------

  /** The panes of desk `id`, or of every desk, mounted or not: what is known of each. None is mounted for it. */
  panesOf(id: string): PaneFacts[] { return this.mounted.get(id)?.desk.panels ?? [...(this.waiting.get(id)?.panes.values() ?? [])] }
  get panes(): PaneFacts[] { return this.allDeskIds.flatMap(id => this.panesOf(id)) }
  paneFacts(slotId: string): PaneFacts | undefined { return this.mountedPanel(slotId) ?? this.waiting.get(this.deskOf(slotId) ?? '')?.panes.get(slotId) }
  /** The panel of a pane whose desk is mounted. */
  mountedPanel(slotId: string): IDockviewPanel | undefined { const id = this.deskOf(slotId); return id !== undefined ? this.mounted.get(id)?.desk.getPanel(slotId) : undefined }

  /** The panels there are: those of the mounted desks. */
  get panels(): IDockviewPanel[] {
    const out: IDockviewPanel[] = []
    for (const id of this.allDeskIds) out.push(...(this.mounted.get(id)?.desk.panels ?? []))
    return out
  }

  get activePanel(): IDockviewPanel | undefined { return this.activeOrNone?.activePanel }

  getPanel(slotId: string): IDockviewPanel | undefined {
    const id = this.deskOf(slotId)
    return id !== undefined ? this.here(id)!.desk.getPanel(slotId) : undefined
  }

  /** The id of the desk whose frames hold the pane (desk.ts keeps which Desk holds each pane; the mounted desks are few). */
  deskOf(slotId: string): string | undefined {
    const home = deskHolding(slotId)
    if (home) for (const [id, m] of this.mounted) if (m.desk === home) return id
    if (!home) for (const [id, w] of this.waiting) if (w.panes.has(slotId)) return id
    return undefined
  }

  /** Beside/at the edge of `reference` in the reference's desk; without one, in the active desk. */
  addPanel(options: AddPanelOptions, target?: Target, reference?: string): IDockviewPanel {
    const deskId = (reference && this.deskOf(reference)) || this.activeId
    return this.here(deskId)!.desk.addPanel(options, target, reference)
  }

  removePanel(panel: IDockviewPanel): void {
    const id = this.deskOf(panel.id)
    if (id) this.mounted.get(id)!.desk.removePanel(panel)
  }

  /** A new pane in the place of `oldId` (Desk.replacePanel), in whichever desk holds it. */
  replacePanel(oldId: string, options: AddPanelOptions): IDockviewPanel | undefined {
    const id = this.deskOf(oldId)
    return id ? this.here(id)!.desk.replacePanel(oldId, options) : undefined
  }

  /**
   * Moves a pane to desk `to` (a tab in the target's active frame). The pane is removed first, so its terminal
   * detaches before the new one attaches (the daemon keeps one subscription per client and slot); if the add
   * fails, the pane goes back where it was. The slot's process is never touched. `inactive`: the target keeps its active tab.
   */
  movePanel(slotId: string, to: string, opts?: { inactive?: boolean }): boolean {
    const from = this.deskOf(slotId)
    const target = this.mounted.get(to)?.desk
    const source = from ? this.mounted.get(from)!.desk : undefined
    const panel = source?.getPanel(slotId)
    if (!source || !target || !panel || from === to || this.host.followed) return false
    const options = this.host.paneOptions(panel)
    if (!transferPanel(source, target, slotId, opts?.inactive ? { ...options, inactive: true } as AddPanelOptions : options)) return false
    this.host.onDesksChange()
    return true
  }

  /** The options to re-create a pane elsewhere (the drawer moves use them too). */
  paneOptions(panel: IDockviewPanel): AddPanelOptions { return this.host.paneOptions(panel) }

  /** Moves a whole frame (its split layout and panes) of desk `from` to desk `to`, as a new frame at its right edge. */
  moveFrame(from: string, frameId: string, to: string): boolean {
    const source = this.mounted.get(from)?.desk
    const target = this.mounted.get(to)?.desk
    if (!source || !target || from === to || this.host.followed) return false
    if (!transferFrame(source, target, frameId)) return false
    this.host.onDesksChange()
    return true
  }

  // ---------- frames of the active desk ----------

  get frames(): Desk['frames'] { return this.active.frames }
  get frameIds(): string[] { return this.active.frameIds }
  get activeFrame(): ReturnType<Desk['frameOf']> { return this.active.activeFrame }
  frameOf(slotId: string): ReturnType<Desk['frameOf']> { const id = this.deskOf(slotId); return id ? this.here(id)!.desk.frameOf(slotId) : undefined }

  // ---------- persistence ----------

  /**
   * The queue and the active desk; `systemDesks` holds the declared system desks only (the file's other entries are the caller's
   * to keep) and `drawers` the drawers. A drawer is never the saved active desk: the app opens on the desk the person came from.
   */
  toJSON(): Pick<Layout, 'desks' | 'activeDesk' | 'systemDesks'> & { deskSeq: number; drawers: Record<string, SystemDeskLayout> } {
    const desks: DeskLayout[] = []
    const contentOf = (id: string): DeskLayout | undefined => this.waiting.get(id)?.content ?? this.mounted.get(id)?.desk.toJSON()
    for (const info of this.row) { const d = contentOf(info.id); if (d) desks.push({ ...d, ...info }) }
    const systemDesks: Layout['systemDesks'] = {}
    const drawers: Record<string, SystemDeskLayout> = {}
    for (const id of this.system.keys()) {
      const d = contentOf(id)
      if (!d) continue
      if (this.drawerIds.has(id)) drawers[id] = deskContent(d)
      else systemDesks[id] = deskContent(d)
    }
    // A popup is never the saved active desk: the app opens on the desk below it (a drawer never was).
    const activeDesk = this.baseDeskId
    return { desks, activeDesk, systemDesks, deskSeq: deskSeqOf(this.row, this.seq), drawers }
  }

  private disposeAll(): void {
    for (const m of this.mounted.values()) this.unmount(m)
    this.mounted.clear()
    this.waiting.clear()
    this.row = []
    this.mru = []
    this.under = undefined
    this.lastAgent = undefined
  }

  /**
   * Mounts every desk of the layout (already pruned); each desk restores loss-proof (Desk.fromJSON). The panes are told once,
   * with all of them there. `frontOnly`: only the desk in front is mounted, each other one when it is opened (`waiting`).
   */
  load(layout: DeskSetLayout, frontOnly = false): void { this.quietly(() => this.restore(layout, frontOnly)) }

  private restore(layout: DeskSetLayout, frontOnly: boolean): void {
    this.disposeAll()
    const systemDesks = layout.systemDesks ?? {}
    this.saved = { ...systemDesks, ...layout.drawers }
    const file = { desks: layout.desks, activeDesk: layout.activeDesk, systemDesks }
    const seen = new Set<string>()
    let marked = false // one default desk: the first that may take it
    for (const d of queueDesks(file)) {
      if (seen.has(d.id)) continue // a duplicated id would make two desks share one name: keep the first
      seen.add(d.id)
      const info = infoOf(d)
      if (d.default === true && !marked && isCommonDesk(info)) { info.default = true; marked = true }
      this.row.push(info)
      if (frontOnly) this.wait(info, d)
      else this.mount(info).desk.fromJSON(d)
    }
    // The counter survives the load (and an empty file's fresh desk): kept ids are never handed out again.
    this.seq = deskSeqOf(this.row, Math.max(this.seq, deskSeqOf([], layout.deskSeq)))
    if (this.row.length === 0) { this.fromEmpty(); return }
    // Only agent desks in the file: a fresh common desk comes first, so the app never opens on an agent desk for want of another.
    if (this.commonDesks.length === 0) {
      const { desks, desk, seq } = insertDesk(this.row, this.row[0]!.id, 'before', this.seq)
      this.row = desks
      this.seq = seq
      this.mount(desk).desk.fromEmpty()
    }
    for (const info of this.system.values()) this.mountSystem(info, frontOnly)
    const resolved = resolveActiveDesk({ ...file, desks: queueDesks(file) }, new Set(this.system.keys()))
    const first = this.commonDesks[0]!.id
    // An agent desk is never the desk the app opens on: it opens over a common one.
    const active = this.isAgent(resolved) ? first : resolved
    this.pendingActive = isSystemDeskId(file, layout.activeDesk) && !this.system.has(layout.activeDesk) ? layout.activeDesk : undefined
    this.mru = [this.system.has(active) ? first : active]
    this.activeId = this.has(active) ? active : first
    this.here(this.activeId)
    this.paint()
    this.host.onDesksChange()
  }

  /** One desk with one empty frame. */
  fromEmpty(): void {
    this.disposeAll()
    const d = emptyDesk()
    // After a load that left no desk, the counter still holds: the fresh desk takes the next id, never an old one.
    const info: DeskInfo = { id: this.seq > 0 ? nextDeskId([], this.seq) : d.id, name: d.name, color: d.color }
    this.row = [info]
    this.seq = deskSeqOf(this.row, this.seq)
    this.mount(info).desk.fromEmpty()
    for (const sys of this.system.values()) this.mountSystem(sys)
    this.activeId = info.id
    this.mru = [info.id]
    this.paint()
    this.host.onDesksChange()
  }
}
