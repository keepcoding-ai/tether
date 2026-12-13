// E2E of the "Abrir ou fechar" commands of the capsule's places (Regency, Workbench, Browser): not in front, they open,
// bring forward and focus; in front, they go back to the desk AND the pane the person was in, with the keyboard in it.
// A tetherd in this process on a private home and pipe (channels and efforts on its door) and the real app, hidden window:
//   1. desk X (second of the queue) with three shells, the MIDDLE one active (neither the first nor the last made);
//   2. X/Y -> Workbench -> Workbench: back to X/Y with the focus in Y, the Workbench's pane still there;
//   3. X/Y -> Workbench -> Regency -> Regency: back to X/Y, not the Workbench;
//   4. the same by REAL key presses on keys of a user keybindings.json (a held key toggles once);
//   5. the Workbench's capsule pill twice: still in front (pills never toggle);
//   6. the palette, opened and typed for real, lists the four toggles with their groups (screenshot paleta.png).
// Run alone: the build is remade.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { emitChanges } from '../../extensions/efforts/daemon.ts'
import type { EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { registerEffortVerbs } from '../../extensions/efforts/daemon/verbs.ts'
import { EXT_ID } from '../../extensions/efforts/manifest.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  activeDesk(): string
  activeId(): string | undefined
  activate(id: string): void
  createDesk(side: 'before' | 'after'): string
  switchDesk(id: string): void
  desks(): { id: string; name: string; panes: string[] }[]
  keyTable(): { keys: string; command: string; where: string[]; source: string }[]
  runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
  palette(): { open: boolean; mode?: string; shown: string[]; input: string }
  ext: Record<string, Record<string, unknown>>
}
type El = { closest(s: string): El | null; getAttribute(n: string): string | null }
declare const window: { __tether: Hooks }
declare const document: { activeElement: El | null; querySelector(s: string): El | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const SHOTS = process.env.TOGGLE_PLACES_SHOTS_DIR ?? 'C:/atrium/.tmp/tether-toggle-places'
const REGENCY_DESK = 'regency.main'
const REGENCY_PANE = 'regency:main'
const WORKBENCH = 'efforts:workbench'
const CMD_REGENCY = 'desk.system.regency.main'
const CMD_BENCH = 'efforts.open-workbench'
const CMD_BROWSER = 'desk.system.browser.desk'
const CMD_DRAWER = 'drawer.toggle'
// Free in the default table (shortcuts.ts has no F7/F8 binding) and in the native menu; Ctrl+Shift keeps them clear of PSReadLine and the OS.
const KEY_BENCH = 'Control+Shift+F7'
const KEY_REGENCY = 'Control+Shift+F8'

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
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer ${m.type()}: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1500, 900) })
  return { app, page }
}

/** A PowerShell in the active desk through the chooser; returns its pane id. */
async function createShell(page: Page, cwd: string): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go') // two steps: the click selects, the button opens
  await page.waitForFunction(() => !document.querySelector('#dlg-new[open]'))
  await page.waitForFunction(b => window.__tether.panelIds().some(id => !b.includes(id)), before)
  const added = (await page.evaluate(() => window.__tether.panelIds())).filter(id => !before.includes(id))
  assert.equal(added.length, 1, 'one pane was added')
  return added[0]!
}

