// E2E of the extensions' switch against the real tetherd on a private home/pipe, hidden window. A builtin is always on,
// so the cases that turn something off use `default` extensions (app/shared/ext-product.ts):
//   - channels and explorer: the switches turn them off for the next start (settings.json `extensions.disabled`); after
//     the restart the channel's pane stands in its place as "extensão desligada" (its id and params untouched in the
//     layout, also after a change the person makes is saved), the commands, ≡ items and test hooks are gone; the
//     placeholder's "Abrir Extensões" leads to the switch; on and restarted again, the pane is the channel, with its line;
//   - quick-open off; soul off and on; keybindings-screen (a builtin) in `disabled` still works, like keybindings.json;
//   - levels: the screen with no choices, on brings the requirement, off blocks the dependent, a narrow panel (pictures
//     only with EXT_TOGGLE_SHOTS=<dir>). It proves the app only: the tetherd may live through the restarts.
// Every kill goes through test/kill.ts (pid + creation time).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright-core'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import { parseSettings } from '../../app/shared/settings-file.ts'
import { claim, findProcesses, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { FAKE_SOUL_CMD } from './browser-kit.ts'
import { menuCommandCount } from './menu-helpers.ts'

type SavedPanel = { id: string; contentComponent: string; tabComponent: string; params?: Record<string, unknown> }
type Hooks = {
  connection(): { connected: boolean; pid?: number } | undefined
  layout(): { desks: { frames: { views: Record<string, { panels: Record<string, SavedPanel> }> } }[] }
  runCommand(id: string): Promise<string>
  commands(): { id: string }[]
  ext: Record<string, Record<string, unknown>>
  notes?: () => { id: string; path: string; text: string }[]
  openNote?: (path: string) => Promise<void>
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const pipe = `\\\\.\\pipe\\tether-ext-toggle-${process.pid}`
const daemonMain = join(root, 'src', 'daemon', 'main.ts')

// Off in every case only to keep the test out of the person's machine: computer registers a real global shortcut
// (Ctrl+Alt+Esc), and web-bridge's main side polls the fixed port where the person's own bridge daemon listens.
const isolated = ['computer', 'web-bridge']
/** Writes settings.json with `isolated` and `ids` off. */
const disable = (home: string, ...ids: string[]): void => writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: [...isolated, ...ids] } }))

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

async function launch(home: string, extraEnv: Record<string, string> = {}): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = { ...extraEnv }
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !(k in extraEnv)) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

/** Every pane of the saved layout.json (all desks). */
function savedPanes(home: string): SavedPanel[] {
  try {
    const file = JSON.parse(readFileSync(join(home, 'layout.json'), 'utf8')) as ReturnType<Hooks['layout']>
    return file.desks.flatMap(d => Object.values(d.frames.views).flatMap(v => Object.values(v.panels)))
  } catch { return [] }
}
// The product writes flat keys ("extensions.disabled") and reads both forms; read the file the way the product does.
const settings = (home: string): Record<string, unknown> => parseSettings(readFileSync(join(home, 'settings.json'), 'utf8')).value
const choices = (home: string): { enabled?: string[]; disabled?: string[] } => (settings(home).extensions ?? {}) as { enabled?: string[]; disabled?: string[] }
const disabled = (home: string): unknown => choices(home).disabled

async function waitFor(what: string, check: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) { if (check()) return; await sleep(100) }
  assert.fail(`timed out: ${what}`)
}

