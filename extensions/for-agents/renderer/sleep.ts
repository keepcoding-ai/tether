// The app's half of `agents hibernate`, `agents suspend` and `agents wake` (daemon/verbs/hibernate.ts, wake.ts): the sleep of panes and desks
// lives in the app, so the daemon asks here with an event (`hibernate { ask, pane }`, `hibernate-desk { ask, desk, spare }`,
// `wake-desk { ask, desk, spare }`, `close-pane { ask, pane }` for `agents close` of a pane with no process, `move-pane { ask, pane, from, desk }` for `agents move`, `create-agent-desk { ask, agent }` for `agents give-desk` and `desks create`, `rename-desk { ask, desk, name }`, `close-desk { ask, desk }`); this does it as "Hibernar guia" / "Hibernar mesa" / waking a desk do, with no dialog and
// nothing brought forward, and answers with the request `hibernated { ask, state, panes? }`. The daemon already checked the
// ownership and chose what to spare.
import type { TetherUi } from '../../../app/renderer/ext-api.ts'
import type { HueName } from '../../../app/shared/palette.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { CLOSE_DESK_EVENT, CLOSE_PANE_EVENT, CREATE_AGENT_DESK_EVENT, FAILED_STATE, HIBERNATE_DESK_EVENT, HIBERNATE_EVENT, HIBERNATED_REQUEST, LABEL_PANE_EVENT, MOVE_PANE_EVENT, READY_REQUEST, RENAME_DESK_EVENT, SUSPEND_EVENT, WAKE_DESK_EVENT, type CloseDeskEvent, type ClosePaneEvent, type CreateAgentDeskEvent, type DeskSleepEvent, type HibernatedArgs, type HibernateEvent, type LabelPaneEvent, type MovePaneEvent, type ReadyArgs, type RenameDeskEvent, type SuspendEvent } from '../sleep-names.ts'

/** Names this page to the daemon: a reload is another. */
const PAGE = crypto.randomUUID()

