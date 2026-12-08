// E2E of reordering the icons of a side bar's strip (app/renderer/sidebar-reorder.ts): a drag, a short press that is still a
// click, a drop outside that cancels, Alt+ArrowUp/Down, the strip's "Restaurar ordem padrão" and the order surviving a restart.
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
declare const document: { querySelector(s: string): El | null; elementFromPoint(x: number, y: number): El | null; activeElement: { dataset: { pad?: string } } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const artifacts = join(root, 'test', 'e2e', 'artifacts')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-sidebar-reorder-${process.pid}`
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

const strip = (page: Page): Promise<string[]> => page.evaluate(() => window.__tether.sidebars()!.right.strip)
const ICON = (id: string): string => `#sidebar-right .sb-icon[data-pad="${id}"]`
const center = async (page: Page, sel: string): Promise<{ x: number; y: number }> => {
  const r = await page.evaluate(sel => { const b = document.querySelector(sel)!.getBoundingClientRect(); return { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 } }, sel)
  return r
}
async function savedOrder(home: string): Promise<boolean> {
  for (let i = 0; i < 40; i++) {
    const f = join(home, 'layout.json')
    if (existsSync(f) && readFileSync(f, 'utf8').includes('"order"')) return true
    await sleep(250)
  }
  return false
}

test('strip order: drag, click, cancel, Alt+arrows, reset, and it persists', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpBase, 'tether-reorder-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['explorer', 'browser', 'search', 'computer', 'processes', 'context', 'for-agents'] } }))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await shell(page)
    const initial = await strip(page)
    assert.ok(initial.length >= 3, `three pads on the right: ${initial}`)
    const [a, b, c] = initial as [string, string, string]

    // ---- a press with under 4px of movement is a click: the pad opens ----
    let p = await center(page, ICON(a))
    await page.mouse.move(p.x, p.y)
    await page.mouse.down()
    await page.mouse.move(p.x, p.y + 2)
    await page.mouse.up()
    assert.equal((await page.evaluate(() => window.__tether.sidebars()!.right.open)), a, 'a short press opens the pad')
    await page.evaluate(id => window.__tether.togglePad(id), a)
    assert.deepEqual(await strip(page), initial, 'a click does not reorder')

    // ---- a drag of the first icon below the last one; the gap and the line show while it lasts; no toggle on release ----
    p = await center(page, ICON(a))
    const last = await center(page, ICON(c))
    await page.mouse.move(p.x, p.y)
    await page.mouse.down()
    await page.mouse.move(p.x, p.y + 10, { steps: 3 })
    await page.mouse.move(last.x, last.y + 15, { steps: 6 })
    assert.equal(await page.$$eval('#sidebar-right .sb-drop-line:not([hidden])', l => l.length), 1, 'the accent line marks the landing place')
    assert.equal(await page.$$eval('#sidebar-right .sb-icon.sb-dragging', l => l.length), 1)
    await page.mouse.up()
    assert.deepEqual(await strip(page), [b, c, a].concat(initial.slice(3)), 'moved to the end of the three')
    assert.equal(await page.evaluate(() => window.__tether.sidebars()!.right.open), undefined, 'the release after a drag is not a click')
    assert.equal(await page.$$eval('#sidebar-right .sb-drop-line, #sidebar-right .sb-dragging', l => l.length), 0, 'the gesture leaves nothing behind')

    // ---- dropping outside the strip cancels ----
    const before = await strip(page)
    p = await center(page, ICON(b))
    const dock = await page.evaluate(() => { const r = document.querySelector('#dock')!.getBoundingClientRect(); return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 } })
    await page.mouse.move(p.x, p.y)
    await page.mouse.down()
    await page.mouse.move(p.x - 20, p.y + 30, { steps: 3 })
    await page.mouse.move(dock.x, dock.y, { steps: 6 })
    await page.mouse.up()
    assert.deepEqual(await strip(page), before, 'a drop outside the strip changes nothing')

    // ---- Alt+ArrowUp / Alt+ArrowDown move one place and keep the focus ----
    await page.focus(ICON(a))
    await page.keyboard.press('Alt+ArrowUp')
    assert.deepEqual((await strip(page)).slice(0, 3), [b, a, c])
    assert.equal(await page.evaluate(() => document.activeElement.dataset.pad), a, 'the icon keeps the keyboard')
    await page.keyboard.press('Alt+ArrowDown')
    assert.deepEqual((await strip(page)).slice(0, 3), [b, c, a])
    await page.keyboard.press('Alt+ArrowDown')
    assert.deepEqual((await strip(page)).slice(0, 3), [b, c, a], 'the last one stays')

    // ---- the strip's menu restores the default order ----
    const empty = await page.evaluate(() => { const r = document.querySelector('#sidebar-right .sb-strip')!.getBoundingClientRect(); return { x: (r.left + r.right) / 2, y: r.bottom - 150 } })
    await page.mouse.click(empty.x, empty.y, { button: 'right' })
    await page.click('text=Restaurar ordem padrão')
    assert.deepEqual(await strip(page), initial, 'default order again')

    // ---- it persists: move, wait for the save, restart the app ----
    await page.focus(ICON(c))
    await page.keyboard.press('Alt+ArrowUp')
    const moved = await strip(page)
    assert.deepEqual(moved.slice(0, 3), [a, c, b])
    assert.ok(await savedOrder(home), 'layout.json holds the order')
    await killElectron(app, root).catch(() => {})
    ;({ app, page } = await launch(home))
    await shell(page)
    assert.deepEqual(await strip(page), moved, 'the order came back')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const p of daemons) await killOwned(p, { tree: true })
    for (let i = 0; i < 20 && daemons.some(p => pidAlive(p.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) { try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
})
