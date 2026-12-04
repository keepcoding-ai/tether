// E2E of the doors of the "Ações rápidas…" screen, on the tab menu of a shell pane (never started): a tetherd in this
// process on a private home and pipe, the real app on the same pipe, hidden window.
//   1. the row "Ações rápidas…" of a tab menu opens the screen on that menu's surface;
//   2. the palette command opens it too (on the surface last seen);
//   3. a star toggled in the screen shows in the next tab menu: the action is among the quick rows.
// Every kill goes through test/kill.ts (pid + creation time); the daemon here is closed in-process.
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Snap = { id: string; surface: string | undefined; rows: { id: string; kind: string; marks: { star: { on: boolean; allowed: boolean } } }[]; starred: string[] }
type Hooks = {
  openSlot(id: string): Promise<void>
  runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
  ext: Record<string, Record<string, (...a: unknown[]) => unknown>>
}
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<{ slot?: { slotId: string } }> } }
declare const document: { getElementById(id: string): unknown }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')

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

before(() => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
})

test('quick actions: the row, the palette command and a star shown in the next menu', { timeout: 300_000 }, async () => {
  const home = tempHome()
  const pipe = uniquePipe(home)
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 60_000, minAgentAgeMs: 0, log: () => {} })
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    const shellId = await page.evaluate(async cwd => (await window.tether.request({ t: 'create', kind: 'shell', cwd, name: 'Rapidas', start: false })).slot!.slotId, home)
    await page.waitForTimeout(500)
    await page.evaluate(id => window.__tether.openSlot(id), shellId)
    const tab = page.locator(`.tether-tab[data-slot="${shellId}"]`)
    await tab.waitFor()
    await page.waitForFunction(() => typeof window.__tether.ext?.['quick-actions']?.quickActions === 'function')
    const screens = (): Promise<Snap[]> => page.evaluate(() => window.__tether.ext['quick-actions']!.quickActions!() as Snap[])
    const openMenu = async (): Promise<void> => {
      await tab.click({ button: 'right' })
      await page.waitForSelector('#ctx-menu li')
      await page.mouse.move(1, 1)
    }
    const closeMenu = async (): Promise<void> => {
      for (let i = 0; i < 3 && await page.locator('#ctx-menu').count(); i++) await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.getElementById('ctx-menu'))
    }
    const closeScreen = async (): Promise<void> => {
      await page.click('#peek .peek-close')
      await page.waitForFunction(() => (window.__tether.ext['quick-actions']!.quickActions!() as unknown[]).length === 0)
    }
    assert.deepEqual(await screens(), [], 'no screen at first')

    // ---- 1. the row opens the screen on the menu's surface ----
    await openMenu()
    await page.locator('#ctx-menu li[data-row-id="menu.quick-actions"]').click()
    await page.waitForFunction(() => (window.__tether.ext['quick-actions']!.quickActions!() as unknown[]).length === 1)
    const first = (await screens())[0]!
    assert.ok(first.surface, 'the screen is on a surface')
    assert.ok(first.rows.length > 0, 'the screen lists the actions of the menu')
    assert.equal(await page.locator('#ctx-menu').count(), 0, 'the menu closed')
    const surface = first.surface!

    // ---- 2. the palette command opens it (one screen: the same one, on the surface last seen) ----
    await closeScreen()
    assert.equal(await page.evaluate(() => window.__tether.runCommand('quick-actions.open')), 'ran')
    await page.waitForFunction(() => (window.__tether.ext['quick-actions']!.quickActions!() as unknown[]).length >= 1)
    assert.equal((await screens())[0]!.surface, surface, 'the command opens on the surface last seen')

    // ---- 3. a star in the screen shows in the next tab menu ----
    const snap = (await screens())[0]!
    const target = snap.rows.find(r => r.kind === 'action' && r.marks.star.allowed && !r.marks.star.on)
    assert.ok(target, 'an action takes a star')
    await page.locator(`.qa-pane .qa-row[data-id="${target.id}"] .qa-mark[data-mark="star"]`).click()
    await page.waitForFunction(id => (window.__tether.ext['quick-actions']!.quickActions!() as Snap[])[0]!.starred.includes(id), target.id)
    await closeScreen()
    await openMenu()
    // The starred row goes up to the quick rows, the block after the menu's first separator (as menu-marks reads it).
    const afterSep = await page.locator('#ctx-menu > li.sep + li').first().getAttribute('data-row-id')
    assert.equal(afterSep, target.id, 'the starred action leads the quick rows of the next menu')
    await closeMenu()
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
