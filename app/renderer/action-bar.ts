// The action bar: the strip of pins of a surface taken to the header of a thing, plus the "⋮" that opens the surface's
// whole menu without the strip (the bar is the strip). The pins come by the menu's own path: the rows go through
// menu-tree.ts and resolve against the surface's marks, with the rows' own `pin` as the app's preset
// (shared/actions/preset.ts) while the person wrote no pins there. Layout: the left pins, an elastic space, the right pins,
// the "⋮" (it never leaves). Short of room, pins give up their text, then leave (shared/actions/bar.ts collapseOrder).
import { barLayout, collapseOrder, customizationOf, presetPins, stateFor, type LevelInput } from '../shared/actions/index.ts'
import type { ContextMenuEntry, ContextMenuItem, ContextMenuRow } from './ext-api.ts'
import { icon } from './icons.ts'
import { menuTree, type MenuTreeOps, type TreeStripPin } from './menu-tree.ts'
import { getMenuState, onMenuStateChange } from './menu-state.ts'
import { pinButton } from './pin-button.ts'

/** The surface whose marks the bar shows, with the level the app gives it (as showContextMenu's surface). */
export type BarSurface = string | { id: string; level?: LevelInput }

export interface ActionBarOptions {
  /** The surface's menu as rows; read again on every refresh(). The bar shows its pins. */
  entries(): ContextMenuEntry[]
  /** aria-label of the toolbar. */
  label: string
  surface: BarSurface
  /**
   * Opens a menu at (x, y) (page coordinates; `opener` gets the focus back): with no `rows`, the surface's whole menu (the
   * "⋮"); with `rows`, the submenu of a pinned group. Both on the bar's surface without the strip and with the rows' `pin`
   * as the preset (main.ts showContextMenu, `{ strip: false, preset: true }`; for an extension, ui.menus.context's surface).
   */
  openMenu(x: number, y: number, opener: HTMLElement, rows?: ContextMenuRow[]): void
  /** Extra class of the "⋮" button (the pad header keeps `pad-more`). */
  moreClass?: string
}
export interface ActionBar { readonly element: HTMLElement; refresh(): void; dispose(): void }

/** The bar reads only the strip of the tree: the rows the tree adds itself are never drawn here. */
const OPS: MenuTreeOps<ContextMenuItem> = {
  closeKind: () => undefined,
  hiddenRow: children => ({ id: 'menu.hidden', icon: 'eye-closed', label: 'Ocultos', children, run: () => {} }),
  quickActionsRow: () => ({ id: 'menu.quick-actions', icon: 'sliders-horizontal', label: 'Ações rápidas…', run: () => {} }),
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
  const bar = document.createElement('div')
  bar.className = 'action-bar'
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', o.label)

  const at = (b: HTMLElement): [number, number] => { const r = b.getBoundingClientRect(); return [r.left, r.bottom + 4] }

  const more = document.createElement('button')
  more.type = 'button'
  more.className = `ab-act ab-more${o.moreClass ? ` ${o.moreClass}` : ''}`
  more.draggable = false
  more.title = 'Mais ações da prancheta'
  more.setAttribute('aria-label', 'Mais ações da prancheta')
  more.setAttribute('aria-haspopup', 'menu')
  more.append(icon('dots-three'))
  more.addEventListener('click', ev => { ev.stopPropagation(); o.openMenu(...at(more), more) })

  let pins: TreeStripPin<ContextMenuItem>[] = []
  const buttons = new Map<string, HTMLButtonElement>()

  const button = (p: TreeStripPin<ContextMenuItem>): HTMLButtonElement => {
    const item = p.item
    const b = pinButton({
      label: item.label, icon: item.icon, mode: p.mode, text: p.text, isGroup: p.isGroup,
      ...(item.danger ? { danger: true } : {}), ...(item.disabled ? { disabled: true } : {}),
      ...(item.checked !== undefined ? { checked: item.checked } : {}), ...(item.hint ? { hint: item.hint } : {}),
    }, btn => {
      if (p.isGroup) o.openMenu(...at(btn), btn, [...(item.children ?? [])])
      else item.run()
    }, 'ab-act')
    b.dataset.id = p.id
    b.dataset.label = item.label
    b.dataset.pin = pinWord(p)
    return b
  }

  /** Gives up room until the bar fits: texts first, then whole pins, in collapseOrder's order. */
  const fit = (): void => {
    for (const b of buttons.values()) { b.hidden = false; b.classList.remove('ab-compact') }
    const over = (): boolean => bar.scrollWidth > bar.clientWidth
    if (!over()) return
    for (const step of collapseOrder(pins)) {
      const b = buttons.get(step.id)
      if (!b) continue
      if (step.step === 'drop-text') b.classList.add('ab-compact')
      else b.hidden = true
      if (!over()) return
    }
  }

  const refresh = (): void => {
    const active = document.activeElement
    const focusKey = active instanceof HTMLElement && bar.contains(active) ? (active === more ? '' : active.dataset.id) : undefined
    const entries = o.entries()
    const preset = presetPins(entries)
    // A level without the pin keeps the app's preset: the person's written pins do not count there.
    const written = customizationOf(level ?? 'completo').marks.pin ? getMenuState() : { version: 1 as const }
    const tree = menuTree<ContextMenuItem>(entries, stateFor(written, surface, preset), OPS, { level: { marks: { pin: true } } })
    const { left, right } = barLayout(tree.strip)
    pins = [...left, ...right]
    buttons.clear()
    for (const p of pins) buttons.set(p.id, button(p))
    const sp = document.createElement('span'); sp.className = 'ab-sp'
    bar.classList.toggle('ab-has-left', left.length > 0)
    bar.replaceChildren(...left.map(p => buttons.get(p.id)!), sp, ...right.map(p => buttons.get(p.id)!), more)
    fit()
    if (focusKey !== undefined) {
      const target = focusKey === '' ? more : buttons.get(focusKey)
      if (target && !target.hidden) target.focus()
    }
  }

  const ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => fit())
  ro?.observe(bar)
  const unfollow = onMenuStateChange(refresh)
  refresh()
  return { element: bar, refresh, dispose: () => { ro?.disconnect(); unfollow() } }
}
