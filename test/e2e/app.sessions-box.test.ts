// E2E: the sessions box ("Acompanhamento"). A few hundred ended sessions (meta files written before the boot) plus two live
// shells. The box opens from the quick menu; each view's total is the daemon's; the DOM holds the same number of row elements
// before and after scrolling to the end; a filter narrows the total to its count; the search finds one by name; a Ctrl+click
// on a live row goes to its tab. Hidden window 1366x768, private home/pipe, shells only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, findProcesses, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { stopPtyd } from './ptyd-driver.ts'

type Hooks = {
  panelIds(): string[]
  activeId(): string | undefined
  slots(): SlotState[]
  connection(): { connected: boolean; pid?: number } | undefined
  activate(id: string): void
}
type El = { dataset: Record<string, string | undefined>; scrollTop: number; scrollHeight: number; querySelectorAll(s: string): { length: number } }
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<{ sessions?: { total: number } }> } }
declare const document: { querySelectorAll(selector: string): { length: number }; querySelector(selector: string): El | null }
declare const requestAnimationFrame: (f: () => void) => void

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const artifacts = join(root, 'test', 'e2e', 'artifacts')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-sessions-box-${process.pid}`
const ENDED = 300
const NEEDLE = 'zzboxneedle'

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

/** Ended slots without a tab, as tetherd leaves them on disk (want 'ended', endedAt set), agents only (no shell), spread over 13 days. */
function seedEnded(home: string, n: number): void {
  const dir = join(home, 'slots')
  mkdirSync(dir, { recursive: true })
  const agents = ['claude', 'soul', 'codex']
  const now = Date.now()
  for (let i = 0; i < n; i++) {
    // Within 13 days: the daemon archives by itself the sessions ended more than 14 days ago (server.ts AUTO_ARCHIVE_DAYS).
    const endedMs = now - ((i * 37) % (13 * 24)) * 3_600_000 - 60_000
    const createdMs = endedMs - (5 + (i % 50)) * 60_000
    const slotId = `b${i.toString(16).padStart(7, '0')}`
    const name = i === 7 ? NEEDLE : i % 3 === 0 ? undefined : `sessão de teste ${i}`
    const meta = {
      v: 1, slotId, ...(name ? { name } : {}), agent: agents[i % agents.length], cwd: `C:\\atrium\\workspace\\proj-${i % 23}`, args: [],
      createdAt: new Date(createdMs).toISOString(), endedAt: new Date(endedMs).toISOString(), want: 'ended',
    }
    writeFileSync(join(dir, `${slotId}.json`), JSON.stringify(meta, null, 2) + '\n')
  }
}

async function launch(home: string, owned: (app: ElectronApplication) => void): Promise<Page> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_CLAUDE_ARGS = '--model haiku'
  delete env.TETHER_USER_DIR
  delete env.TETHER_SLOT_ID
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  owned(app)
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 60_000 })
  return page
}

const ids = (page: Page) => page.evaluate(() => window.__tether.panelIds())

async function createShell(page: Page, cwd: string): Promise<string> {
  const before = await ids(page)
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go')
  await page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
  await page.waitForFunction(before => window.__tether.panelIds().some(id => !before.includes(id)), before)
  const added = (await ids(page)).filter(id => !before.includes(id))
  assert.equal(added.length, 1)
  return added[0]!
}

/** Runs `act` and waits for the box to apply a NEW result (its counter moves) with no query in flight; returns the total. */
async function settled(page: Page, act: () => Promise<unknown>): Promise<number> {
  const before = await page.evaluate(() => Number(document.querySelector('.sb-pane')?.dataset.results ?? 0))
  await act()
  await page.waitForFunction(b => { const e = document.querySelector('.sb-pane'); return !!e && Number(e.dataset.results ?? 0) > b && e.dataset.busy !== 'true' }, before)
  return page.evaluate(() => Number(document.querySelector('.sb-pane')!.dataset.total))
}

const daemonTotal = (page: Page, query: Record<string, unknown>) =>
  page.evaluate(async q => (await window.tether.request({ t: 'sessions-query', query: { ...q, limit: 0 } })).sessions?.total ?? -1, query)

test('sessions box: opens from the quick menu, views match the daemon, a windowed list, a filter, the search, going to a live row', { timeout: 400_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(artifacts, { recursive: true })
  const home = mkdtempSync(join(tmpdir(), 'tether-sessions-box-'))
  seedEnded(home, ENDED)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const page = await launch(home, a => { app = a })
    await app!.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setSize(1366, 768) })
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    // The daemon knows the seeded sessions (the renderer is not sent every ended one; the box asks the daemon anyway).
    for (let i = 0; i < 60 && (await daemonTotal(page, { view: 'ended' })) < ENDED; i++) await sleep(1_000)
    assert.ok((await daemonTotal(page, { view: 'ended' })) >= ENDED, 'the daemon loaded the seeded sessions')

    const a = await createShell(page, root)
    const b = await createShell(page, root)
    await page.waitForFunction(ids => ids.every(id => window.__tether.slots().find(s => s.slotId === id)?.status === 'running'), [a, b], { timeout: 20_000 })

    // Opens from the quick menu's "Acompanhar…" as a tab.
    await page.click('#btn-sessions')
    await page.waitForSelector('#quick-menu:not([hidden])')
    await page.click('#quick-menu .qm-fb[data-act="follow"]')
    await page.waitForSelector('.sb-pane[data-total]')
    assert.ok((await ids(page)).some(id => id.startsWith('sessions-box:')), 'the box is a tab')
    assert.equal(await page.locator('#quick-menu:not([hidden])').count(), 0)

    // Each view's total is the daemon's.
    for (const view of ['now', 'calling', 'heavy', 'asleep', 'ended', 'loose', 'all']) {
      const shown = await settled(page, async () => {
        if (await page.locator(`.sb-vw[data-view="${view}"][aria-checked="true"]`).count()) await page.click('.sb-vw[data-view="all"]')
        await page.click(`.sb-vw[data-view="${view}"]`)
      })
      assert.equal(shown, await daemonTotal(page, { view }), `view ${view}`)
    }
    // On "Todas" now (the last one).
    const all = await page.evaluate(() => Number(document.querySelector('.sb-pane')!.dataset.total))
    assert.ok(all >= ENDED + 2, `all: ${all}`)

    // The DOM holds the same number of row elements before and after scrolling to the end.
    const rowsBefore = await page.locator('.sb-row').count()
    assert.ok(rowsBefore > 0 && rowsBefore < 40, `rows in the DOM: ${rowsBefore}`)
    await page.evaluate(() => { const l = document.querySelector('.sb-list')!; l.scrollTop = l.scrollHeight })
    await page.waitForFunction(() => document.querySelectorAll('.sb-row.loading').length === 0 && document.querySelectorAll('.sb-row[data-slot]').length > 0)
    await page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => r())))
    assert.equal(await page.locator('.sb-row').count(), rowsBefore, 'row elements are reused, not added')
    const lastShown = await page.locator('.sb-row:not(.loading)[data-slot]').count()
    assert.ok(lastShown > 0, 'the end of the list shows sessions')

    // A filter narrows the total to the count it showed (Tipo: shell = the two live shells).
    const shellLabel = page.locator('.sb-fc[data-facet="kind"] .sb-fv', { has: page.locator('input[data-bucket="shell"]') })
    await page.click('.sb-fc[data-facet="kind"] summary')
    const shellCount = Number((await shellLabel.locator('.n').innerText()).replace(/\D/g, ''))
    assert.equal(shellCount, 2)
    const narrowed = await settled(page, () => shellLabel.locator('input').check())
    assert.equal(narrowed, shellCount)
    assert.ok(narrowed < all)
    await settled(page, () => shellLabel.locator('input').uncheck())

    // The search finds one by name.
    const found = await settled(page, () => page.fill('.sb-q', NEEDLE))
    assert.equal(found, 1)
    await page.waitForSelector('.sb-row[data-slot="b0000007"]:not(.loading)')
    await settled(page, () => page.fill('.sb-q', ''))

    // A Ctrl+click on a live row goes to its tab (the link gesture "open"); a plain click only focuses it.
    await settled(page, () => page.click('.sb-vw[data-view="now"]'))
    await page.click(`.sb-row[data-slot="${b}"]`)
    await page.waitForSelector(`.sb-row.focus[data-slot="${b}"]`)
    assert.ok((await page.evaluate(() => window.__tether.activeId()))?.startsWith('sessions-box:'), 'a plain click stays in the box')
    await page.screenshot({ path: join(artifacts, 'sessions-box.png') })
    await page.click(`.sb-row[data-slot="${a}"]`, { modifiers: ['Control'] })
    await page.waitForFunction(id => window.__tether.activeId() === id, a)
  } catch (e) {
    if (app) await Promise.race([app.windows()[0]?.screenshot({ path: join(artifacts, 'sessions-box-failed.png') }).catch(() => {}), sleep(5_000)])
    throw e
  } finally {
    console.log('teardown')
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true }).catch(() => {})
    for (const d of await findProcesses({ name: 'tetherd.exe', cmdIncludes: home }).catch(() => [])) await killOwned(d, { tree: true }).catch(() => {})
    await stopPtyd(home).catch(() => {})
    console.log('teardown: gone')
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