test('app channels and explorer extensions: off → restart → placeholder keeps the pane; on → restart → the channel is back', async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-ext-toggle-'))
  disable(home)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    // ---------- 1. a channel in the layout; the switches turn the extensions off ----------
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await page.waitForFunction(() => typeof window.__tether.ext.channels?.open === 'function' && typeof window.__tether.ext.explorer?.explorer === 'function')
    const channelId = await page.evaluate(async () => {
      const w = window as unknown as { tether: { request(r: unknown): Promise<{ result?: unknown }> }; __tether: Hooks }
      const ask = (name: string, args: unknown): Promise<{ result?: unknown }> => w.tether.request({ t: 'ext-request', ext: 'channels', name, args })
      const { id } = ((await ask('create', { name: 'ideia' })).result as { channel: { id: string } }).channel
      await ask('say', { channel: id, text: 'uma linha' })
      ;(w.__tether.ext.channels!.open as (id: string, name: string) => void)(id, 'ideia')
      return id
    })
    const hasLine = (id: string): boolean => {
      const view = window.__tether.ext.channels?.view as ((id: string) => { rows: { text: string }[] } | undefined) | undefined
      return (view?.(id)?.rows ?? []).some(r => r.text.includes('uma linha'))
    }
    await page.waitForFunction(hasLine, channelId)
    const idsOn = await page.evaluate(() => window.__tether.commands().map(c => c.id))
    for (const id of ['channels.open', 'explorer.focus', 'explorer.open-folder']) assert.ok(idsOn.includes(id), `${id} is there while on`)
    assert.equal(await menuCommandCount(page, 'explorer.open-folder'), 1, 'its item is in ≡ while on')
    await waitFor('the channel saved in layout.json', () => savedPanes(home).some(p => p.contentComponent === 'channels-pane'))
    const saved = savedPanes(home).find(p => p.contentComponent === 'channels-pane')!
    assert.equal(saved.params?.channelId, channelId)
    const tabText = await page.locator(`.tether-tab[data-slot="${saved.id}"] .text`).innerText()
    assert.match(tabText, /ideia/)
    assert.match(saved.id, /^channel:/)

    await page.evaluate(() => window.__tether.runCommand('extensions.show'))
    const row = page.locator('.ext-pane .ext-row[data-ext="channels"]')
    await row.waitFor()
    assert.equal(await row.getAttribute('data-state'), 'enabled')
    assert.ok(await page.locator('.ext-pane .ext-restart').isHidden(), 'nothing pending yet')
    await row.locator('.ext-toggle').click()
    await page.waitForSelector('.ext-pane .ext-row[data-ext="channels"] .ext-toggle[aria-checked="false"]')
    assert.match(await row.locator('.ext-pending').innerText(), /Reiniciar o app/)
    assert.ok(await page.locator('.ext-pane .ext-restart').isVisible(), 'the screen offers the restart')
    assert.equal(await row.getAttribute('data-state'), 'enabled', 'still running until the restart')
    await page.locator('.ext-pane .ext-toggle[data-ext="explorer"]').click()
    await page.waitForSelector('.ext-pane .ext-toggle[data-ext="explorer"][aria-checked="false"]')
    assert.deepEqual(choices(home), { disabled: [...isolated, 'channels', 'explorer'] })
    await killElectron(app, root)
    app = undefined
    // The pane as layout.json holds it when the app goes down (its view state included): the reference from here on.
    const atRestart = savedPanes(home).find(p => p.id === saved.id)!
    assert.ok(atRestart, 'the channel pane is in layout.json')

    // ---------- 2. restarted with both off ----------
    ;({ app, page } = await launch(home))
    // The "Extensões" tab was active when the app went down and comes back active; the channel's tab sits beside it.
    const offTab = page.locator(`.tether-tab[data-slot="${saved.id}"]`)
    await offTab.waitFor()
    assert.equal(await offTab.locator('.text').innerText(), tabText, 'the tab keeps the title')
    await offTab.click()
    const placeholder = page.locator(`.ext-off-pane[data-extension-off-id="${saved.id}"]`)
    await placeholder.waitFor()
    assert.match(await placeholder.innerText(), /A extensão Canais está desligada/)
    const live = await page.evaluate(id => window.__tether.layout().desks.flatMap(d => Object.values(d.frames.views).flatMap(v => Object.values(v.panels))).find(p => p.id === id), saved.id)
    assert.deepEqual(live && { c: live.contentComponent, t: live.tabComponent, p: live.params }, { c: atRestart.contentComponent, t: atRestart.tabComponent, p: atRestart.params }, 'component, tab and params untouched')
    const ids = await page.evaluate(() => window.__tether.commands().map(c => c.id))
    for (const id of ['channels.open', 'explorer.focus', 'explorer.open-folder']) assert.ok(!ids.includes(id), `${id} is gone`)
    assert.ok(ids.includes('pane.new') && ids.includes('extensions.show'), 'the core commands are there')
    assert.deepEqual(await page.evaluate(() => [...['channels', 'explorer'].filter(id => id in window.__tether.ext), ...['explorer', 'marks'].filter(name => name in window.__tether)]), [], 'no hooks, under ext or flat')
    assert.equal(await menuCommandCount(page, 'explorer.open-folder'), 0, 'no explorer item in ≡')
    // A change the person makes is saved: the channel's entry stays as it was.
    await page.evaluate(() => window.__tether.runCommand('desk.new'))
    await waitFor('a second desk saved', () => (JSON.parse(readFileSync(join(home, 'layout.json'), 'utf8')) as { desks: unknown[] }).desks.length === 2)
    assert.deepEqual(savedPanes(home).find(p => p.id === saved.id), atRestart, 'the saved channel pane is the same as before')
    await page.evaluate(() => window.__tether.runCommand('desk.previous'))

    // The placeholder leads to the switch.
    await placeholder.locator('.ext-off-open').click()
    const row2 = page.locator('.ext-pane .ext-row[data-ext="channels"]')
    await row2.waitFor()
    assert.equal(await row2.getAttribute('data-state'), 'disabled')
    await row2.locator('.ext-toggle').click()
    await page.waitForSelector('.ext-pane .ext-row[data-ext="channels"] .ext-toggle[aria-checked="true"]')
    assert.match(await row2.locator('.ext-pending').innerText(), /Liga depois de "Reiniciar o tetherd…" e "Reiniciar o app"/)
    await page.locator('.ext-pane .ext-toggle[data-ext="explorer"]').click()
    await page.waitForSelector('.ext-pane .ext-toggle[data-ext="explorer"][aria-checked="true"]')
    assert.deepEqual(choices(home), { disabled: isolated, enabled: ['channels', 'explorer'] })
    await killElectron(app, root)
    app = undefined

    // ---------- 3. restarted with both on: the pane is the channel again ----------
    ;({ app, page } = await launch(home))
    await page.locator(`.tether-tab[data-slot="${saved.id}"]`).click()
    await page.waitForFunction(hasLine, channelId)
    assert.equal(await page.locator('.ext-off-pane').count(), 0, 'no placeholder left')
    const idsBack = await page.evaluate(() => window.__tether.commands().map(c => c.id))
    assert.ok(idsBack.includes('channels.open') && idsBack.includes('explorer.open-folder'), 'the commands are back')
    assert.equal(await menuCommandCount(page, 'explorer.open-folder'), 1, 'the ≡ item is back')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})

