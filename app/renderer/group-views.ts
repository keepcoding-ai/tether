// The view of each group of a desk: tabs (the default) or an accordion (group-view-rules.ts). The desk keeps the choice by
// the board's key and saves it with its layout (`groupViews`); here it is applied to the group: a class on the group's
// element (`gv-vertical`, `gv-horizontal`, styles.css). The group's strip is told (`onGroupViewChange`) and lays the grid
// out on its next pass (tab-strip.ts), where it already measures the tabs; it also turns the direction dockview's tab
// list drops by (`setTabsDirection`: a vertical accordion's bars take a drop on their top or bottom half, as a vertical
// header's tabs), only while the accordion shows (a collapsed board shows its strip of tabs).
//
// Cost: nothing per pane and nothing at rest. A pass walks the desk's groups on a choice, a restore or a change of the
// grids' structure (a group or frame added or removed), and writes only the groups whose view changed.
import type { DockviewGroupPanel } from 'dockview-core'
import { GROUP_VIEW_CLASS, groupViewKey, type AccordionView, type GroupView } from './group-view-rules.ts'

/** What the views act on: the desk's frames and their dockviews. */
export interface GroupViewsHost {
  frames(): Iterable<{ id: string; dock: { groups: readonly unknown[] } }>
  /** A choice changed what the desk saves. */
  changed(): void
}

/** The strips listening, by their group's element. */
const listeners = new WeakMap<HTMLElement, () => void>()

/** A strip listens to the view of `groupEl`; returns the dispose. */
export function onGroupViewChange(groupEl: HTMLElement, changed: () => void): () => void {
  listeners.set(groupEl, changed)
  return () => { if (listeners.get(groupEl) === changed) listeners.delete(groupEl) }
}

/** The view of a group's element, as its class says. */
export function groupViewOf(groupEl: HTMLElement | undefined): GroupView {
  const c = groupEl?.classList
  return c?.contains(GROUP_VIEW_CLASS.vertical) ? 'vertical' : c?.contains(GROUP_VIEW_CLASS.horizontal) ? 'horizontal' : 'tabs'
}

/** Counts for the e2e: passes over a desk's groups and groups written. */
export const groupViewStats = { passes: 0, writes: 0 }

/** dockview-core's private path to a group's tab list (its `direction` setter turns every tab's drop zones). */
interface TabsLike { direction: 'horizontal' | 'vertical' }

/** The direction a group's tabs take a drop by (dockview's own, private): their left/right halves or their top/bottom ones. */
export function setTabsDirection(group: unknown, direction: 'horizontal' | 'vertical'): void {
  const tabs = (group as { model?: { tabsContainer?: { tabs?: TabsLike } } } | undefined)?.model?.tabsContainer?.tabs
  if (tabs && tabs.direction !== direction) tabs.direction = direction
}

export class GroupViews {
  private readonly host: GroupViewsHost
  private readonly views = new Map<string, AccordionView>()

  constructor(host: GroupViewsHost) {
    this.host = host
  }

  /** The accordions by key, for the saved layout (none: undefined). */
  saved(): Record<string, AccordionView> | undefined {
    if (this.views.size === 0) return undefined
    return Object.fromEntries([...this.views].sort(([a], [b]) => a.localeCompare(b)))
  }

  /** Restores the views of a saved layout (the grids are already there). */
  restore(views: Readonly<Record<string, AccordionView>>): void {
    this.views.clear()
    for (const [k, v] of Object.entries(views)) this.views.set(k, v)
    this.apply()
  }

  viewOf(frameId: string, groupId: string): GroupView { return this.views.get(groupViewKey(frameId, groupId)) ?? 'tabs' }

  /** The person's choice for a group. */
  set(frameId: string, groupId: string, view: GroupView): void {
    const key = groupViewKey(frameId, groupId)
    if ((this.views.get(key) ?? 'tabs') === view) return
    if (view === 'tabs') this.views.delete(key); else this.views.set(key, view)
    this.apply()
    this.host.changed()
  }

  /** The grids changed (a group or frame added or removed): keys of groups gone leave, a new group shows as its key says. */
  structureChanged(): void { this.apply() }

  /** One pass: every group of the desk wears its view; only a change is written, and its strip told. */
  apply(): void {
    groupViewStats.passes++
    const live = new Set<string>()
    for (const f of this.host.frames()) {
      for (const g of f.dock.groups as DockviewGroupPanel[]) {
        const key = groupViewKey(f.id, g.id)
        live.add(key)
        this.paint(g, this.views.get(key) ?? 'tabs')
      }
    }
    for (const k of [...this.views.keys()]) if (!live.has(k)) this.views.delete(k)
  }

  private paint(group: DockviewGroupPanel, view: GroupView): void {
    const el = group.element
    if (groupViewOf(el) === view) return
    groupViewStats.writes++
    el.classList.toggle(GROUP_VIEW_CLASS.vertical, view === 'vertical')
    el.classList.toggle(GROUP_VIEW_CLASS.horizontal, view === 'horizontal')
    listeners.get(el)?.()
  }
}
