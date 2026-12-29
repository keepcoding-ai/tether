// The two side bars (F10) on screen: each is a strip of icons (one per pad on that side) and the area of the pad open on
// it, with a sash to resize it. The rules (which pad is where, the toggle, moving, restoring) are app/renderer/sidebar-rules.ts;
// this file draws them and keeps the pads' views.
//
// Views: one per global pad, one per desk for a per-desk pad, created when first shown or when layout.json has a state
// for them. Every view lives in one layer over the workbench (#pads), positioned on its side at that side bar's width,
// and stays mounted while hidden (`visibility:hidden` + `inert`, never `display:none`): a closed pad, or the pad of
// another desk, keeps its size, so nothing in it (a terminal) is resized or detached — the technique of the inactive
// desks (desk-set.ts) and the closed drawer (drawer.ts). Moving a pad to the other side only changes its position. The
// side bar itself (strip, the slot the pad covers, the sash) is in the flex row beside #dock, so an open pad takes its
// width from the desks and a closed one gives it back.
import type { ContextMenuEntry, ContextMenuItem, ContextMenuRow, PadCrumb, PadType, PadView } from './ext-api.ts'
import { controlValueText, stepControl, type MenuSwitch } from './menu-control.ts'
import { countLabel, type Badge } from './seal-rules.ts'

import { padContextText } from './pad-head-rules.ts'
import type { PadAgent } from './pad-identity.ts'
import { padDockRow, type PadDockRow } from './pad-dock.ts'
import { createBlankView } from './blank-view.ts'
import { icon, ICON_NAMES, type IconName } from './icons.ts'
import { beginStripDrag, type StripDrag } from './sidebar-reorder.ts'
import { createActionBar, type ActionBar } from './action-bar.ts'
import { phoneDrawer, type LentView } from './phone-drawer.ts'
import {
  DEFAULT_SIDEBAR_WIDTH, emptySideBars, fitWidth, clampWidth, closeFloat, floatPadOn, MIN_SIDEBAR_WIDTH, padMode, padWidth, setPadMode, setPadWidth, type PadMode, isMoved, isNarrowWorkbench, keepOneOpen, movePad, openPad, padsOn, placePad, padToggleCommand, panelIdsOfPad, panelPadKey, reorderPad, resetOrder, restorePad, SIDES, sideOf,
  otherSide, togglePad, toggleSideBar, shownPadOn, togglePadFollowing, openPadFollowing, toggleSideBarFollowing, type PadOwners, type PadDescriptor, type Side, type SideBarsLayout,
  arrangementOf, generalSideBars, hasOwnArrangement, keepDeskArrangements, loadArrangements, readArrangement, setOwnArrangement, settleArrangements, showDeskArrangement, type DeskArrangements, type PadArrangement,
} from './sidebar-rules.ts'

export interface SideBarsHost {
  /** The pads declared by the extensions that are on, in registration order. */
  pads(): readonly PadDescriptor[]
  /** What a pad shows (registered by its extension's activate), if any. */
  padType(id: string): PadType | undefined
  /** The badge an extension put on the pad's icon. */
  badgeOf?(padId: string): Badge | undefined
  activeDeskId(): string
  deskName(id: string): string
  /** The focusable panel the per-panel pads follow (the pane the Foco de Mesa is on); undefined when there is none. */
  activePanelId(): string | undefined
  /** Setting `ui.padsFollowFocus`: scoped pads open only for the panel / desk they were opened on. */
  padsFollowFocus(): boolean
  /** A panel's name as its tab shows it. */
  panelName(id: string): string
  /** The panel's identity when it is an agent's (undefined: the header says its name as text). */
  panelAgent?(id: string): PadAgent | undefined
  /** The key hint of a command ('' when none). */
  hint(commandId: string): string
  /** The person changed something of the side bars (a pad opened or closed, a width, a side, a pad's state): save soon. */
  onChange(): void
  /** Right-click on a pad's icon, or its header's "⋯" (the action bar's: `opts`). */
  onPadMenu(padId: string, x: number, y: number, opener: HTMLElement, opts?: PadMenuOptions): void
  /** The core's items of a pad's menu (PadHost.menuItems). */
  padMenuItems(padId: string): ContextMenuEntry[]
  /** Right-click on a strip's empty space: the strip's own menu ("Restaurar ordem padrão"). */
  onStripMenu?(side: Side, x: number, y: number, actions: { canResetOrder: boolean; resetOrder(): void }): void
  /** A pad that held the keyboard was hidden: give it back to the desks. */
  onFocusLost(): void
}

/** A pad's menu as its header's action bar opens it: without the strip (the bar is the strip), or a pinned group's rows. */
export interface PadMenuOptions { strip?: boolean; /** The pad icon's short menu (one surface for every pad). */ icon?: boolean; rows?: ContextMenuRow[] }

interface Mounted {
  padId: string
  deskId?: string
  /** The focusable panel a per-panel pad's view belongs to. */
  panelId?: string
  wrapper: HTMLElement
  /** The header's action bar: disposed when the wrapper goes. */
  bar: ActionBar
  view: PadView
  shown: boolean
}

/**
 * Every pad wears the core's title bar: a `.pad-card` whose first row is the `.pad-head` (name, the view's context and the
 * desk's or panel's name, the view's pinned items, "⋯", X) and whose body is the view. No view draws a header of its own.
 *
 * A pad that holds panes (`frames`): while it has a tab, the tab strip of its frame is its bar (tab-strip.ts, the pad
 * mode: the tabs where the name would be, then the pins, one "⋯" and the X), and the wrapper carries `.tabs-hosted`: the
 * core's own bar is out of the card, which is then only a box around the frame's own card. With no tab left the core's
 * bar is back (name, "⋯", X). One bar at a time, never two rows.
 */

const STRIP = '.sb-strip'

/** The row of the desk's own arrangement in every pad's menu (sidebar-rules.ts setOwnArrangement): its stable id and texts. */
export const PAD_DESK_OWN_ID = 'pad.desk-own'
const DESK_OWN_LABEL = 'Arranjo próprio nesta mesa'
const DESK_OWN_NOTE = { on: 'Abrir, largura e lado valem só aqui', off: 'Segue o arranjo geral das mesas' }

/** Where a pointer down or an Esc does not take the focus from a float pad: menus, lists and dialogs it may have opened. */
const FLOAT_KEEPS = '[role="menu"], [role="listbox"], dialog[open], .peek, .quick-menu, .sb-gear-menu'
/** Moves a live element without rebuilding it: `moveBefore` where the browser has it (nothing in it restarts), else what was scrolled is put back. */
function moveTo(parent: HTMLElement, el: Element): void {
  const p = parent as unknown as { moveBefore?(node: Node, child: Node | null): void }
  if (p.moveBefore && parent.isConnected && el.isConnected) {
    try { p.moveBefore(el, null); return } catch { /* not allowed between these two: moved the plain way */ }
  }
  const scrolled = [el, ...el.querySelectorAll('*')].flatMap(e => (e.scrollTop || e.scrollLeft ? [{ e, top: e.scrollTop, left: e.scrollLeft }] : []))
  parent.append(el)
  for (const { e, top, left } of scrolled) { e.scrollTop = top; e.scrollLeft = left }
}

/** Esc belongs to what is being typed in or run (terminal, editor, inputs, open dialogs): pads take it only from their chrome. */
const ESC_OWNERS = 'input, textarea, select, [contenteditable="true"], .xterm, .monaco-editor, .md-editor, dialog[open], [role="dialog"]:not([hidden])'