export function sleepBridge(ui: TetherUi): IDisposable[] {
  const tell = (args: HibernatedArgs): Promise<unknown> => ui.daemon.request(HIBERNATED_REQUEST, args)
  // The daemon waits for as long as this page lives, so every ask is answered, one that broke off too.
  const answer = (ask: string, what: string, work: () => Promise<{ state: string; panes?: string[]; desk?: string }>): void => {
    void work()
      .then((r) => tell({ ask, state: r.state, ...(r.panes ? { panes: r.panes } : {}), ...(r.desk ? { desk: r.desk } : {}) }))
      .catch((e: unknown) => {
        console.warn(`${what} a pedido do dono falhou: ${(e as Error).message}`)
        return tell({ ask, state: FAILED_STATE })
      })
      .catch((e: unknown) => console.warn(`${what}: a falha não chegou ao tetherd: ${(e as Error).message}`))
  }
  // On every connection, for tetherd keeps it by connection; now too, for the first one may be up already.
  const ready = (args: Omit<ReadyArgs, 'page'> = {}): void => {
    ui.daemon.request(READY_REQUEST, { page: PAGE, ...args } satisfies ReadyArgs).catch((e: unknown) => console.warn(`o tetherd não soube que a janela ouve os pedidos dos donos: ${(e as Error).message}`))
  }
  const deskEvent = (ev: DeskSleepEvent | undefined): ev is DeskSleepEvent =>
    typeof ev?.ask === 'string' && typeof ev.desk === 'string' && Array.isArray(ev.spare) && ev.spare.every((p) => typeof p === 'string')
  const heard = [
    ui.daemon.onEvent<HibernateEvent>(HIBERNATE_EVENT, (ev) => {
      if (typeof ev?.ask !== 'string' || typeof ev.pane !== 'string') return
      answer(ev.ask, `hibernar ${ev.pane}`, async () => ({ state: await ui.panes.hibernate(ev.pane) }))
    }),
    ui.daemon.onEvent<SuspendEvent>(SUSPEND_EVENT, (ev) => {
      if (typeof ev?.ask !== 'string' || typeof ev.pane !== 'string') return
      answer(ev.ask, `suspender ${ev.pane}`, async () => ({ state: await ui.panes.suspend(ev.pane) }))
    }),
    ui.daemon.onEvent<ClosePaneEvent>(CLOSE_PANE_EVENT, (ev) => {
      if (typeof ev?.ask !== 'string' || typeof ev.pane !== 'string') return
      answer(ev.ask, `fechar ${ev.pane}`, async () => ({ state: await ui.panes.closeSlotless(ev.pane) }))
    }),
    ui.daemon.onEvent<MovePaneEvent>(MOVE_PANE_EVENT, (ev) => {
      if (typeof ev?.ask !== 'string' || typeof ev.pane !== 'string' || typeof ev.from !== 'string' || typeof ev.desk !== 'string') return
      answer(ev.ask, `mover ${ev.pane}`, async () => ({ state: await ui.panes.moveQuiet(ev.pane, ev.from, ev.desk) }))
    }),
    ui.daemon.onEvent<LabelPaneEvent>(LABEL_PANE_EVENT, (ev) => {
      if (typeof ev?.ask !== 'string' || typeof ev.pane !== 'string' || !Array.isArray(ev.add) || !Array.isArray(ev.remove)) return
      answer(ev.ask, `etiquetar ${ev.pane}`, async () => ({ state: await ui.panes.relabel(ev.pane, { add: ev.add, remove: ev.remove, ...(ev.color ? { color: ev.color as HueName } : {}), ...(ev.icon ? { icon: ev.icon } : {}) }) }))
    }),
    ui.daemon.onEvent<DeskSleepEvent>(HIBERNATE_DESK_EVENT, (ev) => {
      if (!deskEvent(ev)) return
      answer(ev.ask, `hibernar a mesa ${ev.desk}`, () => ui.desks.hibernate(ev.desk, { spare: ev.spare }))
    }),
    ui.daemon.onEvent<DeskSleepEvent>(WAKE_DESK_EVENT, (ev) => {
      if (!deskEvent(ev)) return
      answer(ev.ask, `acordar a mesa ${ev.desk}`, () => ui.desks.wake(ev.desk, { spare: ev.spare }))
    }),
    // `agents give-desk`: the desk is born as the person's "Dar uma mesa" makes it; the daemon already checked who may give it.
    ui.daemon.onEvent<CreateAgentDeskEvent>(CREATE_AGENT_DESK_EVENT, (ev) => {
      if (typeof ev?.ask !== 'string' || typeof ev.agent !== 'string') return
      answer(ev.ask, `criar a mesa de ${ev.agent}`, async () => {
        const desk = ui.desks.agent.create({ agentName: ev.agentName ?? ui.agents.nameOf(ev.agent) })
        if (ev.name) ui.desks.rename(desk, ev.name)
        return { state: 'created', desk }
      })
    }),
    ui.daemon.onEvent<RenameDeskEvent>(RENAME_DESK_EVENT, (ev) => {
      if (typeof ev?.ask !== 'string' || typeof ev.desk !== 'string' || typeof ev.name !== 'string') return
      answer(ev.ask, `renomear a mesa ${ev.desk}`, async () => ({ state: ui.desks.rename(ev.desk, ev.name) ? 'renamed' : 'no-desk' }))
    }),
    ui.daemon.onEvent<CloseDeskEvent>(CLOSE_DESK_EVENT, (ev) => {
      if (typeof ev?.ask !== 'string' || typeof ev.desk !== 'string') return
      answer(ev.ask, `fechar a mesa ${ev.desk}`, async () => ({ state: await ui.desks.close(ev.desk, { panes: 'stop' }) }))
    }),
  ]
  ready()
  return [...heard, ...(ui.daemon.onConnected ? [ui.daemon.onConnected(() => ready())] : []), { dispose: () => ready({ away: true }) }]
}
