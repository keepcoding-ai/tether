// The quick-actions screen's renderer entry: the pane type (the screen in the peek card or as a tab, one at a time), the
// tab menu, the test hooks, and the opener the core's doors call (surface-catalog.ts openQuickActionsScreen).
// What it edits is the core's (menu-state.ts); what it lists, the surfaces the core noted (surface-catalog.ts).
import type { ContextMenuEntry, PaneType, TetherUi } from '../../app/renderer/ext-api.ts'
import { setQuickActionsOpener } from '../../app/renderer/surface-catalog.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { QUICK_ACTIONS_LAYOUT } from './layouts.ts'
import { CMD, manifest } from './manifest.ts'
import { QuickActionsPanel, quickActionsTab } from './panel.ts'

export { manifest }

export function activate(ui: TetherUi): IDisposable[] {
  const panels = new Map<string, QuickActionsPanel>()
  /** The surface the next screen built starts on (the card builds it inside peekScreen). */
  let pending: string | undefined

  /** The screen in the peek card (one screen: a tab of it already open is brought forward), on `surface` when given. */
  function show(surface?: string): void {
    pending = surface
    const id = ui.panes.peekScreen(QUICK_ACTIONS_LAYOUT.id)
    pending = undefined
    if (!id) return
    if (surface !== undefined) panels.get(id)?.setSurface(surface)
    requestAnimationFrame(() => ui.panes.focus(id))
  }

  function tabMenu(id: string, x: number, y: number): void {
    const entries: ContextMenuEntry[] = [
      { id: 'quick-actions.move', sameAs: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run: () => ui.panes.move(id) },
      'sep',
      { id: 'quick-actions.close', sameAs: 'pane.close', icon: 'x', label: 'Fechar', run: () => ui.panes.close(id) },
    ]
    ui.menus.context(x, y, entries)
  }

  /** Keeps `panels` in step with a pane's life: set on init (dockview gives the id there), removed on dispose. */
  function tracked(pane: QuickActionsPanel): QuickActionsPanel {
    const init = pane.init.bind(pane)
    pane.init = params => { init(params); panels.set(pane.id, pane) }
    const dispose = pane.dispose.bind(pane)
    pane.dispose = () => { const k = pane.id; dispose(); if (panels.get(k) === pane) panels.delete(k) }
    return pane
  }

  const type: PaneType = {
    ...QUICK_ACTIONS_LAYOUT, hasSlot: false, icon: 'sliders-horizontal',
    create: () => tracked(new QuickActionsPanel(pending)),
    tab: quickActionsTab(id => { ui.panes.close(id) }),
    has: id => panels.has(id),
    work: { none: 'each mark is written as soon as it is set; the search box only filters the list' },
    contextFlags: () => ['quickActions.screen'],
    tabMenu,
    focus: id => panels.get(id)?.focus(),
  }

  setQuickActionsOpener(show)
  ui.test.expose('quickActions', () => [...panels.values()].map(p => p.snapshot()))
  ui.test.expose('openQuickActions', (surface?: string) => show(surface))

  return [
    ui.panes.register(type),
    ui.commands.registerCommand(CMD.open, () => show()),
    { dispose: () => setQuickActionsOpener(undefined) },
  ]
}
