// The computer use extension: the agents of the panes get the screen, the mouse and the keyboard of this Windows machine
// through an MCP server of their own (`tether-computer`), served by tetherd (daemon.ts) to the agents whose profile has the
// option "Computer use" (renderer.ts registers it in the profile editor). The executor that touches the screen is ONE process
// for the whole daemon (executor-host.ts). Ids never change: profiles store `extensions.computer.serve`.
import type { ExtensionManifest } from '../types.ts'

export const EXT_ID = 'computer'

export const manifest: ExtensionManifest = {
  id: EXT_ID,
  version: '0.1.0',
  displayName: 'Computer use',
  description: 'Os agentes dos painéis veem a tela e usam o mouse e o teclado deste computador, quando o perfil deles tem a opção "Computer use".',
  hosts: ['renderer', 'daemon'],
  optional: true,
}
