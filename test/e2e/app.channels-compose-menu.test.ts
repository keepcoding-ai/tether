// E2E of the channel box's menu (compose-menu.ts): a tetherd in this process with one fake `claude` agent, the real app on the same pipe,
// hidden window.
//   1. the "para" row carries Emoji (icon only) and Enquete (icon and text) pinned at its right;
//   2. no loose "Enquete" line under the box; the box holds "+", the field and the send button;
//   3. the "+" opens the app's menu in sections: Anexar (Arquivo ou imagem: what the "+" did before), Conversa (Emoji, Enquete);
//   4. the pins act (the emoji goes into the field, Enquete opens the form);
//   5. typing redraws no bar;
//   6. unpinning Enquete in the menu takes it off the row and keeps it in the menu.
// Run alone: node --test test/e2e/app.channels-compose-menu.test.ts   (one E2E at a time: the build is remade)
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
const SHOTS = 'C:/atrium/.tmp/caixa-do-chat/shots'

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

test('channel pane: the box\'s menu behind the "+", Emoji and Enquete pinned on the "para" row', { timeout: 480_000 }, async () => {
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
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id, 'obra'] as const)
    await page.waitForFunction(i => window.__tether.ext.channels.view(i)?.composer?.enabled === true, id)
    await field.waitFor({ state: 'visible' })
    // ---- 1. the "para" row carries the pins at its right: Emoji (icon only) and Enquete (icon and text) ----
    const head = pane.locator('.ch-say-to')
    const pins = head.locator('.ch-say-pins')
    const emojiPin = pins.locator('[data-action="ch-emoji"]')
    const pollPin = pins.locator('[data-action="ch-poll"]')
    await emojiPin.waitFor({ state: 'visible' })
    await pollPin.waitFor({ state: 'visible' })
    assert.equal(await emojiPin.getAttribute('data-pin'), 'icon', 'Emoji: icon only')
    assert.equal((await emojiPin.innerText()).trim(), '', 'Emoji shows no text')
    assert.equal(await pollPin.getAttribute('data-pin'), 'primary', 'Enquete: icon and text')
    assert.equal((await pollPin.innerText()).trim(), 'Enquete')
    assert.equal(await pollPin.locator('svg').count(), 1, 'Enquete has its icon')
    const pickBox = (await head.locator('.ch-dsel').boundingBox())!
    const headBox = (await head.boundingBox())!
    for (const [name, pin] of [['emoji', emojiPin], ['poll', pollPin]] as const) {
      const b = (await pin.boundingBox())!
      assert.ok(b.x > pickBox.x + pickBox.width, `${name} pin right of the recipient`)
      assert.ok(Math.abs((b.y + b.height / 2) - (pickBox.y + pickBox.height / 2)) < 4, `${name} pin on the "para" line`)
    }
    const emojiX = (await emojiPin.boundingBox())!.x
    assert.ok(emojiX < (await pollPin.boundingBox())!.x, 'order: Emoji, then Enquete')
    const right = Math.max(...await Promise.all([emojiPin, pollPin].map(async p => { const b = (await p.boundingBox())!; return b.x + b.width })))
    const moreBox = (await pins.locator('.ab-more').boundingBox())!
    assert.ok(moreBox.x - right < 8 && headBox.x + headBox.width - (moreBox.x + moreBox.width) < 8, `pins then the more button at the row's right (${moreBox.x - right}px)`)

    // ---- 2. no loose "Enquete" line under the box; the box is "+", field, send ----
    assert.equal(await pane.locator('.ch-say-bar').count(), 0, 'no bar under the box')
    assert.equal(await pane.locator('.ch-pollbtn').count(), 0, 'no loose Enquete button')
    assert.equal(await pane.locator('.ch-say-in .ch-emoji-btn').count(), 0, 'the emoji left the box')
    assert.equal(await pane.locator('.ch-plus').count(), 0, 'no loose "+"')
    const plus = pins.locator('.ab-more')
    assert.ok(await plus.isVisible(), 'the bar\'s own "more" button, after the pins')
    assert.ok((await plus.boundingBox())!.x > (await pollPin.boundingBox())!.x, '"more" after the pins')
    assert.equal(await plus.getAttribute('aria-haspopup'), 'menu')
    await pane.locator('.ch-say').screenshot({ path: join(SHOTS, '1-caixa.png') })

    // ---- 3. the "+" opens the app's menu in sections, with everything the "+" gave before ----
    const menuRows = async (): Promise<string[]> => page.locator('#ctx-menu > li').evaluateAll(lis => lis.map(li => li.classList.contains('hd') ? `# ${li.textContent}` : (li as HTMLElement).dataset.rowId ?? '').filter(t => t !== '' && t !== 'menu.quick-actions'))
    await plus.click()
    await page.locator('#ctx-menu').waitFor({ state: 'visible' })
    const rows = await menuRows()
    for (const want of ['# Anexar', 'channels.compose.attach', '# Conversa', 'channels.compose.emoji', 'channels.compose.poll']) assert.ok(rows.includes(want), `menu has ${want} (${rows.join(', ')})`)
    assert.ok(rows.indexOf('# Anexar') < rows.indexOf('channels.compose.attach') && rows.indexOf('# Conversa') < rows.indexOf('channels.compose.emoji'), `sections in order (${rows.join(', ')})`)
    assert.equal(await page.locator('#ctx-menu li[data-row-id="channels.compose.attach"]').innerText().then(t => t.includes('Arquivo ou imagem')), true)
    for (const rid of ['channels.compose.attach', 'channels.compose.emoji', 'channels.compose.poll']) {
      for (const m of ['hide', 'pin', 'star']) assert.equal(await page.locator(`#ctx-menu li[data-row-id="${rid}"] > .ctx-slot button[data-mark="${m}"]`).count(), 1, `${rid} has ${m}`)
    }
    assert.equal(await page.locator('#ctx-menu li[data-row-id="channels.compose.attach"] > .ctx-slot button[data-mark="pin"]').getAttribute('aria-pressed'), 'false', 'Anexar is not pinned by default')
    await page.screenshot({ path: join(SHOTS, '2-menu.png') })
    // The menu's Enquete opens the form.
    await page.locator('#ctx-menu li[data-row-id="channels.compose.poll"]').click()
    await page.waitForFunction(i => window.__tether.ext.channels.view(i)?.composer?.poll.open === true, id)
    await page.keyboard.press('Escape')
    await page.waitForFunction(i => window.__tether.ext.channels.view(i)?.composer?.poll.open === false, id)

    // ---- 4. the pins act: Emoji writes at the caret, Enquete opens the form ----
    await emojiPin.click()
    const picker = pane.locator('.ch-emoji-pick')
    await picker.waitFor({ state: 'visible' })
    await picker.locator('.ch-pk-b').first().click()
    await picker.waitFor({ state: 'detached' })
    assert.ok((await field.inputValue()).length > 0, 'the emoji went into the field')
    await pollPin.click()
    await page.waitForFunction(i => window.__tether.ext.channels.view(i)?.composer?.poll.open === true, id)
    await page.keyboard.press('Escape')
    await page.waitForFunction(i => window.__tether.ext.channels.view(i)?.composer?.poll.open === false, id)

    // ---- 5. typing does not redraw the pins (they follow what the box can do, not its text) ----
    await page.evaluate(() => (window.__tether as unknown as { actionBars(reset?: boolean): unknown }).actionBars(true))
    await field.click()
    await page.keyboard.type('vinte letras aqui ok')
    const stats = await page.evaluate(() => (window.__tether as unknown as { actionBars(reset?: boolean): { refreshes: number } }).actionBars())
    console.log(`bar refreshes while typing 20 letters: ${stats.refreshes}`)
    assert.equal(stats.refreshes, 0, 'no bar redrawn by typing')

    // ---- 6. unpinning Enquete in the menu takes it off the row; it stays in the menu ----
    await plus.click()
    await page.locator('#ctx-menu').waitFor({ state: 'visible' })
    const pollRow = page.locator('#ctx-menu li[data-row-id="channels.compose.poll"]')
    await pollRow.hover()
    await pollRow.locator('button[data-mark="pin"]').click()
    await pollPin.waitFor({ state: 'detached' })
    assert.ok(await emojiPin.isVisible(), 'Emoji stays pinned')
    await page.keyboard.press('Escape')
    await plus.click()
    assert.ok((await menuRows()).includes('channels.compose.poll'), 'Enquete still in the menu')
    await page.keyboard.press('Escape')

    // ---- 7. the pins are the person's for every chat: another channel shows the same row ----
    const made2 = await ch.create(USER, { name: 'obra2', title: 'Obra 2' })
    assert.ok(made2.ok)
    const id2 = made2.channel.id
    assert.ok((await ch.join(USER, id2, a)).ok)
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id2, 'obra2'] as const)
    await page.waitForFunction(i => window.__tether.ext.channels.view(i)?.composer?.enabled === true, id2)
    const pins2 = page.locator(`.ch-pane[data-channel="${id2}"] .ch-say-to .ch-say-pins`)
    await pins2.locator('[data-action="ch-emoji"]').waitFor({ state: 'visible' })
    assert.equal(await pins2.locator('[data-action="ch-poll"]').count(), 0, 'Enquete unpinned in the other channel too')
    await pins2.locator('.ab-more').click()
    await page.locator('#ctx-menu li[data-row-id="channels.compose.poll"]').hover()
    await page.locator('#ctx-menu li[data-row-id="channels.compose.poll"] button[data-mark="pin"]').click()
    await pins2.locator('[data-action="ch-poll"]').waitFor({ state: 'visible' })
    await page.keyboard.press('Escape')
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id, 'obra'] as const)
    await pollPin.waitFor({ state: 'visible' })
    assert.ok((await emojiPin.boundingBox())!.x < (await pollPin.boundingBox())!.x, 'pinned again from the other channel: Emoji still before Enquete')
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
