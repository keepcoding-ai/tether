// E2E of the hands engine with a fake client (test/fixtures/hands/hands.cjs, found through TETHER_HANDS_CMD, the real resolution
// path): hidden window, private home/pipe, real tetherd, CLAUDE* stripped; the real `hands`, ~/.hands and ~/.soul are never touched.
//   1. the `hands` profile exists by default and a pane of the engine opens with the fake (its start event becomes the binding);
//   2. a typed line is answered on the pane's screen ("RESP n: <line>");
//   3. the daemon sees the turn through the events file: the slot goes busy while the fake works and back to idle after.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  slots(): SlotState[]
  text(id: string): string
  panelIds(): string[]
  openSlot(id: string): void
  profiles(): Array<{ id: string; agent: string; args: string[] }>
  connection(): { connected: boolean; pid?: number } | undefined
}
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<{ t: string; slot?: SlotState }> } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const FAKE_HANDS = join(root, 'test', 'fixtures', 'hands', 'hands.cjs')
const pipe = `\\\\.\\pipe\\tether-hands-${process.pid}`

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}
const until = async (what: string, cond: () => Promise<boolean>, ms = 20_000): Promise<void> => {
  const end = Date.now() + ms
  while (!(await cond())) { if (Date.now() > end) throw new Error(`timeout: ${what}`); await sleep(100) }
}

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && k !== 'TETHER_USER_DIR' && k !== 'TETHER_SLOT_ID') env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  // The command line the adapter resolves first; the trailing `--` keeps node from reading the flags the adapter appends.
  env.TETHER_HANDS_CMD = `"${process.execPath}" "${FAKE_HANDS}"`
  delete env.HANDS_SESSION_EVENTS
  delete env.HANDS_SLOT_ID
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  try { await page.waitForSelector('#conn.on', { timeout: 60_000 }) } catch (e) { await killElectron(app, root).catch(() => {}); throw e }
  return { app, page }
}

test('hands: default profile, a pane with the fake client, a typed line answered, the turn seen through the events', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-hands-'))
  const work = mkdtempSync(join(tmpdir(), 'tether-hands-work-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const slotOf = async (id: string) => (await page.evaluate(() => window.__tether.slots())).find(s => s.slotId === id)
    const screen = (id: string): Promise<string> => page.evaluate(id => window.__tether.text(id), id)

    // ---- 1. the profile and the pane ----
    await until('profiles are known', async () => (await page.evaluate(() => window.__tether.profiles())).length > 0)
    const profile = (await page.evaluate(() => window.__tether.profiles())).find(p => p.id === 'hands')
    assert.ok(profile, 'the hands profile exists by default')
    assert.deepEqual([profile.agent, profile.args], ['hands', []])

    const slotId = await page.evaluate(async cwd => (await window.tether.request({ t: 'create', kind: 'hands', cwd, name: 'Maos', start: true })).slot!.slotId, work)
    await until('the renderer knows the slot', async () => (await slotOf(slotId)) !== undefined)
    await page.evaluate(id => window.__tether.openSlot(id), slotId)
    await until('a pane is open', async () => (await page.evaluate(() => window.__tether.panelIds())).includes(slotId))
    await until('the fake runs', async () => (await slotOf(slotId))?.status === 'running')
    await until('the fake is on screen', async () => /HANDS-FAKE READY/.test(await screen(slotId)))
    await until('the start event became the binding', async () => (await slotOf(slotId))?.binding?.sessionId?.startsWith('fake-hands-') === true)
    assert.equal((await slotOf(slotId))!.kind, 'hands')

    // ---- 2 + 3. a typed line, its answer and the turn cycle ----
    await page.locator(`.panel[data-slot-id="${slotId}"] .panel-term`).click()
    await page.keyboard.type('ping one')
    await page.keyboard.press('Enter')
    await until('the turn opens (busy)', async () => (await slotOf(slotId))?.turn === 'busy', 10_000)
    assert.ok(!/RESP 1/.test(await screen(slotId)), 'busy before the answer')
    await until('the answer is on screen', async () => /RESP 1: ping one/.test(await screen(slotId)))
    await until('the turn closes (idle)', async () => (await slotOf(slotId))?.turn !== 'busy', 10_000)
    const after = await slotOf(slotId)
    assert.notEqual(after?.turn, 'busy')
  } catch (e) {
    console.error('hands e2e failed:', (e as Error).stack)
    for (const f of ['tetherd.log']) { try { console.error(`--- ${f}
${readFileSync(join(home, f), 'utf8').slice(-2500)}`) } catch { /* no log */ } }
    throw e
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
