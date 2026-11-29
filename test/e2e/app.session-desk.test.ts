// E2E: the daemon says, for a live session, the desk it is on and its origin desk (SlotState.desk / noDesk / originDesk), from the
// desk map the app sent it. Moving the tab to another desk changes the answer; closing the tab of a live session makes it "no desk".
// Hidden window 1366x768, private home/pipe, real tetherd, shells only.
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
declare const document: { querySelectorAll(selector: string): { length: number } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const artifacts = join(root, 'test', 'e2e', 'artifacts')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-session-desk-${process.pid}`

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

async function waitTabs(page: Page, n: number): Promise<void> {
  await page.waitForFunction(n => document.querySelectorAll('.tether-tab').length === n, n)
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


async function expectActive(page: Page, deskId: string): Promise<void> {
  await page.waitForFunction(id => window.__tether.activeDesk() === id, deskId)
}

/** What the DAEMON answers for the slot (a `list` over the pipe), not what the app believes. */
const daemonSays = (page: Page, id: string): Promise<SlotState | undefined> =>
  page.evaluate(async id => {
    const answer = await Promise.race([window.tether.request({ t: 'list' }), new Promise<undefined>(r => setTimeout(r, 5_000))])
    return answer?.slots?.find(s => s.slotId === id)
  }, id)
async function waitDaemon(page: Page, id: string, pred: (s: SlotState) => boolean, what: string): Promise<SlotState> {
  const deadline = Date.now() + 10_000
  let last: SlotState | undefined
  while (Date.now() < deadline) {
    last = await daemonSays(page, id)
    if (last && pred(last)) return last
    await sleep(200)
  }
  assert.fail(`${what}: the daemon says ${JSON.stringify(last && { desk: last.desk, noDesk: last.noDesk, originDesk: last.originDesk, status: last.status })}`)
}

test('session desk: the daemon says where a session is, after a move and after its tab is closed', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(artifacts, { recursive: true })
  const home = mkdtempSync(join(tmpdir(), 'tether-session-desk-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const page = await launch(home, a => { app = a })
    await app!.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setSize(1366, 768) })
    daemons.push(await claim((await h.daemonPid(page))!, { cmdIncludes: daemonMain, what: 'tetherd' }))

    // Two desks, one live shell on each.
    console.log('step 1')
    const a = await createShell(page, root)
    await page.keyboard.press('Control+Shift+N')
    await expectActive(page, 'desk-2')
    const b = await createShell(page, root)
    await pidsOf(page, [a, b])

    const sa = await waitDaemon(page, a, s => s.desk?.id === 'desk-1', 'a on desk-1')
    assert.equal(sa.desk?.name, 'Mesa 1')
    assert.equal(sa.noDesk, undefined)
    const sb = await waitDaemon(page, b, s => s.desk?.id === 'desk-2', 'b on desk-2')
    assert.equal(sb.originDesk?.id, 'desk-2', 'the first map that showed b records where it was born')
    const originA = (await waitDaemon(page, a, s => s.originDesk !== undefined, 'origin of a')).originDesk
    assert.equal(originA?.id, 'desk-1')

    // Moving b to desk-1 by the tab's "Mover…": the daemon follows, the origin stays.
    await page.locator(`.desk-layer[data-desk="desk-2"] .tether-tab`).click({ button: 'right' })
    await page.click('#ctx-menu li:has-text("Mover…")')
    await page.waitForSelector('dialog.move[open]')
    await page.click('dialog.move .mv-row.f[data-scope="desk-1"]')
    await page.click('dialog.move .mv-pn .z-tab')
    await page.click('#mv-go')
    await page.waitForFunction(id => window.__tether.deskOf(id) === 'desk-1', b)
    const moved = await waitDaemon(page, b, s => s.desk?.id === 'desk-1', 'b moved to desk-1')
    assert.equal(moved.desk?.name, 'Mesa 1')
    assert.equal(moved.originDesk?.id, 'desk-2', 'the origin desk is where it was born, not where it is')
    assert.equal(moved.noDesk, undefined)

    // Closing the tab of a live session (the process keeps running): the daemon says "no desk".
    await page.evaluate(id => window.__tether.detachPane(id), a)
    await page.waitForFunction(id => window.__tether.deskOf(id) === undefined, a)
    const lost = await waitDaemon(page, a, s => s.noDesk === true, 'a has no desk')
    assert.equal(lost.desk, undefined)
    assert.equal(lost.status, 'running', 'the session is alive, only without a desk')
    assert.equal(lost.originDesk?.id, 'desk-1')
    assert.equal((await daemonSays(page, b))?.desk?.id, 'desk-1', 'the other one is untouched')
    await page.screenshot({ path: join(artifacts, 'session-desk.png') })
  } catch (e) {
    if (app) await Promise.race([app.windows()[0]?.screenshot({ path: join(artifacts, 'session-desk-failed.png') }).catch(() => {}), sleep(5_000)])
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
