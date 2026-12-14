// The computer use extension's Electron-main side: the frame on every screen while an agent holds the turn of the cursor
// (frame.ts, frame-rules.ts) and the global shortcut that pauses every agent. Main hears and asks the daemon on its own
// connection (TetherMain.daemon, main-link.ts), never through the window: closed to the tray, the app still shows the frame and
// the shortcut still pauses and the frame's "Parar" still stops the agent, with a system notification since the person sees no window. One timer for
// the whole app (FrameDriver), never one per agent.
import { globalShortcut } from 'electron'
import type { TetherMain } from '../../app/main/ext-api.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { FrameWindows } from './frame.ts'
import { FrameDriver, pickShortcut, SHORTCUT_CANDIDATES, shortcutLabel } from './frame-rules.ts'
import type { ComputerChannels } from './ipc.ts'
import { ComputerLink } from './main-link.ts'
import { EVENT_STATE } from './wire.ts'

export { manifest } from './manifest.ts'

// Defined by app/build.mjs: true only in a build made with TETHER_TEST_EXTENSIONS=1 (the E2E).
declare const __TETHER_TEST_EXTENSIONS__: boolean | undefined

export function activate(main: TetherMain): IDisposable[] {
  const ipc = main.ipc<ComputerChannels>()
  const log = (msg: string): void => main.log(msg)
  const pause = (): void => { void link.pause('shortcut') }
  const stop = (): void => { void link.stopTurn(driver.shownSlot()) }
  const shortcut = pickShortcut(SHORTCUT_CANDIDATES, a => globalShortcut.register(a, pause))
  if (shortcut) log(`atalho global ${shortcut} pausa os agentes`)
  else log(`o sistema recusou os atalhos globais (${SHORTCUT_CANDIDATES.join(', ')}): pausar só pelo pad e pela moldura`)
  const frames = new FrameWindows({ shortcut: () => (shortcut ? shortcutLabel(shortcut) : null), onStop: stop, log })
  const driver = new FrameDriver({
    now: Date.now,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: h => clearTimeout(h as ReturnType<typeof setTimeout>),
    show: name => frames.show(name),
    hide: () => frames.hide(),
    refresh: () => { void link.status() },
  })
  const link = new ComputerLink({
    request: (name, args) => main.daemon.request(name, args),
    apply: s => driver.update(s),
    windowOpen: () => { const w = main.window.current(); return !!w && !w.isDestroyed() },
    toast: (title, body) => main.toast(title, body),
    log,
  })
  if (typeof __TETHER_TEST_EXTENSIONS__ !== 'undefined' && __TETHER_TEST_EXTENSIONS__) {
    // Test builds only: the e2e presses the shortcut (main's pause) and reads what the frame shows.
    ;(globalThis as { __computerControl?: unknown }).__computerControl = { pause: () => link.pause(), frame: () => driver.showing() }
  }
  return [
    main.daemon.onEvent(EVENT_STATE, s => link.event(s)),
    main.daemon.onConnected(() => link.connected()),
    main.daemon.onLost(() => link.lost()),
    ipc.handle('shortcut', () => shortcut),
    { dispose: () => { driver.dispose(); frames.dispose(); if (shortcut) globalShortcut.unregister(shortcut) } },
  ]
}
