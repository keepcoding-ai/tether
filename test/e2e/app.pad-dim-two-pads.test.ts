// E2E of the dim (ui.dimUnfocused) with TWO pads open on the right side (hidden window, private home/pipe, real tetherd,
// shells only): the pane's pad (push-pin) sticky, then the global pad as a float widened over the desks, holding the
// keyboard. The sticky pad's frame is unfocused and wears the veil; that veil must stay inside the sticky pad, under the
// float: a row of pixels across the float's body keeps one clear colour where it covers the sticky pad (the dark band the
// person saw), and again after the sticky pad closes. Screenshots in <atrium>/.tmp/pad-dim.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  slots(): SlotState[]
  connection(): { connected: boolean; pid?: number } | undefined
  openSlot(id: string): void
  panelIds(): string[]
  duplicate(slotId: string, direction: string, level?: string): void
  sidebars(): { right: { open?: string; float?: string } } | undefined
  setPadMode(id: string, mode: 'sticky' | 'float'): void
  togglePad(id: string): void
  openSlotInPad(slotId: string, padId: string): void
}
type R = { left: number; right: number; top: number; bottom: number; width: number; height: number }
type El = { getBoundingClientRect(): R; closest(s: string): El | null; querySelector(s: string): El | null; querySelectorAll(s: string): ArrayLike<El> & Iterable<El>; classList: { contains(c: string): boolean }; focus(): void }
declare const window: { __tether: Hooks; tether: { request(body: unknown): Promise<{ t: string; slot?: SlotState }> } }
declare const document: { querySelector(s: string): El | null; querySelectorAll(s: string): ArrayLike<El> & Iterable<El>; elementFromPoint(x: number, y: number): El | null; activeElement: El | null }
declare const getComputedStyle: (el: El, pseudo?: string) => { opacity: string }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-pad-dim2-${process.pid}`
const atriumTmp = resolve(root, '..', '..', '.tmp')
const tmpBase = existsSync(atriumTmp) ? atriumTmp : tmpdir()
const shots = process.env.TETHER_SHOTS ?? join(atriumTmp, 'pad-dim')
const GLOBAL_PAD = 'frame-pads.global'
const FLOAT = `#pads .pad.floating.shown[data-pad="${GLOBAL_PAD}"]`
const DESK_FRAMES = '.desk-layer:not(.inactive) .frame:has(> .frame-dock)'

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } }

async function shell(page: Page): Promise<string> {
  const reply = await page.evaluate(cwd => window.tether.request({ t: 'create', kind: 'shell', cwd, start: true }), root)
  assert.equal(reply.t, 'ok')
  return reply.slot!.slotId
}
const running = (page: Page, id: string) => page.waitForFunction(id => window.__tether.slots().find(s => s.slotId === id)?.status === 'running', id, { timeout: 20_000 })

/** One row of the window's pixels (CSS px), as "r,g,b" per CSS x from `x0` to `x1`. */
async function pixelRow(app: ElectronApplication, y: number, x0: number, x1: number): Promise<string[]> {
  return app.evaluate(async ({ BrowserWindow }, [y, x0, x1]) => {
    const w = BrowserWindow.getAllWindows()[0]!
    const img = await w.webContents.capturePage()
    const size = img.getSize(), bm = img.toBitmap(), sf = size.width / w.getContentBounds().width
    const out: string[] = []
    for (let x = x0!; x <= x1!; x++) { const i = (Math.round(y! * sf) * size.width + Math.round(x * sf)) * 4; out.push(`${bm[i + 2]},${bm[i + 1]},${bm[i]}`) }
    return out
  }, [y, x0, x1])
}
const dist = (a: string, b: string): number => { const p = a.split(',').map(Number), q = b.split(',').map(Number); return Math.max(...p.map((v, i) => Math.abs(v - q[i]!))) }

const PANEL_PAD = 'frame-pads.panel'
const STICKY = `#pads .pad.shown:not(.floating)[data-pad="${PANEL_PAD}"]`