test('toggle places: Regency, Workbench and Browser open, and again go back to the desk and pane the person was in', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['regency', 'efforts'] } })) // both are off until the settings turn them on
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()

  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, channelOf: () => undefined, door, log: m => logs.push(m) })
  const chApi = door.apiFor('channels', own)
  own.add(chApi.delivery.enable())
  const api: ChannelsApi = { slots: chApi.slots, attention: chApi.attention, delivery: chApi.delivery, events: chApi.events, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  for (const d of registerChannelRequests(chApi, Promise.resolve(ch))) own.add(d)
  const doorApi = door.apiFor(EXT_ID, own)
  const store = openEffortsStore({ io: fsIo, home })
  await store.ready
  const ctx: EffortsCtx = { store, slots: doorApi.slots, channels: () => Promise.resolve(ch), log: m => logs.push(m) }
  own.add({ dispose: emitChanges({ events: doorApi.events, log: m => logs.push(m) }, ctx) })
  for (const d of registerEffortVerbs({ verbs: doorApi.verbs, log: m => logs.push(m) }, Promise.resolve(ctx))) own.add(d)
  for (const d of registerEffortRequests(doorApi, Promise.resolve(ctx))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    // The user's keybindings file, as the app reads it at startup (<home>/keybindings.json: a list of { key, command, where }).
    const where = ['window', 'terminal', 'note']
    writeFileSync(join(home, 'keybindings.json'), JSON.stringify([
      { key: 'ctrl+shift+f7', command: CMD_BENCH, where },
      { key: 'ctrl+shift+f8', command: CMD_REGENCY, where },
    ]))

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.regency?.model === 'function' && typeof window.__tether.ext?.efforts?.request === 'function')
    const until = async (what: string, fn: () => Promise<boolean>, ms = 15_000): Promise<void> => {
      const end = Date.now() + ms
      while (Date.now() < end) { if (await fn()) return; await page.waitForTimeout(100) }
      throw new Error(`timeout: ${what}`)
    }
    type Now = { desk: string; active: string | undefined; focus: string; hasBench: boolean }
    // `focus`: where document.activeElement sits: the Regency, the Workbench, a shell pane (its slot id) or elsewhere.
    const now = (): Promise<Now> => page.evaluate(() => {
      const el = document.activeElement
      const slot = el?.closest('.panel')?.getAttribute('data-slot-id')
      return {
        desk: window.__tether.activeDesk(),
        active: window.__tether.activeId(),
        focus: el?.closest('.rg') ? 'regency' : el?.closest('.ef-wb') ? 'workbench' : slot ?? 'other',
        hasBench: window.__tether.panelIds().includes('efforts:workbench'),
      }
    })
    /** Waits for the state, then for it to hold on three more polls (a second move after the first one would show). */
    const expectAt = async (what: string, want: Partial<Now>): Promise<void> => {
      const ok = async (): Promise<boolean> => { const n = await now(); return Object.entries(want).every(([k, v]) => n[k as keyof Now] === v) }
      await until(what, ok).catch(async e => { throw new Error(`${(e as Error).message}: wanted ${JSON.stringify(want)}, now ${JSON.stringify(await now())}`) })
      for (let i = 0; i < 3; i++) { await page.waitForTimeout(100); assert.ok(await ok(), `${what}: it moved on; now ${JSON.stringify(await now())}`) }
    }
    const run = async (id: string): Promise<void> => { assert.equal(await page.evaluate(i => window.__tether.runCommand(i), id), 'ran', `${id} ran`) }

    console.log('step 1: desk X (second of the queue) with three shells, the middle one active')
    const firstDesk = (await page.evaluate(() => window.__tether.desks()))[0]!.id
    const deskX = await page.evaluate(() => window.__tether.createDesk('after'))
    await page.evaluate(d => window.__tether.switchDesk(d), deskX)
    await until('desk X is active', async () => (await page.evaluate(() => window.__tether.activeDesk())) === deskX)
    assert.notEqual(deskX, firstDesk, 'X is not the first desk')
    const shells: string[] = []
    for (let n = 0; n < 3; n++) shells.push(await createShell(page, root))
    const y = shells[1]! // not the last one made, which is what the desk activates by itself
    await page.evaluate(id => window.__tether.activate(id), y)
    await page.locator(`.panel[data-slot-id="${y}"] .panel-term`).click()
    const atY: Partial<Now> = { desk: deskX, active: y, focus: y }
    await expectAt('1: X/Y is where the person is', atY)

    console.log('step 2: X/Y -> Workbench -> Workbench')
    await run(CMD_BENCH)
    await expectAt('2: the Workbench in front and focused', { active: WORKBENCH, focus: 'workbench', hasBench: true })
    await run(CMD_BENCH)
    await expectAt('2: back to X/Y with the focus in Y', atY)
    assert.ok((await now()).hasBench, '2: the Workbench pane still exists')

    console.log('step 3: X/Y -> Workbench -> Regency -> Regency')
    await run(CMD_BENCH)
    await expectAt('3: Workbench', { active: WORKBENCH, focus: 'workbench' })
    await run(CMD_REGENCY)
    await expectAt('3: Regency', { desk: REGENCY_DESK, active: REGENCY_PANE, focus: 'regency' })
    await run(CMD_REGENCY)
    await expectAt('3: back to X/Y, not the Workbench', atY)

    console.log('step 4: real key presses')
    await until('4: the user bindings are in force', () => page.evaluate(([b, r]) => {
      const t = window.__tether.keyTable()
      return t.some(x => x.command === b && x.keys === 'ctrl+shift+f7' && x.source === 'user') && t.some(x => x.command === r && x.keys === 'ctrl+shift+f8' && x.source === 'user')
    }, [CMD_BENCH, CMD_REGENCY]))
    await page.keyboard.press(KEY_BENCH)
    await expectAt('4: Workbench by key', { active: WORKBENCH, focus: 'workbench' })
    await page.keyboard.press(KEY_BENCH)
    await expectAt('4: back to X/Y by the same key, focus in Y', atY)
    await page.keyboard.press(KEY_REGENCY)
    await expectAt('4: Regency by key', { desk: REGENCY_DESK, active: REGENCY_PANE, focus: 'regency' })
    await page.keyboard.press(KEY_REGENCY)
    await expectAt('4: back to X/Y by the Regency key', atY)
    // A held key: the second `down` of F7 without an `up` is a keydown with repeat=true; it must toggle only once.
    await page.keyboard.down('Control'); await page.keyboard.down('Shift')
    await page.keyboard.down('F7')
    await expectAt('4: the held key opened the Workbench', { active: WORKBENCH, focus: 'workbench' })
    await page.keyboard.down('F7')
    await page.keyboard.down('F7')
    await expectAt('4: the repeats did not toggle it back', { active: WORKBENCH, focus: 'workbench' })
    await page.keyboard.up('F7'); await page.keyboard.up('Shift'); await page.keyboard.up('Control')
    await expectAt('4: still the Workbench after the release', { active: WORKBENCH, focus: 'workbench' })
    await page.keyboard.press(KEY_BENCH)
    await expectAt('4: a new press goes back', atY)

    console.log('step 5: the Workbench pill does not toggle')
    await run(CMD_BENCH)
    await expectAt('5: Workbench', { active: WORKBENCH, focus: 'workbench' })
    const pill = '#desk-switch .seg.sys[data-system="efforts.workbench"]'
    await page.click(pill)
    await expectAt('5: first click', { active: WORKBENCH, focus: 'workbench' })
    await page.click(pill)
    await expectAt('5: second click: still in front', { active: WORKBENCH, focus: 'workbench' })

    console.log('step 6: the palette lists the toggles')
    await page.keyboard.press('Control+Shift+P')
    await page.waitForFunction(() => window.__tether.palette().open)
    await page.keyboard.type('abrir ou fechar')
    const wanted: [string, string, string][] = [
      [CMD_REGENCY, 'Abrir ou fechar a Regência', 'Regência'],
      [CMD_BENCH, 'Abrir ou fechar a Bancada', 'Bancada'],
      [CMD_BROWSER, 'Abrir ou fechar o Navegador', 'Navegador'],
      [CMD_DRAWER, 'Abrir ou fechar a gaveta padrão', 'Gaveta'],
    ]
    await page.waitForFunction(ids => ids.every(id => window.__tether.palette().shown.includes(id)), wanted.map(w => w[0]!))
    for (const [id, title, group] of wanted) {
      const row = page.locator(`#palette-list .pal-item[data-command="${id}"]`)
      assert.equal(await row.locator('.pal-title').innerText(), title, `6: title of ${id}`)
      assert.equal(await row.locator('.pal-group').innerText(), group, `6: group of ${id}`)
    }
    // All four rows must sit inside the list's visible box for the picture to show them.
    const list = (await page.locator('#palette-list').boundingBox())!
    for (const [id] of wanted) {
      const box = (await page.locator(`#palette-list .pal-item[data-command="${id}"]`).boundingBox())!
      assert.ok(box.y >= list.y - 1 && box.y + box.height <= list.y + list.height + 1, `6: ${id} is inside the visible list (scrolled out: choose a narrower query)`)
    }
    await page.screenshot({ path: join(SHOTS, 'paleta.png') })
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !window.__tether.palette().open)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    ch.dispose()
    await door.delivery.flush().catch(() => {})
    own.dispose()
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    await removeHome(home)
  }
})
