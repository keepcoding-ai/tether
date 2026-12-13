// E2E of the reserved conversation in the channel pane (canais-surdo, step 5): a tetherd in this process on a private home and
// pipe, two fake `claude` agents (test/fixtures/channels/agent.cjs, no LLM), the real app on the same pipe, hidden window.
//   1. the bar has "Conversa reservada"; it opens the choice of who hears, nobody ticked;
//   2. ticking one agent and "Iniciar" starts it: the band in the header and over the box say who hears, the lock stays but is disabled, and
//      the one left out is not among who hears (the pane lists no members: the count in the header opens their box);
//   3. a speech said meanwhile wears the discreet mark "reservada";
//   4. "Encerrar" ends it: both bands go and the lock is enabled again.
// Run alone: node --test --test-concurrency=1 test/e2e/app.channels-reserve.test.ts   (the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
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
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { USER } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  ext: { channels: { run(id: string, arg?: unknown): void } }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))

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
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('channel pane: start a reserved conversation, its bands and mark, and end it', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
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
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  for (const d of registerChannelRequests(doorApi, Promise.resolve(ch))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    const a = (await doorApi.slots.create({ kind: 'claude', cwd: home, name: 'conferente', desk: 'desk-1' })).slotId
    const b = (await doorApi.slots.create({ kind: 'claude', cwd: home, name: 'revisor', desk: 'desk-1' })).slotId
    for (const s of [a, b]) {
      await waitUntil(() => doorApi.slots.get(s)?.status === 'running' && doorApi.slots.readScreen(s).data.includes('READY'), 30_000, 'agent running')
      await waitUntil(() => doorApi.delivery.pathOf(s) === 'inside', 30_000, 'agent opened its stream')
    }

    const made = await ch.create(USER, { name: 'horizontes' })
    assert.ok(made.ok)
    const hz = made.channel.id
    assert.ok((await ch.join(USER, hz, a)).ok)
    assert.ok((await ch.join(USER, hz, b)).ok)

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function')
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), a)
    const pane = page.locator(`.ch-pane[data-channel="${hz}"]`)
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1900, 760) })
    await page.evaluate(id => window.__tether.ext.channels.run('channels.open', { channel: id }), hz)
    await pane.waitFor()
    await pane.locator('.ch-sub button.ch-count', { hasText: '2 membros' }).waitFor()

    // 1. the button, and the choice with nobody ticked.
    const btn = pane.locator('.ch-head [data-id="channels.reserve"]')
    await btn.waitFor({ state: 'visible' })
    await btn.click()
    const box = pane.locator('.ch-reservebox')
    await box.waitFor()
    assert.equal(await box.locator('input.ch-rb-tick').count(), 2)
    assert.equal(await box.locator('input.ch-rb-tick:checked').count(), 0, 'she alone by default')
    await box.locator(`input.ch-rb-tick[value="${a}"]`).check()
    await box.locator('.ch-rb-start').click()

    // 2. it lasts: the bands, the button gone, the one left out hears nothing.
    await waitUntil(() => ch.store.get(hz)!.reserved?.heard.join() === a, 10_000, 'reserved with a')
    const band = pane.locator('.ch-head .ch-reserve-band')
    await band.waitFor({ state: 'visible' })
    assert.match(await band.innerText(), /Conversa reservada: só você e conferente ouvem/)
    const sayBand = pane.locator('.ch-say-reserved')
    await sayBand.waitFor({ state: 'visible' })
    await pane.locator('.ch-head [data-id="channels.reserve"]:disabled').waitFor({ state: 'visible' })
    await box.waitFor({ state: 'detached' })
    assert.deepEqual(ch.store.get(hz)!.reserved?.heard, [a], 'the one left out (b) is not among who hears')
    assert.equal(ch.store.get(hz)!.members[b]?.deafened, undefined, 'left out only by the reserve, not deafened on its own')

    // 3. a speech said meanwhile wears the mark.
    const field = pane.locator('.ch-field')
    await field.fill('combinado só entre nós')
    await field.press('Enter')
    const msg = pane.locator('.ch-msg', { hasText: 'combinado só entre nós' })
    await msg.waitFor()
    await msg.locator('.ch-reserved-mark').waitFor()
    assert.equal(await msg.locator('.ch-reserved-mark').innerText(), 'reservada')

    // 4. "Encerrar" (the header's): both bands go, the button comes back.
    await band.locator('.ch-reserve-end').click()
    await waitUntil(() => ch.store.get(hz)!.reserved === undefined, 10_000, 'ended')
    await band.waitFor({ state: 'hidden' })
    await sayBand.waitFor({ state: 'hidden' })
    await pane.locator('.ch-head [data-id="channels.reserve"]:enabled').waitFor({ state: 'visible' })
    assert.equal(ch.store.get(hz)!.reserved, undefined, 'the one left out hears again')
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
