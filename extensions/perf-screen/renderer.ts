// The performance screen's renderer entry: the pane type (the screen in the peek card or as a tab, one at a time), the
// command perf.show (Ferramentas in ≡), the tab menu and the test hooks. It reads only what already exists: `perf:history`
// (what the rulers wrote to disk), `perf:get` (the rulers now) and the daemon's slot list (names and memory of the tabs).
import { engineOf } from '../../app/renderer/agent-ui.ts'
import type { ContextMenuEntry, PaneType, TetherUi } from '../../app/renderer/ext-api.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { PERF_SCREEN_LAYOUT } from './layouts.ts'
import { manifest } from './manifest.ts'
import { PerfPanel, perfTab, type PerfHost } from './panel.ts'

export { manifest }

export function activate(ui: TetherUi): IDisposable[] {
  const panels = new Map<string, PerfPanel>()

  const host: PerfHost = {
    history: hours => window.tether.perfHistory(hours),
    perf: since => window.tether.perfGet(since),
    slots: async () => {
      const r = await window.tether.request({ t: 'slots' })
      return r.t === 'ok' && r.slots ? r.slots : []
    },
    nameOf: id => { const name = ui.agents.nameOf(id); return name === id ? undefined : name },
    kindName: kind => engineOf(kind).label,
    now: () => Date.now(),
  }

  /** The screen in the peek card (one screen: a tab of it already open is brought forward). The card's "Abrir nesta mesa" makes it a tab. */
  function show(): void {
    const id = ui.panes.peekScreen(PERF_SCREEN_LAYOUT.id)
    if (id) requestAnimationFrame(() => ui.panes.focus(id))
  }

  function tabMenu(id: string, x: number, y: number): void {
    const entries: ContextMenuEntry[] = [
      { id: 'perf.move', sameAs: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run: () => ui.panes.move(id) },
      'sep',
      { id: 'perf.close', sameAs: 'pane.close', icon: 'x', label: 'Fechar', run: () => ui.panes.close(id) },
    ]
    ui.menus.context(x, y, entries)
  }

  /** Keeps `panels` in step with a pane's life: set on init (dockview gives the id there), removed on dispose. */
  function tracked(pane: PerfPanel): PerfPanel {
    const init = pane.init.bind(pane)
    pane.init = params => { init(params); panels.set(pane.id, pane) }
    const dispose = pane.dispose.bind(pane)
    pane.dispose = () => { const k = pane.id; dispose(); if (panels.get(k) === pane) panels.delete(k) }
    return pane
  }

  const type: PaneType = {
    ...PERF_SCREEN_LAYOUT, hasSlot: false, icon: 'clock',
    create: () => tracked(new PerfPanel(host)),
    tab: perfTab(id => { ui.panes.close(id) }),
    has: id => panels.has(id),
    work: { none: 'read-only measurements, asked again while it is seen' },
    contextFlags: () => ['perf.screen'],
    tabMenu,
    focus: id => panels.get(id)?.focus(),
  }

  ui.test.expose('perfScreen', () => [...panels.values()].map(p => p.snapshot()))
  ui.test.expose('openPerf', () => show())

  return [
    ui.panes.register(type),
    ui.commands.registerCommand('perf.show', () => show()),
  ]
}
