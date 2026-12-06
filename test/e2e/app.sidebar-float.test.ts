// E2E of the sticky and float pads (app/renderer/sidebars.ts, sidebar-rules.ts) with the frame pads only (hidden window,
// private home/pipe, real tetherd, CLAUDE* stripped):
//   - factory default: no mode stored, every pad opens sticky (a column, as before);
//   - a float opens over the side's sticky (on top at a point both cover, taking no room from the desks); the sticky stays;
//   - a pointer down outside the float closes it, one inside it or anywhere on the other side does not; Esc closes it; the icon toggles it;
//   - the other side (a sticky on the left) is untouched by everything on the right;
//   - each pad keeps its own width: the float's sash resizes and stores it, it comes back after close/open, and the sticky's
//     width is its own; modes and widths are saved in layout.json.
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
const pipe = `\\\\.\\pipe\\tether-sidebar-float-${process.pid}`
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
const rect = (page: Page, sel: string) => page.evaluate(s => { const r = document.querySelector(s)!.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width } }, sel)
const floatSel = `#pads .pad.floating.shown[data-pad="${GLOBAL_PAD}"]`
/** The float just opened has taken the keyboard (the pad focuses its content a frame after opening). */
const settled = (page: Page) => page.waitForFunction(s => !!(document as unknown as { activeElement: El | null }).activeElement?.closest(s), floatSel)