export class SideBars {
  private readonly workbench: HTMLElement
  private readonly layer: HTMLElement
  private readonly asides: Record<Side, HTMLElement>
  private readonly host: SideBarsHost
  private state: SideBarsLayout = emptySideBars()
  /**
   * The general arrangement and the desks that keep their own ("Arranjo próprio nesta mesa", sidebar-rules.ts). `state`
   * holds the arrangement of `shownDesk`; its record here is behind until settled (a desk switch, the switch, a save).
   */
  private arrangements: DeskArrangements = { general: arrangementOf(emptySideBars()), own: {} }
  private shownDesk: string | undefined
  /** The saved state of each desk's per-desk pads (desk id → pad id → state), as read; live views overwrite at save time. */
  private readonly deskStates = new Map<string, Record<string, unknown>>()
  private readonly views = new Map<string, Mounted>()
  /** What each mounted view set as its context (see PadHost.setContext). */
  private readonly contexts = new WeakMap<HTMLElement, string>()
  /** The core's bar of each wrapper that has one, in its card or out of it (see hostTabs). */
  private readonly heads = new WeakMap<HTMLElement, HTMLElement>()
  /** The trail painted in each header (see paintCrumb): its elements and the view's crumb now. */
  private readonly crumbs = new WeakMap<HTMLElement, { back: HTMLButtonElement; sep: HTMLElement; item: HTMLElement; crumb: PadCrumb }>()
  /** The view keys whose view is being created right now (see ensureView). */
  private readonly creating = new Set<string>()
  /** A per-panel pad shown while no panel has the focus: just the blank view saying so (one per pad, no state). */
  private readonly noTarget = new Map<string, { wrapper: HTMLElement; bar: ActionBar }>()
  /** Pads by how recently they were opened or focused (the palette's "Mover prancheta…" acts on the first one still open). */
  private mru: string[] = []
  /** The workbench is narrow (sidebar-rules.ts NARROW_BELOW): the open pad is a drawer over the desks, one at a time. */
  private narrow = false
  /**
   * The window of a phone (narrow.ts): the strips are out (phone-bars.ts has the bars) and one pad at a time comes up in the
   * drawer (phone-drawer.ts), its live element moved in there and back. Which one is only this screen's of now (`phonePad`): the
   * arrangement (`state`) stays as it is and comes back with the room.
   */
  private phone = false
  private phonePad: string | undefined
  /** Where the drawer holds the pad open in it, and every holder that still has one (a drawer on its way down). */
  private holder: HTMLElement | undefined
  private readonly holders = new Set<HTMLElement>()
  private readonly scrim: HTMLElement
  /** Each side's float sash: on the float pad's outer edge, in #pads (the float is over the side bar's own sash). */
  private readonly floatSash: Record<Side, HTMLElement>
  /** The gear at the foot of each strip (kept across redraws) and the menu it opened, if any (one at a time). */
  private readonly gears: Record<Side, HTMLButtonElement>
  /** The icon drag in progress, if any (sidebar-reorder.ts), and the click it must swallow when it ends. */
  private stripDrag: (StripDrag & { side: Side }) | undefined
  private swallowClick = false
  private gearMenu: { side: Side; el: HTMLElement; dispose: () => void } | undefined
  /** The wrappers shown on each side now (sticky, float): the only ones whose width a width pass writes. */
  private shownWrappers: Record<Side, { sticky?: HTMLElement; float?: HTMLElement }> = { left: {}, right: {} }

  constructor(workbench: HTMLElement, host: SideBarsHost) {
    this.workbench = workbench
    this.host = host
    this.layer = workbench.querySelector<HTMLElement>('#pads')!
    this.asides = { left: workbench.querySelector<HTMLElement>('#sidebar-left')!, right: workbench.querySelector<HTMLElement>('#sidebar-right')! }
    this.scrim = workbench.querySelector<HTMLElement>('#pads-scrim')!
    // Narrow mode: a click outside the drawer (the scrim over the desks) closes it, and so does Esc.
    this.scrim.addEventListener('mousedown', ev => { ev.preventDefault(); this.closeDrawer() })
    // Esc pressed in a float closes it before its content sees it (an empty frame's blank panel would take it to cancel),
    // except where something is typed in or run (ESC_OWNERS): there Esc stays the content's.
    document.addEventListener('keydown', ev => {
      if (ev.key !== 'Escape' || ev.defaultPrevented || !this.anyFloat()) return
      const t = ev.target as Element | null
      const inside = this.floatSideOf(t)
      if (!inside || t?.closest?.(ESC_OWNERS)) return
      ev.preventDefault()
      ev.stopPropagation()
      this.closeFloats([inside])
    }, true)
    document.addEventListener('keydown', ev => {
      if (ev.key !== 'Escape' || ev.defaultPrevented) return
      const t = ev.target as Element | null
      if (t?.closest?.(ESC_OWNERS)) return
      // Esc nobody took, with a float open: every float closes.
      if (this.anyFloat()) {
        ev.preventDefault()
        this.closeFloats(SIDES)
        return
      }
      if (!this.narrow || (!this.openOn('left') && !this.openOn('right'))) return
      ev.preventDefault()
      this.closeDrawer()
    })
    // A float closes when the focus leaves it: a pointer down anywhere but in it, its sash, its side's icons and the menus
    // and dialogs it opened. One listener for the window, out at once while no float is open. On a strip (an icon of the
    // other side), the float closes on the click instead: redrawing the strips at the pointer down would take the button
    // from under the pointer and the click would never reach it.
    document.addEventListener('pointerdown', ev => {
      if (!this.anyFloat()) return
      const t = ev.target as Element | null
      if (t?.closest?.(STRIP)) return
      this.closeFloats(SIDES.filter(s => !this.keepsFloat(s, t)))
    }, true)
    document.addEventListener('click', ev => {
      if (!this.anyFloat()) return
      const t = ev.target as Element | null
      if (!t?.closest?.(STRIP)) return
      this.closeFloats(SIDES.filter(s => !this.keepsFloat(s, t)))
    }, true)
    this.floatSash = { left: this.makeFloatSash('left'), right: this.makeFloatSash('right') }
    this.gears = { left: this.makeGear('left'), right: this.makeGear('right') }
    for (const side of SIDES) this.wireSash(side)
    this.layer.addEventListener('focusin', ev => {
      const id = (ev.target as Element | null)?.closest?.<HTMLElement>('.pad')?.dataset.pad
      if (id) this.touch(id)
    })
    // The sizes applyWidths needs come from the observer's entries, measured by the browser at its own layout: reading them
    // in applyWidths, right after render() wrote the strips and views, forced a layout of the whole window on every call.
    const observer = new ResizeObserver(entries => {
      for (const e of entries) {
        const w = Math.round(e.borderBoxSize?.[0]?.inlineSize ?? e.contentRect.width)
        if (e.target === workbench) this.workbenchWidth = Math.round(e.contentRect.width)
        else this.stripWidth[e.target === this.strip('left') ? 'left' : 'right'] = w
      }
      this.applyWidths()
    })
    observer.observe(workbench)
    for (const s of SIDES) observer.observe(this.strip(s))
    // The strip's own menu, from its empty space (an icon opens its pad's menu, the gear has none).
    for (const s of SIDES) this.strip(s).addEventListener('contextmenu', ev => {
      if ((ev.target as Element).closest('.sb-icon, .sb-gear') || !this.host.onStripMenu) return
      ev.preventDefault()
      this.host.onStripMenu(s, ev.clientX, ev.clientY, { canResetOrder: !!this.state.order?.[s], resetOrder: () => this.resetOrder(s) })
    })
  }

  /** Sizes last seen by the ResizeObserver (undefined until it first reports); a strip hidden with its side reports 0. */
  private workbenchWidth: number | undefined
  private readonly stripWidth: Record<Side, number | undefined> = { left: undefined, right: undefined }
  /** The inputs of the last width pass: a pass with the same ones writes nothing. */
  private widthKey = ''

  private strip(side: Side): HTMLElement { return this.asides[side].querySelector<HTMLElement>(STRIP)! }

  // ---------- state ----------

  get layout(): SideBarsLayout { return this.state }

  /** Replaces everything with a file's side bars and its desks' pad states; views are created for the saved states. */
  load(layout: SideBarsLayout, desks: readonly { id: string; pads?: Record<string, unknown>; padArrangement?: unknown }[]): void {
    this.stripDrag?.cancel()
    for (const m of this.views.values()) this.disposeView(m)
    this.views.clear()
    for (const t of this.noTarget.values()) this.dropWrapper(t)
    this.noTarget.clear()
    this.deskStates.clear()
    const own: Record<string, PadArrangement> = {}
    for (const d of desks) { const a = readArrangement(d.padArrangement); if (a) own[d.id] = a }
    this.shownDesk = this.host.activeDeskId()
    const loaded = loadArrangements(layout, own, this.shownDesk)
    this.arrangements = loaded.arr
    this.state = loaded.layout
    for (const d of desks) if (d.pads && Object.keys(d.pads).length) this.deskStates.set(d.id, { ...d.pads })
    for (const pad of this.host.pads()) {
      if (pad.scope === 'global') { if (pad.id in layout.pads) this.ensureView(pad, undefined) }
      else if (pad.scope === 'panel') for (const panelId of panelIdsOfPad(layout.pads, pad.id)) this.ensureView(pad, undefined, panelId)
      else for (const d of desks) if (this.deskStates.get(d.id)?.[pad.id] !== undefined) this.ensureView(pad, d.id)
    }
    this.mru = SIDES.map(s => this.state[s].open).filter((x): x is string => !!x)
    this.render()
  }

  /** The side bars as layout.json keeps them: the global pads' states serialized from their live views. */
  toJSON(): SideBarsLayout {
    const general = generalSideBars(this.arrangements, this.state, this.shownDesk)
    const pads = { ...this.state.pads }
    for (const m of this.views.values()) {
      if (m.deskId !== undefined || !m.view.serialize) continue
      pads[m.panelId === undefined ? m.padId : panelPadKey(m.padId, m.panelId)] = m.view.serialize()
    }
    // A float open now is not saved: it would come back open with nothing having the focus in it.
    const side = (s: Side) => { const { float: _f, ...rest } = general[s]; return rest }
    return { ...general, left: side('left'), right: side('right'), pads }
  }

