// The computer use extension's Electron-main side: the frame on every screen while an agent holds the turn of the cursor
// (frame.ts, frame-rules.ts) and the global shortcut that pauses every agent. Main hears the daemon through the renderer
// (ipc.ts): the renderer sends each snapshot of the control, main sends back "pause" (the frame's "Parar", the shortcut) and
// "refresh" (a batch that holds the turn for long). One timer for the whole app (FrameDriver), never one per agent. When the
// window goes (closed to the tray) nobody relays the daemon any more: the frame goes with it.
import { globalShortcut, type BrowserWindow } from 'electron'
import type { TetherMain } from '../../app/main/ext-api.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { ComputerState } from './control.ts'
import { FrameWindows } from './frame.ts'
import { FrameDriver, pickShortcut, SHORTCUT_CANDIDATES, shortcutLabel } from './frame-rules.ts'
import type { ComputerChannels } from './ipc.ts'

export { manifest } from './manifest.ts'

const isState = (v: unknown): v is ComputerState => {
  if (typeof v !== 'object' || v === null) return false
  const s = v as Record<string, unknown>
  if ((s.control !== 'agent' && s.control !== 'paused') || typeof s.now !== 'number') return false
  if (s.turn === null) return true
  const t = s.turn as Record<string, unknown> | undefined
  return !!t && typeof t.slotId === 'string' && typeof t.name === 'string' && (t.until === null || typeof t.until === 'number')
}

export function activate(main: TetherMain): IDisposable[] {
  const ipc = main.ipc<ComputerChannels>()
  const log = (msg: string): void => main.log(msg)
  const shortcut = pickShortcut(SHORTCUT_CANDIDATES, a => globalShortcut.register(a, () => ipc.send('pause')))
  if (shortcut) log(`atalho global ${shortcut} pausa os agentes`)
  else log(`o sistema recusou os atalhos globais (${SHORTCUT_CANDIDATES.join(', ')}): pausar só pelo pad e pela moldura`)
  const frames = new FrameWindows({ shortcut: () => (shortcut ? shortcutLabel(shortcut) : null), onStop: () => ipc.send('pause'), log })
  const driver = new FrameDriver({
    now: Date.now,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: h => clearTimeout(h as ReturnType<typeof setTimeout>),
    show: name => frames.show(name),
    hide: () => frames.hide(),
    refresh: () => ipc.send('refresh'),
  })
  const watched = new WeakSet<BrowserWindow>()
  return [
    ipc.on('state', s => {
      const win = main.window.current()
      if (win && !watched.has(win)) { watched.add(win); win.once('closed', () => driver.update(null)) }
      driver.update(isState(s) ? s : null)
    }),
    ipc.handle('shortcut', () => shortcut),
    { dispose: () => { driver.dispose(); frames.dispose(); if (shortcut) globalShortcut.unregister(shortcut) } },
  ]
}