test('sticky and float pads: float over sticky, closes on outside pointer and Esc, widths per pad', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(artifacts, { recursive: true })
  const home = mkdtempSync(join(tmpBase, 'tether-float-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['explorer', 'browser', 'search', 'computer', 'processes', 'context', 'for-agents'] } }))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await shell(page)

    // ---- factory default: sticky ----
    let b = await bars(page)
    assert.deepEqual(b.modes, {}, 'no mode stored')
    assert.deepEqual(b.right.strip, [PANEL_PAD, DESK_PAD, GLOBAL_PAD])
    await page.click(`#sidebar-right .sb-icon[data-pad="${GLOBAL_PAD}"]`)
    b = await bars(page)
    assert.deepEqual([b.right.open, b.right.float], [GLOBAL_PAD, undefined], 'with no mode stored the pad opens sticky')
    assert.ok(b.right.slot > 0, 'the sticky takes its column')
    await page.click(`#sidebar-right .sb-icon[data-pad="${GLOBAL_PAD}"]`)
    assert.equal((await bars(page)).right.open, undefined)

    // ---- the other side: a sticky on the left ----
    await page.evaluate(id => window.__tether.movePad(id), PANEL_PAD)
    b = await bars(page)
    assert.equal(b.left.open, PANEL_PAD)
    const left = b.left

    // ---- a float over the right sticky ----
    await page.evaluate(id => window.__tether.togglePad(id), DESK_PAD)
    const slotBefore = (await bars(page)).right.slot
    await page.evaluate(id => window.__tether.setPadMode(id, 'float'), GLOBAL_PAD)
    await page.click(`#sidebar-right .sb-icon[data-pad="${GLOBAL_PAD}"]`)
    b = await bars(page)
    assert.deepEqual([b.right.open, b.right.float], [DESK_PAD, GLOBAL_PAD], 'sticky and float open at once on the right')
    assert.equal(b.right.slot, slotBefore, 'the float takes no room from the desks')
    assert.deepEqual(b.left, left, 'the left side is untouched')
    const fr = await rect(page, floatSel)
    const onTop = await page.evaluate(([s, x, y]) => !!document.elementFromPoint(x as number, y as number)?.closest(s as string), [floatSel, fr.right - 40, (fr.top + fr.bottom) / 2])
    assert.ok(onTop, 'the float is drawn over the sticky')
    await page.screenshot({ path: join(artifacts, 'sidebar-float-open.png') })

    // ---- inside keeps it, outside closes it ----
    await page.mouse.click(fr.right - 40, (fr.top + fr.bottom) / 2)
    await sleep(150)
    assert.equal((await bars(page)).right.float, GLOBAL_PAD, 'a pointer down inside the float keeps it')
    // The sides are independent: the left sticky's content and the left strip's icon leave the right float open.
    const lp = await rect(page, `#pads .pad.shown[data-side="left"]`)
    await page.mouse.click(lp.left + lp.width / 2, (lp.top + lp.bottom) / 2)
    await sleep(150)
    assert.equal((await bars(page)).right.float, GLOBAL_PAD, 'a pointer down in the left pad keeps the right float')
    await page.click(`#sidebar-left .sb-icon[data-pad="${PANEL_PAD}"]`)
    b = await bars(page)
    assert.deepEqual([b.left.open, b.right.float], [undefined, GLOBAL_PAD], 'the left icon closes the left sticky and keeps the right float')
    await page.click(`#sidebar-left .sb-icon[data-pad="${PANEL_PAD}"]`)
    b = await bars(page)
    assert.deepEqual([b.left.open, b.right.float, b.right.open], [PANEL_PAD, GLOBAL_PAD, DESK_PAD])
    const dock = await rect(page, '#dock')
    await page.mouse.click(dock.left + dock.width / 2, (dock.top + dock.bottom) / 2)
    await page.waitForFunction(() => window.__tether.sidebars()!.right.float === undefined)
    b = await bars(page)
    assert.equal(b.right.open, DESK_PAD, 'the sticky stays')
    assert.deepEqual(b.left, left, 'the left side is untouched')

    // ---- the icon toggles it; Esc closes it ----
    await page.click(`#sidebar-right .sb-icon[data-pad="${GLOBAL_PAD}"]`)
    assert.equal((await bars(page)).right.float, GLOBAL_PAD)
    await page.click(`#sidebar-right .sb-icon[data-pad="${GLOBAL_PAD}"]`)
    assert.equal((await bars(page)).right.float, undefined, 'the icon toggles the float closed')
    await page.click(`#sidebar-right .sb-icon[data-pad="${GLOBAL_PAD}"]`)
    await settled(page)
    // Esc with the keyboard in the float (its empty frame's blank panel, which would otherwise take Esc to cancel).
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => window.__tether.sidebars()!.right.float === undefined)
    assert.equal((await bars(page)).right.open, DESK_PAD)

    // ---- opening a sticky closes the side's float ----
    await page.click(`#sidebar-right .sb-icon[data-pad="${GLOBAL_PAD}"]`)
    await page.click(`#sidebar-right .sb-icon[data-pad="${DESK_PAD}"]`) // the sticky closes; the float stays (its own side's icons)
    b = await bars(page)
    assert.deepEqual([b.right.open, b.right.float], [undefined, GLOBAL_PAD])
    await page.click(`#sidebar-right .sb-icon[data-pad="${DESK_PAD}"]`)
    b = await bars(page)
    assert.deepEqual([b.right.open, b.right.float], [DESK_PAD, undefined], 'opening a sticky closes the float')
    assert.deepEqual(b.left, left, 'the left side is untouched')

    // ---- widths per pad ----
    await page.click(`#sidebar-right .sb-icon[data-pad="${GLOBAL_PAD}"]`)
    const w0 = (await rect(page, floatSel)).width
    const sash = await rect(page, '.pad-float-sash[data-side="right"]')
    const sx = sash.left + sash.width / 2, sy = (sash.top + sash.bottom) / 2
    await page.mouse.move(sx, sy)
    await page.mouse.down()
    await page.mouse.move(sx - 30, sy, { steps: 3 })
    await page.mouse.move(sx - 80, sy, { steps: 3 })
    await page.mouse.up()
    b = await bars(page)
    const wf = b.widths[GLOBAL_PAD]!
    assert.ok(Math.abs(wf - (w0 + 80)) <= 2, `the float's sash stores its width (${w0} + 80 ≈ ${wf})`)
    assert.equal(b.right.float, GLOBAL_PAD, 'resizing by the sash keeps the float open')
    assert.ok(Math.abs((await rect(page, floatSel)).width - wf) <= 1)
    assert.equal(b.widths[DESK_PAD], undefined, 'the sticky\'s width is untouched')
    await settled(page)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => window.__tether.sidebars()!.right.float === undefined)
    // The sticky's own width, by its sash.
    const ss = await rect(page, '#sidebar-right .sb-sash')
    const tx = ss.left + ss.width / 2, ty = (ss.top + ss.bottom) / 2
    await page.mouse.move(tx, ty)
    await page.mouse.down()
    await page.mouse.move(tx + 40, ty, { steps: 3 })
    await page.mouse.up()
    b = await bars(page)
    const ws = b.widths[DESK_PAD]!
    assert.ok(ws > 0 && Math.abs(ws - wf) > 20, `the sticky has its own width (${ws}) apart from the float's (${wf})`)
    // Close and open the float again: its width comes back.
    await page.click(`#sidebar-right .sb-icon[data-pad="${GLOBAL_PAD}"]`)
    assert.ok(Math.abs((await rect(page, floatSel)).width - wf) <= 1, 'the float opens again at its own width')
    assert.equal((await bars(page)).widths[GLOBAL_PAD], wf)
    assert.deepEqual((await bars(page)).left, left, 'the left side is untouched')
    await page.screenshot({ path: join(artifacts, 'sidebar-float-wide.png') })

    // ---- saved: modes and widths, never an open float ----
    for (let i = 0; i < 40; i++) {
      const raw = existsSync(join(home, 'layout.json')) ? readFileSync(join(home, 'layout.json'), 'utf8') : '{}'
      const saved = JSON.parse(raw) as { sidebars?: { modes?: Record<string, string>; widths?: Record<string, number>; right?: { float?: string } } }
      if (saved.sidebars?.modes?.[GLOBAL_PAD] === 'float' && saved.sidebars.widths?.[GLOBAL_PAD] === wf && saved.sidebars.widths?.[DESK_PAD] === ws) {
        assert.equal(saved.sidebars.right?.float, undefined, 'an open float is not saved')
        break
      }
      await sleep(100)
      assert.ok(i < 39, 'layout.json has the modes and the widths')
    }
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const p of daemons) await killOwned(p, { tree: true })
    for (let i = 0; i < 20 && daemons.some(p => pidAlive(p.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) { try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
})
