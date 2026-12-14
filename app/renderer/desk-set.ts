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
import type { AddPanelOptions, DockviewTheme, IDockviewPanel } from 'dockview-core'
import type { Target } from './create.ts'
import { Desk, deskHolding, type DeskHost, transferFrame, transferPanel } from './desk.ts'
import { closeDesk, deskSeqOf, type DeskHue, type DeskInfo, insertDesk, moveDesk, nextDeskId, readDeskColor, recolorDesk, renameDesk, setDeskAsleep, touchMru } from './desks.ts'
import { deskContent, emptyDesk, isSystemDeskId, queueDesks, resolveActiveDesk, type DeskLayout, type Layout, type SystemDeskLayout } from './layout.ts'
import { layerState, opensAsPopup, popupHeadText, underAfterSwitch } from './special-desk-rules.ts'

export interface DeskSetHost {
  /** The host of one desk's frames (each desk gets its own, so a "+" knows its desk). */
  deskHost(deskId: () => string): DeskHost
  /** The row changed (order, names, colours, active desk): repaint the strip and save. */
  onDesksChange(): void
  /** A desk is about to be shown (before anything repaints): what a native view over the old one must do first. */
  onBeforeSwitch?(): void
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

/** The header of a popup desk's layer (special-desk-rules.ts): the way back and the name, written only when they change. */
interface PopupHead { back: HTMLElement; name: HTMLElement; key: HTMLElement }

interface Mounted { desk: Desk; layer: HTMLElement; head?: PopupHead }

/** What an owner declares for a system desk (a desk outside the queue); the colour only tints the desk's own chrome. */
export interface SystemDeskInfo { id: string; name: string; color?: DeskHue }

/**
 * The layout fields the set reads and writes: the queue, the active desk (a queue id or a declared system id), the system desks
 * and the drawers' content by id (layout.ts drawerDesksOf: the file keeps them in its own field).
 */
export type DeskSetLayout = Pick<Layout, 'desks' | 'activeDesk'> & Partial<Pick<Layout, 'systemDesks' | 'deskSeq'>> & { drawers?: Record<string, SystemDeskLayout> }

export class DeskSet {
  private readonly container: HTMLElement
  private readonly host: DeskSetHost
  private readonly theme: DockviewTheme
  private readonly mounted = new Map<string, Mounted>()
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

  desk(id: string): Desk | undefined { return this.mounted.get(id)?.desk }

  /** The declared system desks (the extensions'), in declaration order; the drawers are not among them. */
  get systemDesks(): readonly DeskInfo[] { return [...this.system.values()].filter(d => !this.drawerIds.has(d.id)) }
  /** The drawers, in declaration order. */
  get drawerDesks(): readonly DeskInfo[] { return [...this.system.values()].filter(d => this.drawerIds.has(d.id)) }
  /** Outside the queue: a system desk or a drawer (no rename, no close, no place in the cycle). */
  isSystem(id: string): boolean { return this.system.has(id) }
  isDrawer(id: string): boolean { return this.drawerIds.has(id) }
  /** Queue desks first, then system desks: every desk with something mounted. */
  get allDeskIds(): string[] { return [...this.row.map(d => d.id), ...this.system.keys()] }
  /** The queue desk the person was on last (where leaving a system desk goes). */
  get returnDeskId(): string { return this.mru.find(id => this.row.some(d => d.id === id)) ?? this.row[0]?.id ?? '' }

