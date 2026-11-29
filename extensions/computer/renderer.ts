// The computer use extension in the app: the checkbox "Computer use" of the profile editor, stored in the profile as
// `extensions.computer.serve` (the daemon reads it at every launch, daemon.ts); the pad "Computador" (pad.ts); and the relay
// between the daemon and Electron main (ipc.ts), which draws the frame and owns the global shortcut: every snapshot of the
// control goes to main, and main's "pause" (the frame's "Parar", the shortcut) and "refresh" come back here to be asked.
// The checkbox of the agent creation card sits in the regency's create view (regency/renderer/create-view.ts).
import type { TetherUi } from '../../app/renderer/ext-api.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { ComputerLastAction, ComputerState, ComputerStatus } from './control.ts'
import { shortcutLabel } from './frame-rules.ts'
import type { ComputerChannels } from './ipc.ts'
import { PAD_ID } from './manifest.ts'
import { ComputerPads } from './pad.ts'
import { EMBLEM_TOOLTIP, emblemPanes, PROFILE_OPTION, PROFILE_OPTION_HINT, PROFILE_OPTION_LABEL } from './rules.ts'
import { EVENT_ACTION, EVENT_STATE, REQUEST_PAUSE, REQUEST_STATUS } from './wire.ts'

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
  ui.test.expose('computerEmblems', () => [...marked])
  ui.test.expose('computerPad', () => pads.testView())
  ui.test.expose('computerPadOpen', () => { ui.pads.open(PAD_ID) })
  return [
    ui.profiles.registerOption({ key: PROFILE_OPTION, label: PROFILE_OPTION_LABEL, hint: PROFILE_OPTION_HINT }),
    ...pads.register(),
    ui.daemon.onEvent<ComputerState>(EVENT_STATE, s => take(s)),
    ui.daemon.onEvent<ComputerLastAction>(EVENT_ACTION, a => pads.noteAction(a)),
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
