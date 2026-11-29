// E2E: the quick sessions menu. The Sessões button opens it; it has at most 12 lines and does not scroll; typing finds an ENDED
// session; clicking the line of a live session focuses its tab; Esc closes it. Hidden window 1366x768, private home/pipe, shells only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, findProcesses, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { stopPtyd } from './ptyd-driver.ts'

type DeskRow = { id: string; name: string; color: string; panes: string[]; attention: { done: number; waiting: number } }
type Hooks = {
  panelIds(): string[]
  activeId(): string | undefined
  runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
  slots(): SlotState[]
  text(id: string): string
  connection(): { connected: boolean; pid?: number } | undefined
  activate(id: string): void
  desks(): DeskRow[]
  activeDesk(): string
  deskOf(slotId: string): string | undefined
  switchDesk(id: string): void
  recolorDesk(id: string, color: string): void
  closeDesk(id: string): void
  detachPane(slotId: string): void
}
declare const window: { __tether: Hooks; tether: { notice(n: unknown): void; request(r: unknown): Promise<{ slots?: SlotState[] }> } }
declare const document: { querySelectorAll(selector: string): { length: number }; querySelector(selector: string): { scrollHeight: number; clientHeight: number } | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const artifacts = join(root, 'test', 'e2e', 'artifacts')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-quick-menu-${process.pid}`

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

/** `owned` receives the app the moment it exists: a launch that fails later (no connection) must still be torn down by the caller. */
async function launch(home: string, owned: (app: ElectronApplication) => void): Promise<Page> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_CLAUDE_ARGS = '--model haiku'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  owned(app)
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return page
}

const h = {
  ids: (page: Page) => page.evaluate(() => window.__tether.panelIds()),
  desks: (page: Page) => page.evaluate(() => window.__tether.desks()),
  active: (page: Page) => page.evaluate(() => window.__tether.activeDesk()),
  deskOf: (page: Page, id: string) => page.evaluate(id => window.__tether.deskOf(id), id),
  slots: (page: Page) => page.evaluate(() => window.__tether.slots()),
  text: (page: Page, id: string) => page.evaluate(id => window.__tether.text(id), id),
  daemonPid: async (page: Page) => (await page.evaluate(() => window.__tether.connection()))?.pid,
}


async function pidsOf(page: Page, ids: string[]): Promise<Record<string, number>> {
  await page.waitForFunction(ids => ids.every(id => { const s = window.__tether.slots().find(x => x.slotId === id); return s?.status === 'running' && typeof s.pid === 'number' }), ids, { timeout: 20_000 })
  const out: Record<string, number> = {}
  for (const s of await h.slots(page)) if (ids.includes(s.slotId)) out[s.slotId] = s.pid!
  return out
}

/** A PowerShell in the active desk through the chooser; returns its pane id. */
async function createShell(page: Page, cwd: string): Promise<string> {
  const before = await h.ids(page)
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id=\"powershell\"]')
  await page.click('#dlg-new .btn.primary.go') // two steps: the click selects, the button opens
  await page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
  // On a fresh desk the new pane takes the place of the blank pane (the tab count does not grow): wait for the new id.
  await page.waitForFunction(before => window.__tether.panelIds().some(id => !before.includes(id)), before)
  const added = (await h.ids(page)).filter(id => !before.includes(id))
  assert.equal(added.length, 1)
  return added[0]!
}



test('quick menu: opens from the button, at most 12 lines without scrolling, finds an ended session, goes to a live one, closes on Esc', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(artifacts, { recursive: true })
  const home = mkdtempSync(join(tmpdir(), 'tether-quick-menu-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const page = await launch(home, a => { app = a })
    await app!.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setSize(1366, 768) })
    daemons.push(await claim((await h.daemonPid(page))!, { cmdIncludes: daemonMain, what: 'tetherd' }))

    // Two live shells and one that ends (named, so the search can find it).
    const a = await createShell(page, root)
    const b = await createShell(page, root)
    const c = await createShell(page, root)
    await pidsOf(page, [a, b, c])
    await page.evaluate(id => window.tether.request({ t: 'rename-slot', slotId: id, name: 'zzquickended' }), c)
    await page.evaluate(id => window.tether.request({ t: 'stop', slotId: id }), c)
    await page.waitForFunction(id => window.__tether.slots().find(s => s.slotId === id)?.status === 'exited', c, { timeout: 20_000 })
    await page.evaluate(id => window.__tether.activate(id), b)

    // The button opens the quick menu (not the old one).
    await page.click('#btn-sessions')
    await page.waitForSelector('#quick-menu:not([hidden])')
    assert.equal(await page.locator('#sessions-list:not([hidden])').count(), 0, 'the old menu stays closed')
    await page.waitForSelector(`#quick-menu .qm-go[data-slot="${a}"]`)
    const lines = await page.locator('#quick-menu .qm-row').count()
    assert.ok(lines > 0 && lines <= 12, `lines: ${lines}`)
    assert.equal(await page.locator(`#quick-menu .qm-go[data-slot="${c}"]`).count(), 0, 'an ended session is not in the standing list')
    const fits = await page.evaluate(() => { const m = document.querySelector('#quick-menu'); return m !== null && m.scrollHeight <= m.clientHeight })
    assert.ok(fits, 'the menu does not scroll')

    // Typing finds the ended session (a search over all of them).
    await page.keyboard.type('zzquickended')
    await page.waitForSelector(`#quick-menu .qm-row.result .qm-go[data-slot="${c}"]`)
    assert.ok((await page.locator('#quick-menu .qm-row').count()) <= 8)
    assert.equal(await page.locator(`#quick-menu .qm-act[data-slot="${c}"]`).innerText(), 'Reabrir')

    // Clearing the search brings the standing lists back; clicking the line of a live session focuses its tab.
    await page.fill('#quick-menu .qm-q', '')
    await page.waitForSelector(`#quick-menu .qm-go[data-slot="${a}"]`)
    await page.click(`#quick-menu .qm-go[data-slot="${a}"]`)
    await page.waitForFunction(id => window.__tether.activeId() === id, a)
    assert.equal(await page.locator('#quick-menu:not([hidden])').count(), 0, 'the menu closes after going')

    // Esc closes it.
    await page.click('#btn-sessions')
    await page.waitForSelector('#quick-menu:not([hidden])')
    await page.keyboard.press('Escape')
    await page.waitForSelector('#quick-menu[hidden]', { state: 'attached' })
    await page.screenshot({ path: join(artifacts, 'quick-menu.png') })
  } catch (e) {
    if (app) await Promise.race([app.windows()[0]?.screenshot({ path: join(artifacts, 'quick-menu-failed.png') }).catch(() => {}), sleep(5_000)])
    throw e
  } finally {
    console.log('teardown')
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true }).catch(() => {})
    // A launch that failed before the daemon was claimed: the home's own tetherd is found by its command line.
    for (const d of await findProcesses({ name: 'tetherd.exe', cmdIncludes: home }).catch(() => [])) await killOwned(d, { tree: true }).catch(() => {})
    await stopPtyd(home).catch(() => {})
    console.log('teardown: gone')
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
