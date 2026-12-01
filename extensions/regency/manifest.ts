// The Regency: a system desk with one pane, `regency:main`, in three columns (who waits for the person and the conversations;
// the chosen channel; the members and the tree of desks and panes). It reads the desk tree of the core, the owner board of
// for-agents and the channel feed of channels; with channels off it is not there (it requires it). Ids (desk, pane, pane
// type) are saved in layout.json and never change.
import { WORKBENCH_PANE_ID } from '../efforts/manifest.ts'
import type { ExtensionManifest, PaneTypeContribution } from '../types.ts'

export const EXT_ID = 'regency'
export const DESK_ID = 'regency.main'
export const REGENCY_PREFIX = 'regency:'
export const REGENCY_PANE_ID = 'regency:main'
export const REGENCY_COMPONENT = 'regency-pane'
export const REGENCY_TAB = 'regency-pane-tab'
export const REGENCY_TITLE = 'Regência'

/** The commands' ids. Ids never change: keybindings.json names them. */
export const CMD = {
  immersion: 'regency.immersion', create: 'regency.create',
  foldAll: 'regency.fold-all', unfoldAll: 'regency.unfold-all', oneOpen: 'regency.one-open',
} as const
/** The immersion's key: `Ctrl+\` is the core's (duplicate pane), so the Regency takes the one beside it. */
export const IMMERSION_KEY = 'ctrl+shift+\\'

/** The pane type as layout.json knows it (declared, so a saved Regency keeps its place with the extension off). */
export const REGENCY_LAYOUT: PaneTypeContribution = {
  id: 'regency', placement: 'main-area', idPrefix: REGENCY_PREFIX, component: REGENCY_COMPONENT, tabComponent: REGENCY_TAB,
  optionsOf: p => ({ id: p.id, component: REGENCY_COMPONENT, tabComponent: REGENCY_TAB, title: REGENCY_TITLE, params: p.params ?? {} }),
}

export const manifest: ExtensionManifest = {
  id: EXT_ID,
  version: '0.1.0',
  displayName: 'Regência',
  description: 'Uma mesa para reger o trabalho: quem espera você, os canais, o canal escolhido e todas as mesas com as guias.',
  hosts: ['renderer', 'daemon'],
  optional: true,
  requires: ['channels'],
  contributes: {
    paneTypes: [REGENCY_LAYOUT],
    commands: [
      { command: CMD.immersion, title: 'Imersão', category: REGENCY_TITLE, icon: 'arrows-out-simple' },
      { command: CMD.create, title: 'Novo…', category: REGENCY_TITLE, icon: 'plus' },
      { command: CMD.foldAll, title: 'Recolher tudo', category: REGENCY_TITLE, icon: 'arrows-in-line-vertical' },
      { command: CMD.unfoldAll, title: 'Expandir tudo', category: REGENCY_TITLE, icon: 'arrows-out-line-vertical' },
      { command: CMD.oneOpen, title: 'Uma de cada vez', category: REGENCY_TITLE, icon: 'list-numbers' },
    ],
    keybindings: [
      { key: IMMERSION_KEY, command: CMD.immersion },
    ],
    systemDesks: [{
      id: DESK_ID, title: REGENCY_TITLE, toggleTitle: 'Abrir ou fechar a Regência', icon: 'tree-view', color: 'purple', pane: REGENCY_PANE_ID,
      fixedPanes: [REGENCY_PANE_ID, WORKBENCH_PANE_ID],
    }],
  },
}