test('app quick-open extension (F9 slice 2): off → the app opens, Ctrl+P does nothing, the box keeps the commands', async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-ext-toggle-qo-'))
  disable(home, 'quick-open')
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    const errors: string[] = []
    page.on('pageerror', e => errors.push(String(e)))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))

    const ids = await page.evaluate(() => window.__tether.commands().map(c => c.id))
    assert.ok(!ids.includes('palette.quick-open'), 'the Ir para… command is gone')
    assert.ok(ids.includes('palette.show') && ids.includes('pane.new'), 'the core commands are there')

    // Ctrl+P is nobody's: the box stays closed (a terminal would get the key).
    await page.keyboard.press('Control+P')
    await sleep(500)
    assert.equal(await page.evaluate(() => (window.__tether as unknown as { palette(): { open: boolean } }).palette().open), false, 'Ctrl+P opened nothing')

    // The command box works, and without ">" it only hints at the commands.
    await page.keyboard.press('Control+Shift+P')
    await page.waitForFunction(() => (window.__tether as unknown as { palette(): { open: boolean } }).palette().open)
    await page.locator('#palette-input').fill('')
    assert.match(await page.locator('#palette .pal-empty').innerText(), /Digite > para procurar um comando/)
    assert.doesNotMatch(await page.locator('#palette .pal-empty').innerText(), /arquivos/)
    await page.keyboard.press('Escape')

    // The note still opens a file by path (the core's opening does not depend on the extension).
    const notePath = join(home, 'a.md')
    writeFileSync(notePath, '# a\r\n\r\nlinha')
    await page.evaluate(p => window.__tether.openNote!(p), notePath)
    await page.waitForFunction(() => (window.__tether.notes?.() ?? []).some(n => n.text.includes('linha')))
    assert.deepEqual(errors, [], 'no page errors')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})

