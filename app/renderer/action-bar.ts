// The action bar: the strip of pins of a surface taken to the header of a thing, plus the "⋮" that opens the surface's
// whole menu without the strip (the bar is the strip). The pins come by the menu's own path: the rows go through
// menu-tree.ts and resolve against the surface's marks, with the rows' own `pin` as the app's preset
// (shared/actions/preset.ts) while the person wrote no pins there. Layout: the left pins, an elastic space, the right pins,
// the "⋮" (it never leaves). Short of room, pins give up their text, then leave (shared/actions/bar.ts collapseOrder); the
// bar watches the room its host gives it, not its own size (which follows what it shows), so fitting never feeds itself.
// A bar not placed yet (or in a hidden place) shows every pin: its first fit comes with the observer, once it has a width.
// The right button on a pin opens the pin's menu (pin-menu.ts) and a pin drags to another place or side (pin-drag.ts),
// each as far as the surface's level lets.
import { barLayout, collapseOrder, customizationOf, type LevelInput, type Pin } from '../shared/actions/index.ts'
import { barRowsOf, barStrip } from './bar-menu-rows.ts'
import type { ContextMenuEntry, ContextMenuItem, ContextMenuRow } from './ext-api.ts'
import { icon } from './icons.ts'
import { menuCatalog, type TreeStripPin } from './menu-tree.ts'
import { applyMovePin, getMenuState, onMenuStateChange } from './menu-state.ts'
import { pinButton } from './pin-button.ts'
import { attachPinDrag } from './pin-drag.ts'
import { noteSurface } from './surface-catalog.ts'
import { isCloseRow, TAB_CLOSE_ID } from './tab-menu-basics.ts'
import { openPinMenu } from './pin-menu.ts'

/** The surface whose marks the bar shows, with the level the app gives it (as showContextMenu's surface). */
export type BarSurface = string | { id: string; level?: LevelInput; /** The plain name the quick-actions screen lists it by. */ label?: string }

export interface ActionBarOptions {
  /** The surface's menu as rows; read again on every refresh(). The bar shows its pins. */
  entries(): ContextMenuEntry[]
  /**
   * The guide's tab menu, when the bar is a guide's bar (a browser tab's, a terminal's status bar, a board's, an issue's): its
   * rows come after `entries` (bar-menu-rows.ts barRowsOf) and the "⋮" opens the bar's rows whole (`openMenu` gets them as
   * `rows`), so any row pinned there is a button here, with its icon and its action, and Espiar comes pinned by default.
   * Read with `entries` on every refresh().
   */
  tabRows?(): readonly ContextMenuEntry[]
  /** aria-label of the toolbar. */
  label: string
  surface: BarSurface
  /**
   * Opens a menu at (x, y) (page coordinates; `opener` gets the focus back): with no `rows`, the surface's whole menu (the
   * "⋮"); with `rows`, the submenu of a pinned group, or, on a guide's bar (`tabRows`), the bar's whole rows. All on the bar's surface without the strip and with the rows' `pin`
   * as the preset (main.ts showContextMenu, `{ strip: false, preset: true }`; for an extension, ui.menus.context's surface).
   */
  openMenu(x: number, y: number, opener: HTMLElement, rows?: ContextMenuRow[]): void
  /** Extra class of the "⋮" button (the pad header keeps `pad-more`). */
  moreClass?: string
  /** Title and aria-label of the "⋮" (default: "Mais ações da prancheta"). */
  moreLabel?: string
  /** The `data-action` of a pin, by its id: the hook a surface's tests and styles keep. */
  actions?: Readonly<Record<string, string>>
  /** The element `id` of a pin, by its id (a bar that replaces buttons the page and its tests already know by id). */
  elementIds?: Readonly<Record<string, string>>
  /** A pin's tooltip when it is more than label and shortcut; read on every refresh(). */
  titles?(id: string): string | undefined
  /**
   * The bar's menu button when the page already has one (the top bar's ≡): the bar builds no "⋮" of its own and leaves this
   * element where it is, with its own handlers (it is not moved into the bar, and `openMenu` is not called for it).
   */
  moreButton?: HTMLElement
  /**
   * The room the pins and the "⋮" may take, when the header shares its room between the bar and something else (a pad's
   * tabs, tab-strip.ts) and so decides it itself. The bar then fits against this number, not its own width, and only when
   * asked (`fit()`, or a refresh): its observer no longer starts a fit on a change of width.
   */
  room?(): number
  /** The rows a pinned group opens, read when it is clicked, for a group whose rows change with no redraw of the bar. Undefined: the rows the bar last read. */
  groupRows?(id: string): ContextMenuRow[] | undefined
  /** Buttons of the host that stand right before the "⋮", after the pins, and never give way (the board's pins of a tab strip). */
  beforeMore?: readonly HTMLElement[]
  /**
   * Pins drawn elsewhere in the same header, by id: the element the pin's button goes into (an issue's link sign, beside its title).
   * Only the place differs: the row, the marks, the pin's menu and the "⋮" are the bar's own, and unpinning takes the button away. Such a
   * pin takes no room of the bar and never gives way. An element given here holds nothing but these buttons.
   */
  homes?: Readonly<Record<string, HTMLElement>>
  /** The bar was drawn again (its buttons are new): a header that sets `room` shares the room again. */
  onRefresh?(): void
}
export interface ActionBar {
  readonly element: HTMLElement
  refresh(): void
  /** The rows changed: refreshes now when the bar is in view, else marks it stale and refreshes when it is next seen. */
  changed(): void
  /** Fits the pins to the room again (a header that sets `room` calls it when the room changed). */
  fit(): void
  /**
   * The pins the bar shows while the person wrote none (its rows' own `pin`, as barStrip resolved them at the last refresh): a
   * "⋮" that lists other rows than the bar's takes these as its preset, so it lights no pin the bar does not draw.
   */
  preset(): readonly Pin[]
  dispose(): void
}

