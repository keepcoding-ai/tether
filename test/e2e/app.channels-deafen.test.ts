// E2E of the deafen gesture in the channel pane (by its commands, through the members' box): a tetherd in this process on a private home and pipe, one fake `claude` agent
// (test/fixtures/channels/agent.cjs, no LLM), the real app on the same pipe, hidden window. Nothing touches the person's tether.
//   1. "Ensurdecer agente…" opens the members' box (no column in the pane): mark the member and confirm;
//   2. it deafens at once (no dialog) and the notice says so;
//   3. "Devolver a audição…" lists the deafened one: one confirm and it hears again.
// Run alone: node --test --test-concurrency=1 test/e2e/app.channels-deafen.test.ts   (the build is remade)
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

test('channel pane: deafen and call back from the member menu', { timeout: 300_000 }, async () => {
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
    await waitUntil(() => doorApi.slots.get(a)?.status === 'running' && doorApi.slots.readScreen(a).data.includes('READY'), 30_000, 'agent running')
    await waitUntil(() => doorApi.delivery.pathOf(a) === 'inside', 30_000, 'agent opened its stream')

    const made = await ch.create(USER, { name: 'horizontes' })
    assert.ok(made.ok)
    const hz = made.channel.id
    assert.ok((await ch.join(USER, hz, a)).ok)

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function')
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), a)
    const pane = page.locator(`.ch-pane[data-channel="${hz}"]`)
    const member = () => ch.store.get(hz)!.members[a]
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1900, 760) })
    await page.evaluate(id => window.__tether.ext.channels.run('channels.open', { channel: id }), hz)
    await pane.waitFor()
    await page.waitForFunction(id => (document.querySelector(`.ch-pane[data-channel="${id}"]`)?.clientWidth ?? 0) >= 560, hz)
    const picker = page.locator('dialog.picker[open]')
    const rows = picker.locator('li.pk-item')
    await pane.locator('.ch-sub button.ch-count', { hasText: '1 membro' }).waitFor()
    assert.equal(await pane.locator('.ch-members').count(), 0, 'the pane has no members column: the gesture is the box\'s')
    await page.mouse.move(2, 2)

    // 1. Deafen is a command (the palette's): the box lists the members, marks one and acts at once (no dialog).
    assert.equal(member()?.deafened, undefined)
    await page.evaluate(id => window.__tether.ext.channels.run('channels.deafen', { channel: id }), hz)
    await picker.waitFor()
    assert.equal(await picker.locator('.pk-title').innerText(), 'Ensurdecer em #horizontes')
    await rows.filter({ hasText: ch.nameOf(a) }).click()
    await picker.locator('.pk-confirm').click()

    // 2. one confirm deafens at once; the notice offers the way back.
    await waitUntil(() => member()?.deafened !== undefined, 10_000, 'deafened')
    assert.equal(await page.locator('dialog.ask[open]').count(), 0, 'no confirmation')
    await page.getByText(`${ch.nameOf(a)} ensurdecido.`).first().waitFor()

    // 3. the list of the way back has the deafened one (said so in its row); one click and it hears again.
    await page.evaluate(id => window.__tether.ext.channels.run('channels.undeafen', { channel: id }), hz)
    await picker.waitFor()
    assert.equal(await picker.locator('.pk-title').innerText(), 'Devolver a audição em #horizontes')
    // The way back is a plain list (as Devolver a voz): a click on the row gives the hearing back.
    await rows.filter({ hasText: 'ensurdecido' }).click()
    await waitUntil(() => member()?.deafened === undefined, 10_000, 'heard again')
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
