// E2E of ↑/↓ in the speaking box walking the person's own speeches by VISUAL line: a tetherd in this process with one fake `claude` agent,
// the real app on the same pipe, hidden window. The long paragraph has no line break and only wraps by width (several lines in the box).
//   1. a draft paragraph, caret in the middle or on the last visual line: ↑ moves the caret up, the speech is not replaced;
//   2. the empty field: ↑ recalls the newest speech (the paragraph); with the caret in its middle ↑ and ↓ only move the caret;
//   3. caret on the first visual line: ↑ recalls the older speech; ↓ back to the paragraph (caret at its end, the last line);
//   4. caret on the first visual line of the paragraph: ↓ moves the caret down; on its last visual line ↓ walks past the newest (the draft);
//   5. a selection keeps the arrows for the field.
// Run alone: node --test test/e2e/app.channels-visual-line.test.ts   (one E2E at a time: the build is remade)   (one E2E at a time: the build is remade)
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
const SHOTS = 'C:/atrium/.tmp/tether-agents/channels-visual-line'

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

test('channel box: ↑/↓ walk the own speeches by visual line, not by line break', { timeout: 480_000 }, async () => {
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

    const para = 'esta é uma fala longa de um parágrafo só, sem nenhuma quebra de linha, que apenas quebra por largura dentro da caixa de fala e por isso ocupa várias linhas visuais '.repeat(4).trim()
    assert.ok(!para.includes('\n'))
    const text = (): Promise<string> => field.inputValue()
    const caret = (): Promise<number> => field.evaluate(e => (e as HTMLTextAreaElement).selectionStart)
    const lineH = await field.evaluate(e => parseFloat(getComputedStyle(e).lineHeight) || 20)
    const setCaret = (i: number): Promise<void> => field.evaluate((e, n) => { const t = e as HTMLTextAreaElement; t.focus(); t.setSelectionRange(n, n) }, i)
    const say = async (t: string): Promise<void> => {
      await field.fill(t)
      await page.keyboard.press('Enter')
      await pane.locator('.ch-msg', { hasText: t.slice(0, 30) }).first().waitFor()
      await page.waitForFunction(i => (document.querySelector(`.ch-pane[data-channel="${i}"] .ch-field`) as HTMLTextAreaElement).value === '', id)
    }
    await say('fala curta antiga')
    await say(para)

    // ---- 1. a draft paragraph: the arrows are the caret's, the speech stays ----
    const draft = `rascunho: ${para}`
    await field.fill(draft)
    // Three visual lines at least, whatever the width of the box: the caret needs a middle line to stand on.
    assert.ok(await field.evaluate(e => e.scrollHeight) > lineH * 3.5, 'the paragraph wraps over three visual lines or more')
    await setCaret(draft.length)
    await page.keyboard.press('ArrowUp')
    assert.equal(await text(), draft, 'last visual line: ↑ did not walk')
    assert.ok(await caret() < draft.length, 'the caret went up a line')
    const middle = await caret()
    await page.keyboard.press('ArrowUp')
    assert.equal(await text(), draft, 'middle line: ↑ did not walk')
    assert.ok(await caret() < middle, 'the caret kept going up')
    await page.keyboard.press('ArrowDown')
    assert.equal(await text(), draft, '↓ with no walk going on does nothing to the speech')

    // ---- 2. the empty field recalls the newest; in its middle the arrows move the caret ----
    await field.fill('')
    await page.keyboard.press('ArrowUp')
    assert.equal(await text(), para, 'empty field: ↑ recalls the newest speech')
    assert.equal(await caret(), para.length, 'caret at the end of the recalled speech')
    await page.keyboard.press('ArrowUp')
    assert.equal(await text(), para, 'recalled paragraph, last visual line: ↑ moves the caret, does not walk')
    const up1 = await caret()
    assert.ok(up1 < para.length, 'the caret went up')
    await page.keyboard.press('ArrowDown')
    assert.equal(await text(), para, 'recalled paragraph, middle line: ↓ moves the caret, does not walk')
    assert.ok(await caret() > up1, 'the caret went down')

    // ---- 3. first visual line: ↑ recalls the older speech, ↓ brings the paragraph back ----
    await setCaret(10)
    await page.keyboard.press('ArrowUp')
    assert.equal(await text(), 'fala curta antiga', 'first visual line: ↑ walks to the older speech')
    await page.keyboard.press('ArrowDown')
    assert.equal(await text(), para, '↓ walks back to the paragraph')
    assert.equal(await caret(), para.length, 'caret at its end, the last visual line')

    // ---- 4. first visual line of the paragraph: ↓ moves the caret; last visual line: ↓ walks past the newest ----
    await setCaret(0)
    await page.keyboard.press('ArrowDown')
    assert.equal(await text(), para, 'first visual line of a multi-line paragraph: ↓ does not walk')
    assert.ok(await caret() > 0, 'the caret went down')
    await setCaret(para.length)
    await page.keyboard.press('ArrowDown')
    assert.equal(await text(), '', 'last visual line: ↓ goes past the newest, back to the empty field')

    // ---- 5. a selection keeps the arrows for the field ----
    await page.keyboard.press('ArrowUp')
    assert.equal(await text(), para)
    await field.evaluate(e => { const t = e as HTMLTextAreaElement; t.setSelectionRange(0, 5) })
    await page.keyboard.press('ArrowUp')
    assert.equal(await text(), para, 'selection: ↑ does not walk')
    await page.keyboard.press('ArrowDown')
    assert.equal(await text(), para, 'selection: ↓ does not walk')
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