  /** A desk's own arrangement for its entry in layout.json (undefined when it follows the general one). */
  deskArrangement(deskId: string): PadArrangement | undefined {
    if (!hasOwnArrangement(this.arrangements, deskId)) return undefined
    return settleArrangements(this.arrangements, this.state, this.shownDesk).own[deskId]
  }

  /** Whether the desk on screen keeps its own arrangement (the switch of the pad's menu). */
  isDeskOwn(): boolean { this.followDesk(); return hasOwnArrangement(this.arrangements, this.shownDesk) }

  /**
   * The row "Arranjo próprio nesta mesa" of every pad's menu: a switch over the desk on screen, drawn in the row (moving it
   * leaves the menu open), with the line under it saying what the value means.
   */
  deskOwnItem(): ContextMenuItem {
    const control: MenuSwitch = { kind: 'switch', get: () => this.isDeskOwn(), set: v => this.setDeskOwn(v) }
    return {
      id: PAD_DESK_OWN_ID, icon: 'sliders-horizontal', label: DESK_OWN_LABEL, control, switchNote: DESK_OWN_NOTE,
      checked: control.get(), tip: `${DESK_OWN_LABEL}: ${controlValueText(control)}`,
      run: () => stepControl(control),
    }
  }

  /** The switch "Arranjo próprio nesta mesa" on the desk on screen: on copies the general arrangement, off goes back to it. */
  setDeskOwn(on: boolean): void {
    this.followDesk()
    const desk = this.shownDesk
    if (desk === undefined || on === hasOwnArrangement(this.arrangements, desk)) return
    const r = setOwnArrangement(this.arrangements, this.state, desk, on)
    this.arrangements = r.arr
    // The pinned switch in the pads' bars shows the value: drawn again when next seen.
    for (const m of this.views.values()) m.bar.changed()
    for (const t of this.noTarget.values()) t.bar.changed()
    if (r.layout !== this.state) this.apply(r.layout, undefined)
    else this.host.onChange()
  }

  /**
   * The desk on screen changed: its arrangement (its own, else the general one) takes the side bars, in the same pass that
   * draws the desk. Draws only when the look changed; true then.
   */
  syncDesk(): void { if (this.followDesk()) this.render() }

  /** Puts the arrangement of the active desk in `state` when another desk came to the screen; true when the look changed. */
  private followDesk(): boolean {
    const desk = this.host.activeDeskId()
    if (desk === this.shownDesk) return false
    const r = showDeskArrangement(this.arrangements, this.state, this.shownDesk, desk)
    this.shownDesk = desk
    this.arrangements = r.arr
    if (r.layout === this.state) return false
    const before = this.state.modes
    this.state = r.layout
    this.notifyModeFlips(before)
    return true
  }

  /** The pads whose mode differs between `before` and the state now hear it (their dock row is drawn again). */
  private notifyModeFlips(before: SideBarsLayout['modes']): void {
    const next = this.state.modes
    if (before === next) return
    const flipped = [...new Set([...Object.keys(before ?? {}), ...Object.keys(next ?? {})])].filter(id => (before?.[id] === 'float') !== (next?.[id] === 'float'))
    for (const id of flipped) this.modeChanged(id)
  }

  /** A desk's per-desk pad states for layout.json (undefined when it has none). */
  deskPads(deskId: string): Record<string, unknown> | undefined {
    const out = { ...this.deskStates.get(deskId) }
    for (const m of this.views.values()) if (m.deskId === deskId && m.view.serialize) out[m.padId] = m.view.serialize()
    return Object.keys(out).length ? out : undefined
  }

  /** The desks now: the views and states of a desk that is gone go with it. */
  syncDesks(ids: readonly string[]): void {
    const alive = new Set(ids)
    // A desk that is gone takes its own arrangement with it; when it was on screen, the next desk shows its own.
    this.arrangements = keepDeskArrangements(settleArrangements(this.arrangements, this.state, this.shownDesk), alive)
    if (this.shownDesk !== undefined && !alive.has(this.shownDesk)) this.shownDesk = undefined
    for (const [key, m] of this.views) if (m.deskId !== undefined && !alive.has(m.deskId)) { this.disposeView(m); this.views.delete(key) }
    for (const id of [...this.deskStates.keys()]) if (!alive.has(id)) this.deskStates.delete(id)
    this.render()
  }

  // ---------- what the person does ----------

  /** Enters or leaves the phone's way, always with no pad over the work. */
  setPhone(on: boolean): void {
    if (this.phone === on) return
    if (this.holder) phoneDrawer.close()
    this.phone = on
    this.phonePad = undefined
    this.holder = undefined
    for (const h of [...this.holders]) this.sendHome(h)
    this.closeGearMenu()
    this.render()
  }
  /** The pads of a side, in its order (the phone's second bar). */
  padsOf(side: Side): PadDescriptor[] { this.followDesk(); return padsOn(this.host.pads(), this.state, side) }
  /** Back to the work: the pad over it closes. Nothing outside the phone's way. */
  uncover(): void { if (this.phonePad !== undefined) this.showPhonePad(undefined, false) }
  private showPhonePad(padId: string | undefined, focus: boolean): void {
    if (padId === undefined) { if (this.holder) phoneDrawer.close(); return }
    if (padId !== this.phonePad) {
      const pad = this.pad(padId)
      if (!pad) return
      const holder = document.createElement('div')
      holder.className = 'dwr-pad'
      const key = `pad:${sideOf(this.state, pad)}:${padId}`
      const view: LentView = {
        title: pad.title, body: holder,
        onClose: () => {
          if (this.holder !== holder) return
          this.holder = undefined
          this.phonePad = undefined
          this.render()
        },
        onLeft: () => { this.sendHome(holder) },
      }
      phoneDrawer.open(key, view) // the pad that was there closes first
      if (phoneDrawer.key !== key) return
      this.holder = holder
      this.holders.add(holder)
      this.phonePad = padId
      this.touch(padId)
      this.render()
    }
    // Under a finger the keyboard only comes up when a field is tapped.
    if (focus && !document.body.classList.contains('by-touch')) requestAnimationFrame(() => this.focus(padId))
  }
  /** The drawer's pad is the one shown now: another desk or panel may have come in front while it is open. */
  private fillHolder(): void {
    const holder = this.holder
    if (!holder) return
    const shown = this.shownWrappers.left.sticky ?? this.shownWrappers.right.sticky
    for (const c of [...holder.children]) if (c !== shown) moveTo(this.layer, c)
    if (shown && shown.parentElement !== holder) moveTo(holder, shown)
  }
  private sendHome(holder: HTMLElement): void {
    this.holders.delete(holder)
    for (const c of [...holder.children]) moveTo(this.layer, c)
  }

  toggle(padId: string, focus = true): void {
    if (this.phone) { this.showPhonePad(this.phonePad === padId ? undefined : padId, focus); return }
    const o = this.owners()
    this.apply(o ? togglePadFollowing(this.state, this.host.pads(), padId, o) : togglePad(this.state, this.host.pads(), padId), focus ? padId : undefined)
  }
  open(padId: string, focus = true): void {
    if (this.phone) { this.showPhonePad(padId, focus); return }
    const o = this.owners()
    this.apply(o ? openPadFollowing(this.state, this.host.pads(), padId, o) : openPad(this.state, this.host.pads(), padId), focus ? padId : undefined)
  }
  toggleSide(side: Side): void {
    if (this.phone) { const last = this.openOn(side) ?? padsOn(this.host.pads(), this.state, side)[0]; if (last) this.toggle(last.id); return }
    const o = this.owners()
    const before = this.openOn(side)?.id
    const next = o ? toggleSideBarFollowing(this.state, this.host.pads(), side, o) : toggleSideBar(this.state, this.host.pads(), side)
    const after = shownPadOn(this.host.pads(), next, side, o)?.id
    this.apply(next, after && after !== before ? after : undefined)
  }
  /** Moves a pad's icon to `index` of its strip (its place among the other icons) and saves. */
  reorder(padId: string, index: number): void {
    const side = this.padSide(this.state, padId)
    if (side) this.apply(reorderPad(this.state, this.host.pads(), side, padId, index), undefined)
  }
  resetOrder(side: Side): void { this.apply(resetOrder(this.state, side), undefined) }
  move(padId: string): void { this.apply(movePad(this.state, this.host.pads(), padId), padId) }
  restore(padId: string): void { this.apply(restorePad(this.state, this.host.pads(), padId), padId) }

