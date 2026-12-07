// E2E of the channel box that grows (the app's `compact` composer): a tetherd in this process with one fake `claude` agent, the real app
// on the same pipe, hidden window.
//   1. the field starts at one line (32px) and the send button is round (↑) and off while the field is empty;
//   2. Shift+Enter breaks the line and sends nothing; the field grows with its lines up to 200px, then scrolls inside;
//   3. the extras (clip, emoji, poll) are in the "+" menu, shut at first, opened by the "+", shut again by Esc;
//   4. Enter sends: the speech reaches the channel, the field is emptied and goes back to one line, the button is off again;
//   5. the title of the field says the keys; the recipient is a small pill above the field.
// Run alone: node --test test/e2e/app.channels-autogrow.test.ts   (one E2E at a time: the build is remade)
import { test } from "node:test"
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createChannels, type Channels, type ChannelsApi, type PollClock } from '../../extensions/channels/daemon/fanout.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { USER } from '../../extensions/channels/rules.ts'
import type { PaneSnapshot } from '../../extensions/channels/renderer/channel-pane.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  ext: { channels: {
    open(channelId: string, name?: string): void
    view(channelId: string): PaneSnapshot | undefined
    run(id: string, arg?: unknown): void
  } }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = 'C:/atrium/.tmp/tether-agents/chat-input-autogrow'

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
  return { app, page }
}

test('channel pane: the box grows with its text, Enter sends, the extras are in the "+" menu', { timeout: 480_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()

  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = join(home, `echo-${input.slot.slotId}.log`)
      env.CHAN_LOG = join(home, `chan-${input.slot.slotId}.log`)
      env.OPEN_STREAM = '1'
      return { command: process.execPath, args: [AGENT], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async b => b.title,
  }
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  contribution.channels = () => []

  const daemon = await startDaemon({
    home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door,
    log: m => logs.push(m),
  })
  const doorApi = door.apiFor('channels', own)
  own.add(doorApi.delivery.enable())
  const api: ChannelsApi = { slots: doorApi.slots, attention: doorApi.attention, delivery: doorApi.delivery, events: doorApi.events, settings: { get: () => undefined }, log: m => logs.push(m) }
  // The clock of the deadlines starts at the real time; the poll's `closesAt` is read against it.
  const base = Date.now()
  const clock: PollClock = { now: () => Date.now(), set: fn => fn, clear: () => undefined }
  const ch: Channels = createChannels(api, await openStore(fsIo, home), clock)
  for (const d of registerChannelRequests(doorApi, Promise.resolve(ch))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    const running = async (name: string): Promise<string> => {
      const id = (await doorApi.slots.create({ kind: 'claude', cwd: home, name })).slotId
      await waitUntil(() => doorApi.slots.get(id)?.status === 'running' && doorApi.slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
      await waitUntil(() => doorApi.delivery.pathOf(id) === 'inside', 30_000, `${name} opened its stream`)
      return id
    }
    const a = await running('conferente')
    const made = await ch.create(USER, { name: 'obra', title: 'Obra' })
    assert.ok(made.ok)
    const id = made.channel.id
    assert.ok((await ch.join(USER, id, a)).ok)

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
    const view = (): Promise<PaneSnapshot | undefined> => page.evaluate(i => window.__tether.ext.channels.view(i), id)
    const pane = page.locator(`.ch-pane[data-channel="${id}"]`)
    const field = pane.locator('.ch-field')
    const send = pane.locator('.ch-send')
    const menu = pane.locator('.ch-say-menu')
    const height = async (): Promise<number> => (await field.boundingBox())!.height
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id, 'obra'] as const)
    await page.waitForFunction(i => window.__tether.ext.channels.view(i)?.composer?.enabled === true, id)
    await field.waitFor({ state: 'visible' })

    // ---- 1. one line, round send button off ----
    assert.equal(Math.round(await height()), 32, 'one line')
    assert.equal(await send.isDisabled(), true, 'nothing to send')
    assert.match(await send.getAttribute('class') ?? '', /round/)
    assert.equal(await field.getAttribute('title'), 'Enter envia · Shift+Enter quebra linha')
    assert.equal(await pane.locator('.ch-say-hint').count(), 0, 'no visible hint in the app')
    assert.ok(await pane.locator('.ch-say-to .ch-dsel').isVisible(), 'the recipient pill')
    await pane.locator('.ch-say').screenshot({ path: join(SHOTS, '1-uma-linha.png') })

    // ---- 2. Shift+Enter breaks the line and grows; it stops at 200px and scrolls inside ----
    await field.click()
    await page.keyboard.type('primeira')
    assert.equal(await send.isDisabled(), false, 'text to send')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('segunda')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('terceira')
    assert.equal(await field.inputValue(), 'primeira\nsegunda\nterceira', 'Shift+Enter breaks, nothing was sent')
    const h3 = await height()
    assert.ok(h3 > 32 && h3 < 200, `three lines grow the box (${h3})`)
    await pane.locator('.ch-say').screenshot({ path: join(SHOTS, '2-tres-linhas.png') })
    for (let i = 0; i < 20; i++) { await page.keyboard.press('Shift+Enter'); await page.keyboard.type(`linha ${i}`) }
    assert.equal(Math.round(await height()), 200, 'stops at 200px')
    assert.equal(await field.evaluate(e => getComputedStyle(e).overflowY), 'auto', 'then it scrolls inside')
    await pane.locator('.ch-say').screenshot({ path: join(SHOTS, '3-teto-200.png') })
    await page.keyboard.press('Control+A')
    await page.keyboard.press('Delete')
    assert.equal(Math.round(await height()), 32, 'emptied by hand: back to one line')
    assert.equal(await send.isDisabled(), true)

    // ---- 3. the "+" menu ----
    assert.equal(await menu.isHidden(), true, 'the menu is shut at first')
    await pane.locator('.ch-plus').click()
    await menu.waitFor({ state: 'visible' })
    assert.ok(await menu.locator('.ch-emoji-btn').isVisible() && await menu.locator('.ch-pollbtn').isVisible() && await menu.locator('.ch-clip').isVisible(), 'clip, emoji and poll inside')
    await pane.screenshot({ path: join(SHOTS, '4-menu-mais.png') })
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })

    // ---- 4. Enter sends; the field goes back to one line ----
    await field.click()
    await page.keyboard.type('um')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('dois')
    assert.ok(await height() > 32)
    await page.keyboard.press('Enter')
    await pane.locator(".ch-msg", { hasText: "dois" }).first().waitFor()
    await page.waitForFunction(i => (document.querySelector(`.ch-pane[data-channel="${i}"] .ch-field`) as HTMLTextAreaElement).value === '', id)
    assert.equal(Math.round(await height()), 32, 'one line again after sending')
    assert.equal(await send.isDisabled(), true)
  } finally {
    contribution.channels = savedChannels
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
