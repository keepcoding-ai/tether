// The faults-screen extension: the "Falhas" screen. It lists the faults tether recorded and hands one of them, on the
// person's request, to an agent. Ids (command, pane component, prefix) end up in people's files and never change.
import type { ExtensionManifest } from '../types.ts'
import { FAULTS_SCREEN_LAYOUT } from './layouts.ts'

export const manifest: ExtensionManifest = {
  id: 'faults-screen',
  version: '1.0.0',
  displayName: 'Falhas',
  description: 'A tela com os erros que o tether guardou, de onde vieram e quantas vezes, para mandar um deles a um agente.',
  hosts: ['renderer'],
  contributes: {
    paneTypes: [FAULTS_SCREEN_LAYOUT],
    commands: [
      { command: 'faults.show', title: 'Falhas', category: 'App', icon: 'bug', scope: 'house' },
    ],
    menus: {
      app: [
        // Ferramentas submenu: after "Desempenho" (25), before the core's "Extensões" (30).
        { command: 'faults.show', group: 'tools', order: 27, icon: 'bug', label: 'Falhas' },
      ],
    },
  },
}