  /** A pad to side `to` with no gesture of the person: a closed one stays closed, and the keyboard stays, in the pad when it was there. */
  place(padId: string, to: Side): void {
    const held = [...this.views.values()].some(m => m.padId === padId && m.wrapper.contains(document.activeElement))
    this.apply(placePad(this.state, this.host.pads(), padId, to), held ? padId : undefined)
  }

  /** The sticky pad open on a side (declared and on that side), if any. */
  openOn(side: Side): PadDescriptor | undefined {
    if (this.phone) { const pad = this.phonePad === undefined ? undefined : this.pad(this.phonePad); return pad && sideOf(this.state, pad) === side ? pad : undefined }
    return shownPadOn(this.host.pads(), this.state, side, this.owners())
  }

  /** The float pad open over a side, if any. */
  floatOn(side: Side): PadDescriptor | undefined { return this.phone ? undefined : floatPadOn(this.host.pads(), this.state, side) }

  /** A pad's mode (sticky by default). */
  modeOf(padId: string): PadMode { return padMode(this.state, padId) }

  /** Sets how a pad opens: the gear's Fixa / Flutua, the pad's dock row (dockItem) and the e2e's hook. */
  setMode(padId: string, mode: PadMode): void { this.apply(setPadMode(this.state, this.host.pads(), padId, mode), undefined) }

  /** The pad's dock row (pad-dock.ts): the last row of its menu, pinned by the app; it flips the mode the gear sets. */
  dockItem(padId: string): PadDockRow { return padDockRow(this.modeOf(padId), mode => this.setMode(padId, mode)) }

  /** Who hears a pad's mode change (a bar that shows its dock row out of the core's header: a frames pad's tab strip). */
  private readonly modeListeners = new Set<(padId: string) => void>()

  /** Calls `listener` with the pad's id whenever a pad's mode changes; returns the dispose. */
  onModeChange(listener: (padId: string) => void): () => void {
    this.modeListeners.add(listener)
    return () => { this.modeListeners.delete(listener) }
  }

  /** A pad's mode changed: the bars that show its dock row draw it again (now if in view, else when next seen). */
  private modeChanged(padId: string): void {
    for (const m of this.views.values()) if (m.padId === padId) m.bar.changed()
    this.noTarget.get(padId)?.bar.changed()
    for (const l of [...this.modeListeners]) l(padId)
  }

  private anyFloat(): boolean { return !this.phone && (this.state.left.float !== undefined || this.state.right.float !== undefined) }

  /** The side whose float `t` is in (its wrapper or its sash), if any. */
  private floatSideOf(t: Element | null): Side | undefined {
    for (const s of SIDES) {
      const w = this.shownWrappers[s].float
      if (t && ((w && w.contains(t)) || this.floatSash[s].contains(t))) return s
    }
    return undefined
  }

  /** Whether a pointer down on `t` leaves `side`'s float open: in it, on its sash, on its own icons, anywhere on the other side, in a menu or dialog. */
  private keepsFloat(side: Side, t: Element | null): boolean {
    if (!this.state[side].float) return true
    if (!t) return false
    if (this.floatSideOf(t) === side) return true
    if (this.strip(side).contains(t) && t.closest('.sb-icon')) return true
    // The sides are independent: the other side's bar (strip, sash), its pads and its float leave this float open.
    const other = otherSide(side)
    if (this.asides[other].contains(t) || this.floatSash[other].contains(t) || t.closest<HTMLElement>('#pads > .pad')?.dataset.side === other) return true
    return !!t.closest(FLOAT_KEEPS)
  }

  private closeFloats(sides: readonly Side[]): void {
    let next = this.state
    for (const s of sides) next = closeFloat(next, s)
    this.apply(next, undefined)
  }

  /** The current owners when the setting `ui.padsFollowFocus` is on; undefined (the default behaviour) when off. */
  private owners(): PadOwners | undefined {
    return this.host.padsFollowFocus() ? { deskId: this.host.activeDeskId(), panelId: this.host.activePanelId() } : undefined
  }
  isOpen(padId: string): boolean { return SIDES.some(s => this.openOn(s)?.id === padId || this.floatOn(s)?.id === padId) }
  sideOf(padId: string): Side | undefined { const p = this.pad(padId); return p ? sideOf(this.state, p) : undefined }
  isMoved(padId: string): boolean { const p = this.pad(padId); return !!p && isMoved(this.state, p) }

  /** The pad commands without a name act on: the one most recently opened or focused that is still open. */
  current(): string | undefined { return this.mru.find(id => this.isOpen(id)) }

  /** The view shown for a pad now (its desk's, for a per-desk pad). */
  shownView(padId: string): PadView | undefined {
    for (const m of this.views.values()) if (m.padId === padId && m.shown) return m.view
    return undefined
  }

  focus(padId: string): void { this.shownView(padId)?.focus() }

  /** A pad's view (of a desk for a desk pad, of a panel for a panel pad: `owner`), created if it never showed: where a closing desk's pad content goes. */
  viewOf(padId: string, owner: string | undefined): PadView | undefined {
    const pad = this.pad(padId)
    if (!pad) return undefined
    if (pad.scope === 'panel' && !owner) return undefined
    const m = this.ensureView(pad, pad.scope === 'desk' ? owner : undefined, pad.scope === 'panel' ? owner : undefined)
    if (m) this.render()
    return m?.view
  }

  /**
   * Takes a frames pad's frame away (app/renderer/panel-frames.ts): its view goes without saving anything and so does its saved
   * state. A pad shown for that owner right now gets a fresh view on the next render (seeded like a new one).
   */
  dropFrame(padId: string, owner: { deskId?: string; panelId?: string }, redraw = true): void {
    const key = this.viewKey(padId, owner.deskId, owner.panelId)
    const m = this.views.get(key)
    if (m) {
      this.views.delete(key)
      try { m.view.dispose() } catch (err) { console.error(`prancheta ${padId}: erro ao descartar a vista`, err) }
      this.dropWrapper(m)
    }
    if (owner.deskId !== undefined) {
      const d = this.deskStates.get(owner.deskId)
      if (d) delete d[padId]
    } else {
      const pads = { ...this.state.pads }
      delete pads[owner.panelId === undefined ? padId : panelPadKey(padId, owner.panelId)]
      this.state = { ...this.state, pads }
    }
    if (redraw) this.render()
  }

  /** Puts a frame's saved state back (undo of `dropFrame`): whatever view stands there now is replaced by one built from it. */
  putFrame(padId: string, owner: { deskId?: string; panelId?: string }, state: unknown): void {
    this.dropFrame(padId, owner, false)
    if (owner.deskId !== undefined) this.deskStates.set(owner.deskId, { ...this.deskStates.get(owner.deskId), [padId]: state })
    else this.state = { ...this.state, pads: { ...this.state.pads, [owner.panelId === undefined ? padId : panelPadKey(padId, owner.panelId)]: state } }
    const pad = this.pad(padId)
    if (pad) this.ensureView(pad, owner.deskId, owner.panelId)
    this.render()
  }

  /** The panel frames' records (SideBarsLayout.meta), saved with the side bars. */
  get meta(): Record<string, unknown> { return this.state.meta ?? {} }
  setMeta(meta: Record<string, unknown>): void {
    const { meta: _old, ...rest } = this.state
    this.state = Object.keys(meta).length ? { ...rest, meta } : rest
  }

  private pad(id: string): PadDescriptor | undefined { return this.host.pads().find(p => p.id === id) }

  /** A pad's own title, with no desk or panel suffix (the name of its surface in the quick-actions screen). */
  padDescriptorTitle(padId: string): string | undefined { return this.pad(padId)?.title }

  /** A pad's title as its header shows it: a desk pad carries the active desk's name ('Prancheta da mesa · Soul'), a panel pad its panel's. */
  padTitle(padId: string, deskId?: string, panelId?: string): string {
    const pad = this.pad(padId)
    if (!pad) return padId
    const desk = pad.scope === 'desk' ? (deskId ?? this.host.activeDeskId()) : undefined
    if (desk) return `${pad.title} · ${this.host.deskName(desk)}`
    const panel = pad.scope === 'panel' ? (panelId ?? this.host.activePanelId()) : undefined
    return panel ? `${pad.title} · ${this.host.panelName(panel)}` : pad.title
  }

  private touch(id: string): void { this.mru = [id, ...this.mru.filter(x => x !== id)].slice(0, 16) }

  /** Closes whichever pad is open as a drawer (the scrim, Esc). */
  private closeDrawer(): void {
    if (this.phone) { this.showPhonePad(undefined, false); return }
    let next = this.state
    for (const side of SIDES) if (next[side].open) { const { open: _o, ...rest } = next[side]; next = { ...next, [side]: rest } }
    this.apply(next, undefined)
  }

