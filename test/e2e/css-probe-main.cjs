// Electron main for the CSS cascade probes (app.efforts-chat-cascade.test.ts): opens a fixture page in a bare offscreen
// BrowserWindow (no daemon, no app), and for each scheme (html[data-theme]) runs the probe script in the page.
// argv tail: <fixture.html> <probe.js> <out.json> <shot-prefix>. The probe script's last expression is the result (JSON-able).
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { resolve } = require('node:path')

const [html, probe, out, shot] = process.argv.slice(-4).map(p => resolve(p))
const probeSrc = readFileSync(probe, 'utf8')

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 900, height: 500, useContentSize: true, show: false, webPreferences: { offscreen: true } })
  await win.loadFile(html)
  const result = {}
  for (const scheme of ['light', 'dark']) {
    await win.webContents.executeJavaScript(`document.documentElement.dataset.theme = ${JSON.stringify(scheme)}`)
    await new Promise(r => setTimeout(r, 300))
    result[scheme] = await win.webContents.executeJavaScript(probeSrc)
    writeFileSync(`${shot}-${scheme}.png`, (await win.webContents.capturePage()).toPNG())
  }
  writeFileSync(out, JSON.stringify(result, null, 2))
  app.exit(0)
}).catch(err => { console.error(err); app.exit(1) })
