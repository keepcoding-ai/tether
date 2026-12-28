// E2E of the channel's scroll across a restart of the app: a channel with enough speech to scroll is read in the middle, the app is
// closed and opened again over the same data directory (the daemon stays, as it does when the person closes the window), and the
// conversation opens at its end: following it (stick) and with the top at height - client.
// A tetherd in this process on a private home and pipe, a fake `claude` agent (no LLM), hidden window. Nothing touches the person's tether.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.channels-scroll-restart.test.ts   (one E2E at a time: the build is remade)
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
import type { PaneSnapshot } from '../../extensions/channels/renderer/channel-pane.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  ext: { channels: {
    open(channelId: string, name?: string): void
    view(channelId: string): PaneSnapshot | undefined
    scrollTo(channelId: string, top: number): void
  } }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
/** Lines seeded straight into the record: more than two pages of 50, so the conversation scrolls. */
const SEEDED = 120

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
  return { app, page }
}

test('channel pane: after the app restarts over the same data, the conversation opens at its end', { timeout: 420_000 }, async () => {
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
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^CLAUDE/i.test(k)) env[k] = v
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
    const a = (await doorApi.slots.create({ kind: 'claude', cwd: home, name: 'conferente' })).slotId
    await waitUntil(() => doorApi.slots.get(a)?.status === 'running' && doorApi.slots.readScreen(a).data.includes('READY'), 30_000, 'conferente running')
    await waitUntil(() => doorApi.delivery.pathOf(a) === 'inside', 30_000, 'conferente opened its stream')
    const made = await ch.create(USER, { name: 'obra', title: 'Obra' })
    assert.ok(made.ok)
    const id = made.channel.id
    assert.ok((await ch.join(USER, id, a)).ok)
    const nameA = ch.nameOf(a)
    for (let i = 1; i <= SEEDED; i++) await ch.store.append(id, { kind: 'message', from: { seat: a, id: a, name: nameA, role: 'member' }, body: `fala ${i}` })

    const view = (p: Page): Promise<PaneSnapshot | undefined> => p.evaluate(i => window.__tether.ext.channels.view(i), id)
    const gap = (s: PaneSnapshot['scroll']): number => s.height - s.client - s.top
    const waitView = async (p: Page, what: string, ok: (s: PaneSnapshot['scroll']) => boolean): Promise<PaneSnapshot['scroll']> => {
      const end = Date.now() + 15_000
      let last: PaneSnapshot['scroll'] | undefined
      for (;;) {
        last = (await view(p))?.scroll
        if (last && ok(last)) return last
        if (Date.now() > end) throw new Error(`timeout: ${what} (${JSON.stringify(last)})`)
        await sleep(100)
      }
    }

    // ---- before: open the channel, read the middle of it --------------------------------------------------------------------------
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.evaluate(i => window.__tether.ext.channels.open(i), id)
    await waitView(page, 'the channel, at its end', s => s.client > 0 && s.height > s.client * 2 && gap(s) <= 1)
    const first = (await view(page))!.scroll
    await page.evaluate(([i, t]) => window.__tether.ext.channels.scrollTo(i!, t!), [id, Math.round((first.height - first.client) / 2)] as const)
    const mid = await waitView(page, 'reading the middle', s => s.stick === false)
    assert.ok(gap(mid) > 300, `the person is far from the end (${JSON.stringify(mid)})`)
    await sleep(2_000) // the layout and the view's state are saved by now

    // ---- the app closes and opens again over the same data directory ---------------------------------------------------------------
    await killElectron(app, root)
    app = undefined
    ;({ app, page } = await launch(home, pipe))
    if (!(await page.evaluate(p => window.__tether.panelIds().includes(p), `channel:${id}`))) {
      await page.waitForFunction(p => window.__tether.panelIds().includes(p), `channel:${id}`, { timeout: 5_000 }).catch(async () => {
        console.log(`a guia do canal não voltou sozinha (guias: ${(await page.evaluate(() => window.__tether.panelIds())).join(', ')}); aberta pelo gancho`)
        await page.evaluate(i => window.__tether.ext.channels.open(i), id)
      })
    }
    await waitView(page, 'the channel loaded', s => s.client > 0 && s.height > s.client)
    await sleep(1_500) // whatever the restore does settles before it is measured
    const after = (await view(page))!
    console.log(`depois de reabrir: ${JSON.stringify(after.scroll)}`)
    assert.equal(after.scroll.stick, true, `following the end (${JSON.stringify(after.scroll)})`)
    assert.ok(Math.abs(after.scroll.top - (after.scroll.height - after.scroll.client)) <= 4, `top near height - client (${JSON.stringify(after.scroll)})`)
    assert.equal(after.rows.at(-1)?.text, `fala ${SEEDED}`, 'the last speech is the one in view')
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
