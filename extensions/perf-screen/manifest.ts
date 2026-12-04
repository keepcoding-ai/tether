// The perf-screen extension: the "Desempenho" screen. It draws the telemetry the app already collects (the ruler of the main,
// of tetherd and of the renderer behind `perf:get`, and the memory of each session); it adds no signal. It polls only while
// the screen is visible. Ids (command, pane component, prefix) end up in people's files and never change.
import type { ExtensionManifest } from '../types.ts'
import { PERF_SCREEN_LAYOUT } from './layouts.ts'

export const manifest: ExtensionManifest = {
  id: 'perf-screen',
  version: '1.0.0',
  displayName: 'Desempenho',
  description: 'A tela com o atraso do laço, os quadros longos, a memória e o custo por rótulo, lidos da régua que o app já mantém.',
  hosts: ['renderer'],
  contributes: {
    paneTypes: [PERF_SCREEN_LAYOUT],
    commands: [
      { command: 'perf.show', title: 'Desempenho', category: 'App', icon: 'clock' },
    ],
    menus: {
      app: [
        // Ferramentas submenu: after "Atalhos de teclado" (20), before the core's "Extensões" (30).
        { command: 'perf.show', group: 'tools', order: 25, icon: 'clock', label: 'Desempenho' },
      ],
    },
  },
}
