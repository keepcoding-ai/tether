// Electron used as a plain browser for the remote web client's E2E: one ordinary BrowserWindow (no preload, no node
// integration, sandboxed, the default session) pointed at the page the bench server serves, hidden and rendered
// off screen. The test drives
// it over CDP (`--remote-debugging-port` on Electron's command line). The page and the profile come by environment,
// REMOTE_WEB_URL and REMOTE_WEB_PROFILE (Electron 45 exits with 127 when an http URL is on its command line). The
// profile (IndexedDB included) lives in that folder, so a reload keeps the device's keys and a new folder is a new browser.
// REMOTE_WEB_VISIBLE=1 (a scene for the person to use, never a test): a window drawn on the screen, kept parked outside it,
// out of the taskbar, until the parent says `{ show: true }` over the IPC channel; it answers `{ shown: true, ... }` with how the
// window then stands, and `{ close: true }` closes it as she would. REMOTE_WEB_VISIBLE=off-screen: the same window, shown
// beyond every monitor and with no focus, to prove the way without anything in her sight.
const { app, BrowserWindow, screen } = require('electron')

const url = process.env.REMOTE_WEB_URL
const profile = process.env.REMOTE_WEB_PROFILE
if (!url || !profile) { console.error('REMOTE_WEB_URL and REMOTE_WEB_PROFILE are required'); process.exit(2) }
app.setPath('userData', profile)
const offScreen = process.env.REMOTE_WEB_VISIBLE === 'off-screen'
const visible = offScreen || process.env.REMOTE_WEB_VISIBLE === '1'
// Chromium stops running a window it takes for covered, as one parked outside the screen is.
if (visible) app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 390, height: 844, useContentSize: true, show: false,
    // Off-screen rendering keeps painting while hidden, so screenshots never wait for a frame that does not come.
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: !visible },
  })
  if (visible) park(win)
  // A second window of the page (the E2E's "duas abas", opened by the page itself) is hidden and off screen too, in the
  // same session: the same origin, the same storage and the same Web Locks, as a second tab of one browser.
  win.webContents.setWindowOpenHandler(() => ({
    action: 'allow',
    overrideBrowserWindowOptions: {
      width: 1440, height: 900, useContentSize: true, show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true },
    },
  }))
  await win.loadURL(url)
}).catch((err) => { console.error(err); app.exit(1) })

/** The visible window, a phone's size (shorter only where the screen is), out of sight until it is asked for. */
function park(win) {
  win.removeMenu()
  win.setContentSize(390, Math.min(844, screen.getPrimaryDisplay().workAreaSize.height - 40))
  win.setSkipTaskbar(true)
  win.setPosition(-32000, -32000)
  win.showInactive()
  process.on('message', (m) => {
    if (m && m.close) return win.close()
    if (!m || !m.show) return
    win.setSkipTaskbar(false)
    if (offScreen) {
      const all = screen.getAllDisplays()
      win.setPosition(Math.max(...all.map((d) => d.bounds.x + d.bounds.width)) + all.reduce((sum, d) => sum + d.bounds.width, 0), 0)
      win.showInactive()
    } else {
      win.center()
      const [x, y] = win.getPosition()
      if (y < 0) win.setPosition(x, 0)
      win.show()
      win.focus()
      win.moveTop()
    }
    // Windows has had time to move it where it wants.
    setTimeout(() => {
      const b = win.getBounds()
      const outside = screen.getAllDisplays().every(({ bounds: d }) => b.x >= d.x + d.width || b.x + b.width <= d.x || b.y >= d.y + d.height || b.y + b.height <= d.y)
      process.send({ shown: true, outside, visible: win.isVisible(), focused: win.isFocused(), content: win.getContentSize() })
    }, 500)
  })
}

app.on('window-all-closed', () => app.quit())
