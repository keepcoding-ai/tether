// E2E of the two text sizes (ui.zoom: the whole window; ui.chatTextScale: only the channels' text) on a private home, pipe and user dir.
// A tetherd in this process with the channels extension's record (no agents: the speeches are seeded straight into the record); the real
// app on the same pipe, hidden window of 1366x768. Nothing touches the person's tether.
//   1. the old `extensions.channels.fontSize` (px) of the seeded settings.json reads as a percent of 13px in the open channel;
//   2. the "Texto" section of Aparência lists the two settings; a screenshot of it;
//   3. setting ui.zoom through the page's own write (settings:set) changes the webContents' zoom factor at once, and the file keeps the key;
//   4. setting ui.chatTextScale changes --ch-text-scale and the computed size of a speech, and only that (the title stays); a screenshot;
//   5. the Ctrl+K chords: zoom in / out / reset and chat text bigger / smaller / reset, in steps of 10 and held in 80..200.
// Run alone: node --test test/e2e/app.text-size.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { USER } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = { ext: { channels: { open(channelId: string, name?: string): void } } }
declare const window: { __tether: Hooks; tether: { settingsSet(k: string, v: unknown): Promise<{ ok: boolean }>; getUi(): Promise<{ zoom: number; chatTextScale: number }> } }
declare const document: { documentElement: { style: { getPropertyValue(n: string): string } }; querySelector(s: string): { textContent: string | null } | null }
declare function getComputedStyle(el: unknown): { fontSize: string }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const SHOTS = 'C:/atrium/.tmp/tether-chat-texto/m2'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const stripComments = (s: string): string => s.replace(/\/\/.*$/gm, '')

async function until(what: string, fn: () => Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await fn()) return; await sleep(100) }
  assert.fail(`never: ${what}`)
}

async function shot(app: ElectronApplication, name: string): Promise<void> {
  const b64 = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'))
  mkdirSync(SHOTS, { recursive: true })
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(b64, 'base64'))
}

