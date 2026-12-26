// The quick-actions extension: the "Ações rápidas…" screen, the editor of the marks of a menu or action bar (hide, star,
// pin; the pins' look and order; the quick rows' order). Only the SCREEN is the extension's; the marks' document and its
// single writer (app/renderer/menu-state.ts) and the catalog of the surfaces seen (app/renderer/surface-catalog.ts) stay
// in the core, so the menus keep their marks with the screen off. Its doors (the ⚙ of a menu's strip, the row "Ações
// rápidas…") open it through surface-catalog.ts openQuickActionsScreen. Ids (pane component, prefix) never change.
import type { ExtensionManifest } from '../types.ts'
import { QUICK_ACTIONS_LAYOUT } from './layouts.ts'

/** The command's id. Ids never change: keybindings.json names them. */
export const CMD = { open: 'quick-actions.open' } as const

export const manifest: ExtensionManifest = {
  id: 'quick-actions',
  version: '1.0.0',
  displayName: 'Ações rápidas',
  description: 'A tela que edita as marcas de um menu ou barra: ocultar, estrela, fixar, o visual e a ordem dos pins e das linhas rápidas.',
  hosts: ['renderer'],
  contributes: {
    paneTypes: [QUICK_ACTIONS_LAYOUT],
    commands: [{ command: CMD.open, title: 'Ações rápidas…', category: 'Ações rápidas', icon: 'sliders-horizontal', scope: 'house' }],
  },
}
