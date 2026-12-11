// A pane's tab dropped on a desk of the strip (desk-switch.ts): the drop does not move anything by itself, it opens
// "Mover…" with that desk in focus (move-rules.ts `treeStart`), where the person picks the frame and the zone. Pure.

/** What the drop asks the host to do: open "Mover…" for `slotId` with desk `deskId` in focus. */
export interface PaneDropAsk { slotId: string; deskId: string }

/**
 * The drop of a dragged pane (`pane`, the slot dockview's transfer carries; undefined when the drag is no pane's) on the
 * segment of desk `deskId` (undefined when the pointer is not on a desk's segment). Nothing while a dialog is open.
 */
export function paneDropOnDesk(pane: string | undefined, deskId: string | undefined, dialogOpen = false): PaneDropAsk | undefined {
  if (!pane || !deskId || dialogOpen) return undefined
  return { slotId: pane, deskId }
}
