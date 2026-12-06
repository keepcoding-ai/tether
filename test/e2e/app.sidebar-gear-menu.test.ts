// E2E of the gear menu at the foot of each side bar strip (app/renderer/sidebars.ts openGearMenu): Fixa|Flutua per pad,
// "Todas" (none lit when mixed), "Restaurar padrão de fábrica"; closes on Esc and an outside pointer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Side = { strip: string[]; open?: string; float?: string; width: number; shownWidth: number; slot: number }
type Bars = { left: Side; right: Side; modes: Record<string, string>; widths: Record<string, number>; views: { pad: string; side: string; shown: boolean; width: number }[] }
type Hooks = {
  slots(): SlotState[]
  connection(): { connected: boolean; pid?: number } | undefined
  openSlot(id: string): void
  sidebars(): Bars | undefined
  togglePad(id: string): void
  movePad(id: string): void
  setPadMode(id: string, mode: 'sticky' | 'float'): void
}
declare const window: { __tether: Hooks; tether: { request(body: unknown): Promise<{ t: string; slot?: SlotState }> } }
type El = { closest(s: string): El | null; getBoundingClientRect(): { left: number; right: number; top: number; bottom: number; width: number } }
declare const document: { querySelector(s: string): El | null; elementFromPoint(x: number, y: number): El | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const artifacts = join(root, 'test', 'e2e', 'artifacts')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-sidebar-gear-${process.pid}`
const atriumTmp = resolve(root, '..', '..', '.tmp')
const tmpBase = existsSync(atriumTmp) ? atriumTmp : tmpdir()

const DESK_PAD = 'frame-pads.desk'
const GLOBAL_PAD = 'frame-pads.global'
const PANEL_PAD = 'frame-pads.panel'

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } }

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

async function shell(page: Page): Promise<string> {
  const reply = await page.evaluate(cwd => window.tether.request({ t: 'create', kind: 'shell', cwd, start: true }), root)
  assert.equal(reply.t, 'ok')
  const id = reply.slot!.slotId
  await page.evaluate(id => window.__tether.openSlot(id), id)
  await page.waitForFunction(id => window.__tether.slots().find(s => s.slotId === id)?.status === 'running', id, { timeout: 20_000 })
  return id
}

const bars = (page: Page): Promise<Bars> => page.evaluate(() => window.__tether.sidebars()!)
const MENU = '.sb-gear-menu[data-side="right"]'
/** Which buttons of a row's Fixa|Flutua are lit. */
const lit = (page: Page, row: string): Promise<string[]> => page.$$eval(`${MENU} ${row} .sgm-seg button.sel`, bs => bs.map(b => (b as unknown as { dataset: { mode: string } }).dataset.mode))
const padRow = (id: string): string => `.sgm-pad[data-pad="${id}"]`

test('gear menu: per pad, Todas, mixed, factory reset; the left side untouched', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(artifacts, { recursive: true })
  const home = mkdtempSync(join(tmpBase, 'tether-gear-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['explorer', 'browser', 'search', 'computer', 'processes', 'context', 'for-agents'] } }))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await shell(page)
    await page.evaluate(id => window.__tether.movePad(id), PANEL_PAD)
    await page.evaluate(id => window.__tether.togglePad(id), PANEL_PAD)
    const left = (await bars(page)).left

    // ---- the gear opens the right side's menu: factory default, every pad Fixa ----
    await page.click('#sidebar-right .sb-gear')
    await page.waitForSelector(MENU)
    assert.equal(await page.$$eval(`${MENU} .sgm-pad`, rs => rs.length), 2, 'one row per pad of the right side')
    assert.deepEqual(await lit(page, '.sgm-all'), ['sticky'], 'Todas lit Fixa when all are sticky')
    await page.screenshot({ path: join(artifacts, 'sidebar-gear-menu.png') })

    // ---- an open sticky switched to float stays open, as the float ----
    await page.evaluate(id => window.__tether.togglePad(id), GLOBAL_PAD)
    assert.equal((await bars(page)).right.open, GLOBAL_PAD)
    await page.click(`${MENU} ${padRow(GLOBAL_PAD)} button[data-mode="float"]`)
    let b = await bars(page)
    assert.deepEqual(b.modes, { [GLOBAL_PAD]: 'float' })
    assert.deepEqual([b.right.open, b.right.float], [undefined, GLOBAL_PAD], 'the open pad moves to the float slot')
    assert.deepEqual(await lit(page, padRow(GLOBAL_PAD)), ['float'])
    assert.deepEqual(await lit(page, '.sgm-all'), [], 'mixed: Todas has none lit')

    // ---- Todas ----
    await page.click(`${MENU} .sgm-all button[data-mode="float"]`)
    b = await bars(page)
    assert.deepEqual(b.modes, { [GLOBAL_PAD]: 'float', [DESK_PAD]: 'float' })
    assert.deepEqual(await lit(page, '.sgm-all'), ['float'])
    assert.deepEqual(b.left, left, 'the left side is untouched')

    // ---- factory reset ----
    await page.evaluate(() => window.__tether.setPadMode('frame-pads.global', 'float'))
    await page.click(`${MENU} .sgm-reset`)
    b = await bars(page)
    assert.deepEqual(b.modes, {}, 'every pad sticky again')
    assert.equal(b.widths[GLOBAL_PAD], undefined)
    assert.equal(b.widths[DESK_PAD], undefined)
    assert.equal(b.right.width, 380)
    assert.deepEqual(await lit(page, '.sgm-all'), ['sticky'])
    assert.deepEqual(b.left, left, 'the left side is untouched')

    // ---- Esc and an outside pointer close it ----
    await page.keyboard.press('Escape')
    await page.waitForSelector(MENU, { state: 'detached' })
    await page.click('#sidebar-left .sb-gear')
    await page.waitForSelector('.sb-gear-menu[data-side="left"]')
    assert.equal(await page.$$eval('.sb-gear-menu[data-side="left"] .sgm-pad', rs => rs.length), 1)
    const dock = await page.evaluate(() => { const r = document.querySelector('#dock')!.getBoundingClientRect(); return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 } })
    await page.mouse.click(dock.x, dock.y)
    await page.waitForSelector('.sb-gear-menu', { state: 'detached' })
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const p of daemons) await killOwned(p, { tree: true })
    for (let i = 0; i < 20 && daemons.some(p => pidAlive(p.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) { try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
})
