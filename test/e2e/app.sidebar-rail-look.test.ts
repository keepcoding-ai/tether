// E2E of the side bars' rail look (app/renderer/sidebars.ts `iconButton`, styles.css `.sb-icon.open-*`): a closed pad wears
// Phosphor's regular weight, an open one the fill weight; an open sticky is accent blue with a 3px bar on the rail's
// content side, an open float lilac (--float-accent) with the same bar; both at once on one side; each side independent.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
type IconEl = { className: string; querySelector(s: string): { dataset: { icon?: string } } | null }
declare const document: { querySelector(s: string): IconEl | null }
declare const getComputedStyle: (e: unknown, p?: string) => { color: string; backgroundColor: string; content: string; left: string; right: string; width: string }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-sidebar-rail-look-${process.pid}`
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

type Look = { cls: string[]; icon?: string; color: string; bar: string; barBg: string; barLeft: string; barRight: string; barWidth: string }
const look = (page: Page, side: string, pad: string): Promise<Look> => page.evaluate(([side, pad]) => {
  const b = document.querySelector(`#sidebar-${side} .sb-icon[data-pad="${pad}"]`)!
  const be = getComputedStyle(b, '::before')
  return { cls: b.className.split(' ').filter(c => c.startsWith('open-')), icon: b.querySelector('.ph')?.dataset.icon, color: getComputedStyle(b).color,
    bar: be.content, barBg: be.backgroundColor, barLeft: be.left, barRight: be.right, barWidth: be.width }
}, [side, pad])
const BLUE = 'rgb(106, 166, 255)' // --accent (dark theme)
const LILAC = 'rgb(197, 140, 255)' // --float-accent (dark theme)

function closed(l: Look, what: string): void {
  assert.deepEqual(l.cls, [], `${what}: no open class`)
  assert.ok(l.icon && !l.icon.endsWith('-fill'), `${what}: regular weight (${l.icon})`)
  assert.ok(l.bar === 'none' || l.bar === 'normal', `${what}: no edge bar`)
}
function opened(l: Look, slot: 'sticky' | 'float', side: string, what: string): void {
  const c = slot === 'sticky' ? BLUE : LILAC
  assert.deepEqual(l.cls, [`open-${slot}`], `${what}: open-${slot}`)
  assert.ok(l.icon?.endsWith('-fill'), `${what}: fill weight (${l.icon})`)
  assert.equal(l.color, c, `${what}: icon colour`)
  assert.equal(l.barBg, c, `${what}: bar colour`)
  assert.equal(l.barWidth, '3px', `${what}: 3px bar`)
  // The content side: right edge of the left rail, left edge of the right rail.
  assert.equal(side === 'left' ? l.barRight : l.barLeft, '0px', `${what}: bar on the content side`)
}

test('side bar rail: Phosphor regular/fill, sticky blue and float lilac, sides independent', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpBase, 'tether-rail-look-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['explorer', 'browser', 'search', 'computer', 'processes', 'context', 'for-agents'] } }))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await shell(page)

    // ---- closed: regular, no class, no bar ----
    for (const p of [PANEL_PAD, DESK_PAD, GLOBAL_PAD]) closed(await look(page, 'right', p), `closed ${p}`)

    // ---- default (sticky): open blue ----
    await page.evaluate(id => window.__tether.togglePad(id), DESK_PAD)
    opened(await look(page, 'right', DESK_PAD), 'sticky', 'right', 'right sticky')
    closed(await look(page, 'right', GLOBAL_PAD), 'right other')

    // ---- the left side, its own sticky ----
    await page.evaluate(id => window.__tether.movePad(id), PANEL_PAD)
    assert.equal((await page.evaluate(() => window.__tether.sidebars()!)).left.open, PANEL_PAD)
    opened(await look(page, 'left', PANEL_PAD), 'sticky', 'left', 'left sticky')

    // ---- right: a sticky blue and a float lilac at once; left untouched ----
    await page.evaluate(id => window.__tether.setPadMode(id, 'float'), GLOBAL_PAD)
    await page.click(`#sidebar-right .sb-icon[data-pad="${GLOBAL_PAD}"]`)
    const b = await page.evaluate(() => window.__tether.sidebars()!)
    assert.deepEqual([b.right.open, b.right.float], [DESK_PAD, GLOBAL_PAD])
    opened(await look(page, 'right', DESK_PAD), 'sticky', 'right', 'right sticky beside the float')
    opened(await look(page, 'right', GLOBAL_PAD), 'float', 'right', 'right float')
    opened(await look(page, 'left', PANEL_PAD), 'sticky', 'left', 'left sticky, untouched')

    // ---- the left closes; the right keeps both ----
    await page.click(`#sidebar-left .sb-icon[data-pad="${PANEL_PAD}"]`)
    closed(await look(page, 'left', PANEL_PAD), 'left closed')
    opened(await look(page, 'right', GLOBAL_PAD), 'float', 'right', 'right float after the left closed')
    opened(await look(page, 'right', DESK_PAD), 'sticky', 'right', 'right sticky after the left closed')

    // ---- the float closes: back to regular ----
    await page.click(`#sidebar-right .sb-icon[data-pad="${GLOBAL_PAD}"]`)
    closed(await look(page, 'right', GLOBAL_PAD), 'right float closed')
    opened(await look(page, 'right', DESK_PAD), 'sticky', 'right', 'right sticky stays')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const p of daemons) await killOwned(p, { tree: true })
    for (let i = 0; i < 20 && daemons.some(p => pidAlive(p.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) { try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
})
