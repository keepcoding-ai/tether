// E2E of the "Desempenho" screen (extensions/perf-screen) on a private TETHER_HOME and TETHER_USER_DIR:
//   1. ≡ "Desempenho" opens it in the peek card; "Abrir nesta mesa" makes it a tab;
//   2. the four bands show non-empty numbers (the loop delay of tetherd, the heartbeat of the window, the labels);
//   3. it polls while visible, stops while another tab is in front, and resumes when it is back.
// Kills go through test/kill.ts by identity only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Cell = { label: string; value: string }
type Band = { id: string; cells: Cell[]; table?: { rows: string[][] } }
type Snap = { id: string; polls: number; polling: boolean; paints: number; model: { state: string; bands: Band[] } | null }
type Hooks = { connection(): { connected: boolean; pid?: number } | undefined; perfScreen(): Snap[]; newTab(): unknown }
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const pipe = `\\\\.\\pipe\\tether-perfscreen-${process.pid}`
const daemonMain = join(root, 'src', 'daemon', 'main.ts')

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

async function launch(home: string, userDir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_USER_DIR = userDir
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800))
  return { app, page }
}

async function until(what: string, fn: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) { if (await fn()) return; await sleep(100) }
  assert.fail(`never: ${what}`)
}

const snap = async (page: Page): Promise<Snap | undefined> => (await page.evaluate(() => window.__tether.perfScreen()))[0]

test('app perf screen: ≡ opens it; the four bands show numbers; it polls only while visible', async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-perfscreen-home-'))
  const userDir = mkdtempSync(join(tmpdir(), 'tether-perfscreen-user-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, userDir))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))

    await page.click('#btn-menu')
    await page.waitForSelector('#app-menu:not([hidden])')
    await page.click('#app-menu > li.sub[data-submenu="tools"]')
    await page.click('#app-menu li[data-command="perf.show"]')
    await page.waitForSelector('#peek .pf-pane')
    await page.click('#peek .peek-open')
    await page.waitForSelector('#peek', { state: 'hidden' })
    await page.waitForSelector('.tether-tab[data-pane-type="perf"]')

    // 2. numbers, not blanks.
    await until('the model is ready', async () => (await snap(page))?.model?.state === 'ready')
    const m = (await snap(page))!.model!
    assert.deepEqual(m.bands.map(b => b.id), ['summary', 'renderer', 'memory', 'labels'])
    const summary = m.bands[0]!.cells
    assert.ok(summary.length >= 6 && summary.every(c => c.value !== ''), 'the summary cells are filled')
    assert.ok(summary.some(c => /\d/.test(c.value)), `a number in the summary: ${JSON.stringify(summary)}`)
    assert.ok(m.bands[2]!.cells.some(c => /\d+ de \d+/.test(c.value)), 'live of total sessions')
    const texts = await page.locator('.pf-pane .pf-v').allTextContents()
    assert.ok(texts.length >= 10 && texts.every(t => t.trim() !== ''), `cells on screen: ${texts.join(' | ')}`)
    assert.ok((await page.locator('.pf-band').count()) === 4, 'four bands')

    // 3. polling follows visibility.
    const p0 = (await snap(page))!.polls
    await until('it polls while visible', async () => (await snap(page))!.polls >= p0 + 2, 12_000)
    await page.evaluate(() => window.__tether.newTab())
    await until('the perf tab is behind', async () => !(await snap(page))!.polling)
    const p1 = (await snap(page))!.polls
    await sleep(7000)
    assert.equal((await snap(page))!.polls, p1, 'no poll while hidden')
    await page.click('.tether-tab[data-pane-type="perf"]')
    await until('it polls again when back', async () => (await snap(page))!.polls > p1)
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (const dir of [home, userDir]) {
      for (let i = 0; i < 5; i++) {
        try { rmSync(dir, { recursive: true, force: true }); break } catch { await sleep(300) }
      }
    }
  }
})
