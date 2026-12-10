// How a group of panes shows them (group-views.ts applies it, tab-strip.ts lays it out): as tabs (the default), or as an
// accordion of bars, one per pane, the open one with its content right after its bar. The bars ARE the group's tabs
// (dockview's `.dv-tab` holding the one PaneTab): the same identity, the same order (dockview's, saved with the layout),
// the same click, drag and menu. Only their place changes, by CSS grid on the group's element. Rules here, without the DOM.
//
// Vertical: the group's bar on top (the count, the moon, "+", the empty space, the group's buttons), then the bars, 24px
// each, the content between the open bar and the next one.
// Horizontal: bars as 24px columns, the open pane's column between them, its own bar on top (its tab, the moon, "+", the
// empty space, the group's buttons) and its content under it.
import { boardKey, frameOfBoardKey } from './board-rules.ts'

/** How a group shows its panes. */
export type GroupView = 'tabs' | 'vertical' | 'horizontal'
/** An accordion (a view that is saved: tabs is the default and never saved). */
export type AccordionView = Exclude<GroupView, 'tabs'>

/** The heading of the choice in the group's menu. */
export const GROUP_VIEW_LABEL = 'Mostrar painéis como'
/** The choices, in the menu's order: their command ids and labels. */
export const GROUP_VIEW_CHOICES: readonly { view: GroupView; id: string; label: string; title: string }[] = [
  { view: 'tabs', id: 'group.view-tabs', label: 'Guias', title: 'Mostrar painéis do grupo como guias' },
  { view: 'vertical', id: 'group.view-vertical', label: 'Sanfona vertical', title: 'Mostrar painéis do grupo como sanfona vertical' },
  { view: 'horizontal', id: 'group.view-horizontal', label: 'Sanfona horizontal', title: 'Mostrar painéis do grupo como sanfona horizontal' },
]

/** The class a group's element wears for each accordion (styles.css). */
export const GROUP_VIEW_CLASS: Record<AccordionView, string> = { vertical: 'gv-vertical', horizontal: 'gv-horizontal' }

/** The thickness of a closed bar, px: its height (vertical) or its width (horizontal). */
export const ACCORDION_BAR = 24

/** The key of a group's view in a desk's layout: the board's (`<frame>/<group>`). */
export const groupViewKey = boardKey

/** The accordions as saved in a desk's layout: well-formed keys and known views only. */
export function readGroupViews(raw: unknown): Record<string, AccordionView> {
  const out: Record<string, AccordionView> = {}
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (frameOfBoardKey(k) !== undefined && !k.endsWith('/') && (v === 'vertical' || v === 'horizontal')) out[k] = v
  }
  return out
}

/**
 * The view a strip lays out: the group's choice, where the strip has a board (a desk's or the drawer's) or a pad (a
 * pad's frame); never in a strip with neither. Only a board collapses (a collapsed board shows its tabs); a pad never does.
 */
export function stripView(chosen: GroupView, has: { board: boolean; pad: boolean }, collapsed: boolean): GroupView {
  if (!has.board && !has.pad) return 'tabs'
  if (has.board && collapsed) return 'tabs'
  return chosen
}

/** The host part that sets a group's view (a board's or a pad's). */
export interface ViewSetter { view?(dockId: string, groupId: string, view?: GroupView): GroupView | undefined }

/** Who sets the view of a strip's group: its board, else its pad; none for a strip with neither (or a pad that cannot). */
export function viewOwner<B extends ViewSetter, P extends ViewSetter>(host: { board?: B; pad?: P }): ViewSetter | undefined {
  if (host.board?.view) return host.board
  return host.pad?.view ? host.pad : undefined
}

/** The count of the vertical accordion's bar. */
export function panesCount(n: number): string { return n === 1 ? '1 painel' : `${n} painéis` }

/** A grid area: row start / column start / row end / column end. */
type Area = string
const area = (r1: number, c1: number, r2: number, c2: number): Area => `${r1} / ${c1} / ${r2} / ${c2}`

/** Where everything of a group goes in its grid. `count` undefined: the count does not show. */
export interface AccordionPlan {
  rows: string
  columns: string
  /** The area of each pane's tab, by id (the ones given: hibernated tabs are left out by the caller). */
  tabs: Map<string, Area>
  content: Area
  count: Area | undefined
  moon: Area
  add: Area
  space: Area
  actions: Area
}

/** The height of the group's own bar: dockview's header height. */
const HEAD = 'var(--dv-tabs-and-actions-container-height, 30px)'
const BAR = `${ACCORDION_BAR}px`

/**
 * The grid of an accordion: `order` the panes that show (the group's order, hibernated ones out), `active` the open one.
 * Without an open pane among them the content goes after the last bar (vertical) or at the end (horizontal).
 */
export function accordionPlan(view: AccordionView, order: readonly string[], active: string | undefined): AccordionPlan {
  const n = order.length
  const at = active === undefined ? -1 : order.indexOf(active)
  const tabs = new Map<string, Area>()
  if (view === 'vertical') {
    // Row 1 the group's bar; then one row per bar, the content's row right after the open one's.
    const open = at < 0 ? n - 1 : at
    const rows = [HEAD]
    order.forEach((id, i) => {
      const r = 2 + i + (i > open ? 1 : 0)
      tabs.set(id, area(r, 1, r + 1, -1))
      rows.push(BAR)
      if (i === open) rows.push('minmax(0, 1fr)')
    })
    if (n === 0) rows.push('minmax(0, 1fr)')
    const c = 2 + open + 1
    return {
      rows: rows.join(' '), columns: 'auto auto auto minmax(0, 1fr) auto', tabs, content: area(c, 1, c + 1, -1),
      count: area(1, 1, 2, 2), moon: area(1, 2, 2, 3), add: area(1, 3, 2, 4), space: area(1, 4, 2, 5), actions: area(1, 5, 2, 6),
    }
  }
  // Horizontal: the bars before the open one, the open column (five tracks: its tab, the moon, "+", the space, the
  // buttons), the bars after it.
  const before = at < 0 ? n : at
  const cols: string[] = []
  for (let i = 0; i < before; i++) cols.push(BAR)
  cols.push('auto', 'auto', 'auto', 'minmax(0, 1fr)', 'auto')
  const o = before + 1 // the open column's first track
  order.forEach((id, i) => {
    if (i < before) tabs.set(id, area(1, i + 1, 3, i + 2))
    else if (i === at) tabs.set(id, area(1, o, 2, o + 1))
    else { const c = o + 5 + (i - before - 1); tabs.set(id, area(1, c, 3, c + 1)); cols.push(BAR) }
  })
  return {
    rows: `${HEAD} minmax(0, 1fr)`, columns: cols.join(' '), tabs, content: area(2, o, 3, o + 5),
    count: undefined, moon: area(1, o + 1, 2, o + 2), add: area(1, o + 2, 2, o + 3), space: area(1, o + 3, 2, o + 4), actions: area(1, o + 4, 2, o + 5),
  }
}
