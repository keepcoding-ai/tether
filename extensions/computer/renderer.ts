// The computer use extension in the app: the checkbox "Computer use" of the profile editor, stored in the profile as
// `extensions.computer.serve` (the daemon reads it at every launch, daemon.ts); the pad "Computador" (pad.ts: the control and
// the sessions with their replay); and the relay
// between the daemon and Electron main (ipc.ts), which draws the frame and owns the global shortcut: every snapshot of the
// control goes to main, and main's "pause" (the frame's "Parar", the shortcut) and "refresh" come back here to be asked.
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
import { EVENT_ACTION, EVENT_RESOURCES, EVENT_STATE, REQUEST_PAUSE, REQUEST_SET_SERVE, REQUEST_STATUS } from './wire.ts'

export { manifest } from './manifest.ts'

const RETRY_FIRST_MS = 1_000
const RETRY_MAX_MS = 30_000

/** The snapshot as main needs it (ComputerStatus carries `last` too, which main does not). */
const stateOf = (s: ComputerState): ComputerState => ({ control: s.control, pausedAt: s.pausedAt, person: s.person, turn: s.turn, now: s.now })

export function activate(ui: TetherUi): IDisposable[] {
  const ipc = ui.ipc<ComputerChannels>()
  // `take` is called by the pads too (their "Pausar" / "Retomar" answers): hoisted for that.
  function take(s: ComputerState | null): void {
    ipc.send('state', s ? stateOf(s) : null)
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
  const setServe = async (slotId: string, on: boolean): Promise<void> => {
    try {
      await ui.daemon.request(REQUEST_SET_SERVE, { slotId, on })
    } catch (e) {
      console.error(`computer: setServe: ${(e as Error).message}`)
      void ui.dialogs.ask(serveFailedNotice())
    }
  }
  const activePane = (): { id: string; pane: ServePane } | undefined => {
    const id = ui.panes.activeId()
    const pane = id ? paneOf(id) : undefined
    return id && pane ? { id, pane } : undefined
  }
  const serveCommand = (id: string, title: string, set: boolean) => ({
    id, title, group: 'Painel', icon: 'monitor', ignoreRepeat: true,
    when: () => { const a = activePane(); return !!a && serveCommandShown(a.pane, id) },
    run: (): void => { const a = activePane(); if (a) void setServe(a.id, set) },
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
    ipc.on('pause', () => { void ui.daemon.request<ComputerState>(REQUEST_PAUSE).then(take, () => refresh()) }),
    ipc.on('refresh', () => { void refresh() }),
    // The core reads tetherd's processes again on every new connection: the control is asked again with them.
    ui.procs.onDidChange(e => { if (e.reconnected) void refresh() }),
    ui.agents.onDidChange(scheduleEmblems),
    ui.profiles.onDidChange(scheduleEmblems),
    { dispose: () => { for (const id of marked) ui.panes.setEmblem(id, undefined); marked.clear() } },
    { dispose: () => clearTimeout(retry) },
  ]
}