  /** Desk `id` opens as a popup over the desk the person is on (the drawers, the listed system desks: special-desk-rules.ts). */
  isPopup(id: string): boolean { return this.system.has(id) && opensAsPopup(id, this.drawerIds.has(id)) }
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
      layer.classList.add('popup')
      const bar = document.createElement('header')
      bar.className = 'popup-head'
      const back = document.createElement('button')
      back.type = 'button'
      back.className = 'popup-back'
      back.addEventListener('click', () => this.host.onPopupBack?.(info.id))
      const name = document.createElement('span')
      name.className = 'popup-name'
      const icon = this.host.popupIcon?.(info.id)
      const title = document.createElement('span')
      if (icon) name.append(icon)
      name.append(title)
      const key = document.createElement('kbd')
      key.className = 'popup-key'
      // The chip says which key closes it; the ✕ beside it closes it for whoever does not read chips (same way back as the pill).
      const tail = document.createElement('span')
      tail.className = 'popup-tail'
      const x = document.createElement('button')
      x.type = 'button'
      x.className = 'ib popup-x'
      x.title = 'Fechar'
      x.setAttribute('aria-label', 'Fechar')
      const xi = this.host.popupCloseIcon?.()
      x.append(xi ?? '×')
      x.addEventListener('click', () => this.host.onPopupBack?.(info.id))
      tail.append(key, x)
      bar.append(back, name, tail)
      deskEl = document.createElement('div')
      deskEl.className = 'popup-body'
      layer.append(bar, deskEl)
      head = { back, name: title, key }
    }
    const desk = new Desk(deskEl, this.host.deskHost(() => info.id), this.theme)
    desk.meta = { ...info }
    const m: Mounted = { desk, layer, ...(head ? { head } : {}) }
    this.mounted.set(info.id, m)
    return m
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
    if (head.key.textContent !== k) head.key.textContent = k
    if (head.key.hidden !== !k) head.key.hidden = !k
  }

  /** The keys changed: the open popup's chip follows. */
  repaintHead(): void { this.paintHead() }

  private syncMeta(): void {
    for (const info of this.row) { const m = this.mounted.get(info.id); if (m) m.desk.meta = { ...info } }
    this.paintHead()
  }

  /** Shows desk `id`. Nothing in the other desks changes. */
  switchTo(id: string): void {
    if (!this.mounted.has(id)) return
    this.host.onBeforeSwitch?.()
    // A popup keeps the desk the person was on below it; one popup to another keeps the same desk below (only the content changes).
    this.under = underAfterSwitch({ active: this.activeId, under: this.under }, id, d => this.isPopup(d))
    this.activeId = id
    this.pendingActive = undefined
    if (!this.system.has(id)) this.mru = touchMru(this.mru, id)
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
    if (m) { m.desk.meta = { ...full }; this.paintHead() }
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
    const m = this.mounted.get(id)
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

  private mountSystem(info: DeskInfo): void {
    const m = this.mount(info)
    const saved = this.saved[info.id]
    if (saved) m.desk.fromJSON({ ...saved, ...info })
    else m.desk.fromEmpty()
    this.paint()
  }

  /**
   * A new desk (one empty frame) before or after `relativeTo` (the active desk by default); it becomes active, or with
   * `activate: false` it is mounted hidden and the visible desk stays.
   */
  create(side: 'before' | 'after', relativeTo = this.activeId, opts?: { activate?: boolean }): string {
    const { desks, desk, seq } = insertDesk(this.row, relativeTo, side, this.seq)
    this.row = desks
    this.seq = seq
    const m = this.mount(desk)
    m.desk.fromEmpty()
    if (opts?.activate === false) { this.paint(); this.host.onDesksChange() }
    else this.switchTo(desk.id)
    return desk.id
  }

  // Queue-only: a system desk is never renamed, recoloured or reordered (its id is not in the row).
  rename(id: string, name: string): void { if (!this.inQueue(id)) return; this.row = renameDesk(this.row, id, name); this.syncMeta(); this.host.onDesksChange() }
  recolor(id: string, color: DeskHue): void { if (!this.inQueue(id)) return; this.row = recolorDesk(this.row, id, color); this.syncMeta(); this.host.onDesksChange() }
  setAsleep(id: string, asleep: boolean): void { if (!this.inQueue(id)) return; this.row = setDeskAsleep(this.row, id, asleep); this.syncMeta(); this.host.onDesksChange() }
  move(id: string, to: number): void { if (!this.inQueue(id)) return; this.row = moveDesk(this.row, id, to); this.host.onDesksChange() }
  private inQueue(id: string): boolean { return this.row.some(d => d.id === id) }

  /**
   * Removes desk `id` and everything mounted in it. The caller moves or closes its panes first: a pane still
   * in it is closed with it (its slot stays in the daemon, under "Slots fechados"). The last desk never goes.
   */
  remove(id: string): boolean {
    if (!this.inQueue(id)) return false
    // Closing a queue desk while a system desk is showing leaves the system desk showing.
    const inSystem = this.system.has(this.activeId)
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

  // ---------- panes (the surface the renderer uses) ----------

  get panels(): IDockviewPanel[] {
    const out: IDockviewPanel[] = []
    for (const id of this.allDeskIds) out.push(...(this.mounted.get(id)?.desk.panels ?? []))
    return out
  }

  get activePanel(): IDockviewPanel | undefined { return this.activeOrNone?.activePanel }

  getPanel(slotId: string): IDockviewPanel | undefined {
    const id = this.deskOf(slotId)
    return id !== undefined ? this.mounted.get(id)!.desk.getPanel(slotId) : undefined
  }

  /** The id of the mounted desk whose frames hold the pane (desk.ts keeps which Desk holds each pane; the mounted desks are few). */
  deskOf(slotId: string): string | undefined {
    const home = deskHolding(slotId)
    if (!home) return undefined
    for (const [id, m] of this.mounted) if (m.desk === home) return id
    return undefined
  }

  /** Beside/at the edge of `reference` in the reference's desk; without one, in the active desk. */
  addPanel(options: AddPanelOptions, target?: Target, reference?: string): IDockviewPanel {
    const deskId = (reference && this.deskOf(reference)) || this.activeId
    return this.mounted.get(deskId)!.desk.addPanel(options, target, reference)
  }

  removePanel(panel: IDockviewPanel): void {
    const id = this.deskOf(panel.id)
    if (id) this.mounted.get(id)!.desk.removePanel(panel)
  }

  /** A new pane in the place of `oldId` (Desk.replacePanel), in whichever desk holds it. */
  replacePanel(oldId: string, options: AddPanelOptions): IDockviewPanel | undefined {
    const id = this.deskOf(oldId)
    return id ? this.mounted.get(id)!.desk.replacePanel(oldId, options) : undefined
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
    if (!source || !target || !panel || from === to) return false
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
    if (!source || !target || from === to) return false
    if (!transferFrame(source, target, frameId)) return false
    this.host.onDesksChange()
    return true
  }

  // ---------- frames of the active desk ----------

  get frames(): Desk['frames'] { return this.active.frames }
  get frameIds(): string[] { return this.active.frameIds }
  get activeFrame(): ReturnType<Desk['frameOf']> { return this.active.activeFrame }
  frameOf(slotId: string): ReturnType<Desk['frameOf']> { const id = this.deskOf(slotId); return id ? this.mounted.get(id)!.desk.frameOf(slotId) : undefined }

  // ---------- persistence ----------

  /**
   * The queue and the active desk; `systemDesks` holds the declared system desks only (the file's other entries are the caller's
   * to keep) and `drawers` the drawers. A drawer is never the saved active desk: the app opens on the desk the person came from.
   */
  toJSON(): Pick<Layout, 'desks' | 'activeDesk' | 'systemDesks'> & { deskSeq: number; drawers: Record<string, SystemDeskLayout> } {
    const desks: DeskLayout[] = []
    for (const info of this.row) { const m = this.mounted.get(info.id); if (m) desks.push({ ...m.desk.toJSON(), ...info }) }
    const systemDesks: Layout['systemDesks'] = {}
    const drawers: Record<string, SystemDeskLayout> = {}
    for (const id of this.system.keys()) {
      const m = this.mounted.get(id)
      if (!m) continue
      if (this.drawerIds.has(id)) drawers[id] = deskContent(m.desk.toJSON())
      else systemDesks[id] = deskContent(m.desk.toJSON())
    }
    // A popup is never the saved active desk: the app opens on the desk below it (a drawer never was).
    const activeDesk = this.baseDeskId
    return { desks, activeDesk, systemDesks, deskSeq: deskSeqOf(this.row, this.seq), drawers }
  }

  private disposeAll(): void {
    for (const m of this.mounted.values()) this.unmount(m)
    this.mounted.clear()
    this.row = []
    this.mru = []
    this.under = undefined
  }

  /** Mounts every desk of the layout (already pruned); each desk restores loss-proof (Desk.fromJSON). */
  load(layout: DeskSetLayout): void {
    this.disposeAll()
    const systemDesks = layout.systemDesks ?? {}
    this.saved = { ...systemDesks, ...layout.drawers }
    const file = { desks: layout.desks, activeDesk: layout.activeDesk, systemDesks }
    const seen = new Set<string>()
    for (const d of queueDesks(file)) {
      if (seen.has(d.id)) continue // a duplicated id would make two desks share one name: keep the first
      seen.add(d.id)
      const info: DeskInfo = { id: d.id, name: d.name || d.id, color: readDeskColor(d.color), ...(d.asleep === true ? { asleep: true } : {}) }
      this.row.push(info)
      this.mount(info).desk.fromJSON(d)
    }
    // The counter survives the load (and an empty file's fresh desk): kept ids are never handed out again.
    this.seq = deskSeqOf(this.row, Math.max(this.seq, deskSeqOf([], layout.deskSeq)))
    if (this.row.length === 0) { this.fromEmpty(); return }
    for (const info of this.system.values()) this.mountSystem(info)
    const active = resolveActiveDesk({ ...file, desks: queueDesks(file) }, new Set(this.system.keys()))
    this.pendingActive = isSystemDeskId(file, layout.activeDesk) && !this.system.has(layout.activeDesk) ? layout.activeDesk : undefined
    this.mru = [this.system.has(active) ? this.row[0]!.id : active]
    this.activeId = this.mounted.has(active) ? active : this.row[0]!.id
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
