// The settings screen's renderer entry: the pane type (the page in the peek card or as a tab, one at a time), the
// command settings.show (Ctrl+, and "Configurações…" in ≡), the tab menu and the test hooks. Everything it reads and
// writes goes through TetherUi.configuration (the core is settings.json's single writer).
import { actionRequest } from '../../app/shared/update-notice.ts'
import type { ContextMenuEntry, PaneType, TetherUi } from '../../app/renderer/ext-api.ts'
import type { SettingEntry, SettingsList } from '../../app/shared/api.ts'
import type { SettingValue } from '../../app/shared/vscode-configuration-registry.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { SETTINGS_SCREEN_LAYOUT } from './layouts.ts'
import { manifest } from './manifest.ts'
import { SettingsPanel, settingsTab, type SettingsHost } from './panel.ts'

export { manifest }

export function activate(ui: TetherUi): IDisposable[] {
  const panels = new Map<string, SettingsPanel>()
  // e2e only: entries the test adds (a number setting, which no shipped node declares yet); their writes are counted, not sent.
  const testEntries: SettingEntry[] = []
  const testWrites: { key: string; value: SettingValue }[] = []

  const host: SettingsHost = {
    all: async (): Promise<SettingsList> => {
      const list = await ui.configuration.all()
      return testEntries.length ? { ...list, entries: [...list.entries, ...testEntries] } : list
    },
    set: async (key, value) => {
      const t = testEntries.find(e => e.key === key)
      if (t) { testWrites.push({ key, value }); t.value = value; t.configured = true; return { ok: true } }
      return ui.configuration.set(key, value)
    },
    reset: key => ui.configuration.reset(key),
    // The file opens in a tab behind the card: the card's screen closes so the person sees it.
    openFile: () => { const peeked = ui.panes.peekedScreen(); if (peeked && panels.has(peeked)) ui.panes.close(peeked); void ui.configuration.openFile() },
    runCommand: id => { void ui.commands.run(id) },
    // A window without the preload (the unit tests' DOM) has no channel to show.
    ...(window.tether?.updateGet ? {
      update: {
        status: () => window.tether.updateGet(),
        check: () => window.tether.updateCheck(),
        onDidChange: listener => window.tether.onUpdate(listener),
        run: id => {
          if (id === 'update.cancel') { void window.tether.updateCancel(); return }
          const request = actionRequest(id)
          if (request) void window.tether.updateApply(request.mode, request.rollback).then(reply => { if (!reply.ok) ui.ui.toast({ text: reply.message }) })
        },
      },
    } : {}),
  }

  /**
   * Ctrl+,: the page in the peek card (one page: a tab of it already open is brought forward; the one in the card gets the
   * keyboard). The card's "Abrir nesta mesa" makes it a tab. `key`: the setting to show.
   */
  function show(key?: string): void {
    const id = ui.panes.peekScreen(SETTINGS_SCREEN_LAYOUT.id)
    if (!id) return
    requestAnimationFrame(() => { if (key) void panels.get(id)?.reveal(key); else ui.panes.focus(id) })
  }

  function tabMenu(id: string, x: number, y: number): void {
    const entries: ContextMenuEntry[] = [
      { id: 'settings.open-file', icon: 'brackets-curly', label: 'Abrir settings.json', run: () => { void ui.configuration.openFile() } },
      'sep',
      { id: 'settings.move', sameAs: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run: () => ui.panes.move(id) },
      'sep',
      { id: 'settings.close', sameAs: 'pane.close', icon: 'x', label: 'Fechar', run: () => ui.panes.close(id) },
    ]
    ui.menus.context(x, y, entries)
  }

  /** Keeps `panels` in step with a pane's life: set on init (dockview gives the id there), removed on dispose. */
  function tracked(pane: SettingsPanel): SettingsPanel {
    const init = pane.init.bind(pane)
    pane.init = params => { init(params); panels.set(pane.id, pane) }
    const dispose = pane.dispose.bind(pane)
    pane.dispose = () => { const k = pane.id; dispose(); if (panels.get(k) === pane) panels.delete(k) }
    return pane
  }

  const type: PaneType = {
    ...SETTINGS_SCREEN_LAYOUT, hasSlot: false, icon: 'gear-six',
    work: 'content',
    create: () => tracked(new SettingsPanel(host)),
    tab: settingsTab(id => { ui.panes.close(id) }),
    has: id => panels.has(id),
    contextFlags: () => ['settings.screen'],
    tabMenu,
    focus: id => panels.get(id)?.focus(),
  }

  const refreshAll = (): Promise<void[]> => Promise.all([...panels.values()].map(p => p.refresh()))
  ui.test.expose('settingsScreen', () => [...panels.values()].map(p => p.snapshot()))
  ui.test.expose('openSettings', () => show())
  ui.test.expose('settingsScreenRefresh', () => refreshAll())
  ui.test.expose('settingsAddTestEntry', (e: SettingEntry) => { testEntries.push(e); return refreshAll() })
  ui.test.expose('settingsTestWrites', () => testWrites.map(w => ({ ...w })))

  return [
    ui.panes.register(type),
    ui.commands.registerCommand('settings.show', () => show()),
    ui.configuration.onReveal(key => show(key)),
    ui.configuration.onDidChange(() => { void refreshAll() }),
  ]
}
