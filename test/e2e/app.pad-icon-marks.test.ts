// E2E of the marks clicked on the pad icon's menu (main.ts showPadMenu -> showContextMenu slotOf -> menu-state.ts applyMark):
// a pin and a star taken off "Fixar ao lado" with the real click must be written on 'pad-icon', persist in the preferences
// file of the profile, and stay off when the menu is opened again (the surface is seeded once, not again).
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type UiDoc = Record<string, unknown> & { menus?: { version?: number; menus?: Record<string, { pins?: { id: string }[]; starred?: string[] }>; seeded?: string[] } }
declare const window: { tether: { getUi(): Promise<UiDoc>; setUi(ui: UiDoc): void } }
interface El { dataset: Record<string, string> }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')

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

const strip = (page: Page): Promise<string[]> => page.$$eval('#ctx-menu .ctx-pins button[data-id]', bs => bs.map(b => (b as unknown as El).dataset.id!))
const pressed = (page: Page, mark: string): Promise<string | null> => page.$eval(`#ctx-menu li[data-row-id="pad.dock"] .ctx-mark[data-mark="${mark}"]`, b => b.getAttribute('aria-pressed'))

test('pad icon menu: pin and star taken off "Fixar ao lado" by click are written on pad-icon and stay off', { timeout: 300_000 }, async () => {
  const home = tempHome()
  const pipe = uniquePipe(home)
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 60_000, minAgentAgeMs: 0, log: () => {} })
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.setMinimumSize(1, 1); w.setContentSize(1600, 900) })
    const pads = await page.$$eval('.sb-icon[data-pad]', bs => bs.map(b => (b as unknown as El).dataset.pad!))
    const pad = pads.includes('frame-pads.panel') ? 'frame-pads.panel' : pads[0]!
    const other = pads.find(p => p !== pad)!
    const icon = (p: string): string => `.sb-icon[data-pad="${p}"]`
    // As on the owner's machine: the pads' own surfaces carry the dock's pin and star.
    await page.evaluate(async ([a, b]) => {
      const ui = await window.tether.getUi()
      window.tether.setUi({ ...ui, menus: { version: 1, menus: { [`pad:${a}`]: { pins: [{ id: 'pad.dock' }] }, [`pad:${b}`]: { starred: ['pad.dock'] } } } })
    }, [pad, other])
    const read = (): string => JSON.stringify((JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')) as Record<string, unknown>)['ui.menus'] ?? null)
    const stored = async (): Promise<{ menus: Record<string, { pins?: { id: string }[]; starred?: string[] }>; seeded: string[] }> => {
      const m = await page.evaluate(async () => (await window.tether.getUi()).menus)
      return { menus: m?.menus ?? {}, seeded: m?.seeded ?? [] }
    }

    await page.click(icon(pad), { button: 'right' })
    await page.waitForSelector('#ctx-menu')
    assert.equal(await pressed(page, 'pin'), 'true', 'seeded: pinned')
    assert.equal(await pressed(page, 'star'), 'true', 'seeded: starred')
    // The real clicks, on the row's marks.
    for (const mark of ['pin', 'star']) {
      await page.hover('#ctx-menu li[data-row-id="pad.dock"]')
      await page.click(`#ctx-menu li[data-row-id="pad.dock"] .ctx-mark[data-mark="${mark}"]`)
      await page.waitForFunction(([m]) => document.querySelector(`#ctx-menu li[data-row-id="pad.dock"] .ctx-mark[data-mark="${m}"]`)?.getAttribute('aria-pressed') === 'false', [mark])
    }
    console.log(JSON.stringify({ afterClicks: await stored() }))
    await page.keyboard.press('Escape')
    const after = await stored()
    assert.deepEqual(after.menus['pad-icon']?.pins ?? [], [], 'the pin is off on pad-icon')
    assert.deepEqual(after.menus['pad-icon']?.starred ?? [], [], 'the star is off on pad-icon')

    // Reopened (here and on another pad's icon): still off.
    for (const p of [pad, other]) {
      await page.click(icon(p), { button: 'right' })
      await page.waitForSelector('#ctx-menu')
      assert.equal(await pressed(page, 'pin'), 'false', `${p}: pin stays off`)
      assert.equal(await pressed(page, 'star'), 'false', `${p}: star stays off`)
      assert.deepEqual(await strip(page), [], `${p}: nothing in the strip`)
      await page.keyboard.press('Escape')
    }
    // And the file of the profile says it too.
    await page.waitForFunction(() => true)
    await new Promise(r => setTimeout(r, 1500))
    console.log(JSON.stringify({ file: read() }))
    const onDisk = JSON.parse(read()) as { menus?: Record<string, { pins?: unknown[]; starred?: unknown[] }>; seeded?: string[] } | null
    assert.ok(onDisk?.seeded?.includes('pad-icon'), 'seeded is on disk')
    assert.deepEqual(onDisk?.menus?.['pad-icon']?.pins ?? [], [])
    assert.deepEqual(onDisk?.menus?.['pad-icon']?.starred ?? [], [])
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