test('text size: the zoom scales the window, the chat scale only the chat text; both live, persisted, with Ctrl+K chords and the old px migrated', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  const pipe = uniquePipe(home)
  const userDir = mkdtempSync(join(tmpdir(), 'tether-textsize-user-'))
  const settingsFile = join(userDir, 'settings.json')
  // The old chat size, 16 px: 16/13 = 123% → 120%.
  writeFileSync(settingsFile, '{\n  "theme": "dark",\n  "extensions.channels.fontSize": 16\n}\n')
  const door = new DoorHost({ log: () => undefined })
  const own = new DisposableStore()
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: {}, channelOf: () => undefined, door, log: () => undefined })
  const doorApi = door.apiFor('channels', own)
  own.add(doorApi.delivery.enable())
  const api: ChannelsApi = { slots: doorApi.slots, attention: doorApi.attention, delivery: doorApi.delivery, events: doorApi.events, settings: { get: () => undefined }, log: () => undefined }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  for (const d of registerChannelRequests(doorApi, Promise.resolve(ch))) own.add(d)
  let app: ElectronApplication | undefined
  try {
    const made = await ch.create(USER, { name: 'texto', title: 'Texto' })
    assert.ok(made.ok)
    const id = made.channel.id
    await ch.store.append(id, { kind: 'message', from: { seat: 'fulana', id: 'fulana', name: 'fulana', role: 'member' }, body: 'Esta é uma fala de teste para medir o tamanho do texto do chat.' })

    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
    Object.assign(env, { TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_USER_DIR: userDir, TETHER_E2E_HIDDEN: '1' })
    delete env.TETHER_SLOT_ID
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page: Page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1366, 768))

    const zoomFactor = (): Promise<number> => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getZoomFactor())
    const scaleVar = (): Promise<string> => page.evaluate(() => document.documentElement.style.getPropertyValue('--ch-text-scale'))
    const fileKeys = (): Record<string, unknown> => JSON.parse(stripComments(readFileSync(settingsFile, 'utf8'))) as Record<string, unknown>
    const speechSize = (): Promise<number> => page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.ch-msgs')).fontSize))
    const titleSize = (): Promise<number> => page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.ch-title')).fontSize))
    const chord = async (first: string, second: string): Promise<void> => { await page.keyboard.press(first); await page.keyboard.press(second) }

    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
    await page.evaluate(i => window.__tether.ext.channels.open(i, 'texto'), id)
    await page.waitForSelector(`.ch-pane[data-channel="${id}"] .ch-msg`)

    // 1. The old 16 px became 120%: the variable, the computed size (13 x 1.2 = 15.6 px) and the ui value.
    assert.equal(await scaleVar(), '1.2')
    assert.equal(Math.round(await speechSize() * 10) / 10, 15.6)
    assert.deepEqual(await page.evaluate(() => window.tether.getUi()).then(u => [u.zoom, u.chatTextScale]), [100, 120])
    assert.equal(await zoomFactor(), 1, 'the zoom starts natural')

    // 2. The page lists the section "Texto" with both settings.
    await page.keyboard.press('Control+Comma')
    await page.waitForSelector('#peek .st-pane .st-item[data-key="ui.zoom"]')
    await page.waitForSelector('#peek .st-pane .st-item[data-key="ui.chatTextScale"]')
    await page.locator('#peek .st-item[data-key="ui.zoom"]').scrollIntoViewIfNeeded()
    await shot(app, 'texto-secao')
    await page.click('#peek .peek-close')

    // 3. The zoom: written like the page writes, applied at once, kept in the file.
    assert.ok((await page.evaluate(() => window.tether.settingsSet('ui.zoom', 150))).ok)
    await until('the window zoom is 1.5', async () => (await zoomFactor()) === 1.5)
    await until('the file has ui.zoom', async () => fileKeys()['ui.zoom'] === 150)
    assert.ok((await page.evaluate(() => window.tether.settingsSet('ui.zoom', 100))).ok)
    await until('the window zoom is back', async () => (await zoomFactor()) === 1)

    // 4. The chat text: the variable and the speech change, the title (chrome of the chat) does not.
    const titleBefore = await titleSize()
    assert.ok((await page.evaluate(() => window.tether.settingsSet('ui.chatTextScale', 180))).ok)
    await until('the variable is 1.8', async () => (await scaleVar()) === '1.8')
    assert.equal(Math.round(await speechSize() * 10) / 10, 23.4)
    assert.equal(await titleSize(), titleBefore, 'the chat title keeps its size')
    assert.equal(await zoomFactor(), 1, 'the window zoom did not move')
    await until('the file has ui.chatTextScale', async () => fileKeys()['ui.chatTextScale'] === 180)
    await shot(app, 'canal-texto-aumentado')

    // 5. The chords (the plain Ctrl+= / Ctrl+- / Ctrl+0 stay the terminal font's).
    await page.locator('body').click({ position: { x: 600, y: 400 } }).catch(() => {})
    await chord('Control+k', 'Control+Equal')
    await until('zoom 110', async () => (await zoomFactor()) === 1.1)
    await chord('Control+k', 'Control+Equal')
    await until('zoom 120', async () => Math.abs((await zoomFactor()) - 1.2) < 1e-9)
    await chord('Control+k', 'Control+Minus')
    await until('zoom 110 again', async () => (await zoomFactor()) === 1.1)
    await chord('Control+k', 'Control+0')
    await until('zoom reset', async () => (await zoomFactor()) === 1)
    await chord('Control+k', 'Shift+Equal')
    await until('chat 190', async () => (await scaleVar()) === '1.9')
    await chord('Control+k', 'Shift+Equal')
    await until('chat 200', async () => (await scaleVar()) === '2')
    await chord('Control+k', 'Shift+Equal')
    await sleep(400)
    assert.equal(await scaleVar(), '2', 'held at 200')
    await chord('Control+k', 'Shift+Minus')
    await until('chat 190 again', async () => (await scaleVar()) === '1.9')
    await chord('Control+k', 'Shift+0')
    await until('chat reset', async () => (await scaleVar()) === '1')
    assert.equal(await zoomFactor(), 1)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    ch.dispose()
    await door.delivery.flush().catch(() => {})
    own.dispose()
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    await removeHome(home)
    rmSync(userDir, { recursive: true, force: true })
  }
})
