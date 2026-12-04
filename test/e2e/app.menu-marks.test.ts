// E2E of the marks on the rows of a surface's menu (menu manifesto, "Construção 1: o menu"), on the tab menu of a shell pane
// (never started): a tetherd in this process on a private home and pipe, the real app on the same pipe, hidden window.
//   1. the slot on the right of a row shows the shortcut at rest and the marks under the pointer, and the menu keeps its width;
//   2. a mark is an edit: the menu stays open in place; a star takes the row up to the quick rows, a pin adds it to the strip,
//      a hide moves it under "Ocultos ›"; a mark on a row of an open submenu keeps that submenu open;
//   3. the marks hold when the menu opens again, and after the app starts again;
//   4. a hidden group's name under "Ocultos ›" takes the group's marks, runs nothing, and its hide brings the group back.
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
import { ctxRows } from './ctx-menu-helpers.ts'

type Hooks = { openSlot(id: string): Promise<void> }
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<{ slot?: { slotId: string } }> } }
declare const document: { getElementById(id: string): unknown }
declare function getComputedStyle(e: unknown): { visibility: string }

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

/** The top-level rows of the open menu that take marks, as action ids (the close block left out: it takes only the pin). */
const markableIds = (page: Page): Promise<string[]> => page.locator('#ctx-menu > li[data-row-id]:not(.sub):has(> .ctx-slot button[data-mark="star"])').evaluateAll(lis => lis.map(li => (li as unknown as { dataset: { rowId: string } }).dataset.rowId))
const row = (page: Page, id: string) => page.locator(`#ctx-menu > li[data-row-id="${id}"]`)
const mark = (page: Page, id: string, m: 'hide' | 'pin' | 'star') => page.locator(`#ctx-menu li[data-row-id="${id}"] > .ctx-slot button[data-mark="${m}"]`)
/** Clicks a mark of a row as the person does: the pointer on the row first (at rest the marks are hidden). */
async function clickMark(page: Page, id: string, m: 'hide' | 'pin' | 'star'): Promise<void> {
  await page.locator(`#ctx-menu li[data-row-id="${id}"]`).first().hover()
  await mark(page, id, m).click()
}
const visibility = (page: Page, selector: string): Promise<string> => page.locator(selector).first().evaluate(e => getComputedStyle(e).visibility)