test('dim with two pads: the sticky pad\'s veil stays under the float pad over it', { timeout: 300_000 }, async () => {
  mkdirSync(shots, { recursive: true })
  const home = mkdtempSync(join(tmpBase, 'tether-paddim2-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['explorer', 'browser', 'search', 'computer', 'processes', 'context', 'for-agents'] }, theme: 'dark', ui: { dimUnfocused: true, dimLevel: 'strong' } }))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) env[k] = v
    env.TETHER_PIPE = pipe
    env.TETHER_HOME = home
    env.TETHER_E2E_HIDDEN = '1'
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page = await app.firstWindow()
    page.setDefaultTimeout(10_000)
    page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 900))

    // Three desk frames side by side, the keyboard on the middle one.
    const a = await shell(page)
    await page.evaluate(id => window.__tether.openSlot(id), a)
    await running(page, a)
    for (const n of [2, 3]) {
      page.evaluate(id => window.__tether.duplicate(id, 'right', 'desk'), a).catch(() => {})
      await page.waitForFunction(n => window.__tether.panelIds().length === n, n, { timeout: 20_000 })
    }
    await page.waitForFunction(sel => document.querySelectorAll(sel).length === 3, DESK_FRAMES)
    await page.evaluate(sel => document.querySelectorAll(sel)[1]!.querySelector('.xterm-helper-textarea')!.focus(), DESK_FRAMES)

    // The pane's pad, sticky (the default), with a shell in it.
    await page.click(`#sidebar-right .sb-icon[data-pad="${PANEL_PAD}"]`)
    await page.waitForSelector(STICKY)
    const s = await shell(page)
    await page.evaluate(([id, pad]) => window.__tether.openSlotInPad(id!, pad!), [s, PANEL_PAD])
    await running(page, s)

    // The global pad as a float over the sticky one, with a shell, widened over the desks.
    await page.evaluate(id => window.__tether.setPadMode(id, 'float'), GLOBAL_PAD)
    await page.click(`#sidebar-right .sb-icon[data-pad="${GLOBAL_PAD}"]`)
    await page.waitForSelector(FLOAT)
    const g = await shell(page)
    await page.evaluate(([id, pad]) => window.__tether.openSlotInPad(id!, pad!), [g, GLOBAL_PAD])
    await running(page, g)
    const sash = await page.evaluate(() => { const r = document.querySelector('.pad-float-sash[data-side="right"]')!.getBoundingClientRect(); return { x: r.left + r.width / 2, y: (r.top + r.bottom) / 2 } })
    await page.mouse.move(sash.x, sash.y)
    await page.mouse.down()
    await page.mouse.move(sash.x - 100, sash.y, { steps: 3 })
    await page.mouse.move(500, sash.y, { steps: 5 })
    await page.mouse.up()
    await sleep(600)
    await page.locator(`${FLOAT} .xterm-helper-textarea`).focus()
    await page.waitForFunction(sel => !!document.activeElement?.closest(sel), FLOAT)
    await sleep(400) // the veil fades over --motion-fast

    const geo = await page.evaluate(([float, sticky]) => {
      const b = document.querySelector(float!)!.querySelector('.dv-content-container')!.getBoundingClientRect()
      const st = document.querySelector(sticky!)!.getBoundingClientRect()
      const veil = [...document.querySelectorAll(`${sticky} .dv-groupview`)].map(g => Number(getComputedStyle(g, '::after').opacity))
      return { body: { left: b.left, right: b.right, bottom: b.bottom }, sticky: { left: st.left, right: st.right }, veil }
    }, [FLOAT, STICKY])
    assert.ok(geo.veil.some(o => o > 0.05), `the sticky pad's frame is unfocused and wears the veil (${geo.veil})`)
    assert.ok(geo.sticky.left > geo.body.left + 40 && geo.sticky.left < geo.body.right - 40, `the float's body covers the sticky pad's left edge (${JSON.stringify(geo)})`)
    // A row low in the float's terminal (empty lines), inside the body's edges: one colour, across the sticky pad's edge.
    const y = Math.round(geo.body.bottom - 60), x0 = Math.ceil(geo.body.left + 12), x1 = Math.floor(geo.body.right - 12)
    const band = (row: string[]) => { const ref = row[Math.floor((geo.sticky.left - 30 - x0))]!; const off = row.map((c, i) => ({ x: x0 + i, c })).filter(p => dist(p.c, ref) > 3); return { ref, off } }
    await page.screenshot({ path: join(shots, 'two-pads-both.png') })
    let r = band(await pixelRow(app, y, x0, x1))
    assert.equal(r.off.length, 0, `no dark band on the float over the sticky pad (float ${r.ref}; off at ${r.off.length} px, first ${JSON.stringify(r.off.slice(0, 3))}, sticky at ${Math.round(geo.sticky.left)}..${Math.round(geo.sticky.right)})`)

    // The sticky pad closes: the float stays one colour.
    await page.evaluate(id => window.__tether.togglePad(id), PANEL_PAD)
    await page.waitForFunction(sel => !document.querySelector(sel), STICKY)
    await page.locator(`${FLOAT} .xterm-helper-textarea`).focus()
    await sleep(600)
    await page.screenshot({ path: join(shots, 'two-pads-sticky-closed.png') })
    r = band(await pixelRow(app, y, x0, x1))
    assert.equal(r.off.length, 0, `no band on the float once the sticky pad closed (float ${r.ref}; off at ${r.off.length} px, first ${JSON.stringify(r.off.slice(0, 3))})`)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) { try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
})
