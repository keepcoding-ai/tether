// E2E of a pad's dock pin (app/renderer/pad-dock.ts, sidebars.ts dockItem): the last pin of every pad's bar, before "⋯" and
// X, in the core's bar and in a frames pad's tab strip; a click flips Fixa / Flutua, the icon shows the state (accent when
// docked), and the gear's Fixa|Flutua and the pin stay in step both ways; the pad's menu lists the row.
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
const pipe = `\\\\.\\pipe\\tether-pad-dock-${process.pid}`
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
const MENU = '.sb-gear-menu[data-side="right"]'
/** Which buttons of a row's Fixa|Flutua are lit. */
const lit = (page: Page, row: string): Promise<string[]> => page.$$eval(`${MENU} ${row} .sgm-seg button.sel`, bs => bs.map(b => (b as unknown as { dataset: { mode: string } }).dataset.mode))
const padRow = (id: string): string => `.sgm-pad[data-pad="${id}"]`


const SHOWN = '#pads > .pad.shown'
/** The pin of the dock row in the shown pad's bar (the core's or the frames pad's tab strip), and what the e2e reads of it. */
const dockPin = (page: Page): Promise<{ icon: string; title: string; last: boolean; accent: boolean } | undefined> => page.evaluate(sel => {
  type E = { matches(s: string): boolean; nextElementSibling: E | null; title: string; querySelector(s: string): E | null; getAttribute(n: string): string | null }
  const d = document as unknown as { querySelector(s: string): E | null; querySelectorAll(s: string): E[] }
  const w = window as unknown as { getComputedStyle(e: E): { color: string } }
  const pad = d.querySelector(sel)
  if (!pad) return undefined
  const acts = [...(pad as unknown as { querySelectorAll(s: string): Iterable<E> }).querySelectorAll('.ab-act')]
  const pin = acts.find(a => !!a.querySelector('.ph[data-icon^="pad-"]'))
  if (!pin) return undefined
  const svg = pin.querySelector('.ph')!
  // The last pin: no other pin after it before the "⋯".
  let n = pin.nextElementSibling, last = true
  while (n && !n.matches('.pad-more')) { if (n.matches('.ab-act')) last = false; n = n.nextElementSibling }
  // The accent: the icon's own color, not the one it inherits from the button.
  return { icon: svg.getAttribute('data-icon')!, title: pin.title, last, accent: w.getComputedStyle(svg).color !== w.getComputedStyle(pin).color }
}, SHOWN)