test('menu marks: shortcut at rest, marks on hover, marking edits in place and persists', { timeout: 300_000 }, async () => {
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
    const tab = (p: Page) => p.locator(`.tether-tab[data-slot="${shellId}"]`)
    await tab(page).waitFor()
    const openMenu = async (p: Page): Promise<void> => {
      await tab(p).click({ button: 'right' })
      await p.waitForSelector('#ctx-menu li')
      await p.mouse.move(1, 1) // the pointer off the menu: every row at rest
    }
    // Esc backs out of an open submenu first, then closes the menu.
    const closeMenu = async (p: Page): Promise<void> => {
      for (let i = 0; i < 3 && await p.locator('#ctx-menu').count(); i++) await p.keyboard.press('Escape')
      await p.waitForFunction(() => !document.getElementById('ctx-menu'))
    }

    // ---- 1. the slot: the shortcut at rest, the marks on hover; the width does not move ----
    await openMenu(page)
    const ids = await markableIds(page)
    assert.ok(ids.length >= 3, `the tab menu has rows that take marks (${ids.join(' | ')})`)
    const withKey = page.locator('#ctx-menu > li:has(> .ctx-slot > kbd)').first()
    assert.equal(await withKey.count(), 1, 'a row with a shortcut takes marks too')
    const keyId = (await withKey.getAttribute('data-row-id'))!
    const sel = `#ctx-menu > li[data-row-id="${keyId}"] > .ctx-slot`
    assert.equal(await visibility(page, `${sel} > kbd`), 'visible', 'at rest the shortcut shows')
    assert.equal(await visibility(page, `${sel} > .ctx-marks`), 'hidden', 'at rest the marks do not')
    const before = (await page.locator('#ctx-menu').boundingBox())!
    await row(page, keyId).hover()
    assert.equal(await visibility(page, `${sel} > kbd`), 'hidden', 'on hover the shortcut gives way')
    assert.equal(await visibility(page, `${sel} > .ctx-marks`), 'visible', 'on hover the marks show')
    assert.deepEqual(await page.locator('#ctx-menu').boundingBox(), before, 'hovering changes neither the size nor the place of the menu')
    // The close block (Fechar last) takes only the pin; the rows the tree adds take none; a group row takes the three.
    const last = page.locator('#ctx-menu > li:last-child')
    assert.match((await last.getAttribute('data-row-id')) ?? '', /^(tab|pane)\.close$/, 'a close row is the last row')
    assert.deepEqual(await last.locator('.ctx-mark').evaluateAll(bs => bs.map(b => (b as unknown as { dataset: { mark: string } }).dataset.mark)), ['pin'], 'the close takes only the pin')
    assert.equal(await page.locator('#ctx-menu > li[data-row-id="menu.quick-actions"] .ctx-mark').count(), 0, '"Ações rápidas…" takes no mark')
    const group = page.locator('#ctx-menu > li.sub[data-row-id^="group:"]').first()
    assert.equal(await group.count(), 1, 'the tab menu has a group')
    assert.equal(await group.locator(':scope > .ctx-slot .ctx-mark').count(), 3, 'a group row takes the three marks')

    // ---- 2. a mark is an edit: the menu stays open in place ----
    // Not the first row: a star must visibly take the row up.
    const [starId, pinId, hideId] = ids.filter(id => id !== keyId && id !== ids[0]).reverse() as [string, string, string]
    assert.ok(hideId, `three rows to mark (${ids.join(' | ')})`)
    const at = (await page.locator('#ctx-menu').boundingBox())!
    await clickMark(page, starId, 'star')
    await page.waitForFunction(id => (document as unknown as { querySelector(s: string): { dataset: { rowId?: string } } | null }).querySelector('#ctx-menu > li.sep + li')?.dataset.rowId === id, starId)
    assert.equal(await page.locator('#ctx-menu').count(), 1, 'the menu is still open after a star')
    const after = (await page.locator('#ctx-menu').boundingBox())!
    assert.deepEqual([after.x, after.y], [at.x, at.y], 'in the same place')
    assert.equal(await mark(page, starId, 'star').getAttribute('aria-pressed'), 'true', 'the star reads on')

    const pinLabel = (await ctxRows(page, `#ctx-menu > li[data-row-id="${pinId}"]`))[0]!.trim()
    await clickMark(page, pinId, 'pin')
    await page.locator(`#ctx-menu .ctx-pins button[aria-label="${pinLabel}"]`).waitFor()
    assert.equal(await page.locator('#ctx-menu .ctx-pins-hint').count(), 0, 'the strip has a pin, not the hint')
    assert.equal(await row(page, pinId).count(), 1, 'a pin takes the row from nowhere')

    await clickMark(page, hideId, 'hide')
    await row(page, 'menu.hidden').waitFor()
    assert.equal(await row(page, hideId).count(), 0, 'the hidden row left the body')
    assert.equal(await page.locator(`#ctx-menu > li[data-row-id="menu.hidden"] > ul.submenu > li[data-row-id="${hideId}"]`).count(), 1, 'and reposes under "Ocultos ›"')

    // A mark on a row of an open submenu keeps it open.
    const groupId = (await group.getAttribute('data-row-id'))!
    await group.hover()
    await page.waitForSelector(`#ctx-menu > li.sub[data-row-id="${groupId}"][aria-expanded="true"]`)
    const child = page.locator(`#ctx-menu > li.sub[data-row-id="${groupId}"] > ul.submenu > li[data-row-id]:has(> .ctx-slot button[data-mark="pin"])`).first()
    const childId = (await child.getAttribute('data-row-id'))!
    await child.hover()
    await child.locator(':scope > .ctx-slot button[data-mark="pin"]').click()
    await page.waitForFunction(id => (document as unknown as { querySelector(s: string): { getAttribute(a: string): string | null } | null }).querySelector(`#ctx-menu li[data-row-id="${id}"] > .ctx-slot button[data-mark="pin"]`)?.getAttribute('aria-pressed') === 'true', childId)
    assert.equal(await page.locator(`#ctx-menu > li.sub[data-row-id="${groupId}"][aria-expanded="true"]`).count(), 1, 'the open submenu is still open')

    // Focus stays on the marked row of the submenu: the first Esc leaves the submenu, the menu is still open.
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('#ctx-menu').count(), 1, 'Esc in the submenu leaves the menu open')
    await closeMenu(page)

    // ---- 3. the marks hold: the menu opened again, and the app started again ----
    const check = async (p: Page, when: string): Promise<void> => {
      await openMenu(p)
      assert.equal(await p.locator('#ctx-menu > li.sep + li').first().getAttribute('data-row-id'), starId, `${when}: the starred row is the first quick row`)
      assert.equal(await p.locator(`#ctx-menu .ctx-pins button[aria-label="${pinLabel}"]`).count(), 1, `${when}: the pin is in the strip`)
      assert.equal(await p.locator(`#ctx-menu > li[data-row-id="menu.hidden"] > ul.submenu > li[data-row-id="${hideId}"]`).count(), 1, `${when}: the hidden row is under "Ocultos ›"`)
      await closeMenu(p)
    }
    await check(page, 'opened again')
    await killElectron(app, root)
    app = undefined
    ;({ app, page } = await launch(home, pipe))
    await page.evaluate(id => window.__tether.openSlot(id), shellId).catch(() => {})
    await tab(page).waitFor()
    await check(page, 'after a restart')

    // ---- 4. a hidden group comes back from "Ocultos ›": its name there takes the group's marks ----
    await openMenu(page)
    await clickMark(page, groupId, 'hide')
    const hiddenGroup = page.locator(`#ctx-menu > li[data-row-id="menu.hidden"] > ul.submenu > li[data-row-id="${groupId}"]`)
    await hiddenGroup.waitFor({ state: 'attached' })
    assert.equal(await page.locator(`#ctx-menu > li.sub[data-row-id="${groupId}"]`).count(), 0, 'the hidden group left the body')
    assert.equal(await hiddenGroup.locator(':scope > .ctx-slot .ctx-mark').count(), 3, 'its name under "Ocultos ›" takes the three marks')
    assert.equal(await hiddenGroup.locator(':scope > .ctx-slot button[data-mark="hide"]').getAttribute('aria-pressed'), 'true', 'the hide reads on')
    await row(page, 'menu.hidden').hover()
    await page.waitForSelector('#ctx-menu > li[data-row-id="menu.hidden"][aria-expanded="true"]')
    await hiddenGroup.click({ position: { x: 20, y: 8 } })
    assert.equal(await page.locator('#ctx-menu').count(), 1, 'a click on the name runs nothing: the menu stays open')
    await hiddenGroup.hover()
    await hiddenGroup.locator(':scope > .ctx-slot button[data-mark="hide"]').click()
    await page.locator(`#ctx-menu > li.sub[data-row-id="${groupId}"]`).waitFor()
    assert.equal(await page.locator(`#ctx-menu li[data-row-id="menu.hidden"] li[data-row-id="${groupId}"]`).count(), 0, 'the group is back in the body')
    await closeMenu(page)
    // A click on the row, off the marks, is a pick: it runs and closes the menu ("Ações rápidas…" runs the editor's door).
    await openMenu(page)
    await row(page, 'menu.quick-actions').click({ position: { x: 20, y: 8 } })
    await page.waitForFunction(() => !document.getElementById('ctx-menu'))
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
