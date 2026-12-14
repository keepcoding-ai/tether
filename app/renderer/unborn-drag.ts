// The drag in progress of a pane that does not exist yet (pane-drag-rules.ts `unborn`). It travels as dockview's own
// PanelTransfer, under a view id no dockview has: every dockview takes it for a tab of another one and asks desk.ts, which
// accepts it by the same rules as a tab dragged from another frame. Nothing is built here: the drag only carries how to.
import { LocalSelectionTransfer, PanelTransfer, type AddPanelOptions } from 'dockview-core'
import type { DraggedPane } from './pane-drag-rules.ts'

export interface UnbornPane {
  /** How to build it; where it goes is the drop's to say. */
  readonly options: AddPanelOptions
  /** Asked again right before it is born: whether the pane still does not exist. */
  resolve(): DraggedPane
  /** Runs right before it is born. */
  beforeBirth(): void
}

/** The view (and group) id the transfer names: no dockview's. */
export const UNBORN_VIEW = 'tether:unborn-pane'

let current: { pane: UnbornPane; transfer: PanelTransfer; end(): void } | undefined

const transfers = (): LocalSelectionTransfer<PanelTransfer> => LocalSelectionTransfer.getInstance<PanelTransfer>()

/** Starts the drag, from a `dragstart` on any element. */
export function beginUnbornDrag(pane: UnbornPane, ev: DragEvent): void {
  current?.end()
  const { id } = pane.options
  const transfer = new PanelTransfer(UNBORN_VIEW, UNBORN_VIEW, id)
  transfers().setData([transfer], PanelTransfer.prototype)
  if (ev.dataTransfer) { ev.dataTransfer.setData('text/plain', id); ev.dataTransfer.effectAllowed = 'move' }
  // As overlay-freeze.ts ends a drag: dragend may never reach the document (the element it started on left the page, as a
  // row of a virtual list does), so a drop, and any mouse move with no button pressed (none fires during an HTML5 drag), end
  // it too. And so does the next dragstart, which must not inherit this one.
  const end = (): void => {
    document.removeEventListener('dragstart', end, true)
    document.removeEventListener('dragend', end, true)
    document.removeEventListener('drop', onDrop, true)
    document.removeEventListener('mousemove', onMove, true)
    if (current?.transfer === transfer) current = undefined
    // Only its own transfer: another drag may have put its own there.
    if (transfers().getData(PanelTransfer.prototype)?.[0] === transfer) transfers().clearData(PanelTransfer.prototype)
  }
  // Heard before the place that takes the drop, which still has to read the drag.
  const onDrop = (): void => { setTimeout(end, 0) }
  const onMove = (e: MouseEvent): void => { if (e.buttons === 0) end() }
  document.addEventListener('dragstart', end, true)
  document.addEventListener('dragend', end, true)
  document.addEventListener('drop', onDrop, true)
  document.addEventListener('mousemove', onMove, true)
  current = { pane, transfer, end }
}

/** The unborn pane the drag in progress carries; undefined for any other drag, and once it ended. */
export function unbornDragged(): UnbornPane | undefined {
  return current && transfers().getData(PanelTransfer.prototype)?.[0] === current.transfer ? current.pane : undefined
}
