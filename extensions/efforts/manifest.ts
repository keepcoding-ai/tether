// The efforts extension: units of work any agent and the person carry together. The truth lives in tetherd, under
// <home>/efforts/ (daemon/store.ts); each effort has an owner agent and a channel of its own (daemon/channel.ts). No lock:
// anyone may do anything, and every change goes into the effort's Activity with who did it. The verbs' namespace is `efforts`
// (the agent sees mcp__tether__efforts_create, runs `tether efforts create`). Ids never change.
import { showsParam } from '../../app/shared/pane-shows.ts'
import type { ExtensionManifest, PaneTypeContribution } from '../types.ts'

export const EXT_ID = 'efforts'
/** The namespace of the verbs (VerbContribution.ns), distinct from the id. */
export const VERB_NS = 'efforts'

/** The Workbench's pane: id `efforts:workbench`, one instance. Saved in layout.json: the names never change. */
export const WORKBENCH_PREFIX = 'efforts:'
export const WORKBENCH_PANE_ID = 'efforts:workbench'
export const WORKBENCH_COMPONENT = 'efforts-workbench'
export const WORKBENCH_TAB = 'efforts-workbench-tab'
export const WORKBENCH_TITLE = 'Bancada'

/** The effort's own pane: id `effort:<id>`, one per effort. Saved in layout.json: the names never change. */
export const EFFORT_PREFIX = 'effort:'
export const EFFORT_TYPE = 'efforts-effort'
export const EFFORT_COMPONENT = 'efforts-effort'
export const EFFORT_TAB = 'efforts-effort-tab'

/** The commands' ids. Ids never change: keybindings.json names them. */
export const CMD = { openWorkbench: 'efforts.open-workbench' } as const

/** The Workbench's pill in the capsule. */
export const WORKBENCH_PILL_ID = 'efforts.workbench'

/** The pane type as layout.json knows it (declared, so a saved Workbench keeps its place with the extension off). */
export const WORKBENCH_LAYOUT: PaneTypeContribution = {
  id: 'efforts-workbench', placement: 'main-area', idPrefix: WORKBENCH_PREFIX, component: WORKBENCH_COMPONENT, tabComponent: WORKBENCH_TAB, remote: 'item',
  remoteTitle: 'Painel de frentes', remoteIcon: 'squares-four',
  optionsOf: p => ({ id: p.id, component: WORKBENCH_COMPONENT, tabComponent: WORKBENCH_TAB, title: WORKBENCH_TITLE, params: p.params ?? {} }),
}

/** The effort's tab as layout.json knows it; everything is rebuilt from the params `{effortId}` (the title is read again on load). */
export const EFFORT_LAYOUT: PaneTypeContribution = {
  id: EFFORT_TYPE, placement: 'main-area', idPrefix: EFFORT_PREFIX, component: EFFORT_COMPONENT, tabComponent: EFFORT_TAB, remote: 'item',
  remoteTitle: 'Frentes', remoteIcon: 'flag', showsOfParams: showsParam('effortId'),
  optionsOf: p => ({ id: p.id, component: EFFORT_COMPONENT, tabComponent: EFFORT_TAB, title: p.title ?? 'Frente', params: p.params ?? {} }),
}

export const manifest: ExtensionManifest = {
  id: EXT_ID,
  version: '0.1.0',
  displayName: 'Frentes',
  description: 'Frentes de trabalho que agentes e você tocam juntos: cada uma com dono, estado, agora e próximo, decisões, anexos, atividades e um canal próprio.',
  hosts: ['daemon', 'renderer', 'main'],
  requires: ['channels'],
  contributes: {
    paneTypes: [WORKBENCH_LAYOUT, EFFORT_LAYOUT],
    commands: [{ command: CMD.openWorkbench, title: 'Abrir ou fechar a Bancada', category: WORKBENCH_TITLE, icon: 'squares-four', ignoreRepeat: true, scope: 'house' }],
    panePills: [{ id: WORKBENCH_PILL_ID, title: WORKBENCH_TITLE, icon: 'squares-four', paneId: WORKBENCH_PANE_ID, command: CMD.openWorkbench, after: 'regency.main' }],
  },
}
