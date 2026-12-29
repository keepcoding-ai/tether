// The computer use extension: the agents of the panes get the screen, the mouse and the keyboard of this machine (Windows, or macOS through executor-mac)
// through an MCP server of their own (`tether-computer`), served by tetherd (daemon.ts) to the agents whose profile has the
// option "Computer use" (renderer.ts registers it in the profile editor). The executor that touches the screen is ONE process
// for the whole daemon (executor-host.ts). The app shows who is using the computer: a frame on every screen while an agent
// holds the cursor and a global shortcut that pauses them all (main.ts), and the pad "Computador" (renderer.ts, pad.ts).
// Ids never change: profiles store `extensions.computer.serve`, layout.json the pad's id.
import type { ExtensionManifest, PaneTypeContribution } from '../types.ts'

export const EXT_ID = 'computer'
export const PAD_ID = 'computer.control'
export const REPLAY_PANE_PREFIX = 'computer-replay:'
/** The quick view of a session's replay (replay-pane.ts). Ids end up in layout.json and never change. */
export const REPLAY_LAYOUT: PaneTypeContribution = {
  id: 'computer-replay', placement: 'main-area', idPrefix: REPLAY_PANE_PREFIX, component: 'computer-replay', tabComponent: 'computer-replay-tab', remote: 'pc-only',
  optionsOf: p => ({ id: p.id, component: 'computer-replay', tabComponent: 'computer-replay-tab', title: p.title ?? 'Replay', params: p.params ?? {} }),
}

export const manifest: ExtensionManifest = {
  id: EXT_ID,
  version: '0.1.0',
  displayName: 'Uso do computador',
  description: 'Os agentes dos painéis veem a tela e usam o mouse e o teclado deste computador, quando o perfil deles tem a opção "Uso do computador".',
  hosts: ['renderer', 'main', 'daemon'],
  contributes: {
    paneTypes: [REPLAY_LAYOUT],
    // Beside the browser's "Browser" pad (order 20) on the left bar: the same model (with the agent, with you, paused).
    pads: [{ id: PAD_ID, title: 'Computador', shortTitle: 'PC', icon: 'monitor', defaultSide: 'left', scope: 'global', order: 25 }],
  },
}
