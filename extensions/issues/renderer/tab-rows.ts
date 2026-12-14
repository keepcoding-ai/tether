// The "Guia ›" submenu of an issue's row in the pad: what the issue's TAB can do (the handle of the tab), without the acts the menu
// already shows below it. A rule of exclusion, not a list: every row of the tab's menu stays unless the pad's menu has the same act,
// so an action another extension adds to the tab (`ui.panes.tabMenu`) is never out of reach. Pure: no DOM, the unit tests load it.
import type { ContextMenuEntry, ContextMenuItem, ContextMenuRow } from '../../../app/renderer/ext-api.ts'
import { PEEK_ID, isCloseRow, isLinkRow } from '../../../app/renderer/tab-menu-basics.ts'

const isItem = (r: ContextMenuRow): r is ContextMenuItem => r !== 'sep' && !('heading' in r)

/** Every item of the rows, submenus flattened into the line (the menus have one submenu level: a child's own `children` are dropped). */
function flat(rows: readonly ContextMenuRow[]): ContextMenuItem[] {
  return rows.flatMap((r): ContextMenuItem[] => (!isItem(r) ? [] : r.children ? flat(r.children) : [r]))
}

/** Every item of the rows at any depth, the submenu rows themselves included. */
function everyItem(rows: readonly ContextMenuRow[]): ContextMenuItem[] {
  return rows.flatMap((r): ContextMenuItem[] => (!isItem(r) ? [] : [r, ...everyItem(r.children ?? [])]))
}

/** Where a row stands in the submenu: the identity of the tab, the peek, the move, the link, what is unknown, the close last. */
function rankOf(r: ContextMenuItem): number {
  if (isCloseRow(r)) return 5
  if (isLinkRow(r)) return 3
  if (r.id === 'tab.emblem') return 0
  if (r.id === 'tab.hue') return 0.5
  if (r.id === PEEK_ID) return 1
  if (r.id === 'pane.move' || r.sameAs === 'pane.move') return 2
  return 4
}

/**
 * The rows of the "Guia ›" submenu: the rows of the tab's menu (`tab`, submenus flattened) that the rows of the pad's menu (`below`)
 * do not already have, by id at any depth or by the same core act (`sameAs`). Order: the tab's own, the link, the unknown rows, then
 * the close after a separator. No tab: `tab` is empty and so is the submenu (the core draws it dimmed).
 */
export function tabRows(tab: readonly ContextMenuRow[], below: readonly ContextMenuRow[]): ContextMenuEntry[] {
  const there = everyItem(below)
  const ids = new Set(there.flatMap((r) => (r.id === undefined ? [] : [r.id])))
  const acts = new Set<string>(there.flatMap((r) => (r.sameAs === undefined ? [] : [r.sameAs])))
  const seen = new Set<string>()
  const kept: ContextMenuItem[] = []
  for (const r of flat(tab)) {
    if (r.id !== undefined && (ids.has(r.id) || acts.has(r.id) || seen.has(r.id))) continue
    if (r.sameAs !== undefined && (acts.has(r.sameAs) || ids.has(r.sameAs))) continue
    if (r.id !== undefined) seen.add(r.id)
    // The pins are the tab bar's: a submenu row keeps what it does and how it looks.
    const { pin: _pin, pinAt: _pinAt, ...row } = r
    kept.push(row)
  }
  const ordered = kept.map((r, i) => ({ r, i })).sort((a, b) => rankOf(a.r) - rankOf(b.r) || a.i - b.i).map((x) => x.r)
  const at = ordered.findIndex(isCloseRow)
  if (at <= 0) return ordered
  return [...ordered.slice(0, at), 'sep', ...ordered.slice(at)]
}
