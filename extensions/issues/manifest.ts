// The issues extension: what any agent and the person settle, plan, deliver and approve together, one record per subject. The
// truth lives in tetherd, under <home>/issues/; each issue has an owner agent and somebody it is for (`to`, the person by
// default). No lock between agents: the issue's activity says who did what. The verbs' namespace is `issues` (the agent sees
// mcp__tether__issues_create, runs `tether issues create`). Ids never change.
import type { ExtensionManifest, PaneTypeContribution } from '../types.ts'

export const EXT_ID = 'issues'
/** The namespace of the verbs (VerbContribution.ns). */
export const VERB_NS = 'issues'

/** The issue's own pane: id `issue:<id>`, one per issue. Saved in layout.json: the names never change. */
export const ISSUE_PREFIX = 'issue:'
export const ISSUE_TYPE = 'issues-issue'
export const ISSUE_COMPONENT = 'issues-issue'
export const ISSUE_TAB = 'issues-issue-tab'

/** The issue's tab as layout.json knows it; everything is rebuilt from the params `{issueId}` (the title is read again on load). */
export const ISSUE_LAYOUT: PaneTypeContribution = {
  id: ISSUE_TYPE, placement: 'main-area', idPrefix: ISSUE_PREFIX, component: ISSUE_COMPONENT, tabComponent: ISSUE_TAB, remote: 'item',
  remoteTitle: 'Issues', remoteIcon: 'clipboard-text',
  optionsOf: p => ({ id: p.id, component: ISSUE_COMPONENT, tabComponent: ISSUE_TAB, title: p.title ?? 'Issue', params: p.params ?? {} }),
}

/**
 * The pane of a shared workflow: id `workflow:<w_id>`, one per workflow; the list of all of them is `workflow:all`. Saved in
 * layout.json: the names never change. Params `{workflowId}` (the list has none).
 */
export const WORKFLOW_PREFIX = 'workflow:'
export const WORKFLOW_LIST_ID = `${WORKFLOW_PREFIX}all`
export const WORKFLOW_TYPE = 'issues-workflow'
export const WORKFLOW_COMPONENT = 'issues-workflow'
export const WORKFLOW_TAB = 'issues-workflow-tab'

export const WORKFLOW_LAYOUT: PaneTypeContribution = {
  id: WORKFLOW_TYPE, placement: 'main-area', idPrefix: WORKFLOW_PREFIX, component: WORKFLOW_COMPONENT, tabComponent: WORKFLOW_TAB, remote: 'item',
  remoteTitle: 'Fluxos', remoteIcon: 'flow-arrow',
  optionsOf: p => ({ id: p.id, component: WORKFLOW_COMPONENT, tabComponent: WORKFLOW_TAB, title: p.title ?? 'Workflow', params: p.params ?? {} }),
}

/** The pad "Issues" on the left bar: the list of the open issues, the closed ones and an issue inside the pad. Saved in layout.json: the id never changes. */
export const PAD_ID = 'issues.list'
export const PAD_OPEN_COMMAND = 'issues.pad-open'

/** The two pads that each hold ONE issue: the one of the focused tab's agent and the one of the active desk. Saved in layout.json: the ids never change. */
export const TAB_ISSUE_PAD_ID = 'issues.tab-issue'
export const DESK_ISSUE_PAD_ID = 'issues.desk-issue'

/** The setting that makes the issues travel (`extensions.issues.travel`): saved in settings.json, never renamed. */
export const TRAVEL_KEY = 'travel'

export const manifest: ExtensionManifest = {
  id: EXT_ID,
  version: '0.1.0',
  displayName: 'Issues',
  description: 'Assuntos que você e os agentes tocam juntos: cada issue com dono, perguntas, plano do agente, o que é seu, entregáveis para conferir e o histórico de quem fez o quê.',
  // The daemon enters with daemon.ts, the screen with renderer.ts. Off unless the settings turn it on (not in the factory list).
  hosts: ['daemon', 'renderer'],
  requires: ['channels'],
  contributes: {
    settings: {
      [TRAVEL_KEY]: {
        type: 'boolean', default: false, order: 1,
        title: 'As issues viajam entre as minhas máquinas',
        description: 'As issues e os workflows vão para o repositório da sincronização e aparecem nas suas outras máquinas. O registro de hoje fica inteiro nesta máquina, sem mudança. Vale a partir do próximo início do tether: antes de levar qualquer coisa, ele procura segredos nos textos e pergunta a você sobre cada um. Vale também para as suas outras máquinas: cada uma leva as issues dela no próximo início. Depois de levadas, desligar não traz as issues de volta: o registro novo continua em uso, porque o que foi feito desde então só está nele.',
        houseEffect: 'From the next start of the tether, every issue and shared workflow of the house is carried to the repository of the sync, on her other machines too (each carries its own at its next start), and every agent reads and writes them there; turning it off afterwards does not bring them back.',
      },
    },
    paneTypes: [ISSUE_LAYOUT, WORKFLOW_LAYOUT],
    commands: [{ command: PAD_OPEN_COMMAND, title: 'Issues: abrir a prancheta', category: 'Issues', icon: 'flag', scope: 'house' }],
    // Default order only (a dragged order is saved and wins). Left: files (10), Issues (12), Issue da guia (14), browser (20).
    // Right: push-pin (5), Issue da mesa (7), then the rest (desk pad 10).
    pads: [
      { id: PAD_ID, title: 'Issues', icon: 'flag', defaultSide: 'left', scope: 'global', order: 12 },
      { id: TAB_ISSUE_PAD_ID, title: 'Issue da guia', icon: 'clipboard-text', defaultSide: 'left', scope: 'panel', order: 14 },
      { id: DESK_ISSUE_PAD_ID, title: 'Issue da mesa', icon: 'clipboard-text', defaultSide: 'right', scope: 'desk', order: 7 },
    ],
  },
}
