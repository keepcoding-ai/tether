// The computer use extension in the app: the checkbox "Computer use" of the profile editor, stored in the profile as
// `extensions.computer.serve` (the daemon reads it at every launch, daemon.ts); the pad "Computador" (pad.ts: the control and
// the sessions with their replay). The frame and the global shortcut are main's, on its own line to the daemon (main.ts): the
// renderer only asks main which shortcut it holds (ipc.ts), for the pad.
// The checkbox of the agent creation card sits in the regency's create view (regency/renderer/create-view.ts).
import type { TetherUi } from '../../app/renderer/ext-api.ts'
import type { ResourceCounts } from '../../app/shared/resource-life.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { ComputerLastAction, ComputerState, ComputerStatus } from './control.ts'
import { shortcutLabel } from './frame-rules.ts'
import type { ComputerChannels } from './ipc.ts'
import { PAD_ID } from './manifest.ts'
import { ComputerPads } from './pad.ts'
import { EMBLEM_TOOLTIP, emblemPanes, PROFILE_OPTION, PROFILE_OPTION_HINT, PROFILE_OPTION_LABEL } from './rules.ts'
import { SERVE_COMMAND_OFF, SERVE_COMMAND_ON, SERVE_OFF_TITLE, SERVE_ON_TITLE, serveCommandShown, serveFailedNotice, serveMenuItem, type ServePane } from './serve-toggle.ts'
import { EVENT_ACTION, EVENT_RESOURCES, EVENT_STATE, REQUEST_SET_SERVE, REQUEST_STATUS } from './wire.ts'

export { manifest } from './manifest.ts'

const RETRY_FIRST_MS = 1_000
const RETRY_MAX_MS = 30_000

export function activate(ui: TetherUi): IDisposable[] {
  const ipc = ui.ipc<ComputerChannels>()
  // `take` is called by the pads too (their "Pausar" / "Retomar" answers): hoisted for that.
  function take(s: ComputerState | null): void {
    pads.setState(s)
  }
  const pads = new ComputerPads(ui, take)
  // A failed ask (no daemon yet, or it went) is asked again on one timer, slower each time; a new connection asks at once.
  let retry: ReturnType<typeof setTimeout> | undefined
  let retryMs = RETRY_FIRST_MS
  const refresh = async (): Promise<void> => {
    clearTimeout(retry)
    retry = undefined
    try {
      const st = await ui.daemon.request<ComputerStatus>(REQUEST_STATUS)
      retryMs = RETRY_FIRST_MS
      take(st)
      if (Array.isArray(st.last)) pads.noteLast(st.last)
    } catch {
      take(null)
      retry = setTimeout(() => { void refresh() }, retryMs)
      retryMs = Math.min(RETRY_MAX_MS, retryMs * 2)
    }
  }
  void refresh()
  void ipc.invoke('shortcut').then(a => pads.setShortcut(a ? shortcutLabel(a) : null), () => pads.setShortcut(null))
  // The emblem on the tab of each agent with computer use (rules.ts emblemPanes), set only where it changed.
  const marked = new Set<string>()
  let emblemsQueued = false
  const paintEmblems = (): void => {
    emblemsQueued = false
    const byId = new Map(ui.profiles.list().map(p => [p.id, p.extensions]))
    const want = emblemPanes(ui.agents.list(), id => byId.get(id))
    for (const id of want) if (!marked.has(id)) { marked.add(id); ui.panes.setEmblem(id, { icon: 'monitor', tooltip: EMBLEM_TOOLTIP }) }
    for (const id of [...marked]) if (!want.has(id)) { marked.delete(id); ui.panes.setEmblem(id, undefined) }
  }
  const scheduleEmblems = (): void => {
    if (emblemsQueued) return
    emblemsQueued = true
    queueMicrotask(() => { try { paintEmblems() } catch (e) { console.error(`computer: emblems: ${(e as Error).message}`) } })
  }
  scheduleEmblems()
  // The person's switch of one agent pane (the tab menu's item and the palette's pair): the slot's own `ext.computer.serve`,
  // written by the daemon (REQUEST_SET_SERVE); the pane's `ext` comes back through `agents.onDidChange` and repaints the emblem.
  const paneOf = (slotId: string): ServePane | undefined => {
    const a = ui.agents.get(slotId)
    if (!a || a.placed === false) return undefined
    return { ext: a.ext, profileExtensions: a.profile ? ui.profiles.list().find(p => p.id === a.profile!.id)?.extensions : undefined }
  }
  /** Answers why it was not done, after telling the person; undefined when it was. */
  const setServe = async (slotId: string, on: boolean): Promise<string | undefined> => {
    try {
      await ui.daemon.request(REQUEST_SET_SERVE, { slotId, on })
      return undefined
    } catch (e) {
      console.error(`computer: setServe: ${(e as Error).message}`)
      void ui.dialogs.ask(serveFailedNotice())
      return (e as Error).message
    }
  }
  const activePane = (): { id: string; pane: ServePane } | undefined => {
    const id = ui.panes.activeId()
    const pane = id ? paneOf(id) : undefined
    return id && pane ? { id, pane } : undefined
  }
  const serveCommand = (id: string, title: string, set: boolean) => ({
    id, title, group: 'Painel', icon: 'monitor', ignoreRepeat: true,
    ...(set ? { houseEffect: 'It gives the agent of the active pane the screen, mouse and keyboard of this computer, which the person and everyone in the house share.' } : {}),
    when: () => { const a = activePane(); return !!a && serveCommandShown(a.pane, id) },
    run: async (): Promise<void> => { const a = activePane(); const refused = a && await setServe(a.id, set); if (refused !== undefined) throw new Error(refused) },
  })
  ui.test.expose('computerEmblems', () => [...marked])
  ui.test.expose('computerPad', (reset?: boolean) => pads.testView(reset === true))
  ui.test.expose('computerPadOpen', () => { ui.pads.open(PAD_ID) })
  ui.test.expose('computerPadExpand', (owner: string) => { pads.expand(owner) })
  return [
    ui.profiles.registerOption({ key: PROFILE_OPTION, label: PROFILE_OPTION_LABEL, hint: PROFILE_OPTION_HINT }),
    ...pads.register(),
    ui.agents.tabMenu(slotId => {
      const pane = paneOf(slotId)
      if (!pane) return []
      const item = serveMenuItem(pane)
      return [{ id: 'computer.serve', icon: 'monitor', label: item.label, checked: item.checked, run: () => { void setServe(slotId, item.set) }, group: 'agent' }]
    }),
    ui.commands.register(serveCommand(SERVE_COMMAND_ON, SERVE_ON_TITLE, true), serveCommand(SERVE_COMMAND_OFF, SERVE_OFF_TITLE, false)),
    ui.daemon.onEvent<ComputerState>(EVENT_STATE, s => take(s)),
    ui.daemon.onEvent<ComputerLastAction>(EVENT_ACTION, a => pads.noteAction(a)),
    ui.daemon.onEvent<ResourceCounts>(EVENT_RESOURCES, c => pads.noteCounts(c)),
    // The core reads tetherd's processes again on every new connection: the control is asked again with them.
    ui.procs.onDidChange(e => { if (e.reconnected) void refresh() }),
    ui.agents.onDidChange(scheduleEmblems),
    ui.profiles.onDidChange(scheduleEmblems),
    { dispose: () => { for (const id of marked) ui.panes.setEmblem(id, undefined); marked.clear() } },
    { dispose: () => clearTimeout(retry) },
  ]
}