async function dockFlow(page: Page, padId: string, label: string): Promise<void> {
  await page.evaluate(id => window.__tether.togglePad(id), padId)
  await page.waitForFunction(id => window.__tether.sidebars()!.right.open === id, padId)
  // Not pinned by default: the bar has no dock pin until the person pins the row from the pad's menu. The frames pads
  // share the pane header's marks, so once one pad pinned it the next ones already show it.
  const hosted = await page.evaluate(sel => !!(document as unknown as { querySelector(s: string): unknown }).querySelector(`${sel}.tabs-hosted`), SHOWN)
  const shared = hosted && !!(await dockPin(page))
  if (!shared) assert.equal(await dockPin(page), undefined, `${label}: no dock pin by default`)
  if (!shared) {
    if (hosted) await page.click(`${SHOWN} .ab-act[data-id="group:pad:${padId}"]`)
    // The icon's right button has its own surface (pad-icon); the bar's marks are written from the header's "⋯".
    else await page.click(`${SHOWN} .action-bar > .pad-more`)
    const dockRow = page.locator('#ctx-menu li[data-row-id="pad.dock"]')
    await dockRow.waitFor({ state: 'visible' })
    await dockRow.hover()
    await dockRow.locator('.ctx-mark[data-mark="pin"]').click()
    await page.keyboard.press('Escape')
    await page.waitForFunction(sel => !!(document as unknown as { querySelector(s: string): unknown }).querySelector(sel), `${SHOWN} .ab-act > .ph[data-icon^="pad-"]`)
  }
  let pin = await dockPin(page)
  assert.ok(pin, `${label}: the dock pin is in the bar once pinned`)
  assert.equal(pin.icon, 'pad-docked', `${label}: docked face`)
  assert.match(pin.title, /^Fixo: clique para deixar flutuar/)
  assert.ok(pin.last, `${label}: the last pin, right before "⋯"`)
  assert.ok(pin.accent, `${label}: the docked icon wears the accent color`)
  console.log(`${label}: ${hosted ? 'the tab strip is the bar' : 'the core bar'}`)
  await page.screenshot({ path: join(artifacts, `pad-dock-${label}.png`) })

  // ---- the click floats it, open, as the float; the icon shows the new state ----
  await page.locator(`${SHOWN} .ab-act:has(> .ph[data-icon="pad-docked"])`).click()
  await page.waitForFunction(id => window.__tether.sidebars()!.right.float === id, padId)
  assert.deepEqual((await bars(page)).modes, { [padId]: 'float' })
  await page.waitForFunction(sel => !!(document as unknown as { querySelector(s: string): unknown }).querySelector(sel), `${SHOWN} .ab-act > .ph[data-icon="pad-floating"]`)
  pin = await dockPin(page)
  assert.equal(pin!.icon, 'pad-floating')
  assert.match(pin!.title, /^Flutuando: clique para fixar/)
  assert.ok(!pin!.accent, `${label}: the floating icon wears the plain color`)

  // ---- the gear shows the same value, and its Fixa docks the pad and turns the pin back ----
  await page.click('#sidebar-right .sb-gear')
  await page.waitForSelector(MENU)
  assert.deepEqual(await lit(page, padRow(padId)), ['float'], `${label}: the gear sees the pin's change`)
  await page.click(`${MENU} ${padRow(padId)} button[data-mode="sticky"]`)
  await page.keyboard.press('Escape')
  await page.waitForSelector(MENU, { state: 'detached' })
  // The pointer down on the gear closed the float (it is out of the float); the pad opens again, docked.
  if ((await bars(page)).right.open !== padId) await page.evaluate(id => window.__tether.togglePad(id), padId)
  await page.waitForFunction(id => window.__tether.sidebars()!.right.open === id, padId)
  await page.waitForFunction(sel => !!(document as unknown as { querySelector(s: string): unknown }).querySelector(sel), `${SHOWN} .ab-act > .ph[data-icon="pad-docked"]`)
  assert.deepEqual((await bars(page)).modes, {}, `${label}: docked again`)

  // ---- the pad's menu (right-click on its icon) lists the row ----
  await page.click(`#sidebar-right .sb-icon[data-pad="${padId}"]`, { button: 'right' })
  await page.locator('#ctx-menu li[data-row-id="pad.dock"]').waitFor({ state: 'visible' })
  assert.match(await page.locator('#ctx-menu li[data-row-id="pad.dock"]').innerText(), /Deixar flutuar/)
  await page.keyboard.press('Escape')
  await page.evaluate(id => window.__tether.togglePad(id), padId)
}

test('dock pin: pinned from the menu, last pin of the pad bar, flips Fixa/Flutua, in step with the gear', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(artifacts, { recursive: true })
  const home = mkdtempSync(join(tmpBase, 'tether-dock-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['explorer', 'browser', 'search', 'computer', 'processes', 'for-agents'] } }))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await shell(page)
    const right = (await bars(page)).right.strip
    console.log(`right strip: ${right.join(', ')}`)
    assert.ok(right.includes(GLOBAL_PAD) && right.includes(DESK_PAD), 'the frames pads are on the right')
    for (const id of right) await dockFlow(page, id, id)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const p of daemons) await killOwned(p, { tree: true })
    for (let i = 0; i < 20 && daemons.some(p => pidAlive(p.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) { try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
})
