// E2E of a group shown as an accordion (group-view-rules.ts, group-views.ts, tab-strip.ts), hidden window, private home and
// pipe, real tetherd, PowerShell slots A, B, C, D in one group; A wears an emblem, D is hibernated:
//   1. the group's "⋯" → "Mostrar painéis como" → "Sanfona vertical": one 24 px bar per pane awake (D has none: the moon
//      counts it), stacked, the content right after the open bar; the bars are the tabs' own elements (the same PaneTab,
//      emblem and icon included), and no terminal is mounted for it;
//   2. a click on a closed bar opens that pane, its content moves right after it;
//   3. the palette's "Sanfona horizontal": the closed bars are 24 px columns standing up, the open pane heads its column;
//   4. one order for tabs and bars (dockview's): a bar dragged in the horizontal accordion and one in the vertical one
//      move the panes, and the tabs show that order (D keeps its place after the bars it followed); a reload keeps it;
//   5. a tab dragged in tabs moves the bars of both accordions the same way;
//   6. the view and the order are saved with the desk (`groupViews`) and come back after a reload.
// GROUP_VIEW_SHOTS=<folder> writes a screenshot of each step there.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { clickCtxItem, revealCtxItem } from './ctx-menu-helpers.ts'

type Hooks = {
  connection(): { connected: boolean; pid?: number } | undefined
  panelIds(): string[]
  activate(id: string): void
  activeId(): string | undefined
  runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
  termsMounted(): number
  layout(): { desks: { groupViews?: Record<string, string> }[] }
}
declare const window: { __tether: Hooks }
type Box = { x: number; y: number; width: number; height: number }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-group-view-${process.pid}`
const SHOTS = process.env.GROUP_VIEW_SHOTS
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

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
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await page.setViewportSize({ width: 1400, height: 900 })
  return { app, page }
}

const tab = (id: string): string => `.tether-tab[data-slot="${id}"]`
const bar = (id: string): string => `.dv-tab:has(> ${tab(id)})`
const GROUP = '#dock .desk .dv-groupview'
const shot = async (page: Page, name: string): Promise<void> => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) }) }

async function createShellPanel(page: Page, cwd: string): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go')
  await page.locator('#dlg-new[open]').waitFor({ state: 'hidden' })
  await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
  return (await page.evaluate(() => window.__tether.panelIds())).find(i => !before.includes(i))!
}

/** The group's panes in dockview's order (its tab list), and which of them show (a hibernated one does not). */
async function order(page: Page): Promise<{ all: string[]; shown: string[] }> {
  return page.evaluate(sel => {
    const tabs = Array.from((document as unknown as { querySelectorAll(s: string): ArrayLike<HTMLElement> }).querySelectorAll(`${sel} .dv-tabs-container > .dv-tab`))
    const id = (t: HTMLElement): string => t.querySelector<HTMLElement>('[data-slot]')?.dataset.slot ?? '?'
    return { all: tabs.map(id), shown: tabs.filter(t => getComputedStyle(t).display !== 'none').map(id) }
  }, GROUP)
}

async function box(page: Page, selector: string): Promise<Box> {
  const b = await page.locator(selector).first().boundingBox()
  assert.ok(b, `nothing at ${selector}`)
  return b
}

/** The shown bars sorted by where they stand on screen: by y (vertical) or x (horizontal). */
async function onScreen(page: Page, ids: readonly string[], axis: 'x' | 'y'): Promise<string[]> {
  const at: [string, number][] = []
  for (const id of ids) at.push([id, (await box(page, bar(id)))[axis]])
  return at.sort((a, b) => a[1] - b[1]).map(([id]) => id)
}

async function view(page: Page): Promise<string> {
  return page.evaluate(sel => {
    const c = (document as unknown as { querySelector(s: string): HTMLElement | null }).querySelector(sel)!.classList
    return c.contains('gv-vertical') ? 'vertical' : c.contains('gv-horizontal') ? 'horizontal' : 'tabs'
  }, GROUP)
}

/** The group's "⋯" → "Mostrar painéis como" → the choice. */
async function pickView(page: Page, label: string): Promise<void> {
  await page.locator(`${GROUP} [data-action="pane-menu"]`).first().click()
  await page.waitForSelector('#ctx-menu')
  const parent = page.locator('#ctx-menu > li.sub', { hasText: 'Mostrar painéis como' }).first()
  await parent.hover()
  await page.waitForSelector('#ctx-menu > li.sub[aria-expanded="true"]')
  await page.locator('#ctx-menu ul.submenu li', { hasText: label }).first().click()
  await page.locator('#ctx-menu').waitFor({ state: 'detached' })
}

/** A real mouse drag (HTML5 drag and drop through Chromium) from the middle of `from` to (fx, fy) of `to`. */
async function drag(page: Page, from: string, to: string, fx: number, fy: number): Promise<void> {
  const a = await box(page, from)
  const b = await box(page, to)
  const sx = a.x + a.width / 2, sy = a.y + a.height / 2
  await page.mouse.move(sx, sy)
  await page.mouse.down()
  await page.mouse.move(sx + 6, sy + 6, { steps: 3 })
  await page.mouse.move(b.x + b.width * fx, b.y + b.height * fy, { steps: 15 })
  await sleep(150)
  await page.mouse.up()
  await sleep(300)
}

async function waitOrder(page: Page, want: readonly string[], what: string): Promise<void> {
  try {
    await page.waitForFunction(([sel, w]) => {
      const tabs = Array.from((document as unknown as { querySelectorAll(s: string): ArrayLike<HTMLElement> }).querySelectorAll(`${sel} .dv-tabs-container > .dv-tab [data-slot]`))
      return tabs.map(t => t.dataset.slot).join(' ') === w
    }, [GROUP, want.join(' ')] as const, { timeout: 10_000 })
  } catch { assert.fail(`${what}: order ${JSON.stringify((await order(page)).all)}, wanted ${JSON.stringify(want)}`) }
  // One group still: a drop that made a new group or frame would show the same ids in another order of groups.
  assert.equal(await page.locator(GROUP).count(), 1, `${what}: the desk holds one group`)
}

/** The layout of the bars as the grid placed them: settles once the strip's pass ran (a hidden window lays out late). */
async function waitBars(page: Page, ids: readonly string[], axis: 'x' | 'y'): Promise<void> {
  const deadline = Date.now() + 10_000
  let last: string[] = []
  while (Date.now() < deadline) {
    last = await onScreen(page, ids, axis)
    if (last.join(' ') === ids.join(' ')) return
    await sleep(150)
  }
  const areas = await page.evaluate(sel => {
    const d = document as unknown as { querySelector(s: string): HTMLElement; querySelectorAll(s: string): ArrayLike<HTMLElement> }
    const g = d.querySelector(sel)
    return { cls: g.className, rows: g.style.gridTemplateRows, cols: g.style.gridTemplateColumns, tabs: Array.from(d.querySelectorAll(`${sel} .dv-tabs-container > .dv-tab`)).map(t => `${t.querySelector<HTMLElement>('[data-slot]')?.dataset.slot} ${t.className} ${t.style.gridArea}`) }
  }, GROUP)
  assert.fail(`bars on screen ${JSON.stringify(last)}, wanted ${JSON.stringify(ids)}\n${JSON.stringify(areas, null, 1)}`)
}

async function reload(page: Page, want: string): Promise<void> {
  // The layout is saved a moment after the change.
  // Tabs are stored as an absent key: wait until no group records an accordion view.
  await page.waitForFunction(w => {
    const saved = JSON.stringify(window.__tether.layout().desks.map(d => d.groupViews ?? {}))
    return w === 'tabs' ? !/vertical|horizontal/.test(saved) : saved.includes(w)
  }, want)
  await sleep(1500)
  await page.reload()
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await page.waitForSelector(`${GROUP} .tether-tab`)
  await sleep(800)
}

test('group view: tabs, vertical and horizontal accordion; one order; saved', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-group-view-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['browser', 'web-bridge', 'remote', 'sync', 'computer'] } }))
  const work = mkdtempSync(join(tmpdir(), 'tether-group-view-work-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const A = await createShellPanel(page, work)
    const B = await createShellPanel(page, work)
    const C = await createShellPanel(page, work)
    const D = await createShellPanel(page, work)
    await waitOrder(page, [A, B, C, D], 'four tabs in one group')
    // A wears an emblem (Cliente); D sleeps, so it leaves the strip for the moon.
    await page.click(tab(A), { button: 'right' })
    await (await revealCtxItem(page, 'Emblema…')).click()
    await page.waitForSelector('#ctx-menu li[data-row-id="emblem.none"]')
    await page.locator('#ctx-menu li[role=menuitemcheckbox]', { hasText: 'Cliente' }).click()
    await page.locator('#ctx-menu').waitFor({ state: 'detached' })
    await page.click(tab(D), { button: 'right' })
    await clickCtxItem(page, 'Hibernar guia')
    // The active tab always shows, even asleep: A comes to the front, D leaves for the moon.
    await sleep(500)
    await page.evaluate(id => window.__tether.activate(id), A)
    try {
      await page.waitForFunction(sel => (document as unknown as { querySelector(s: string): HTMLElement | null }).querySelector(sel)?.textContent?.trim() === '1', `${GROUP} .tab-sleep:not([hidden])`, { timeout: 20_000 })
    } catch (e) {
      console.log('DIAG', await page.evaluate(() => { const d = document as unknown as { querySelector(s: string): HTMLElement | null }; return [d.querySelector('.tab-sleep')?.outerHTML, d.querySelector('dialog[open]')?.outerHTML?.slice(0, 600), d.querySelector('#ctx-menu')?.outerHTML?.slice(0, 600)] }))
      if (SHOTS) await page.screenshot({ path: join(SHOTS, 'diag.png') })
      throw e
    }
    await page.waitForFunction(id => window.__tether.activeId() === id, A)
    const chip = `${tab(A)} .emb-chip:not([hidden]):not(.is-letter)`
    await page.waitForSelector(chip)
    assert.deepEqual((await order(page)).shown, [A, B, C], 'D hibernated: out of the strip')
    // The tabs' own elements, marked: the bars must be these very nodes (one identity, never a copy).
    await page.evaluate(() => { for (const t of Array.from((document as unknown as { querySelectorAll(s: string): ArrayLike<HTMLElement & { __mark?: string }> }).querySelectorAll('.tether-tab[data-slot]'))) t.__mark = t.dataset.slot })
    await shot(page, '0-tabs')

    // ---- 1. vertical accordion from the group's menu ----
    console.log('step 1')
    const termsBefore = await page.evaluate(() => window.__tether.termsMounted())
    await pickView(page, 'Sanfona vertical')
    assert.equal(await view(page), 'vertical')
    await waitBars(page, [A, B, C], 'y')
    assert.deepEqual((await order(page)).shown, [A, B, C], 'one bar per pane awake; D has none')
    for (const id of [A, B, C]) {
      const b = await box(page, bar(id))
      assert.ok(Math.abs(b.height - 24) <= 1, `bar ${id} is 24 px tall (${b.height})`)
    }
    const groupBox = await box(page, GROUP)
    assert.ok((await box(page, bar(A))).width > groupBox.width - 4, 'a vertical bar spans the group')
    const content = await box(page, `${GROUP} > .dv-content-container`)
    assert.ok(content.y >= (await box(page, bar(A))).y + 23 && content.y + content.height <= (await box(page, bar(B))).y + 1, 'the content stands right after the open bar')
    assert.ok(content.height > 300, `the open pane takes the room (${content.height})`)
    assert.ok(await page.locator(chip).isVisible(), 'the emblem shows on its bar')
    for (const id of [A, B, C]) assert.ok(await page.locator(`${bar(id)} .tether-tab .kind`).isVisible(), `the icon shows on bar ${id}`)
    assert.equal(await page.locator(`${GROUP} .tab-sleep`).innerText(), '1', 'the moon still counts D')
    assert.equal((await page.locator(`${GROUP} .acc-count`).innerText()).trim(), '3 painéis')
    assert.ok(await page.locator(`${GROUP} .tab-act.add`).isVisible(), 'the group\'s "+" shows')
    assert.ok(await page.locator(`${GROUP} [data-action="pane-menu"]`).first().isVisible(), 'the group\'s "⋯" shows')
    const same = await page.evaluate(() => Array.from((document as unknown as { querySelectorAll(s: string): ArrayLike<HTMLElement & { __mark?: string }> }).querySelectorAll('.dv-groupview.gv-vertical .dv-tab > .tether-tab[data-slot]')).every(t => t.__mark === t.dataset.slot))
    assert.ok(same, 'the bars are the tabs\' own elements')
    // The bar's "⋯" opens the pane's menu.
    await page.hover(bar(B))
    await page.locator(`${bar(B)} .tab-menu`).click()
    await page.waitForSelector('#ctx-menu')
    await page.keyboard.press('Escape')
    await page.locator('#ctx-menu').waitFor({ state: 'detached' })
    assert.ok(await page.evaluate(() => window.__tether.termsMounted()) <= termsBefore, 'no terminal mounted for the accordion')
    await shot(page, '1-vertical')

    // ---- 2. a click on a bar opens its pane ----
    console.log('step 2')
    await page.click(`${bar(C)} .tether-tab .text`)
    await page.waitForFunction(id => window.__tether.activeId() === id, C)
    await page.waitForFunction(([sel, c]) => {
      const q = (s: string): HTMLElement => (document as unknown as { querySelector(s: string): HTMLElement }).querySelector(s)
      return q(`${sel} > .dv-content-container`).getBoundingClientRect().y >= q(c).getBoundingClientRect().bottom - 1
    }, [GROUP, bar(C)] as const)
    assert.ok((await box(page, `${GROUP} > .dv-content-container`)).y > (await box(page, bar(B))).y, 'the content moved after the bar clicked')
    await shot(page, '2-open-c')

    // ---- 3. horizontal accordion from the palette's command ----
    console.log('step 3')
    assert.equal(await page.evaluate(() => window.__tether.runCommand('group.view-horizontal')), 'ran')
    await page.waitForFunction(sel => (document as unknown as { querySelector(s: string): HTMLElement }).querySelector(sel).classList.contains('gv-horizontal'), GROUP)
    await waitBars(page, [A, B, C], 'x')
    for (const id of [A, B]) {
      const b = await box(page, bar(id))
      assert.ok(Math.abs(b.width - 24) <= 1, `closed bar ${id} is a 24 px column (${b.width})`)
      assert.ok(b.height > 300, `closed bar ${id} stands the group's height (${b.height})`)
    }
    assert.ok(await page.locator(chip).isVisible(), 'the emblem shows on the standing bar')
    assert.ok((await box(page, bar(C))).width > 60, 'the open pane heads its column with its tab')
    await shot(page, '3-horizontal')

    // ---- 4. one order: drag a bar (horizontal, then vertical); the tabs show it; a reload keeps it ----
    console.log('step 4')
    // Drops land away from the desk's outer edges: there the desk takes a dragged tab as a new frame (desk.ts zoneAt).
    // The open pane's tab (C) to the left half of B's bar (the second column): A, C, B (D after B: it followed them).
    await drag(page, bar(C), bar(B), 0.3, 0.5)
    await waitOrder(page, [A, C, B, D], 'a bar dragged in the horizontal accordion')
    await waitBars(page, [A, C, B], 'x')
    await shot(page, '4a-horizontal-dragged')
    await pickView(page, 'Sanfona vertical')
    await waitBars(page, [A, C, B], 'y')
    // B opened, then its bar dragged onto the top half of A's: B, A, C.
    await page.click(`${bar(B)} .tether-tab .text`)
    await page.waitForFunction(id => window.__tether.activeId() === id, B)
    await sleep(300)
    await drag(page, bar(B), bar(A), 0.5, 0.25)
    await waitOrder(page, [B, A, C, D], 'a bar dragged in the vertical accordion')
    await waitBars(page, [B, A, C], 'y')
    await shot(page, '4b-vertical-dragged')
    await pickView(page, 'Guias')
    assert.equal(await view(page), 'tabs')
    await waitBars(page, [B, A, C], 'x')
    assert.deepEqual((await order(page)).shown, [B, A, C], 'the tabs show the order the bars took')
    await reload(page, 'tabs')
    await waitOrder(page, [B, A, C, D], 'the order after a reload')
    assert.equal(await view(page), 'tabs')
    await shot(page, '4c-tabs-reloaded')

    // ---- 5. a tab dragged in tabs moves the bars of both accordions ----
    console.log('step 5')
    await page.evaluate(id => window.__tether.activate(id), C)
    await page.waitForFunction(id => window.__tether.activeId() === id, C)
    // C to the left half of A: B, C, A.
    await drag(page, bar(C), bar(A), 0.3, 0.5)
    await waitOrder(page, [B, C, A, D], 'a tab dragged in tabs')
    await pickView(page, 'Sanfona vertical')
    await waitBars(page, [B, C, A], 'y')
    await pickView(page, 'Sanfona horizontal')
    await waitBars(page, [B, C, A], 'x')
    await shot(page, '5-horizontal-after-tab-drag')

    // ---- 6. saved: the view and the order come back after a reload ----
    console.log('step 6')
    await reload(page, '"horizontal"')
    await page.waitForFunction(sel => (document as unknown as { querySelector(s: string): HTMLElement | null }).querySelector(sel)?.classList.contains('gv-horizontal') === true, GROUP)
    await waitOrder(page, [B, C, A, D], 'the order after the second reload')
    await waitBars(page, [B, C, A], 'x')
    assert.deepEqual((await order(page)).shown, [B, C, A], 'D still has no bar after the reload')
    assert.ok(await page.locator(chip).isVisible(), 'the emblem is back on its bar')
    await shot(page, '6-reloaded')
  } finally {
    console.log('teardown')
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (const dir of [home, work]) for (let i = 0; i < 5; i++) {
      try { rmSync(dir, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