test('app keybindings-screen extension (F9 slice 3): on → the screen lists every extension\'s keys; in "disabled" (a builtin) → the saved screen and Ctrl+K Ctrl+S still work, the overrides file still applies', async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-ext-toggle-kb-'))
  disable(home)
  // An override of the person's: Ctrl+Alt+J makes a new desk (core command), honoured whatever `extensions.disabled` says.
  writeFileSync(join(home, 'keybindings.json'), JSON.stringify([{ key: 'ctrl+alt+j', command: 'desk.new' }]))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    // ---------- 1. on: Ctrl+K Ctrl+S opens the screen, which lists the commands of every extension ----------
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await page.locator('body').click()
    await page.keyboard.press('Control+K')
    await page.keyboard.press('Control+S')
    await page.waitForSelector('#peek .kb-pane')
    const commands = await page.evaluate(() => (window.__tether as unknown as { keybindings(): { rows: { command: string }[] }[] }).keybindings()[0]!.rows.map(r => r.command))
    for (const id of ['pane.new', 'note.open', 'palette.quick-open', 'explorer.open-folder', 'keybindings.show']) assert.ok(commands.includes(id), `the screen lists ${id}`)
    // The screen opens in the peek card (never saved); "Abrir nesta mesa" makes it a tab, which the layout keeps.
    await page.click('#peek .peek-open')
    await page.waitForSelector('.tether-tab[data-pane-type="keybindings"]')
    await waitFor('the screen saved in layout.json', () => savedPanes(home).some(p => p.contentComponent === 'keybindings'))
    const saved = savedPanes(home).find(p => p.contentComponent === 'keybindings')!
    assert.match(saved.id, /^keybindings:/)
    await killElectron(app, root)
    app = undefined

    // ---------- 2. in `disabled`: a builtin stays on ----------
    disable(home, 'keybindings-screen')
    ;({ app, page } = await launch(home))
    const errors: string[] = []
    page.on('pageerror', e => errors.push(String(e)))
    const tab = page.locator(`.tether-tab[data-slot="${saved.id}"]`)
    await tab.waitFor()
    await tab.click()
    await page.waitForSelector('.kb-pane')
    assert.equal(await page.locator('.ext-off-pane').count(), 0, 'no placeholder')
    const ids = await page.evaluate(() => window.__tether.commands().map(c => c.id))
    for (const id of ['keybindings.show', 'keybindings.record', 'pane.new', 'desk.new']) assert.ok(ids.includes(id), `${id} is there`)
    assert.equal(await menuCommandCount(page, 'keybindings.show'), 1, 'its item is in ≡')
    assert.equal(await page.evaluate(() => typeof (window.__tether as unknown as { openKeybindings?: unknown }).openKeybindings), 'function', 'the screen hooks are there')
    const panesBefore = savedPanes(home).length
    // From another desk, Ctrl+K Ctrl+S brings the screen forward.
    await page.evaluate(() => window.__tether.runCommand('desk.new'))
    await page.waitForSelector('.kb-pane', { state: 'hidden' })
    await page.keyboard.press('Control+K')
    await page.keyboard.press('Control+S')
    await page.waitForSelector('.kb-pane')
    // The person's file is the core's: the override still works.
    const desks = (): Promise<number> => page.evaluate(() => window.__tether.layout().desks.length)
    const before = await desks()
    await page.keyboard.press('Control+Alt+J')
    await page.waitForFunction(n => window.__tether.layout().desks.length === n + 1, before)
    assert.ok(savedPanes(home).length >= panesBefore)
    assert.deepEqual(errors, [], 'no page errors')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})

