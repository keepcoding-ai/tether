// E2E of a link's quick view: a tetherd in this process on a private home and pipe, the real app on the same pipe, hidden window
// 1366x768. Nothing touches the person's tether, no LLM.
//   1. Ctrl+Alt+click ("Espiar") on a file path written in a channel speech opens the small card docked over the channel, with
//      the file in it (the note editor "Abrir em guia" would open);
//   2. closing it leaves no tab behind;
//   3. Ctrl+Shift+click ("Visualizar") opens the large card, the same file;
//   4. the right button on the link: the menu has "Espiar" and "Visualizar" with their gestures.
// Run alone: node --test test/e2e/app.link-preview.test.ts   (one E2E at a time: the build is remade)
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
import { USER } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  ext: { channels: { run(id: string, arg?: unknown): void } }
  notes(): { id: string; path: string }[]
}
declare const window: { __tether: Hooks }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const SHOTS = process.env.LINK_PREVIEW_SHOTS_DIR ?? 'C:/atrium/.tmp/tether-chat-texto/link-piece'
const slash = (p: string): string => p.replace(/\\/g, '/')

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

/** The card's body shows the file's third line (Monaco draws a space as U+00A0: it is read back as a plain space). */
const SHOWS_FILE = (): boolean => String(document.querySelector('#peek .peek-body')?.innerText ?? '').replace(/ /g, ' ').includes('linha tres')

/** What the card shows now: open, its mode and size, what kind of screen, its width, and the text of its body. */
async function card(page: Page): Promise<{ open: boolean; mode?: string; size?: string; screen?: string; width: number; text: string }> {
  return page.evaluate(() => {
    const root = document.getElementById('peek')
    const box = root?.querySelector('.peek-card')?.getBoundingClientRect()
    return {
      open: root?.dataset.open === 'true',
      mode: root?.dataset.mode,
      size: root?.dataset.size,
      screen: root?.querySelector('.peek-screen')?.dataset.screen,
      width: Math.round(box?.width ?? 0),
      text: String(root?.querySelector('.peek-body')?.innerText ?? ''),
    }
  })
}

test('link preview: Ctrl+Alt+click peeks a file in the small docked card, Ctrl+Shift+click in the large one', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, channelOf: () => undefined, door, log: m => logs.push(m) })
  const doorApi = door.apiFor('channels', own)
  const api: ChannelsApi = { slots: doorApi.slots, attention: doorApi.attention, delivery: doorApi.delivery, events: doorApi.events, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  for (const d of registerChannelRequests(doorApi, Promise.resolve(ch))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    const dir = join(home, 'obra')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'alvo.ts')
    writeFileSync(file, 'linha um\nlinha dois\nlinha tres\nlinha quatro\nlinha cinco\n')
    const f = slash(file)

    const made = await ch.create(USER, { name: 'espiar' })
    assert.ok(made.ok)
    const id = made.channel.id
    const said = await ch.say(USER, id, { body: `abra o arquivo ${f} agora` })
    assert.ok(said.ok)
    const seq = said.line.seq

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1366, 768))
    await page.evaluate(i => window.__tether.ext.channels.run('channels.open', { channel: i }), id)
    const pane = page.locator(`.ch-pane[data-channel="${id}"]`)
    await pane.waitFor({ state: 'visible' })
    const link = pane.locator(`.ch-msg[data-seq="${seq}"] a.ch-link`).first()
    await link.waitFor()
    assert.equal(slash(await link.innerText()), f)

    const closeCard = async (): Promise<void> => {
      await page.locator('#peek .peek-close:visible').first().click()
      await page.waitForFunction(() => document.getElementById('peek')?.dataset.open !== 'true')
    }

    // ---- 1. Espiar: the small card, docked over the channel, with the file ----
    await link.click({ modifiers: ['Control', 'Alt'] })
    await page.waitForFunction(() => document.getElementById('peek')?.dataset.open === 'true')
    await page.waitForFunction(SHOWS_FILE)
    const small = await card(page)
    assert.equal(small.mode, 'docked', JSON.stringify(small))
    assert.equal(small.size, 'docked', JSON.stringify(small))
    assert.equal(small.screen, 'note', 'the note editor shows the file')
    assert.ok(small.width > 0 && small.width < 700, `a small card: ${small.width}px`)
    await page.mouse.move(5, 5)
    await page.screenshot({ path: join(SHOTS, 'espiar.png') })

    // ---- 2. closing leaves no tab ----
    await closeCard()
    assert.equal((await page.evaluate(() => window.__tether.notes())).length, 0, 'no note tab was opened')

    // ---- 3. Visualizar: the large card, the same file ----
    await link.click({ modifiers: ['Control', 'Shift'] })
    await page.waitForFunction(() => document.getElementById('peek')?.dataset.open === 'true')
    await page.waitForFunction(SHOWS_FILE)
    const large = await card(page)
    assert.equal(large.mode, 'docked', JSON.stringify(large))
    assert.equal(large.size, 'large', JSON.stringify(large))
    assert.equal(large.screen, 'note')
    assert.ok(large.width > small.width + 300, `a large card: ${large.width}px against ${small.width}px`)
    await page.mouse.move(5, 5)
    await page.screenshot({ path: join(SHOTS, 'visualizar.png') })
    await closeCard()

    // ---- 4. the menu has both, with their gestures ----
    await link.click({ button: 'right' })
    await page.waitForSelector('#ctx-menu')
    const rows = (await page.locator('#ctx-menu li').allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim())
    assert.ok(rows.some(r => r.startsWith('Espiar') && r.includes('Ctrl+Alt+clique')), `menu: ${rows.join(' | ')}`)
    assert.ok(rows.some(r => r.startsWith('Visualizar') && r.includes('Ctrl+Shift+clique')), `menu: ${rows.join(' | ')}`)
    await page.keyboard.press('Escape')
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
