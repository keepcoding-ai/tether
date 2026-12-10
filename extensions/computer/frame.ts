// The frame's windows in Electron main: one per screen, transparent, frameless, always on top, out of the taskbar and out of
// screen captures (the agents' screenshots never see it). It never takes the focus nor brings anything forward: the windows
// are not focusable and are shown inactive. Every click passes through, except over the "Parar" button: the page tells main
// (frame-rules.ts `frameSignal`) when the pointer enters and leaves it, and main takes the mouse only for that while.
// Nothing runs at import time (the app bundles this as CJS).
import { BrowserWindow, screen, type Display } from 'electron'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { frameHtml, frameSignal, renameScript } from './frame-rules.ts'

export interface FrameWindowsOptions {
  /** The shortcut shown in the button's tooltip (shortcutLabel), if any. */
  shortcut(): string | null
  /** The person pressed "Parar". */
  onStop(): void
  log(msg: string): void
}

export class FrameWindows implements IDisposable {
  private readonly o: FrameWindowsOptions
  private readonly windows: BrowserWindow[] = []
  private name: string | undefined
  private displaysHooked = false
  private readonly onDisplays = (): void => { if (this.name !== undefined) this.rebuild() }

  constructor(o: FrameWindowsOptions) { this.o = o }

  /** Shows the frame on every screen with this agent's name (renames it in place when it is already up). */
  show(name: string): void {
    const was = this.name
    this.name = name
    if (!this.displaysHooked) {
      this.displaysHooked = true
      screen.on('display-added', this.onDisplays)
      screen.on('display-removed', this.onDisplays)
      screen.on('display-metrics-changed', this.onDisplays)
    }
    if (was !== undefined && this.windows.length > 0) {
      for (const w of this.windows) if (!w.isDestroyed()) w.webContents.executeJavaScript(renameScript(name)).catch(() => {})
      return
    }
    this.rebuild()
  }

  hide(): void {
    this.name = undefined
    this.closeAll()
  }

  dispose(): void {
    this.hide()
    if (this.displaysHooked) {
      screen.off('display-added', this.onDisplays)
      screen.off('display-removed', this.onDisplays)
      screen.off('display-metrics-changed', this.onDisplays)
      this.displaysHooked = false
    }
  }

  private rebuild(): void {
    this.closeAll()
    const name = this.name
    if (name === undefined) return
    for (const d of screen.getAllDisplays()) {
      try { this.windows.push(this.open(d, name)) } catch (e) { this.o.log(`moldura não abriu na tela ${d.id}: ${e instanceof Error ? e.message : String(e)}`) }
    }
  }

  private open(display: Display, name: string): BrowserWindow {
    const { x, y, width, height } = display.bounds
    const w = new BrowserWindow({
      x, y, width, height,
      show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      alwaysOnTop: true, focusable: false, skipTaskbar: true,
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      title: 'Tether: computer use',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
    })
    // Bounds again once it exists: Windows places a new window by the DPI of the primary screen.
    w.setBounds({ x, y, width, height })
    w.setAlwaysOnTop(true, 'screen-saver')
    w.setIgnoreMouseEvents(true, { forward: true })
    w.setContentProtection(true)
    const wc = w.webContents
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', e => e.preventDefault())
    w.on('page-title-updated', e => e.preventDefault())
    wc.on('page-title-updated', (_e, title) => {
      const s = frameSignal(title)
      if (s === 'hover') w.setIgnoreMouseEvents(false)
      else if (s === 'leave') w.setIgnoreMouseEvents(true, { forward: true })
      else if (s === 'stop') { w.setIgnoreMouseEvents(true, { forward: true }); this.o.onStop() }
    })
    wc.once('did-finish-load', () => { if (!w.isDestroyed() && this.windows.includes(w)) w.showInactive() })
    void w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(frameHtml(name, this.o.shortcut()))}`).catch(() => {})
    return w
  }

  private closeAll(): void {
    for (const w of this.windows.splice(0)) if (!w.isDestroyed()) w.destroy()
  }
}