test('app soul extension (F9 slice 4): off → restart → the soul pane says "Agente indisponível"; on → restart → it is a soul pane again', async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-ext-toggle-soul-'))
  disable(home)
  // An inert stand-in for the soul: the slot may start on restore, and no real soul should run in a test.
  const fakeSoul = { TETHER_SOUL_CMD: FAKE_SOUL_CMD }
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  type T = Hooks & { slots(): { slotId: string; kind: string }[]; openSlot(id: string): Promise<void> }
  const unavailable = (id: string): string => `.panel[data-slot-id="${id}"] .panel-overlay:not([hidden])`
  try {
    let page: Page
    ;({ app, page } = await launch(home, fakeSoul))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    // A soul slot in a pane, and the profile form offers soul.
    const id = await page.evaluate(async cwd => {
      const w = window as unknown as { tether: { request(r: unknown): Promise<{ t: string; slot?: { slotId: string } }> }; __tether: T }
      const r = await w.tether.request({ t: 'create', kind: 'soul', cwd, start: false })
      const slotId = r.slot?.slotId ?? w.__tether.slots().find(s => s.kind === 'soul')!.slotId
      await w.__tether.openSlot(slotId)
      return slotId
    }, home)
    await page.waitForSelector(`.panel[data-slot-id="${id}"]`)
    assert.equal(await page.locator(`${unavailable(id)}:has-text("Agente indisponível")`).count(), 0, 'soul is available')
    await waitFor('the soul pane saved in layout.json', () => savedPanes(home).some(p => p.id === id))

    await page.evaluate(() => window.__tether.runCommand('extensions.show'))
    const row = page.locator('.ext-pane .ext-row[data-ext="soul"]')
    await row.waitFor()
    await row.locator('.ext-toggle').click()
    await page.waitForSelector('.ext-pane .ext-row[data-ext="soul"] .ext-toggle[aria-checked="false"]')
    assert.deepEqual(disabled(home), [...isolated, 'soul'])
    await killElectron(app, root)
    app = undefined

    // ---------- restarted with soul off: the pane is there and says so ----------
    ;({ app, page } = await launch(home, fakeSoul))
    await page.evaluate(id => (window.__tether as unknown as T).openSlot(id), id)
    await page.waitForSelector(`${unavailable(id)}:has-text("Agente indisponível")`)
    assert.ok(savedPanes(home).some(p => p.id === id), 'the soul pane is still in layout.json')
    assert.equal(await page.locator('#dlg-profiles input[name=agent][value="soul"]').count(), 0, 'no soul option in the profile form')
    await page.evaluate(() => window.__tether.runCommand('extensions.show'))
    const row2 = page.locator('.ext-pane .ext-row[data-ext="soul"]')
    await row2.waitFor()
    await row2.locator('.ext-toggle').click()
    await page.waitForSelector('.ext-pane .ext-row[data-ext="soul"] .ext-toggle[aria-checked="true"]')
    assert.deepEqual(choices(home), { disabled: isolated, enabled: ['soul'] })
    await killElectron(app, root)
    app = undefined

    // ---------- restarted with soul on: no "Agente indisponível" ----------
    ;({ app, page } = await launch(home, fakeSoul))
    await page.evaluate(id => (window.__tether as unknown as T).openSlot(id), id)
    await page.waitForSelector(`.panel[data-slot-id="${id}"]`)
    await sleep(1000)
    assert.equal(await page.locator(`${unavailable(id)}:has-text("Agente indisponível")`).count(), 0, 'soul is back')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})