  /** The side a pad is on in `layout`. */
  private padSide(layout: SideBarsLayout, padId: string): Side | undefined {
    const p = this.pad(padId)
    return p ? sideOf(layout, p) : undefined
  }

  private apply(next: SideBarsLayout, focus: string | undefined): void {
    // Narrow: one drawer at a time; the pad just opened (else the most recent one) keeps its side.
    if (this.narrow && !this.phone && next.left.open && next.right.open) {
      const recent = this.mru.find(id => next.left.open === id || next.right.open === id)
      const keep = (focus && this.padSide(next, focus)) || (recent && this.padSide(next, recent)) || 'left'
      next = keepOneOpen(next, keep)
    }
    if (next === this.state) return
    const hadFocus = this.layer.contains(document.activeElement)
    const before = this.state.modes
    this.state = next
    if (focus && this.isOpen(focus)) this.touch(focus)
    this.render()
    this.notifyModeFlips(before)
    this.host.onChange()
    if (focus && this.isOpen(focus)) requestAnimationFrame(() => this.focus(focus))
    else if (hadFocus && !this.layer.contains(document.activeElement)) this.host.onFocusLost()
  }

  // ---------- drawing ----------

  /** Strips, which views show, widths. Called after every change of the pads, the state or the active desk. */
  render(): void {
    this.followDesk()
    const pads = this.host.pads()
    const desk = this.host.activeDeskId()
    const panel = this.host.activePanelId()
    const floats: Record<Side, PadDescriptor | undefined> = { left: this.floatOn('left'), right: this.floatOn('right') }
    const sticky: Record<Side, PadDescriptor | undefined> = { left: this.openOn('left'), right: this.openOn('right') }
    for (const side of SIDES) {
      const here = padsOn(pads, this.state, side)
      const open = sticky[side]
      const float = floats[side]
      const aside = this.asides[side]
      // A side with no pad has no strip at all.
      aside.hidden = here.length === 0
      aside.classList.toggle('open', !!open)
      // The float covers the sticky's edge: its sash goes while the float is over it (the float has its own).
      aside.classList.toggle('float-open', !!float)
      this.floatSash[side].hidden = !float
      // The strip showing with its pad closed: the desks sit flush to it (styles.css `#workbench.flush-left #dock`). A class
      // set here, not a `:has()` on the workbench: that one is asked again on every node that changes below it.
      this.workbench.classList.toggle(`flush-${side}`, !aside.hidden && !open)
      const strip = aside.querySelector<HTMLElement>(STRIP)!
      // The strip is redrawn; a button that had the keyboard (Enter, Space) keeps it.
      const focused = (strip.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.pad : undefined)
      // The strip being dragged is not redrawn under the pointer: it is, once the drag ends (StripDrag.stale).
      if (this.stripDrag?.active && this.stripDrag.side === side) this.stripDrag.stale = true
      else strip.replaceChildren(...here.map(p => this.iconButton(p, p.id === open?.id ? 'sticky' : p.id === float?.id ? 'float' : undefined)), this.gears[side])
      if (this.gearMenu?.side === side) this.fillGearMenu(side, here)
      if (focused) strip.querySelector<HTMLElement>(`[data-pad="${CSS.escape(focused)}"]`)?.focus()
      for (const p of [open, float]) {
        if (!p) continue
        if (p.scope === 'panel' && !panel) this.ensureNoTarget(p)
        else this.ensureView(p, p.scope === 'desk' ? desk : undefined, p.scope === 'panel' ? panel : undefined)
      }
    }
    const shownWrappers: Record<Side, { sticky?: HTMLElement; float?: HTMLElement }> = { left: {}, right: {} }
    /** Whether `pad` is shown on `side` now (sticky or float), and in which mode. */
    const shownAs = (pad: PadDescriptor | undefined, side: Side | undefined): 'sticky' | 'float' | undefined =>
      !pad || !side ? undefined : sticky[side]?.id === pad.id ? 'sticky' : floats[side]?.id === pad.id ? 'float' : undefined
    for (const [padId, { wrapper: el }] of this.noTarget) {
      const pad = this.pad(padId)
      const side = pad ? sideOf(this.state, pad) : undefined
      const as = panel ? undefined : shownAs(pad, side)
      const shown = !!as
      if (side) el.dataset.side = side
      el.classList.toggle('floating', !!pad && padMode(this.state, pad.id) === 'float')
      if (as && side) shownWrappers[side][as] = el
      el.classList.toggle('shown', shown)
      el.toggleAttribute('inert', !shown)
      el.setAttribute('aria-hidden', String(!shown))
    }
    for (const m of this.views.values()) {
      const pad = this.pad(m.padId)
      const side = pad ? sideOf(this.state, pad) : undefined
      const as = (m.deskId === undefined || m.deskId === desk) && (m.panelId === undefined || m.panelId === panel) ? shownAs(pad, side) : undefined
      const shown = !!as
      if (side) m.wrapper.dataset.side = side
      m.wrapper.classList.toggle('floating', !!pad && padMode(this.state, pad.id) === 'float')
      if (as && side) shownWrappers[side][as] = m.wrapper
      m.wrapper.classList.toggle('shown', shown)
      m.wrapper.toggleAttribute('inert', !shown)
      m.wrapper.setAttribute('aria-hidden', String(!shown))
      // The core's bar, while it is in the card (a pad showing its tabs there has it out: hostTabs paints it when it comes back).
      const head = this.heads.get(m.wrapper)
      if (head?.isConnected && (m.deskId || m.panelId)) this.paintContext(head, this.contexts.get(m.wrapper), m.deskId, m.panelId)
      if (shown !== m.shown) { m.shown = shown; m.view.setVisible?.(shown) }
    }
    this.shownWrappers = shownWrappers
    this.fillHolder()
    this.applyWidths()
  }

  /** Each side's width, fitted to the window: on the slot (the room an open pad takes) and on that side's views. */
  private applyWidths(): void {
    // Reads first, all from the observer's cache; a measure only before it first reported, or for a strip that just
    // appeared (its side was hidden, so it reported 0) and whose new size the observer has not reported yet.
    const width = this.workbenchWidth ?? this.workbench.clientWidth
    const strips = { left: 0, right: 0 }
    for (const s of SIDES) {
      if (this.asides[s].hidden) continue
      const cached = this.stripWidth[s]
      strips[s] = cached ? cached : this.strip(s).offsetWidth
    }
    const openPad = { left: this.openOn('left'), right: this.openOn('right') }
    const open = { left: !!openPad.left, right: !!openPad.right }
    const floatPad = { left: this.floatOn('left'), right: this.floatOn('right') }
    // A sticky pad's width is its own (else its side's); with none open the side's, as before pads had their own.
    const want = (s: Side): number => openPad[s] ? padWidth(this.state, openPad[s].id, s) : this.state[s].width
    const wantFloat = (s: Side): number => floatPad[s] ? padWidth(this.state, floatPad[s].id, s) : 0
    const wrappers = this.shownWrappers
    const key = `${width}|${strips.left}|${strips.right}|${open.left}|${open.right}|${want('left')}|${want('right')}|${!!this.state.left.open}|${!!this.state.right.open}|${wantFloat('left')}|${wantFloat('right')}`
    const sameWrappers = SIDES.every(s => wrappers[s].sticky === this.widthWrappers?.[s].sticky && wrappers[s].float === this.widthWrappers?.[s].float)
    if (key === this.widthKey && sameWrappers) return
    this.widthWrappers = wrappers
    this.widthKey = key
    const narrow = isNarrowWorkbench(width)
    if (narrow !== this.narrow) {
      this.narrow = narrow
      this.workbench.classList.toggle('narrow', narrow)
      // Entering the narrow mode with both pads open: the most recent one stays (after this pass, apply() re-renders).
      if (narrow && !this.phone && this.state.left.open && this.state.right.open) queueMicrotask(() => this.apply({ ...this.state }, undefined))
    }
    this.scrim.hidden = this.phone || !(narrow && (this.state.left.open || this.state.right.open))
    const room = width - strips.left - strips.right
    // Narrow: a drawer takes no room from the desks and the other side is closed, so only the desks' minimum is kept.
    const left = fitWidth(want('left'), room, !narrow && open.right ? want('right') : 0)
    const right = fitWidth(want('right'), room, !narrow && open.left ? left : 0)
    this.workbench.style.setProperty('--sb-left-w', `${left}px`)
    this.workbench.style.setProperty('--sb-right-w', `${right}px`)
    for (const s of SIDES) this.workbench.style.setProperty(`--sb-${s}-strip`, `${strips[s]}px`)
    // A float takes no room from the desks: it fits the room between the strips.
    const fitted: Record<Side, number> = { left, right }
    for (const s of SIDES) {
      const fw = floatPad[s] ? Math.max(MIN_SIDEBAR_WIDTH, Math.min(clampWidth(wantFloat(s)), room)) : 0
      this.workbench.style.setProperty(`--sb-${s}-fw`, `${fw}px`)
      // Each shown pad carries its own width; a hidden one keeps the width it had (nothing in it is resized while closed).
      const st = wrappers[s].sticky
      if (st) st.style.width = `${fitted[s]}px`
      const fl = wrappers[s].float
      if (fl) fl.style.width = `${fw}px`
    }
  }