/**
 * What the bars did since the last reset (the e2e of a pin reads it through `window.__tether.actionBars()`): live bars,
 * refreshes, `entries()` calls and measures (fits that read the bar's width), with the time spent in each part.
 */
export const barStats = { live: 0, refreshes: 0, entries: 0, entriesMs: 0, noteMs: 0, measures: 0, fitMs: 0, refreshMs: 0, menuRedraws: 0, menuRedrawMs: 0, agentWalks: 0, entriesWalks: 0, /** Passes of a pad's bar with tabs that read widths (tab-strip.ts). */ tabFits: 0 }
/** Zeroes the counters (the live count stays). */
export function resetBarStats(): void {
  for (const k of Object.keys(barStats) as (keyof typeof barStats)[]) if (k !== 'live') barStats[k] = 0
}

/**
 * The stale bars waiting to be seen, and the one watch that tells them an inert layer opened (a desk shown, a side bar or
 * the drawer opened). The watch lives only while a bar waits, and only reads the `inert` attribute.
 */
const waiting = new Set<() => void>()
let inertWatch: MutationObserver | undefined
function wait(check: () => void): void {
  waiting.add(check)
  if (inertWatch || typeof MutationObserver === 'undefined') return
  inertWatch = new MutationObserver(() => { for (const c of [...waiting]) c() })
  inertWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['inert'], subtree: true })
}
function unwait(check: () => void): void {
  waiting.delete(check)
  if (waiting.size === 0 && inertWatch) { inertWatch.disconnect(); inertWatch = undefined }
}

/** A pin's look in the words the rows use for the preset ('highlight', 'primary', 'icon'); any other look is its mode. */
function pinWord(p: TreeStripPin<ContextMenuItem>): string {
  if (p.mode === 'primary' && p.text) return 'highlight'
  if (p.mode === 'none') return p.text ? 'primary' : 'icon'
  return p.mode
}

