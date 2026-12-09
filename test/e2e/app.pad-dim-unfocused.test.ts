// E2E of the dim (ui.dimUnfocused) against a float pad (hidden window, private home/pipe, real tetherd, shells only):
//   1. a float pad stays clear and above the dim when the keyboard leaves it for a desk pane (the float stays open: only a
//      pointer down outside closes it), while the desk's unfocused frames keep their veil;
//   2. the global pad opened as a float over almost the whole window, in a fullscreen window, over three desk frames of
//      which two wear the veil: no dark band shows on the pad's body (a row of pixels across the desk frames' borders
//      keeps the pad's own clear colour, sampled while the pad held the keyboard).
// Screenshots in <atrium>/.tmp/pad-dim.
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
const pipe = `\\\\.\\pipe\\tether-pad-dim-${process.pid}`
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

/** The veil (the pane group's ::after) of every group of the float and of the visible desk's frames. */
const veils = (page: Page) => page.evaluate(([float, desk]) => {
  const of = (sel: string) => [...document.querySelectorAll(`${sel} .dv-groupview`)].map(g => Number(getComputedStyle(g, '::after').opacity))
  return { float: of(float!), desk: of(desk!) }
}, [FLOAT, DESK_FRAMES])

/** The keyboard goes to the first desk frame's terminal, as Ctrl+K or a pane taking the focus does: no pointer, so the float stays open. */
async function keyboardToDesk(page: Page): Promise<void> {
  await page.evaluate(sel => document.querySelector(sel)!.querySelector('.xterm-helper-textarea')!.focus(), DESK_FRAMES)
  await page.waitForFunction(sel => !!document.activeElement?.closest(sel) && !document.activeElement?.closest('#pads'), DESK_FRAMES)
  await sleep(400) // the veil fades over --motion-fast
}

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

test('dim of unfocused panes: the float pad stays clear and above it, no dark band over a full-window global pad', { timeout: 300_000 }, async () => {
  mkdirSync(shots, { recursive: true })
  const home = mkdtempSync(join(tmpBase, 'tether-paddim-'))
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

    // Three desk frames side by side.
    const a = await shell(page)
    await page.evaluate(id => window.__tether.openSlot(id), a)
    await running(page, a)
    for (const n of [2, 3]) {
      page.evaluate(id => window.__tether.duplicate(id, 'right', 'desk'), a).catch(() => {})
      await page.waitForFunction(n => window.__tether.panelIds().length === n, n, { timeout: 20_000 })
    }
    await page.waitForFunction(sel => document.querySelectorAll(sel).length === 3, DESK_FRAMES)

    // The global pad as a float, with a shell in it.
    await page.evaluate(id => window.__tether.setPadMode(id, 'float'), GLOBAL_PAD)
    await page.click(`#sidebar-right .sb-icon[data-pad="${GLOBAL_PAD}"]`)
    await page.waitForSelector(FLOAT)
    const p = await shell(page)
    await page.evaluate(([id, pad]) => window.__tether.openSlotInPad(id!, pad!), [p, GLOBAL_PAD])
    await running(page, p)
    await page.waitForFunction(sel => !!document.activeElement?.closest(sel), FLOAT)
    await sleep(400)

    // ---- 1. the float keeps clear and on top when the keyboard leaves it ----
    let v = await veils(page)
    assert.ok(v.float.length > 0 && v.float.every(o => o === 0), `the float holds the keyboard: clear (${v.float})`)
    await keyboardToDesk(page)
    assert.equal((await page.evaluate(() => window.__tether.sidebars()))?.right.float, GLOBAL_PAD, 'the float stays open (no pointer outside)')
    v = await veils(page)
    assert.deepEqual(v.desk.filter(o => o > 0.05).length, 2, `the desk's two other frames wear the veil (${v.desk})`)
    assert.ok(v.float.every(o => o === 0), `the float stays clear with the keyboard on the desk (veils ${v.float})`)
    const onTop = await page.evaluate(sel => { const r = document.querySelector(sel)!.getBoundingClientRect(); return !!document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)?.closest(sel) }, FLOAT)
    assert.ok(onTop, 'the float is drawn over the desks')
    await page.screenshot({ path: join(shots, 'float-keyboard-on-desk.png') })

    // ---- 2. the global pad over almost the whole window, fullscreen: no dark band on it ----
    await page.locator(`${FLOAT} .xterm-helper-textarea`).focus()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setFullScreen(true))
    await sleep(1200)
    const sash = await page.evaluate(() => { const r = document.querySelector('.pad-float-sash[data-side="right"]')!.getBoundingClientRect(); return { x: r.left + r.width / 2, y: (r.top + r.bottom) / 2 } })
    await page.mouse.move(sash.x, sash.y)
    await page.mouse.down()
    await page.mouse.move(sash.x - 200, sash.y, { steps: 3 })
    await page.mouse.move(60, sash.y, { steps: 5 })
    await page.mouse.up()
    await sleep(600)
    await page.locator(`${FLOAT} .xterm-helper-textarea`).focus()
    await page.waitForFunction(sel => !!document.activeElement?.closest(sel), FLOAT)
    await sleep(400)
    const geo = await page.evaluate(([float, desk]) => {
      const body = document.querySelector(float!)!.querySelector('.dv-content-container')!.getBoundingClientRect()
      return { body: { left: body.left, right: body.right, top: body.top, bottom: body.bottom }, borders: [...document.querySelectorAll(desk!)].map(f => f.getBoundingClientRect().right) }
    }, [FLOAT, DESK_FRAMES])
    const crossed = geo.borders.filter(x => x > geo.body.left + 20 && x < geo.body.right - 20)
    assert.ok(crossed.length >= 2, `the pad's body spans the desk frames' borders (${geo.borders} in ${geo.body.left}..${geo.body.right})`)
    // A row low in the terminal (empty lines), inside the body's edges.
    const y = Math.round(geo.body.bottom - 60), x0 = Math.ceil(geo.body.left + 12), x1 = Math.floor(geo.body.right - 12)
    const clear = await pixelRow(app, y, x0, x1)
    const ref = clear[Math.floor(clear.length / 2)]!
    assert.ok(clear.every(c => dist(c, ref) <= 3), 'the pad body is one colour while it holds the keyboard')
    await keyboardToDesk(page)
    v = await veils(page)
    assert.deepEqual(v.desk.filter(o => o > 0.05).length, 2, `the desk's two other frames wear the veil under the pad (${v.desk})`)
    await page.screenshot({ path: join(shots, 'global-pad-fullscreen.png') })
    const row = await pixelRow(app, y, x0, x1)
    const dark = row.map((c, i) => ({ x: x0 + i, c })).filter(s => dist(s.c, ref) > 3)
    assert.equal(dark.length, 0, `no dark band on the pad (clear ${ref}; off at ${dark.length} px, first ${JSON.stringify(dark.slice(0, 3))})`)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) { try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
})
