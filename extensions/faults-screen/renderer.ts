// The faults screen's renderer entry: the pane type (a tab, one at a time), the command faults.show (Ferramentas in ≡),
// the choice of agent and the hand-over. Nothing leaves without a target chosen and confirmed.
import type { ContextMenuEntry, ContextMenuRow, PaneType, TetherUi } from '../../app/renderer/ext-api.ts'
import type { FaultTarget } from '../../app/shared/fault-hand.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { createHander } from './faults-rules.ts'
import { FAULTS_SCREEN_LAYOUT } from './layouts.ts'
import { manifest } from './manifest.ts'
import { FaultsPanel, faultsTab, type FaultsHost } from './panel.ts'

export { manifest }

/** How long to wait for the window to give a new agent its pane before going to it. */
const PANE_WAIT_MS = 5_000

export function activate(ui: TetherUi): IDisposable[] {
  const panels = new Map<string, FaultsPanel>()

  const hand = createHander({
    confirm: async name => (await ui.dialogs.ask({
      situation: 'faults-hand', tone: 'info', icon: 'paper-plane-tilt',
      title: `Mandar este relato para ${name}?`,
      choices: [{ id: 'send', icon: 'paper-plane-tilt', label: 'Mandar', consequence: 'O agente recebe o texto como está na tela.', tone: 'neutral', realEvent: true }],
      cancelLabel: 'Cancelar',
    })).choice === 'send',
    hand: (sig, target, seen) => window.tether.handFault(sig, target, seen),
  }, busy => { for (const p of panels.values()) p.setBusy(busy) })

  /** Goes to the agent's pane; a new one may take a moment to get it. */
  function goTo(slotId: string): void {
    const placed = (): boolean => { const a = ui.agents.get(slotId); return !!a && a.placed !== false }
    if (placed()) { ui.agents.focus(slotId); return }
    const done = (): void => { clearTimeout(timer); sub.dispose() }
    const sub = ui.agents.onDidChange(() => { if (placed()) { done(); ui.agents.focus(slotId) } })
    const timer = setTimeout(done, PANE_WAIT_MS)
  }

  async function send(panel: FaultsPanel, sig: string, target: FaultTarget, name: string): Promise<void> {
    const fault = panel.shown(sig)
    if (!fault) return
    const r = await hand(fault, target, name)
    if (r.kind === 'failed') {
      panel.fail(sig, r.message)
      await panel.refresh()
      // The fault left the list with the refresh, and its error line with it.
      if (!panel.shown(sig)) ui.toast.show({ text: r.message })
    }
    if (r.kind !== 'delivered') return
    ui.toast.show({ text: r.notice })
    goTo(r.slotId)
  }

  /** "Novo agente…": the launch profile, then the desk's folder (asked when there is none). */
  function chooseNew(panel: FaultsPanel, sig: string, x: number, y: number): void {
    const rows: ContextMenuRow[] = [{ heading: 'Novo agente' }]
    for (const p of ui.profiles.list()) {
      if (p.agent === 'shell') continue
      rows.push({
        id: `faults.new.${p.id}`, icon: 'plus', label: p.name, dynamic: true,
        run: () => void (async () => {
          const desk = ui.desks.activeId()
          const cwd = p.cwd ?? await ui.folders.suggest({ deskId: desk }) ?? await ui.folders.pickFolder()
          if (cwd) await send(panel, sig, { new: { kind: p.agent, cwd, desk, profileId: p.id } }, p.name)
        })(),
      })
    }
    ui.menus.context(x, y, rows, undefined, { menu: 'new-agent', plain: true })
  }

  const host: FaultsHost = {
    kit: ui.kit,
    faults: () => window.tether.listFaults(),
    names: () => new Map(ui.extensions.on().map(m => [m.id, m.displayName])),
    choose(sig, anchor, panel) {
      const box = anchor.getBoundingClientRect()
      const open = ui.agents.list().filter(a => a.alive && a.placed !== false)
      const rows: ContextMenuRow[] = [
        ...(open.length ? [{ heading: 'Agentes abertos' }] : []),
        ...open.map(a => ({
          id: `faults.to.${a.slotId}`, icon: '', agent: a.slotId, label: a.name, dynamic: true,
          ...(a.deskTitle ? { hint: `mesa ${a.deskTitle}` } : {}),
          run: () => void send(panel, sig, { slotId: a.slotId }, a.name),
        })),
        { heading: 'Ou' },
        { id: 'faults.new', icon: 'plus', label: 'Novo agente…', run: () => chooseNew(panel, sig, box.left, box.bottom + 4) },
      ]
      ui.menus.context(box.left, box.bottom + 4, rows, anchor, { menu: 'targets', plain: true })
    },
  }

  /** One screen, as a tab: the live one comes forward and reads the registry again. */
  function show(): void {
    const live = panels.keys().next().value
    if (live !== undefined && ui.panes.find(live)) {
      ui.panes.reveal(live)
      ui.panes.focus(live)
      void panels.get(live)!.refresh()
      return
    }
    const options = FAULTS_SCREEN_LAYOUT.optionsOf({ id: `${FAULTS_SCREEN_LAYOUT.idPrefix}${Date.now().toString(36)}` })
    const panel = ui.panes.open(options)
    ui.layout.scheduleSave()
    requestAnimationFrame(() => ui.panes.focus(panel.id))
  }

  function tabMenu(id: string, x: number, y: number): void {
    const entries: ContextMenuEntry[] = [
      { id: 'faults.move', sameAs: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run: () => ui.panes.move(id) },
      'sep',
      { id: 'faults.close', sameAs: 'pane.close', icon: 'x', label: 'Fechar', run: () => ui.panes.close(id) },
    ]
    ui.menus.context(x, y, entries)
  }

  /** Keeps `panels` in step with a pane's life: set on init (dockview gives the id there), removed on dispose. */
  function tracked(pane: FaultsPanel): FaultsPanel {
    const init = pane.init.bind(pane)
    pane.init = params => { init(params); panels.set(pane.id, pane) }
    const dispose = pane.dispose.bind(pane)
    pane.dispose = () => { const k = pane.id; dispose(); if (panels.get(k) === pane) panels.delete(k) }
    return pane
  }

  const type: PaneType = {
    ...FAULTS_SCREEN_LAYOUT, hasSlot: false, icon: 'bug',
    create: () => tracked(new FaultsPanel(host)),
    tab: faultsTab(id => { ui.panes.close(id) }),
    has: id => panels.has(id),
    work: { none: 'a list read from the registry again; nothing is typed in it' },
    contextFlags: () => ['faults.screen'],
    tabMenu,
    focus: id => panels.get(id)?.focus(),
  }

  ui.test.expose('openFaults', () => show())

  return [
    ui.panes.register(type),
    ui.commands.registerCommand('faults.show', () => show()),
  ]
}
