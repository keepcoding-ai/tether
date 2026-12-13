// E2E of the pad icon's menu (app/renderer/main.ts showPadMenu, sidebars.ts iconButton): the right button on a pad's icon
// shows the short menu (the core's rows only: open/close, move, restore, dock) whether the pad is open or closed, on one
// surface for every pad ('pad-icon'): a pin written there shows on the icon menu of another pad. The header's "⋯" and bar
// stay on the pad's own surface ('pad:<id>'). The surface is seeded once from the core marks of the pads' own surfaces.
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = { togglePad(id: string): void }
type UiDoc = Record<string, unknown> & { menus?: { version?: number; menus?: Record<string, { pins?: { id: string }[] }> } }
declare const window: { __tether: Hooks; tether: { getUi(): Promise<UiDoc>; setUi(ui: UiDoc): void } }
interface El { dataset: Record<string, string>; click(): void }
declare const document: { querySelectorAll(s: string): ArrayLike<El> }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const PAD = 'processes.list'

before(() => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
})

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

const menuRows = (page: Page): Promise<string[]> => page.$$eval('#ctx-menu li[data-row-id]', ls => ls.map(l => (l as unknown as El).dataset.rowId!))
const strip = (page: Page): Promise<string[]> => page.$$eval('#ctx-menu .ctx-pins button[data-id]', bs => bs.map(b => (b as unknown as El).dataset.id!))
const CORE = new Set(['pad.toggle', 'pad.move-to-other-side', 'pad.reset-location', 'pad.dock', 'pad.desk-own'])

test('pad icon menu: always the short menu, one surface for every pad; the header keeps its own', { timeout: 300_000 }, async () => {
  const home = tempHome()
  const pipe = uniquePipe(home)
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 60_000, minAgentAgeMs: 0, log: () => {} })
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.setMinimumSize(1, 1); w.setContentSize(1600, 900) })
    const pads = await page.$$eval('.sb-icon[data-pad]', bs => bs.map(b => (b as unknown as El).dataset.pad!))
    assert.ok(pads.length >= 2, 'at least two pads')
    const other = pads.find(p => p !== PAD)!
    const icon = (p: string): string => `.sb-icon[data-pad="${p}"]`
    // Migration: a core pin written on the pad's own surface seeds the icon surface (the original stays).
    await page.evaluate(async id => {
      const ui = await window.tether.getUi()
      window.tether.setUi({ ...ui, menus: { version: 1, menus: { [`pad:${id}`]: { pins: [{ id: 'pad.dock' }, { id: 'files.new' }] } } } })
    }, PAD)

    // ---- closed: the short menu ----
    await page.click(icon(PAD), { button: 'right' })
    await page.waitForSelector('#ctx-menu')
    const closedRows = await menuRows(page)
    assert.ok(closedRows.includes('pad.toggle'), 'closed: open row')
    assert.deepEqual(await strip(page), ['pad.dock'], 'the seed: the core pin of the pad surface')
    await page.keyboard.press('Escape')
    const seeded = await page.evaluate(async () => (await window.tether.getUi()).menus?.menus)
    assert.deepEqual(seeded?.['pad-icon']?.pins?.map(p => p.id), ['pad.dock'])
    assert.deepEqual(seeded?.[`pad:${PAD}`]?.pins?.map(p => p.id), ['pad.dock', 'files.new'], 'the original is kept')

    // ---- open: still the short menu ----
    await page.evaluate(id => window.__tether.togglePad(id), PAD)
    await page.waitForSelector(`#pads .pad.shown[data-pad="${PAD}"]`)
    await page.click(icon(PAD), { button: 'right' })
    await page.waitForSelector('#ctx-menu')
    const openRows = await menuRows(page)
    const foreign = openRows.filter(r => !CORE.has(r) && !r.startsWith('group:') && r !== 'menu.quick-actions')
    console.log(JSON.stringify({ openRows }))
    assert.deepEqual(foreign, [], 'open: only the core rows (nothing of the content)')
    assert.ok(openRows.includes('pad.toggle'))
    await page.keyboard.press('Escape')

    // ---- a pin on the icon surface shows on another pad's icon ----
    await page.evaluate(async () => {
      const ui = await window.tether.getUi()
      const menus = ui.menus?.menus ?? {}
      window.tether.setUi({ ...ui, menus: { version: 1, menus: { ...menus, 'pad-icon': { pins: [{ id: 'pad.toggle' }] } } } })
    })
    await page.click(icon(other), { button: 'right' })
    await page.waitForSelector('#ctx-menu')
    assert.deepEqual(await strip(page), ['pad.toggle'], 'the pin reaches the other pad')
    await page.keyboard.press('Escape')

    // ---- the header's own surface does not change ----
    await page.waitForSelector(`#pads .pad.shown[data-pad="${PAD}"] .pad-head .ab-act`)
    const head = await page.$$eval(`#pads .pad.shown[data-pad="${PAD}"] .pad-head .ab-act`, bs => bs.map(b => (b as unknown as El).dataset.id!))
    assert.ok(!head.includes('pad.toggle'), 'the icon surface pin is not on the header bar')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