export function createActionBar(o: ActionBarOptions): ActionBar {
  const surface = typeof o.surface === 'string' ? o.surface : o.surface.id
  const level = typeof o.surface === 'string' ? undefined : o.surface.level
  const surfaceLabel = typeof o.surface === 'string' ? undefined : o.surface.label
  const can = customizationOf(level ?? 'completo')
  const bar = document.createElement('div')
  bar.className = 'action-bar'
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', o.label)

  const at = (b: HTMLElement): [number, number] => { const r = b.getBoundingClientRect(); return [r.left, r.bottom + 4] }

  const more: HTMLElement = o.moreButton ?? document.createElement('button')
  if (!o.moreButton) {
    more.setAttribute('type', 'button')
    more.className = `ab-act ab-more${o.moreClass ? ` ${o.moreClass}` : ''}`
    more.draggable = false
    const moreLabel = o.moreLabel ?? 'Mais ações da prancheta'
    more.title = moreLabel
    more.setAttribute('aria-label', moreLabel)
    more.setAttribute('aria-haspopup', 'menu')
    more.setAttribute('aria-expanded', 'false')
    more.append(icon('dots-three'))
    more.addEventListener('click', ev => { ev.stopPropagation(); o.openMenu(...at(more), more, o.tabRows ? barRowsOf(o) : undefined) })
  }

  let pins: TreeStripPin<ContextMenuItem>[] = []
  let preset: Pin[] = []
  const buttons = new Map<string, HTMLButtonElement>()
  /** The buttons that stand in a `homes` element. */
  const housed = new Map<string, HTMLButtonElement>()
  const homes = new Set(Object.values(o.homes ?? {}))
  const sp = document.createElement('span'); sp.className = 'ab-sp'

  const button = (p: TreeStripPin<ContextMenuItem>): HTMLButtonElement => {
    const item = p.item
    const b = pinButton({
      label: item.label, icon: item.icon, ...(item.glyph ? { glyph: item.glyph } : {}), mode: p.mode, text: p.text, isGroup: p.isGroup,
      ...(item.danger ? { danger: true } : {}), ...(item.disabled ? { disabled: true } : {}),
      ...(item.checked !== undefined ? { checked: item.checked } : {}), ...(item.hint ? { hint: item.hint } : {}),
      ...(item.tip ? { tip: item.tip } : {}),
    }, btn => {
      if (p.isGroup) o.openMenu(...at(btn), btn, o.groupRows?.(p.id) ?? [...(item.children ?? [])])
      else item.run()
    }, 'ab-act', (btn, x, y) => {
      openPinMenu(x, y, btn, { surface, id: p.id, pin: p, ...(item.icon !== undefined ? { icon: item.icon } : {}), ...(item.glyph ? { glyph: item.glyph } : {}), customization: can, preset })
    })
    b.dataset.id = p.id
    b.dataset.side = p.side
    b.dataset.label = item.label
    b.dataset.pin = pinWord(p)
    const action = o.actions?.[p.id]
    if (action !== undefined) b.dataset.action = action
    const elementId = o.elementIds?.[p.id]
    if (elementId !== undefined) b.id = elementId
    const title = o.titles?.(p.id)
    if (title !== undefined) b.title = title
    return b
  }

  /**
   * Gives up room until the bar fits: texts first, then whole pins, in collapseOrder's order. The bar says how far it went,
   * for its header to order its own parts around it (styles.css, .pad-head): `ab-tight` once it gave anything up,
   * `ab-spent` once no pin is left (a bar with no pins is spent from the start).
   * Out of view (not placed, no width, or in an inert layer) it neither measures nor changes: it owes the fit and pays it
   * when seen (the observer or the inert watch), keeping what it showed until then.
   */
  const fit = (): void => {
    if (!seen()) {
      if (bar.isConnected) { owed = true; wait(catchUp) }
      return
    }
    if (owed) { owed = false; if (!stale) unwait(catchUp) }
    for (const b of buttons.values()) { b.hidden = false; b.classList.remove('ab-compact') }
    bar.classList.remove('ab-tight')
    bar.classList.toggle('ab-spent', buttons.size === 0)
    barStats.measures++
    // What the shown buttons need against what the bar has. Not scrollWidth: the bar packs to the end, and what spills
    // over its start is not counted there. The "⋮" may carry a margin (the pad header's rule before it): counted too.
    // The bar's own width follows what it shows (read again after each step); a header's share does not change during a fit.
    const share = o.room?.()
    const gap = parseFloat(getComputedStyle(bar).columnGap) || 0
    let fixed = 0
    // A child the page took out of the layout (the narrow chat draws no "⋮" there: display none) has no width, no gap and no margin.
    if (more.parentElement === bar && more.getClientRects().length > 0) { const s = getComputedStyle(more); fixed = (parseFloat(s.marginLeft) || 0) + (parseFloat(s.marginRight) || 0) }
    const over = (): boolean => {
      const widths = [...bar.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c !== sp && !c.hidden).map(c => c.getBoundingClientRect().width).filter(w => w > 0)
      const need = widths.reduce((sum, w) => sum + w, 0) + gap * widths.length + fixed
      return need > (share ?? bar.clientWidth) + 0.5
    }
    if (!over()) return
    bar.classList.add('ab-tight')
    let left = buttons.size
    for (const step of collapseOrder(pins)) {
      const b = buttons.get(step.id)
      if (!b) continue
      if (step.step === 'drop-text') b.classList.add('ab-compact')
      else { b.hidden = true; if (--left === 0) { bar.classList.add('ab-spent'); return } }
      if (!over()) return
    }
  }

  const refresh = (): void => {
    if (stale) { stale = false; unwait(catchUp) }
    const t0 = performance.now()
    barStats.refreshes++
    const active = document.activeElement
    const focusKey = active instanceof HTMLElement && (bar.contains(active) || [...homes].some(h => h.contains(active))) ? (active === more ? '' : active.dataset.id) : undefined
    barStats.entries++
    const walks = barStats.agentWalks
    const entries = barRowsOf(o)
    barStats.entriesWalks += barStats.agentWalks - walks
    const t1 = performance.now()
    barStats.entriesMs += t1 - t0
    // A level without the pin keeps the app's preset: the person's written pins do not count there.
    const written = can.marks.pin ? getMenuState() : { version: 1 as const }
    const resolved = barStrip(entries, written, surface)
    preset = resolved.preset
    // What the surface shows, read as its menu reads it, for the quick-actions screen (surface-catalog.ts).
    const t2 = performance.now()
    noteSurface({ id: surface, ...(surfaceLabel !== undefined ? { label: surfaceLabel } : {}), ...menuCatalog<ContextMenuItem>(entries, item => (item.id === TAB_CLOSE_ID ? 'last' : isCloseRow(item) ? 'close' : undefined)), customization: can, preset })
    barStats.noteMs += performance.now() - t2
    const { left, right } = barLayout(resolved.strip.filter(p => !o.homes?.[p.id]))
    pins = [...left, ...right]
    buttons.clear()
    for (const p of pins) buttons.set(p.id, button(p))
    housed.clear()
    for (const p of resolved.strip) if (o.homes?.[p.id]) housed.set(p.id, button(p))
    for (const h of homes) h.replaceChildren(...[...housed].filter(([id]) => o.homes![id] === h).map(([, b]) => b))
    bar.classList.toggle('ab-has-left', left.length > 0)
    // New buttons show whole: the marks of the last fit no longer hold (fit() sets them again when the bar is seen).
    bar.classList.remove('ab-tight')
    bar.classList.toggle('ab-spent', pins.length === 0)
    bar.replaceChildren(...left.map(p => buttons.get(p.id)!), sp, ...right.map(p => buttons.get(p.id)!), ...(o.beforeMore ?? []), ...(o.moreButton ? [] : [more]))
    const t3 = performance.now()
    fit()
    barStats.fitMs += performance.now() - t3
    if (focusKey !== undefined) {
      const target = focusKey === '' ? more : buttons.get(focusKey) ?? housed.get(focusKey)
      if (target && !target.hidden) target.focus()
    }
    barStats.refreshMs += performance.now() - t0
    o.onRefresh?.()
  }

  // The room: the bar is watched until it is placed, then its host (whose width does not follow the bar's pins). A fit
  // runs once per frame and only when that width changed: what fit() hides never reaches the observer again. A stale bar
  // (it missed a change out of view) catches up instead of fitting.
  let host: HTMLElement | undefined
  let width = -1
  let frame = 0
  const ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => {
    if (!host && bar.parentElement) { host = bar.parentElement; ro!.unobserve(bar); ro!.observe(host) }
    const w = (host ?? bar).clientWidth
    const changed = w !== width
    width = w
    // A header that sets the room asks for the fits itself: here only what was missed out of view is paid.
    if (frame || (!stale && !owed && (!changed || o.room))) return
    frame = requestAnimationFrame(() => { frame = 0; if (stale) catchUp(); else fit() })
  })
  ro?.observe(bar)

  // Out of view, a change costs nothing: the bar only marks itself stale and refreshes when it is next seen. Seen = placed,
  // with a width (the observer's last word: no layout is read) and not in an inert layer (a desk out of view, a closed side
  // bar or drawer; the peek's inert over what stays on screen does not count). Two signals bring it back: the observer
  // (watched afresh, so the next time the host is rendered with a size it speaks, e.g. a tab shown again or a display:none
  // lifted) and the inert layer opening (the shared watch below). A fit asked out of view (`owed`) waits the same way.
  let stale = false
  let owed = false
  const seen = (): boolean => bar.isConnected && width > 0 && !bar.closest('[inert]:not([data-inert-onscreen])')
  const catchUp = (): void => { if (!seen()) return; if (stale) refresh(); else if (owed) fit() }
  const onChange = (): void => {
    if (seen()) { refresh(); return }
    if (stale) return
    stale = true
    wait(catchUp)
    if (ro) { const t = host ?? bar; ro.unobserve(t); ro.observe(t) }
  }
  const undrag = attachPinDrag({
    container: bar,
    enabled: () => can.reorder,
    gap: () => sp,
    drop: (id, beforeId, side) => { void applyMovePin(surface, id, beforeId, side, preset) },
  })
  // Only a change that touches this surface can change what the bar shows; a level without the pin never reads the document.
  const unfollow = can.marks.pin ? onMenuStateChange(change => { if (change.touches(surface)) onChange() }) : () => {}
  refresh()
  barStats.live++
  let disposed = false
  return { element: bar, refresh, changed: onChange, preset: () => preset, fit: () => { if (stale) catchUp(); else fit() }, dispose: () => { if (!disposed) { disposed = true; barStats.live-- } stale = false; owed = false; unwait(catchUp); ro?.disconnect(); if (frame) cancelAnimationFrame(frame); undrag(); unfollow() } }
}
