// What the test of the drag of a pane that may not exist yet takes from one bundle (drag-of-rig.ts): the production code,
// sharing its singletons (the live desks, the drag in progress, dockview's transfer).
export { LocalSelectionTransfer, PanelTransfer } from 'dockview-core'
export { beginPaneDrag, Desk, deskHolding, draggedPaneId } from '../../../app/renderer/desk.ts'
export { beginUnbornDrag, unbornDragged } from '../../../app/renderer/unborn-drag.ts'
export { draggedPane, dropOnDeskName } from '../../../app/renderer/pane-drag-rules.ts'
export { paneDropOnDesk } from '../../../app/renderer/desk-pane-drop-rules.ts'
export { padHolding } from '../../../app/renderer/panel-frames.ts'
export { panelIdsOfPad } from '../../../app/renderer/sidebar-rules.ts'
