// The boards extension: a board is a saved cut of the issues (a name, a filter, a way of looking), seen as a kanban for now. The
// record lives in tetherd under <home>/boards/, so the same board open in two places is one board. It reads the issues and never
// changes them. Off unless the settings turn it on (not in the factory list); `requires` issues.
import { showsParam } from '../../app/shared/pane-shows.ts'
import type { ExtensionManifest, PaneTypeContribution } from '../types.ts'

export const EXT_ID = 'boards'
/** The namespace of the agents' verbs: MCP `mcp__tether__boards_<name>`, CLI `tether boards <name>`. */
export const VERB_NS = 'boards'

/** The board's own pane: id `board:<id>` (another place of the same board: `board:<id>@<place>`). Saved in layout.json: the names never change. */
export const BOARD_PREFIX = 'board:'
export const BOARD_TYPE = 'boards-board'
export const BOARD_COMPONENT = 'boards-board'
export const BOARD_TAB = 'boards-board-tab'

/** The board's tab as layout.json knows it; everything is rebuilt from the params `{boardId}`. A board lives in pads too, so it has no placement (anywhere). */
export const BOARD_LAYOUT: PaneTypeContribution = {
  id: BOARD_TYPE, idPrefix: BOARD_PREFIX, component: BOARD_COMPONENT, tabComponent: BOARD_TAB, remote: 'item', remoteTitle: 'Quadros', remoteIcon: 'columns', showsOfParams: showsParam('boardId'),
  optionsOf: p => ({ id: p.id, component: BOARD_COMPONENT, tabComponent: BOARD_TAB, title: p.title ?? 'Quadro', params: p.params ?? {} }),
}

export const manifest: ExtensionManifest = {
  id: EXT_ID,
  version: '0.1.0',
  displayName: 'Quadros',
  description: 'Recortes salvos das issues: um quadro tem nome, filtro e jeito de olhar (kanban por enquanto), abre em guia ou prancheta e é o mesmo registro onde estiver aberto. Só lê as issues.',
  hosts: ['daemon', 'renderer'],
  requires: ['issues'],
  contributes: { paneTypes: [BOARD_LAYOUT] },
}
