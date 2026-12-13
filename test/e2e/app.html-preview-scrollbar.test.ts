// E2E: the HTML preview's guest (a webview the app does not author) shows the tether's thin scrollbar, injected as user-origin CSS
// by app/main/scrollbar-main.ts. Read in the guest itself: the computed ::-webkit-scrollbar rules and the real width a scrolling
// box loses to its bar (10px, not the native ~17px). A page that styles its own scrollbar keeps it (the author's rule wins).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { deadline, Progress, waitUntil } from './deadline.ts'

type Hooks = {
  htmlPreviews(): Array<{ id: string; path: string; contentsId: number | undefined }>
  htmlPreview(id: string): { contentsId: number | undefined } | undefined
  openFile(path: string): Promise<void>
  connection(): { connected: boolean; pid?: number } | undefined
}
declare const window: { __tether: Hooks }
declare const document: { querySelectorAll(sel: string): { length: number } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const pipe = `\\\\.\\pipe\\tether-htmlscroll-${process.pid}`
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } }

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath, '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1'], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1400, 820))
  return { app, page }
}

async function createShell(page: Page, cwd: string): Promise<void> {
  const before = await page.locator('.tether-tab').count()
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go')
  await page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
  await page.waitForFunction(n => document.querySelectorAll('.tether-tab').length === n, before + 1)
}

/** Runs code in the page of a preview's guest, from main. */
function inGuest<T>(app: ElectronApplication, contentsId: number, code: string): Promise<T> {
  return Promise.race([
    app.evaluate(({ webContents }, [id, src]) => {
      const wc = webContents.fromId(id as number)
      if (!wc) throw new Error(`no guest ${id}`)
      return wc.executeJavaScript(src as string)
    }, [contentsId, code] as const) as Promise<T>,
    sleep(15_000).then(() => { throw new Error(`the guest ${contentsId} did not run: ${code.slice(0, 80)}`) }),
  ])
}

const BODY = '<div id="box" style="width:100px;height:100px;overflow:scroll"><div style="width:400px;height:400px"></div></div><div style="width:4000px;height:4000px"></div>'
const PROBE = `(function () {
  var cs = function (sel) { return getComputedStyle(document.documentElement, sel) }
  var box = document.getElementById('box')
  return JSON.stringify({
    width: cs('::-webkit-scrollbar').width, height: cs('::-webkit-scrollbar').height,
    button: cs('::-webkit-scrollbar-button').display,
    boxBar: box.offsetWidth - box.clientWidth, boxBarH: box.offsetHeight - box.clientHeight,
    pageBar: window.innerWidth - document.documentElement.clientWidth,
    overflowsX: document.documentElement.scrollWidth > window.innerWidth, overflowsY: document.documentElement.scrollHeight > window.innerHeight
  })
})()`
type Probe = { width: string; height: string; button: string; boxBar: number; boxBarH: number; pageBar: number; overflowsX: boolean; overflowsY: boolean }

const SCENARIO_MS = 150_000
test('app html-preview: the guest page wears the thin scrollbar; a page that styles its own keeps it', { timeout: SCENARIO_MS + 60_000 }, async () => {
  const progress = new Progress()
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-hsb-'))
  const base = mkdtempSync(join(tmpdir(), 'tether-hsb-files-'))
  const plain = join(base, 'plain.html')
  const own = join(base, 'own.html')
  writeFileSync(plain, `<!doctype html><title>plain</title><body style="margin:0">${BODY}</body>`)
  writeFileSync(own, `<!doctype html><title>own</title><style>::-webkit-scrollbar { width: 20px; height: 20px }</style><body style="margin:0">${BODY}</body>`)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  const scenario = async (): Promise<void> => {
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await createShell(page, base) // the preview opens as a tab of a shell's group
    const probe = async (file: string): Promise<Probe> => {
      await page.evaluate(path => window.__tether.openFile(path), file)
      await page.waitForFunction(p => window.__tether.htmlPreviews().some(h => h.path.toLowerCase() === p.toLowerCase() && h.contentsId !== undefined), file)
      const id = await page.evaluate(p => window.__tether.htmlPreviews().find(h => h.path.toLowerCase() === p.toLowerCase())!.contentsId!, file)
      // The CSS is inserted on dom-ready: wait until the guest has its document, then read (retry until the bar is drawn).
      let last: Probe | undefined
      await waitUntil(async () => {
        if ((await inGuest<string>(app!, id, 'document.readyState')) !== 'complete') return false
        last = JSON.parse(await inGuest<string>(app!, id, PROBE)) as Probe
        return last.width !== 'auto' || last.boxBar > 0
      }, 15_000)
      await sleep(300)
      last = JSON.parse(await inGuest<string>(app!, id, PROBE)) as Probe
      console.log(`${file.slice(base.length + 1)}: ${JSON.stringify(last)}`)
      return last
    }

    progress.mark('1. a plain page wears the thin bar')
    const a = await probe(plain)
    assert.ok(a.overflowsX && a.overflowsY, 'the page overflows on both axes')
    assert.equal(a.width, '10px', '::-webkit-scrollbar width')
    assert.equal(a.height, '10px', '::-webkit-scrollbar height')
    assert.equal(a.button, 'none', '::-webkit-scrollbar-button is not drawn')
    assert.ok(Math.abs(a.boxBar - 10) <= 1 && Math.abs(a.boxBarH - 10) <= 1, `a scrolling box loses ~10px to its bar (got ${a.boxBar}x${a.boxBarH}), not the native ~17px`)
    assert.ok(Math.abs(a.pageBar - 10) <= 1, `the page's own bar is ~10px (got ${a.pageBar})`)

    progress.mark('2. a page with its own scrollbar keeps it')
    const b = await probe(own)
    assert.equal(b.width, '20px', 'the page\'s own ::-webkit-scrollbar width wins')
    assert.ok(Math.abs(b.boxBar - 20) <= 1, `the box bar is the page's 20px (got ${b.boxBar})`)
  }
  try {
    await deadline(scenario(), SCENARIO_MS, `the scenario stuck after step "${progress.at}"`)
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) await killOwned(d, { tree: true })
    const until = Date.now() + 10_000
    while (Date.now() < until && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (const d of [home, base]) {
      for (let i = 0; i < 5; i++) { try { rmSync(d, { recursive: true, force: true }); break } catch { await sleep(300) } }
    }
  }
})
