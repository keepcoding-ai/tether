// Electron main of app.perf-resource-pad.test.ts: one window with the probe page (page.ts bundled, the app's stylesheets).
// No app, no daemon. argv: --page=<html> --user-data=<private folder>.
import { app, BrowserWindow } from 'electron'

const arg = (name: string): string => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? ''
app.setPath('userData', arg('user-data'))
app.on('window-all-closed', () => app.quit())
void app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 380, height: 720, show: false, paintWhenInitiallyHidden: true,
    webPreferences: { backgroundThrottling: false, sandbox: true, contextIsolation: true },
  })
  // Shown without taking the focus: a window never shown throttles its frames once it is clicked.
  win.once('ready-to-show', () => win.showInactive())
  void win.loadFile(arg('page'))
})
