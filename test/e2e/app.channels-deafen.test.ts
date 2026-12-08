// E2E of the deafen gesture in the channel pane: a tetherd in this process on a private home and pipe, one fake `claude` agent
// (test/fixtures/channels/agent.cjs, no LLM), the real app on the same pipe, hidden window. Nothing touches the person's tether.
//   1. the member's "⋯" menu has "Ensurdecer" (available to pin, not pinned: the bar keeps Calar, Tirar and the "⋯");
//   2. one click deafens at once (no dialog): the row wears the "surdo" seal without hover, and only it (deaf implies muted);
//   3. the menu now says "Fazer ouvir de novo": one click and the seal goes.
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
    const row = pane.locator(`.ch-mrow[data-member="${a}"]`)
    await row.waitFor()
    await page.mouse.move(2, 2)

    // 1. the bar is unchanged: Deafen is in the menu, available to pin, never pinned by default.
    assert.equal(await row.locator('[data-act="deafen"]').count(), 0)
    assert.equal(await row.locator('.ch-deaf-chip').count(), 0)
    const deafenRow = page.locator('#ctx-menu li', { hasText: /^Ensurdecer$/ })
    await row.locator('.ch-mmore').click()
    await deafenRow.waitFor()

    // 2. one click deafens at once; the seal shows with the mouse away, and the "calado" seal does not (deaf implies muted).
    await deafenRow.click()
    await waitUntil(() => member()?.deafened !== undefined, 10_000, 'deafened')
    // Both compositions carry the seal (the narrow row's and the wide row's second line); the width shows one of them.
    await row.locator('.ch-deaf-chip').first().waitFor({ state: 'attached' })
    await page.mouse.move(2, 2)
    const shown = row.locator('.ch-deaf-chip:visible')
    assert.equal(await shown.count(), 1, 'the seal shows without hover')
    assert.equal(await shown.innerText(), 'surdo')
    assert.equal(await row.locator('.ch-muted-chip:not(.ch-deaf-chip)').count(), 0, 'only "surdo", not "calado" too')
    assert.match((await row.getAttribute('aria-label')) ?? '', /surdo/)
    assert.equal(await page.locator('dialog.ask[open]').count(), 0, 'no confirmation')

    // 3. the menu offers the way back; one click and the seal goes.
    await row.locator('.ch-mmore').click()
    const back = page.locator('#ctx-menu li', { hasText: /^Fazer ouvir de novo$/ })
    await back.waitFor()
    assert.equal(await page.locator('#ctx-menu li', { hasText: /^Ensurdecer$/ }).count(), 0)
    await back.click()
    await waitUntil(() => member()?.deafened === undefined, 10_000, 'heard again')
    await row.locator('.ch-deaf-chip').first().waitFor({ state: 'detached' })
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