test('app extension levels (níveis): the defaults; on brings the requirement; off blocks the dependent; a narrow panel', async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-ext-toggle-levels-'))
  disable(home)
  const shots = process.env.EXT_TOGGLE_SHOTS
  if (shots) mkdirSync(shots, { recursive: true })
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  let page!: Page
  const row = (id: string): Locator => page.locator(`.ext-pane .ext-row[data-ext="${id}"]`)
  const toggle = (id: string): Locator => row(id).locator('.ext-toggle')
  /** The row's text of how it runs now (undefined: none) and the texts that describe its switch. */
  const said = async (id: string): Promise<{ state: string | undefined; described: string[] }> => ({
    state: (await row(id).locator('.ext-state').allInnerTexts())[0],
    described: await toggle(id).evaluate((el: any) => ((el.getAttribute('aria-describedby') ?? '') as string).split(' ').filter(Boolean).map(x => el.ownerDocument.getElementById(x)?.textContent as string)),
  })
  /** How far the switch is from the top of its row: on the first line, or (wide) under the text. */
  const switchTop = (id: string): Promise<number> => toggle(id).evaluate((el: any) => el.getBoundingClientRect().top - el.parentElement.getBoundingClientRect().top as number)
  const restart = (): Locator => page.locator('.ext-pane .ext-restart')
  const shot = async (name: string, id: string): Promise<void> => {
    if (!shots) return
    await row(id).evaluate((el: any) => el.scrollIntoView({ block: 'center' }))
    await sleep(400)
    await page.screenshot({ path: join(shots, `${name}.png`) })
  }
  const bench = async (): Promise<{ command: boolean; pill: number }> => ({
    command: (await page.evaluate(() => window.__tether.commands().map(c => c.id))).includes('efforts.open-workbench'),
    pill: await page.locator('#desk-switch .seg.sys[data-system="efforts.workbench"]').count(),
  })
  // The "Extensões" tab is in the layout: it comes back with the app.
  const reopen = async (): Promise<void> => {
    await killElectron(app!, root)
    app = undefined
    ;({ app, page } = await launch(home))
    await page.evaluate(() => window.__tether.runCommand('extensions.show'))
    await row('efforts').waitFor()
  }
  const resize = (w: number, h: number): Promise<void> => app!.evaluate(({ BrowserWindow }, [ww, hh]) => {
    const win = BrowserWindow.getAllWindows()[0]!
    win.unmaximize()
    win.setMinimumSize(1, 1)
    win.setContentSize(ww!, hh!)
  }, [w, h])
  /**
   * The window shrunk until the panel is about 340 px wide: no sideways scroll, nothing cut, nothing over anything; in the
   * rows of `states`, the text is right over the switch or, with none, the switch comes right after the line before. */
  const checkNarrow = async (name: string, states: Record<string, string | undefined>): Promise<void> => {
    const pane = page.locator('.ext-pane')
    const width = (): Promise<number> => pane.evaluate((el: any) => el.clientWidth as number)
    const size = await pane.evaluate((el: any) => ({ w: el.ownerDocument.documentElement.clientWidth as number, h: el.ownerDocument.documentElement.clientHeight as number }))
    for (let i = 0, w = size.w; i < 5 && Math.abs(await width() - 340) > 5; i++) {
      w += 340 - await width()
      await resize(w, size.h)
      await sleep(500)
    }
    await shot(name, 'efforts')
    assert.ok(Math.abs(await width() - 340) <= 5, `the panel is ${await width()} px wide`)
    const problems = await pane.evaluate((el: any) => {
      const out: string[] = []
      const view = el.getBoundingClientRect()
      for (const e of [el, ...el.querySelectorAll('*')]) {
        const r = e.getBoundingClientRect()
        if (r.width === 0) continue // not shown
        if (e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1) out.push(`${e.className}: ${e.scrollWidth} in ${e.clientWidth}`)
        if (r.right > view.right + 0.5 || r.left < view.left - 0.5) out.push(`${e.className}: out of the panel`)
      }
      for (const group of el.querySelectorAll('.ext-row, .ext-restart:not([hidden])')) {
        const frame = group.getBoundingClientRect()
        const kids = [...group.children].map((k: any) => ({ name: k.className || k.tagName, r: k.getBoundingClientRect() }))
        kids.forEach((a, i) => {
          if (a.r.bottom > frame.bottom + 0.5 || a.r.top < frame.top - 0.5) out.push(`${group.dataset.ext}: ${a.name} out of its box`)
          for (const b of kids.slice(i + 1)) {
            if (Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 0.5 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 0.5) out.push(`${group.dataset.ext}: ${a.name} over ${b.name}`)
          }
        })
      }
      return out
    })
    assert.deepEqual(problems, [], name)
    for (const [id, text] of Object.entries(states)) {
      assert.equal((await said(id)).state, text, `${name}: ${id}`)
      const over = await toggle(id).evaluate((el: any) => ({ cls: el.previousElementSibling.className as string, gap: el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom as number }))
      assert.match(over.cls, text ? /ext-state/ : /ext-meta/, `${name}: ${id}`)
      assert.ok(over.gap >= 0 && over.gap < 6, `${name}: ${id}: ${over.gap} px over the switch`)
    }
    await resize(size.w, size.h)
    await sleep(500)
  }
  try {
    // ---------- a. no choices ----------
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await page.evaluate(() => window.__tether.runCommand('extensions.show'))
    await page.click('#peek .peek-open')
    await page.waitForSelector('.tether-tab[data-pane-type="extensions"]')
    await row('efforts').waitFor()
    for (const id of [...PRODUCT_EXTENSIONS.builtin, ...Object.keys(PRODUCT_EXTENSIONS.companions)]) assert.equal(await row(id).count(), 0, `no row for ${id}`)
    for (const id of ['regency', 'efforts']) {
      assert.equal(await row(id).getAttribute('data-state'), 'disabled', id)
      assert.equal(await toggle(id).getAttribute('aria-checked'), 'false', id)
      assert.equal(await row(id).locator('.ext-pending').count(), 0, id)
    }
    assert.equal(await row('channels').getAttribute('data-state'), 'enabled')
    assert.equal(await toggle('channels').getAttribute('aria-checked'), 'true')
    for (const id of ['channels', 'regency', 'efforts']) {
      assert.deepEqual(await said(id), { state: undefined, described: [] }, id)
      assert.ok(await switchTop(id) < 15, `${id}: the switch is at the top`)
    }
    assert.ok(await restart().isHidden(), 'nothing pending')
    assert.deepEqual(await bench(), { command: false, pill: 0 })
    assert.deepEqual(choices(home), { disabled: isolated }, 'opening the app wrote no choice')
    await shot('a-sem-escolhas-frentes', 'efforts')
    await shot('a-sem-escolhas-regencia', 'regency')

    // ---------- b. channels off, then efforts on (by the keyboard) brings it back ----------
    await toggle('channels').click()
    await page.waitForSelector('.ext-toggle[data-ext="channels"][aria-checked="false"]')
    assert.match(await row('channels').locator('.ext-pending').innerText(), /^Desliga depois/)
    assert.deepEqual(await said('channels'), { state: 'Ainda em execução', described: ['Ainda em execução', 'Desliga depois de "Reiniciar o tetherd…" e "Reiniciar o app".'] })
    assert.ok(await switchTop('channels') > 25, 'the switch is under the text')
    await shot('b-canais-ainda-em-execucao', 'channels')
    await toggle('efforts').focus()
    await page.keyboard.press('Enter')
    await page.waitForSelector('.ext-toggle[data-ext="efforts"][aria-checked="true"]')
    assert.equal(await page.locator('.ext-toggle[data-ext="efforts"]:focus').count(), 1, 'the new switch has the focus')
    assert.equal(await row('channels').getAttribute('data-state'), 'enabled')
    assert.equal(await toggle('channels').getAttribute('aria-checked'), 'true')
    assert.equal(await row('channels').locator('.ext-pending').count(), 0, 'channels was already running')
    assert.match(await row('efforts').locator('.ext-pending').innerText(), /^Liga depois/)
    assert.deepEqual(await said('efforts'), { state: 'Parada', described: ['Parada', 'Liga depois de "Reiniciar o tetherd…" e "Reiniciar o app".'] })
    assert.deepEqual(await said('channels'), { state: undefined, described: [] })
    assert.ok(await restart().isVisible())
    assert.deepEqual([...choices(home).enabled ?? []].sort(), ['channels', 'efforts'])
    assert.deepEqual(disabled(home), isolated)

    // ---------- c. reopened: efforts is on ----------
    await reopen()
    assert.equal(await row('efforts').getAttribute('data-state'), 'enabled')
    assert.equal(await toggle('efforts').getAttribute('aria-checked'), 'true')
    assert.deepEqual(await bench(), { command: true, pill: 1 })
    assert.deepEqual(await said('efforts'), { state: undefined, described: [] })
    assert.equal(await page.locator('.ext-pane .ext-pending').count(), 0, 'nothing pending')
    assert.ok(await restart().isHidden())

    // ---------- d. channels off: efforts is still wanted, and blocked after the restart ----------
    await toggle('channels').click()
    await page.waitForSelector('.ext-toggle[data-ext="channels"][aria-checked="false"]')
    for (const id of ['channels', 'efforts']) assert.match(await row(id).locator('.ext-pending').innerText(), /^Desliga depois/, id)
    assert.equal(await toggle('efforts').getAttribute('aria-checked'), 'true')
    assert.equal(await row('efforts').locator('.ext-reason').innerText(), 'Depois de reiniciar, Canais estará desligada, e esta extensão precisa dela.')
    assert.deepEqual(await said('efforts'), { state: undefined, described: ['Depois de reiniciar, Canais estará desligada, e esta extensão precisa dela.', 'Desliga depois de "Reiniciar o tetherd…" e "Reiniciar o app".'] })
    assert.equal((await said('channels')).state, 'Ainda em execução')
    await shot('d-antes-de-reabrir', 'efforts')
    await checkNarrow('f-estreito-antes-de-reabrir', { channels: 'Ainda em execução', efforts: undefined })
    await reopen()
    assert.equal(await row('efforts').getAttribute('data-state'), 'disabled')
    assert.deepEqual(await said('efforts'), { state: 'Parada', described: ['Parada', 'Precisa de Canais, que está desligada.'] })
    assert.ok(await switchTop('efforts') > 25, 'the switch is under the text')
    assert.deepEqual(await said('channels'), { state: undefined, described: [] })
    assert.equal(await toggle('efforts').getAttribute('aria-checked'), 'true')
    assert.equal(await row('efforts').locator('.ext-reason').innerText(), 'Precisa de Canais, que está desligada.')
    assert.equal(await page.locator('.ext-pane .ext-pending').count(), 0)
    assert.ok(await restart().isHidden(), 'no restart to ask for')
    assert.deepEqual(await bench(), { command: false, pill: 0 })
    await shot('d-depois-de-reabrir', 'efforts')
    // f. The narrow panel is checked in the two states with the longest texts: before the restart (above) and blocked.
    await checkNarrow('f-estreito-depois-de-reabrir', { channels: undefined, efforts: 'Parada' })

    // ---------- e. the blocked one is turned off ----------
    await toggle('efforts').click()
    await page.waitForSelector('.ext-toggle[data-ext="efforts"][aria-checked="false"]')
    assert.deepEqual(await said('efforts'), { state: undefined, described: [] })
    assert.ok(await switchTop('efforts') < 15, 'the switch is back at the top')
    assert.equal(await row('efforts').locator('.ext-reason').count(), 0)
    assert.equal(await page.locator('.ext-pane .ext-pending').count(), 0)
    assert.ok(await restart().isHidden(), 'no restart to ask for')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    // Also a tetherd of this home that was not claimed (the app never connected, or started another one).
    for (const p of await findProcesses({ name: 'tetherd.exe', cmdIncludes: home })) if (!daemons.some(d => d.pid === p.pid)) daemons.push(p)
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
