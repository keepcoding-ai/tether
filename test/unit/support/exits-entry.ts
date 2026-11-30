// What the test of a lost draft takes from one bundle (exits-house.ts): the production code, sharing its singletons.
export { createPaneClose, createPaneMover } from '../../../app/renderer/pane-exits.ts'
export { Desk } from '../../../app/renderer/desk.ts'
export { PaneShell } from '../../../app/renderer/pane-shell.ts'
export { liveTypeOf, PaneRegistry } from '../../../app/renderer/pane-registry.ts'
export { captureWork, readPending, restoreWork, workOf } from '../../../app/renderer/pane-work.ts'
export { closePanelSituation, moveFailedSituation } from '../../../app/renderer/situations.ts'
export { activate as activateEfforts } from '../../../extensions/efforts/renderer.ts'
export { activate as activateChannels } from '../../../extensions/channels/renderer.ts'
