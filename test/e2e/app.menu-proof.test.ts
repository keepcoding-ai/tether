// Disposable visual proof: hover on menu rows keeps the marks and the highlight (shots in .tmp/menu-proof/).
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

declare const window: { __tether: { openSlot(id: string): Promise<void> }; tether: { request(r: unknown): Promise<{ slot?: { slotId: string } }> } }
declare const document: { getElementById(id: string): unknown }
declare function getComputedStyle(e: unknown): { visibility: string; backgroundColor: string }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const OUT = 'C:/atrium/.tmp/menu-proof'

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

before(() => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
})

const vis = (page: Page, sel: string): Promise<string> => page.locator(sel).first().evaluate(e => getComputedStyle(e).visibility)
const bg = (page: Page, sel: string): Promise<string> => page.locator(sel).first().evaluate(e => getComputedStyle(e).backgroundColor)

/** Screenshot clipped to the union of the open menus (root + submenus), with a margin. */
async function shoot(page: Page, name: string, sel: string): Promise<void> {
  const boxes = await page.locator(sel).evaluateAll(els => els.map(e => { const r = (e as unknown as { getBoundingClientRect(): { x: number; y: number; width: number; height: number } }).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } }))
  const x0 = Math.max(0, Math.min(...boxes.map(b => b.x)) - 16), y0 = Math.max(0, Math.min(...boxes.map(b => b.y)) - 16)
  const x1 = Math.max(...boxes.map(b => b.x + b.w)) + 16, y1 = Math.max(...boxes.map(b => b.y + b.h)) + 16
  await page.screenshot({ path: `${OUT}/${name}.png`, clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } })
}

test('menu hover proof: marks and highlight under the pointer, ctx menu and app menu', { timeout: 300_000 }, async () => {
  const home = tempHome()
  const pipe = uniquePipe(home)
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 60_000, minAgentAgeMs: 0, log: () => {} })
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    const shellId = await page.evaluate(async cwd => (await window.tether.request({ t: 'create', kind: 'shell', cwd, name: 'Marcas', start: false })).slot!.slotId, home)
    await page.waitForTimeout(500)
    await page.evaluate(id => window.__tether.openSlot(id), shellId)
    const tab = page.locator(`.tether-tab[data-slot="${shellId}"]`)
    await tab.waitFor()
    const closeMenu = async (): Promise<void> => {
      for (let i = 0; i < 3 && await page.locator('#ctx-menu, #app-menu').count(); i++) await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.getElementById('ctx-menu') && !document.getElementById('app-menu'))
    }

    // ---- ctx menu: hover on a plain row with marks ----
    await tab.click({ button: 'right' })
    await page.waitForSelector('#ctx-menu li')
    await page.mouse.move(1, 1)
    const rowSel = '#ctx-menu > li[data-row-id]:not(.sub):has(> .ctx-slot > kbd)'
    const id = (await page.locator(rowSel).first().getAttribute('data-row-id'))!
    const sel = `#ctx-menu > li[data-row-id="${id}"]`
    const restBg = await bg(page, sel)
    await page.locator(sel).hover()
    assert.equal(await vis(page, `${sel} > .ctx-slot > .ctx-marks`), 'visible', 'marks visible under the pointer')
    assert.equal(await vis(page, `${sel} > .ctx-slot > kbd`), 'hidden', 'shortcut gives way')
    assert.notEqual(await bg(page, sel), restBg, 'the row is highlighted')
    await shoot(page, '1-ctx-hover-row-marks', '#ctx-menu')

    // ---- ctx menu: hover inside a submenu ----
    const group = page.locator('#ctx-menu > li.sub[data-row-id^="group:"]').first()
    const gid = (await group.getAttribute('data-row-id'))!
    await group.hover()
    await page.waitForSelector(`#ctx-menu > li.sub[data-row-id="${gid}"][aria-expanded="true"]`)
    assert.equal(await vis(page, `#ctx-menu > li.sub[data-row-id="${gid}"] > .ctx-slot > .ctx-marks`), 'visible', 'parent marks visible while the pointer is on the parent')
    await shoot(page, '2-ctx-hover-submenu-parent', '#ctx-menu, #ctx-menu ul.submenu')
    const child = page.locator(`#ctx-menu > li.sub[data-row-id="${gid}"] > ul.submenu > li[data-row-id]:has(> .ctx-slot .ctx-mark)`).first()
    const cid = (await child.getAttribute('data-row-id'))!
    await child.hover()
    const csel = `#ctx-menu > li.sub[data-row-id="${gid}"] > ul.submenu > li[data-row-id="${cid}"]`
    assert.equal(await vis(page, `${csel} > .ctx-slot > .ctx-marks`), 'visible', 'child marks visible under the pointer')
    const parentRest = await vis(page, `#ctx-menu > li.sub[data-row-id="${gid}"] > .ctx-slot > .ctx-marks`)
    console.log('parent marks while the pointer is in the submenu:', parentRest)
    await shoot(page, '3-ctx-hover-inside-submenu', '#ctx-menu, #ctx-menu ul.submenu')
    await closeMenu()

    // ---- app menu ----
    await page.click('#btn-menu')
    await page.waitForSelector('#app-menu li')
    await page.mouse.move(1, 1)
    const arow = page.locator('#app-menu > li[data-command="pane.new"]')
    await arow.hover()
    const asel = '#app-menu > li[data-command="pane.new"]'
    const hasMarks = await page.locator(`${asel} > .ctx-slot > .ctx-marks`).count()
    console.log('app-menu pane.new has marks:', hasMarks)
    if (hasMarks) assert.equal(await vis(page, `${asel} > .ctx-slot > .ctx-marks`), 'visible')
    await shoot(page, '4-app-hover-row-marks', '#app-menu')
    const sub = page.locator('#app-menu > li.sub').first()
    await sub.hover()
    await page.waitForSelector('#app-menu > li.sub[aria-expanded="true"]')
    const achild = sub.locator(':scope > ul.submenu > li').first()
    await achild.hover()
    await shoot(page, '5-app-hover-inside-submenu', '#app-menu, #app-menu ul.submenu')
    await closeMenu()
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
