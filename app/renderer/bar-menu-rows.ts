// One source for a bar and its "⋮": the rows the menu lists are the rows the bar resolves its pins against, so any row the
// person pins in the "⋮" (Renomear…, Espiar, an extension's row) becomes a button of the bar, and the bar can draw no pin
// the menu would not list.
//
// The "⋮" of a guide's bar (note strip, HTML preview, image preview; any bar given `tabRows`: a browser tab's, a terminal's
// status bar, a board's, an issue's, a process's): the bar's own rows, then the tab menu's. A tab-menu row with
// the id of a bar row is the same action (one id, one icon, one label): it is shown once, in the bar's place. The tab
// menu's rows come without their pins (they show in the bar once the person pins them), but for Espiar: every tab's bar
// shows it pinned by default, as the header's bar does (tab-strip.ts).
// A preset pin shows unless the person unpinned that id (`unpinned`); written pins come first.
import { presetPins, stateFor, type MenuStateDocInput, type Pin } from '../shared/actions/index.ts'
import { offeredRows } from './afar-offer.ts'
import type { ContextMenuEntry, ContextMenuItem } from './ext-api.ts'
import { PEEK_ID } from './tab-menu-basics.ts'
import { menuTree, type MenuTreeOps, type TreeStripPin } from './menu-tree.ts'

/** The rows without the ones in `ids` (submenus too), and without their pins but the ones of `keepPin`. */
export function withoutRows(rows: readonly ContextMenuEntry[], ids: ReadonlySet<string>, keepPin: ReadonlySet<string> = NONE): ContextMenuEntry[] {
  return rows.flatMap((e): ContextMenuEntry[] => {
    if (e === 'sep') return [e]
    if (e.id !== undefined && ids.has(e.id)) return []
    const { pin: _pin, ...unpinned } = e
    const rest = e.id !== undefined && keepPin.has(e.id) ? e : unpinned
    return [e.children ? { ...rest, children: withoutRows(e.children.filter((c): c is ContextMenuEntry => typeof c === 'string' || !('heading' in c)), ids, keepPin) } : rest]
  })
}

const NONE: ReadonlySet<string> = new Set()
/** The tab rows whose own pin the strips keep as their preset. */
const TAB_PRESET: ReadonlySet<string> = new Set([PEEK_ID])

/** The rows of a strip's bar and of its "⋮": `own`, then the tab menu's rows (see the head of this file). */
export function barMenuRows(own: ContextMenuEntry[], tab: readonly ContextMenuEntry[]): ContextMenuEntry[] {
  if (tab.length === 0) return own
  const ids = new Set(own.flatMap(e => (typeof e === 'string' || e.id === undefined ? [] : [e.id])))
  return [...own, 'sep', ...withoutRows(tab, ids, TAB_PRESET)]
}

/**
 * A bar's rows: its own (`entries`), then the guide's tab menu when the bar is a guide's bar (`tabRows`, ActionBarOptions):
 * one rule for every guide's bar, whatever the type (browser, terminal, board, issue, process).
 */
export function barRowsOf(o: { entries(): ContextMenuEntry[]; tabRows?(): readonly ContextMenuEntry[] }): ContextMenuEntry[] {
  return offeredRows(o.tabRows ? barMenuRows(o.entries(), o.tabRows()) : o.entries())
}

/** The bar reads only the strip of the tree: the rows the tree adds itself are never drawn here. */
const OPS: MenuTreeOps<ContextMenuItem> = {
  closeKind: () => undefined,
  hiddenRow: children => ({ id: 'menu.hidden', icon: 'eye-closed', label: 'Ocultos', children, run: () => {} }),
  quickActionsRow: () => ({ id: 'menu.quick-actions', icon: 'sliders-horizontal', label: 'Ações rápidas…', run: () => {} }),
}

/**
 * The pins a bar draws: its rows resolved against the surface's marks (`written`), the rows' own `pin` as the app's preset
 * while the person wrote none there. A pin whose row is not in `entries` is not drawn: hence one source of rows.
 */
export function barStrip(entries: readonly ContextMenuEntry[], written: MenuStateDocInput, surface: string): { preset: Pin[]; strip: TreeStripPin<ContextMenuItem>[] } {
  const preset = presetPins(entries)
  const tree = menuTree<ContextMenuItem>(entries, stateFor(written, surface, preset), OPS, { level: { marks: { pin: true } } })
  return { preset, strip: tree.strip }
}
