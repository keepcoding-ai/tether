// The perf-screen extension: the "Desempenho" screen. It draws what the app already collects (the history the rulers write
// to disk, `perf:history`; the rulers now, `perf:get`; the memory of each session); it adds no signal. It asks only while the
// screen is visible. Ids (command, pane component, prefix) end up in people's files and never change.
import type { ExtensionManifest } from '../types.ts'
import { PERF_SCREEN_LAYOUT } from './layouts.ts'

export const manifest: ExtensionManifest = {
  id: 'perf-screen',
  version: '1.1.0',
  displayName: 'Desempenho',
  description: 'Quanta memória o tether usa, quando ele travou e por quê, e o que os programas das suas guias gastam. Lê o que o app já anota.',
  hosts: ['renderer'],
  contributes: {
    paneTypes: [PERF_SCREEN_LAYOUT],
    commands: [
      { command: 'perf.show', title: 'Desempenho', category: 'App', icon: 'clock', scope: 'house' },
    ],
    menus: {
      app: [
        // Ferramentas submenu: after "Atalhos de teclado" (20), before the core's "Extensões" (30).
        { command: 'perf.show', group: 'tools', order: 25, icon: 'clock', label: 'Desempenho' },
      ],
    },
  },
}
