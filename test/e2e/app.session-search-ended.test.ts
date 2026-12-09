// E2E of the toolbar tab search with ENDED sessions (app/renderer/session-search.ts, main.ts searchableTabs), hidden window,
// private home/pipe: an ended session whose pane is open shows "<place> · encerrada" and jumps as before; one with no pane is a
// list-only row below every live tab, place "encerrada"; a click on it only shows its id: no pane, no revive, the list stays.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Slot = { slotId: string; status: string; want?: string }
type Hooks = {
  connection(): { connected: boolean; pid?: number } | undefined
  panelIds(): string[]
  slots(): Slot[]
  detachPane(slotId: string): void
}
declare const window: { __tether: Hooks; tether: { request(req: Record<string, unknown>): Promise<unknown> } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-search-ended-${process.pid}`

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.TETHER_CLAUDE_ARGS
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

async function createShellPanel(page: Page, cwd: string): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go')
  await page.locator('#dlg-new[open]').waitFor({ state: 'hidden' })
  await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
  return (await page.evaluate(() => window.__tether.panelIds())).find(i => !before.includes(i))!
}

test('the search lists ended sessions: open pane marked, no pane listed last and only shows its id', { timeout: 240_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-search-ended-'))
  const work = mkdtempSync(join(tmpdir(), 'tether-search-ended-work-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1600, 800))

    const input = page.locator('#session-search input')
    const rows = page.locator('#session-search .ss-item')
    const slotOf = (id: string) => page.evaluate(id => window.__tether.slots().find(s => s.slotId === id), id)
    /** Opens the box fresh (the tabs are snapshotted when it gains focus) and types the query. */
    const search = async (q: string): Promise<void> => {
      if (await page.locator('#session-search .ss-box').isVisible()) { await page.keyboard.press('Escape'); await page.locator('#session-search .ss-box').waitFor({ state: 'hidden' }) }
      await page.click('#ss-open')
      await page.locator('#session-search .ss-box').waitFor({ state: 'visible' })
      await input.fill(q)
      await page.locator('#session-search .ss-list').waitFor({ state: 'visible' })
    }
    const rowOf = (text: string) => rows.filter({ hasText: text })
    const rename = (id: string, name: string) => page.evaluate(({ id, name }) => window.tether.request({ t: 'rename-slot', slotId: id, name }), { id, name })

    // 1. A live tab and the session to end, both named so the query finds them; the ended one would rank first on the score alone.
    const gone = await createShellPanel(page, work) // first in the desks' order: it would also win a tie
    const live = await createShellPanel(page, work)
    await rename(live, 'zetaq-live-tab')
    await rename(gone, 'zetaq')
    await page.waitForFunction(() => document.querySelectorAll('.dv-tab').length >= 2)
    await search('zetaq')
    await rowOf('zetaq-live-tab').waitFor()
    assert.equal(await rows.count(), 2)
    assert.equal(await rows.first().locator('.ss-title').textContent(), 'zetaq', 'while alive it ranks first (better score, earlier tab)')
    assert.equal(await page.locator('#session-search .ss-item.ended').count(), 0, 'nothing is ended yet')
    await page.keyboard.press('Escape')

    // 2. End it with its pane open: the row says "<place> · encerrada" and is a normal row (not list-only).
    await page.evaluate(id => window.tether.request({ t: 'stop', slotId: id }), gone)
    await page.waitForFunction(id => window.__tether.slots().find(s => s.slotId === id)?.status === 'exited', gone)
    await search('zetaq')
    const open = rows.filter({ has: page.locator('.ss-place', { hasText: '· encerrada' }) })
    await open.waitFor()
    assert.match((await open.locator('.ss-place').textContent())!, /^\S.* · encerrada$/, 'the place comes first, then "· encerrada"')
    assert.equal(await open.locator('.ss-title').textContent(), 'zetaq')
    assert.equal(await open.evaluate(el => el.classList.contains('ended')), true)
    await page.keyboard.press('Escape')

    // 3. Close the pane (the slot stays, ended): a list-only row below every live tab, place "encerrada".
    await page.evaluate(id => window.__tether.detachPane(id), gone)
    await page.waitForFunction(id => !window.__tether.panelIds().includes(id), gone)
    assert.ok(await slotOf(gone), 'the slot is kept')
    await search('zetaq')
    await page.waitForFunction(() => document.querySelectorAll('#session-search .ss-item').length === 2)
    assert.equal(await rows.nth(0).locator('.ss-title').textContent(), 'zetaq-live-tab', 'the live tab comes first')
    assert.equal(await rows.nth(0).evaluate(el => el.classList.contains('ended')), false)
    assert.equal(await rows.nth(1).locator('.ss-title').textContent(), 'zetaq', 'the ended row comes last although it matches better and its tab came first')
    assert.equal(await rows.nth(1).evaluate(el => el.classList.contains('ended')), true)
    assert.equal(await rows.nth(1).locator('.ss-place').textContent(), 'encerrada')

    // 4. A click on it only shows its id: no pane, no revive, the list stays open.
    await rows.nth(1).click()
    await page.waitForFunction(id => document.querySelectorAll('#session-search .ss-item')[1]?.querySelector('.ss-place')?.textContent === `encerrada · ${id}`, gone)
    assert.equal(await rows.nth(1).getAttribute('title'), `Sessão encerrada: ${gone}`)
    await sleep(1500) // a short settle: a revive or a jump would have landed by now
    assert.equal(await page.locator('#session-search .ss-list').isVisible(), true, 'the list stays open')
    assert.equal(await rows.count(), 2)
    assert.equal((await page.evaluate(() => window.__tether.panelIds())).includes(gone), false, 'no pane opened')
    assert.equal(await page.locator(`[data-panel-id="${gone}"], [data-slot="${gone}"]`).count(), 0, 'no panel element for it')
    const after = await slotOf(gone)
    assert.ok(after && after.status !== 'running' && after.status !== 'starting', `the session stays stopped (${after?.status})`)
    // Enter on the selected live row still jumps and closes, so the ended rows did not break the rest.
    await rows.nth(0).click()
    await page.locator('#session-search .ss-box').waitFor({ state: 'hidden' })
  } finally {
    console.log('teardown')
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (const dir of [home, work]) for (let i = 0; i < 5; i++) {
      try { rmSync(dir, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
