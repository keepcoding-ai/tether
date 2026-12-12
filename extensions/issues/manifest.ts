// The issues extension: what any agent and the person settle, plan, deliver and approve together, one record per subject. The
// truth lives in tetherd, under <home>/issues/; each issue has an owner agent and somebody it is for (`to`, the person by
// default). No lock between agents: the issue's activity says who did what. The verbs' namespace is `issues` (the agent sees
// mcp__tether__issues_create, runs `tether issues create`). Ids never change. Not registered in index.*.ts yet.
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
  id: ISSUE_TYPE, placement: 'main-area', idPrefix: ISSUE_PREFIX, component: ISSUE_COMPONENT, tabComponent: ISSUE_TAB,
  optionsOf: p => ({ id: p.id, component: ISSUE_COMPONENT, tabComponent: ISSUE_TAB, title: p.title ?? 'Issue', params: p.params ?? {} }),
}

export const manifest: ExtensionManifest = {
  id: EXT_ID,
  version: '0.1.0',
  displayName: 'Issues',
  description: 'Assuntos que você e os agentes tocam juntos: cada issue com dono, perguntas, plano do agente, o que é seu, entregáveis para conferir e o histórico de quem fez o quê.',
  // Each host enters with its file (daemon.ts, renderer.ts) and its line in the host's index.
  hosts: [],
  requires: ['channels'],
  contributes: { paneTypes: [ISSUE_LAYOUT] },
}