  /** The wrappers the last width pass wrote (a new set of shown pads writes again even with the same widths). */
  private widthWrappers: Record<Side, { sticky?: HTMLElement; float?: HTMLElement }> | undefined

  /** A side's float sash, in #pads over the float's outer edge; hidden while no float is open there. */
  private makeFloatSash(side: Side): HTMLElement {
    const el = document.createElement('div')
    el.className = 'pad-float-sash'
    el.dataset.side = side
    el.hidden = true
    el.setAttribute('role', 'separator')
    el.setAttribute('aria-orientation', 'vertical')
    el.setAttribute('aria-label', `Largura da prancheta flutuante ${side === 'left' ? 'da esquerda' : 'da direita'}`)
    el.title = 'Arraste para mudar a largura · duplo clique: largura padrão'
    this.layer.append(el)
    return el
  }

  // ---------- the gear menu (M3): how each pad of a side opens ----------

  private makeGear(side: Side): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'sb-gear'
    b.title = 'Configurar pranchetas'
    b.setAttribute('aria-label', 'Configurar pranchetas')
    b.setAttribute('aria-haspopup', 'dialog')
    b.append(icon('gear-six'))
    b.addEventListener('mousedown', ev => ev.preventDefault())
    b.addEventListener('click', () => { if (this.gearMenu?.side === side) this.closeGearMenu(); else this.openGearMenu(side) })
    return b
  }

  private openGearMenu(side: Side): void {
    this.closeGearMenu()
    // Read before any write: where the gear sits now places the menu beside it.
    const r = this.gears[side].getBoundingClientRect()
    const vw = window.innerWidth, vh = window.innerHeight
    const el = document.createElement('div')
    el.className = 'sb-gear-menu'
    el.dataset.side = side
    // A settings popover (each pad's Fixa/Flutua radios and a reset), not an action menu: role dialog, like the other popovers.
    el.setAttribute('role', 'dialog')
    el.setAttribute('aria-label', 'Configurar pranchetas')
    el.style.bottom = `${Math.max(4, vh - r.bottom)}px`
    if (side === 'left') el.style.left = `${r.right + 6}px`
    else el.style.right = `${vw - r.left + 6}px`
    const down = (ev: PointerEvent): void => {
      const t = ev.target as Node | null
      if (t && (el.contains(t) || this.gears[side].contains(t))) return
      this.closeGearMenu()
    }
    const key = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return
      ev.preventDefault()
      ev.stopPropagation()
      this.closeGearMenu()
    }
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('keydown', key, true)
    this.gearMenu = { side, el, dispose: () => { document.removeEventListener('pointerdown', down, true); document.removeEventListener('keydown', key, true); el.remove() } }
    this.gears[side].classList.add('active')
    this.gears[side].setAttribute('aria-expanded', 'true')
    this.fillGearMenu(side, padsOn(this.host.pads(), this.state, side))
    document.body.append(el)
  }

  private closeGearMenu(): void {
    const m = this.gearMenu
    if (!m) return
    this.gearMenu = undefined
    m.dispose()
    this.gears[m.side].classList.remove('active')
    this.gears[m.side].setAttribute('aria-expanded', 'false')
  }

  /** (Re)writes the open menu's rows from the state: called on open and by render() while it is open. */
  private fillGearMenu(side: Side, here: readonly PadDescriptor[]): void {
    const el = this.gearMenu!.el
    const modes = here.map(p => padMode(this.state, p.id))
    const all = modes.every(m => m === 'sticky') ? 'sticky' : modes.every(m => m === 'float') ? 'float' : undefined
    const head = document.createElement('h4')
    head.textContent = side === 'left' ? 'Pranchetas da esquerda' : 'Pranchetas da direita'
    const row = (cls: string, ic: IconName | undefined, name: string): HTMLElement => {
      const r = document.createElement('div')
      r.className = `sgm-row ${cls}`
      if (ic && ICON_NAMES.includes(ic)) r.append(icon(ic))
      else r.append(document.createElement('span'))
      const n = document.createElement('span')
      n.className = 'sgm-name'
      n.textContent = name
      r.append(n)
      return r
    }
    const seg = (lit: PadMode | undefined, set: (m: PadMode) => void): HTMLElement => {
      const s = document.createElement('div')
      s.className = 'sgm-seg'
      s.setAttribute('role', 'radiogroup')
      s.setAttribute('aria-label', 'Modo')
      for (const [m, label] of [['sticky', 'Fixa'], ['float', 'Flutua']] as const) {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = `sgm-${m}${lit === m ? ' sel' : ''}`
        b.dataset.mode = m
        b.textContent = label
        b.setAttribute('role', 'radio')
        b.setAttribute('aria-checked', String(lit === m))
        b.addEventListener('click', () => set(m))
        s.append(b)
      }
      return s
    }
    const allRow = row('sgm-all', 'squares-four', 'Todas')
    allRow.append(seg(all, m => this.setSideModes(side, m)))
    const rows = here.map(p => {
      const r = row('sgm-pad', p.icon as IconName, p.title)
      r.dataset.pad = p.id
      r.append(seg(padMode(this.state, p.id), m => this.setMode(p.id, m)))
      return r
    })
    const reset = row('sgm-reset', 'arrow-counter-clockwise', 'Restaurar padrão de fábrica')
    reset.setAttribute('role', 'button')
    reset.tabIndex = 0
    reset.addEventListener('click', () => this.factoryReset(side))
    el.replaceChildren(head, allRow, ...rows, reset)
  }

  /** Every pad of a side in one mode ("Todas"). */
  setSideModes(side: Side, mode: PadMode): void {
    const pads = this.host.pads()
    let next = this.state
    for (const p of padsOn(pads, next, side)) next = setPadMode(next, pads, p.id, mode)
    this.apply(next, undefined)
  }

  /** "Restaurar padrão de fábrica" of a side: every pad there sticky, their own widths gone, the side at the default width. */
  factoryReset(side: Side): void {
    const pads = this.host.pads()
    const here = padsOn(pads, this.state, side)
    let next = this.state
    for (const p of here) next = setPadMode(next, pads, p.id, 'sticky')
    const widths = { ...next.widths }
    for (const p of here) delete widths[p.id]
    const { widths: _w, ...rest } = next
    next = Object.keys(widths).length ? { ...rest, widths } : rest
    next = { ...next, [side]: { ...next[side], width: DEFAULT_SIDEBAR_WIDTH } }
    this.apply(next, undefined)
  }

  /** `open`: the slot the pad is open in (sticky: accent blue; float: lilac, styles.css `.sb-icon.open-*`), none when closed. */
  private iconButton(pad: PadDescriptor, slot: PadMode | undefined): HTMLElement {
    const open = !!slot
    const b = document.createElement('button')
    b.className = slot ? `sb-icon open-${slot}` : 'sb-icon'
    b.type = 'button'
    b.dataset.pad = pad.id
    b.setAttribute('aria-pressed', String(open))
    const hint = this.host.hint(padToggleCommand(pad.id))
    b.title = `${this.padTitle(pad.id)}${hint ? ` (${hint})` : ''}: ${open ? 'fechar' : 'abrir'} · clique direito: mover · arraste ou Alt+↑/↓: reordenar`
    b.setAttribute('aria-label', pad.title)
    // Closed: the regular (outline) weight; open: the fill weight, when the icon has one (Phosphor's `<name>-fill`).
    const fill = `${pad.icon}-fill` as IconName
    b.append(icon(open && ICON_NAMES.includes(fill) ? fill : pad.icon as IconName))
    const badge = this.host.badgeOf?.(pad.id)
    if (badge) {
      const el = document.createElement('span')
      el.className = `sb-badge ${badge.attention ? 'waiting' : 'plain'}${badge.count ? '' : ' pip'}`
      el.textContent = badge.count ? countLabel(badge.count) : ''
      b.append(el)
      if (badge.tooltip) b.title += `\n${badge.tooltip}`
      if (badge.count) b.setAttribute('aria-label', `${pad.title}, ${badge.count}`)
    }
    b.addEventListener('mousedown', ev => ev.preventDefault()) // the keyboard moves only into the pad that opens
    b.addEventListener('click', () => { if (this.swallowClick) { this.swallowClick = false; return } this.toggle(pad.id) })
    b.addEventListener('pointerdown', ev => this.startDrag(ev, pad.id, b))
    b.addEventListener('keydown', ev => {
      if (!ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey || (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown')) return
      ev.preventDefault()
      const side = this.padSide(this.state, pad.id)
      if (!side) return
      const at = padsOn(this.host.pads(), this.state, side).findIndex(p => p.id === pad.id)
      this.reorder(pad.id, at + (ev.key === 'ArrowUp' ? -1 : 1))
    })
    b.addEventListener('contextmenu', ev => { ev.preventDefault(); this.host.onPadMenu(pad.id, ev.clientX, ev.clientY, b, { icon: true }) })
    return b
  }

  private startDrag(ev: PointerEvent, padId: string, button: HTMLElement): void {
    if (ev.button !== 0 || !ev.isPrimary || this.stripDrag) return
    const side = this.padSide(this.state, padId)
    if (!side) return
    const strip = this.strip(side)
    const drag = beginStripDrag(ev, {
      strip, button,
      buttons: () => [...strip.querySelectorAll<HTMLElement>('.sb-icon')],
      drop: index => this.reorder(padId, index),
      end: d => {
        this.stripDrag = undefined
        if (d.active) {
          // The click that follows the release is not a toggle; if none follows (released elsewhere), the flag goes at once.
          this.swallowClick = true
          setTimeout(() => { this.swallowClick = false }, 0)
          if (d.stale) this.render()
        }
      },
    })
    this.stripDrag = Object.assign(drag, { side })
  }

  private viewKey(padId: string, deskId: string | undefined, panelId?: string): string {
    return panelId !== undefined ? `${padId}@panel:${panelId}` : deskId === undefined ? padId : `${padId}@${deskId}`
  }

  /**
   * The wrapper of a pad's area (the card: header row, then the body its content goes in). `bar` is the header's action
   * bar (the one that shows the view's pins). Whoever drops the wrapper releases the bar with it (dropWrapper).
   */
  private buildWrapper(pad: PadDescriptor, deskId: string | undefined, panelId: string | undefined, viewOf?: () => PadView | undefined): { wrapper: HTMLElement; body: HTMLElement; bar: ActionBar } {
    const wrapper = document.createElement('section')
    wrapper.className = 'pad'
    wrapper.dataset.pad = pad.id
    if (deskId) wrapper.dataset.desk = deskId
    if (panelId) wrapper.dataset.panel = panelId
    wrapper.dataset.side = sideOf(this.state, pad)
    wrapper.setAttribute('role', 'region')
    wrapper.setAttribute('aria-label', pad.title)
    wrapper.toggleAttribute('inert', true)
    const head = document.createElement('header')
    head.className = 'pad-head'
    const title = document.createElement('span')
    title.className = 'pad-title'
    title.textContent = pad.title
    head.append(title)
    this.paintContext(head, undefined, deskId, panelId)
    const sp = document.createElement('span'); sp.className = 'sp'
    const body = document.createElement('div')
    body.className = 'pad-body'
    const close = document.createElement('button')
    close.className = 'ib pad-close'; close.type = 'button'; close.title = 'Fechar a prancheta'; close.setAttribute('aria-label', 'Fechar a prancheta')
    close.append(icon('x'))
    close.addEventListener('click', () => this.toggle(pad.id, false))
    // The header's "⋯" lives in the action bar, after the view's pinned menu items; it opens the same complete menu.
    // The bar is the strip of the pad's menu: the core's rows and the view's, on the pad's surface.
    const bar = createActionBar({
      // The dock row last: the last pin of the bar, right before the rule of "⋯" and X.
      entries: () => [...this.host.padMenuItems(pad.id), 'sep', ...(viewOf?.()?.menu?.() ?? []), 'sep', this.deskOwnItem(), this.dockItem(pad.id)],
      label: 'Ações da prancheta',
      surface: { id: `pad:${pad.id}`, label: `Prancheta: ${pad.title}` },
      openMenu: (x, y, opener, rows) => this.host.onPadMenu(pad.id, x, y, opener, { strip: false, ...(rows ? { rows } : {}) }),
      moreClass: 'ib pad-more',
    })
    head.append(sp, bar.element, close)
    // The card holds the header as its first row and the body under it: one framed piece.
    const card = document.createElement('div')
    card.className = 'pad-card'
    card.append(head, body)
    wrapper.append(card)
    this.heads.set(wrapper, head)
    this.layer.append(wrapper)
    return { wrapper, body, bar }
  }

  /** A pane's identity may have changed (undefined: any pane's): repaint the header of its panel pad, if one is mounted. */
  repaintPanel(panelId?: string): void {
    for (const m of this.views.values()) {
      if (m.panelId === undefined || (panelId !== undefined && m.panelId !== panelId)) continue
      const head = this.heads.get(m.wrapper)
      if (head?.isConnected) this.paintContext(head, this.contexts.get(m.wrapper), m.deskId, m.panelId)
    }
  }

  /**
   * The dim "· text" after the pad's name: the view's context, then the desk's or panel's name ("context · desk").
   * Touches the DOM only when the text changed; empty (a global pad with no context) leaves no element.
   * An agent's panel says it with its whole identity instead of its name (paintAgent).
   */
  private paintContext(head: HTMLElement, context: string | undefined, deskId: string | undefined, panelId: string | undefined): void {
    let cur = head.querySelector<HTMLElement>(':scope > .pad-context')
    const agent = !deskId && panelId ? this.host.panelAgent?.(panelId) : undefined
    if (agent) { this.paintAgent(head, cur, padContextText(context, undefined), agent); return }
    // The panel stopped being an agent's: the identity leaves whole.
    if (cur?.dataset.agent !== undefined) { cur.remove(); cur = null }
    const name = deskId ? this.host.deskName(deskId) : panelId ? this.host.panelName(panelId) : undefined
    const text = padContextText(context, name)
    if (!text) { cur?.remove(); return }
    if (!cur) {
      const d = document.createElement('span')
      d.className = 'pad-desk pad-context'
      d.textContent = text
      d.title = text
      head.querySelector(':scope > .pad-title')?.after(d)
      return
    }
    if (cur.textContent !== text) { cur.textContent = text; cur.title = text }
  }

  /** "· context · [identity]" in the context's place; rebuilt only when the context or the identity's key changed. */
  private paintAgent(head: HTMLElement, cur: HTMLElement | null, context: string | undefined, agent: PadAgent): void {
    const key = `${context ?? ''}\n${agent.key}`
    if (cur?.dataset.agent === key) return
    const box = document.createElement('span')
    box.className = 'pad-desk pad-context pad-agent'
    box.dataset.agent = key
    if (context) {
      const said = document.createElement('span')
      said.className = 'pad-agent-context'
      said.textContent = `${context} · `
      said.title = context
      box.append(said)
    }
    box.append(agent.build())
    // In the old one's place: a crumb's parts may stand between the title and it.
    if (cur) { cur.after(box); cur.remove() } else head.querySelector(':scope > .pad-title')?.after(box)
  }

  /**
   * An inner view's trail where the pad's name is: '‹ Name / item'. The ‹ and the name go back (the view's `back`), and so
   * does Esc pressed on the bar. Writes only what changed; the trail lives in the header, so a frames pad's header taken out
   * and put back keeps it.
   */
  private paintCrumb(head: HTMLElement, crumb: PadCrumb | undefined): void {
    const title = head.querySelector<HTMLElement>(':scope > .pad-title')
    if (!title) return
    let parts = this.crumbs.get(head)
    if (!crumb) {
      if (!parts) return
      parts.back.remove(); parts.sep.remove(); parts.item.remove()
      title.classList.remove('is-crumb')
      title.removeAttribute('role'); title.removeAttribute('tabindex'); title.removeAttribute('title')
      this.crumbs.delete(head)
      return
    }
    if (!parts) {
      const back = document.createElement('button')
      back.type = 'button'
      back.className = 'pad-crumb-back'
      back.textContent = '‹'
      back.title = 'Voltar à lista (Esc)'
      back.setAttribute('aria-label', 'Voltar à lista')
      const sep = document.createElement('span')
      sep.className = 'pad-crumb-sep'
      sep.textContent = '/'
      const item = document.createElement('span')
      item.className = 'pad-crumb-item'
      const made = { back, sep, item, crumb }
      parts = made
      const go = (): void => { made.crumb.back() }
      back.addEventListener('click', go)
      title.addEventListener('click', () => { if (this.crumbs.get(head) === made) go() })
      head.addEventListener('keydown', ev => {
        if (ev.key !== 'Escape' || this.crumbs.get(head) !== made) return
        ev.preventDefault(); ev.stopPropagation(); go()
      })
      this.crumbs.set(head, made)
    }
    parts.crumb = crumb
    if (!parts.back.isConnected) {
      title.before(parts.back)
      title.after(parts.sep, parts.item)
      title.classList.add('is-crumb')
      title.setAttribute('role', 'button')
      title.tabIndex = 0
      title.title = 'Voltar à lista'
    }
    if (parts.item.textContent !== crumb.item) { parts.item.textContent = crumb.item; parts.item.title = crumb.item }
  }

  /**
   * A pad that holds panes shows their tabs in its bar: `hosted` while its view's tab strip is the bar. The core's own bar
   * leaves the card then, and comes back, drawn again, when the view has no tab left.
   */
  private hostTabs(wrapper: HTMLElement, hosted: boolean, bar: ActionBar | undefined, deskId: string | undefined, panelId: string | undefined): void {
    if (wrapper.classList.contains('tabs-hosted') === hosted) return
    wrapper.classList.toggle('tabs-hosted', hosted)
    const head = this.heads.get(wrapper)
    if (!head) return
    if (hosted) { head.remove(); return }
    wrapper.querySelector(':scope > .pad-card')?.prepend(head)
    this.paintContext(head, this.contexts.get(wrapper), deskId, panelId)
    bar?.refresh()
  }

  /** Takes a wrapper out of the page and releases its action bar (observer and menu-state subscription). */
  private dropWrapper(w: { wrapper: HTMLElement; bar: ActionBar }): void {
    w.bar.dispose()
    w.wrapper.remove()
  }

  /** A per-panel pad open while no panel has the focus: nothing to show but a discreet line saying why. */
  private ensureNoTarget(pad: PadDescriptor): void {
    if (this.noTarget.has(pad.id)) return
    const { wrapper, body, bar } = this.buildWrapper(pad, undefined, undefined)
    wrapper.classList.add('pad-no-target')
    body.append(createBlankView({ message: 'Nenhum painel em foco.' }))
    this.noTarget.set(pad.id, { wrapper, bar })
  }

  /** The view of a pad (for a desk, or for a panel), created on first need; none when no extension registered what the pad shows. */
  private ensureView(pad: PadDescriptor, deskId: string | undefined, panelId?: string): Mounted | undefined {
    const key = this.viewKey(pad.id, deskId, panelId)
    const existing = this.views.get(key)
    if (existing) return existing
    // Creating a view re-enters: a frames pad's Desk adds its panes, the host hears its active panel change and calls
    // render() (main.ts notifyActivePane), which asks for this same key before it is in `views`. A second view built
    // there would be overwritten below and its wrapper left in #pads, `.shown`, out of every later render: painted on
    // top of the pads and over the desks even with the side bar closed. The outer call registers the view; the inner one waits.
    if (this.creating.has(key)) return undefined
    const type = this.host.padType(pad.id)
    if (!type) return undefined
    this.creating.add(key)
    try { return this.createView(pad, type, key, deskId, panelId) } finally { this.creating.delete(key) }
  }

  private createView(pad: PadDescriptor, type: PadType, key: string, deskId: string | undefined, panelId: string | undefined): Mounted | undefined {
    let view: PadView | undefined
    const { wrapper, body, bar } = this.buildWrapper(pad, deskId, panelId, () => view)
    const state = panelId !== undefined ? this.state.pads[panelPadKey(pad.id, panelId)] : deskId === undefined ? this.state.pads[pad.id] : this.deskStates.get(deskId)?.[pad.id]
    try {
      view = type.create({
        padId: pad.id, ...(deskId ? { deskId } : {}), ...(panelId ? { panelId } : {}), state,
        persist: () => this.host.onChange(),
        title: () => this.padTitle(pad.id, deskId, panelId),
        menuItems: () => this.host.padMenuItems(pad.id),
        setMenuHosted: hosted => { if (pad.frames) this.hostTabs(wrapper, hosted, bar, deskId, panelId) },
        menuChanged: () => bar.refresh(),
        setCrumb: crumb => {
          const head = this.heads.get(wrapper)
          if (head) this.paintCrumb(head, crumb)
        },
        setContext: text => {
          const next = text || undefined
          if (this.contexts.get(wrapper) === next) return
          if (next === undefined) this.contexts.delete(wrapper); else this.contexts.set(wrapper, next)
          const head = this.heads.get(wrapper)
          if (head?.isConnected) this.paintContext(head, next, deskId, panelId)
        },
      })
    } catch (err) {
      console.error(`prancheta ${pad.id}: a extensão falhou ao criar a vista`, err)
      this.dropWrapper({ wrapper, bar })
      return undefined
    }
    body.append(view.element)
    bar.refresh()
    const m: Mounted = { padId: pad.id, ...(deskId ? { deskId } : {}), ...(panelId ? { panelId } : {}), wrapper, bar, view, shown: false }
    this.views.set(key, m)
    return m
  }

  private disposeView(m: Mounted): void {
    // What the view would save goes on living in the state map: a desk that comes back, or a reload, finds it.
    try {
      const s = m.view.serialize?.()
      if (s !== undefined) {
        if (m.deskId === undefined) this.state = { ...this.state, pads: { ...this.state.pads, [m.panelId === undefined ? m.padId : panelPadKey(m.padId, m.panelId)]: s } }
      }
      m.view.dispose()
    } catch (err) { console.error(`prancheta ${m.padId}: erro ao descartar a vista`, err) }
    this.dropWrapper(m)
  }

  // ---------- the sash ----------

  /** The side bar's sash (the sticky pad's edge) and the float sash (the float pad's): each resizes the pad it edges and stores its width. */
  private wireSash(side: Side): void {
    this.wireOneSash(side, this.asides[side].querySelector<HTMLElement>('.sb-sash')!, () => this.openOn(side)?.id, `--sb-${side}-w`)
    this.wireOneSash(side, this.floatSash[side], () => this.floatOn(side)?.id, `--sb-${side}-fw`)
  }

  private wireOneSash(side: Side, sash: HTMLElement, padOf: () => string | undefined, cssVar: string): void {
    sash.addEventListener('pointerdown', ev => {
      const padId = padOf()
      if (ev.button !== 0 || !padId) return
      ev.preventDefault()
      sash.setPointerCapture(ev.pointerId)
      const start = ev.clientX
      const from = parseFloat(this.workbench.style.getPropertyValue(cssVar)) || padWidth(this.state, padId, side)
      document.body.classList.add('sb-resizing')
      const move = (e: PointerEvent): void => {
        const dx = e.clientX - start
        this.state = setPadWidth(this.state, side, padId, side === 'left' ? from + dx : from - dx)
        this.applyWidths()
      }
      const up = (): void => {
        sash.removeEventListener('pointermove', move)
        sash.removeEventListener('pointerup', up)
        sash.removeEventListener('pointercancel', up)
        document.body.classList.remove('sb-resizing')
        // What is saved is what shows (the window may have held it narrower than the drag asked).
        this.state = setPadWidth(this.state, side, padId, parseFloat(this.workbench.style.getPropertyValue(cssVar)) || padWidth(this.state, padId, side))
        this.host.onChange()
      }
      sash.addEventListener('pointermove', move)
      sash.addEventListener('pointerup', up)
      sash.addEventListener('pointercancel', up)
    })
    sash.addEventListener('dblclick', () => {
      const padId = padOf()
      if (!padId) return
      this.state = setPadWidth(this.state, side, padId, DEFAULT_SIDEBAR_WIDTH)
      this.applyWidths()
      this.host.onChange()
    })
  }

  /** What the e2e reads: each side's strip, open pad and width; each live view. */
  snapshot(): { left: SideSnapshot; right: SideSnapshot; placement: Record<string, Side>; modes: Record<string, 'float'>; widths: Record<string, number>; views: { pad: string; desk?: string; panel?: string; side: string; shown: boolean; width: number }[] } {
    const side = (s: Side): SideSnapshot => ({
      strip: this.asides[s].hidden ? [] : [...this.asides[s].querySelectorAll<HTMLElement>('.sb-icon')].map(b => b.dataset.pad!),
      open: this.openOn(s)?.id,
      float: this.floatOn(s)?.id,
      width: this.state[s].width,
      shownWidth: parseFloat(this.workbench.style.getPropertyValue(`--sb-${s}-w`)) || 0,
      slot: (this.asides[s].querySelector<HTMLElement>('.sb-slot')?.offsetWidth) ?? 0,
    })
    return {
      left: side('left'), right: side('right'), placement: { ...this.state.placement }, modes: { ...this.state.modes }, widths: { ...this.state.widths },
      views: [...this.views.values()].map(m => ({ pad: m.padId, ...(m.deskId ? { desk: m.deskId } : {}), ...(m.panelId ? { panel: m.panelId } : {}), side: m.wrapper.dataset.side ?? '', shown: m.shown, width: m.wrapper.offsetWidth })),
    }
  }
}

export interface SideSnapshot { strip: string[]; open: string | undefined; float: string | undefined; width: number; shownWidth: number; slot: number }
