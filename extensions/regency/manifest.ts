// The Regency: a system desk with one pane, `regency:main`, in three columns (who waits for the person and the conversations;
// the chosen channel; the members and the tree of desks and panes). It reads the desk tree of the core, the owner board of
// for-agents and the channel feed of channels; with channels off it is not there (it requires it). Ids (desk, pane, pane
// type) are saved in layout.json and never change.
import { PERSONS_POWER } from '../command-input.ts'
import { FORGET_INPUT, FORGET_TARGETS, REOPEN_INPUT, REOPEN_TARGETS } from './agent-closed.ts'
import { CREATE_INPUT, CREATE_TARGETS } from './agent-create.ts'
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
  reopenSession: 'regency.reopen-session', forgetSession: 'regency.forget-session',
} as const
/** The immersion's key: `Ctrl+\` is the core's (duplicate pane), so the Regency takes the one beside it. */
export const IMMERSION_KEY = 'ctrl+shift+\\'

/** The pane type as layout.json knows it (declared, so a saved Regency keeps its place with the extension off). */
export const REGENCY_LAYOUT: PaneTypeContribution = {
  id: 'regency', placement: 'main-area', idPrefix: REGENCY_PREFIX, component: REGENCY_COMPONENT, tabComponent: REGENCY_TAB, remote: 'pc-only',
  optionsOf: p => ({ id: p.id, component: REGENCY_COMPONENT, tabComponent: REGENCY_TAB, title: REGENCY_TITLE, params: p.params ?? {} }),
}

export const manifest: ExtensionManifest = {
  id: EXT_ID,
  version: '0.1.0',
  displayName: 'Regência',
  description: 'Uma mesa para reger o trabalho: quem espera você, os canais, o canal escolhido e todas as mesas com as guias.',
  hosts: ['renderer', 'daemon'],
  requires: ['channels'],
  // The remote screen's tree (tree.read) comes from here: with `remote` on, the daemon half serves it even with the Regency off,
  // built from the slots and desks.json (publish-rules.ts regencyViewOf, no tree kept).
  daemonWhen: 'remote',
  contributes: {
    paneTypes: [REGENCY_LAYOUT],
    commands: [
      { command: CMD.immersion, title: 'Imersão', category: REGENCY_TITLE, icon: 'arrows-out-simple' },
      { command: CMD.create, title: 'Novo…', category: REGENCY_TITLE, icon: 'plus', scope: 'house', targets: CREATE_TARGETS, input: CREATE_INPUT,
        description: `Use it to make an agent, a terminal, a note, a browser tab, a channel or a desk, in one go with the desk it is born on, the channel it joins or the agent it is for. ${PERSONS_POWER} any desk and channel. It answers the ids of what was made; the screen stays as it is.` },
      { command: CMD.foldAll, title: 'Recolher tudo', category: REGENCY_TITLE, icon: 'arrows-in-line-vertical' },
      { command: CMD.unfoldAll, title: 'Expandir tudo', category: REGENCY_TITLE, icon: 'arrows-out-line-vertical' },
      { command: CMD.oneOpen, title: 'Uma de cada vez', category: REGENCY_TITLE, icon: 'list-numbers' },
      { command: CMD.reopenSession, title: 'Reabrir uma sessão encerrada…', category: REGENCY_TITLE, icon: 'arrow-counter-clockwise', scope: 'person', targets: REOPEN_TARGETS, input: REOPEN_INPUT,
        description: 'Use it to bring back a session that ended and has no pane, by its id, on a desk: its pane is born there. `started: true`: it was asked to start and go on with its conversation, which can still fail later. `started: false`: it stays stopped, and `note` says why and what to do. The screen stays as it is.',
        houseEffect: 'The session has a pane again, on the desk named, and starts there unless it needs a choice first.' },
      { command: CMD.forgetSession, title: 'Esquecer uma sessão encerrada…', category: REGENCY_TITLE, icon: 'tray', scope: 'person', targets: FORGET_TARGETS, input: FORGET_INPUT,
        description: 'Use it to have the tether forget a session that ended and has no pane, by its id. It cannot be undone, so it needs `confirm: true`. The answer says which one went.',
        houseEffect: 'The session leaves the tether for good: the person can no longer reopen it from there.' },
    ],
    keybindings: [
      { key: IMMERSION_KEY, command: CMD.immersion },
    ],
    systemDesks: [{ id: DESK_ID, title: REGENCY_TITLE, toggleTitle: 'Abrir ou fechar a Regência', icon: 'tree-view', pane: REGENCY_PANE_ID }],
  },
}
