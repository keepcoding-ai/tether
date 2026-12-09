// E2E of the channel bar's fixed places (barra-chat-fixa): a tetherd in this process on a private home and pipe, two fake `claude`
// agents, the real app on the same pipe, hidden window. The icons that are always there never leave their place:
//   a. a pin appearing and going (the dynamic one, at the left) moves neither the add ("Juntar agente") nor the lock;
//   b. the lock changing state (can start a reserved conversation -> cannot) is still there, disabled, saying why, and moves nothing;
//   c. a closed channel keeps the lock (disabled, "encerrado") and the right edge of the add's place and the members' button.
// Run alone: node --test --test-concurrency=1 test/e2e/app.channel-bar-fixed.test.ts   (the build is remade)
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

test('channel bar: the fixed icons keep their place while pins, the lock and the channel state change', { timeout: 300_000 }, async () => {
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
    await pane.locator(`.ch-mrow[data-member="${b}"]`).waitFor()

    // The place of each icon, as the person sees it: the left edge of the lock, the right edge of the add's place (join and
    // reopen share it, and their widths differ), the left edge of the members' button.
    type Places = { lock: number; addRight: number; members: number }
    const places = async (): Promise<Places> => pane.evaluate(root => {
      const bar = root.querySelector('.ch-head .ch-bar')!
      const vis = (sel: string): HTMLElement | undefined => [...bar.querySelectorAll<HTMLElement>(sel)].find(e => !e.hidden)
      const lock = bar.querySelector<HTMLElement>('.ch-reserve-btn')
      const add = vis('.ch-join') ?? vis('.ch-reopen')
      const members = bar.querySelector<HTMLElement>('button[aria-controls]')
      const x = (e: HTMLElement | null | undefined): number => (e ? Math.round(e.getBoundingClientRect().x) : NaN)
      return { lock: x(lock), addRight: add ? Math.round(add.getBoundingClientRect().right) : NaN, members: x(members) }
    })
    const same = (before: Places, after: Places, keys: Array<keyof Places>, what: string): void => {
      for (const k of keys) assert.equal(after[k], before[k], `${k} moved ${before[k]}\u2192${after[k]} when ${what}; the fixed icons of the channel bar must keep their place (channel-pane.ts buildBar/paintBar)`)
    }
    const lock = pane.locator('.ch-head .ch-reserve-btn')
    const pinsBtn = pane.locator('.ch-head .ch-pins-btn')
    await pane.locator('.ch-head .ch-join').waitFor({ state: 'visible' })
    await lock.waitFor({ state: 'visible' })
    assert.equal(await lock.isDisabled(), false, 'the lock must be enabled: open channel, two members, nothing reserved')
    const base = await places()
    for (const k of Object.keys(base) as Array<keyof Places>) assert.ok(Number.isFinite(base[k]), `${k} has no place in the bar at the start (is its button drawn?)`)

    // a. a pin appears, then goes.
    const said = await ch.say(USER, hz, { body: 'fala para fixar' })
    assert.ok(said.ok)
    assert.ok((await ch.pin(USER, hz, said.line.seq, true)).ok)
    await pinsBtn.waitFor({ state: 'visible' })
    same(base, await places(), ['lock', 'addRight', 'members'], 'a pin appeared')
    assert.ok((await ch.pin(USER, hz, said.line.seq, false)).ok)
    await pinsBtn.waitFor({ state: 'hidden' })
    same(base, await places(), ['lock', 'addRight', 'members'], 'the pin went')

    // b. the lock goes from "can" to "cannot" (a reserved conversation starts): still there, disabled, with the reason.
    assert.ok((await ch.reserve(USER, hz, [a])).ok)
    await pane.locator('.ch-head .ch-reserve-btn:disabled').waitFor({ state: 'visible' })
    const reservedTip = (await lock.getAttribute('title')) ?? ''
    assert.match(reservedTip, /reservad/i, `the disabled lock's title must say the cause (already reserved) and the next step; got "${reservedTip}"`)
    same(base, await places(), ['lock', 'addRight', 'members'], 'the lock went from can to cannot (reserved)')
    assert.ok((await ch.unreserve(USER, hz)).ok)
    await pane.locator('.ch-head .ch-reserve-btn:enabled').waitFor({ state: 'visible' })
    same(base, await places(), ['lock', 'addRight', 'members'], 'the lock came back to can')

    // c. closed: the lock stays, disabled, saying "encerrado", and every fixed icon keeps its place (join and reopen share one width).
    assert.ok((await ch.close(USER, hz)).ok)
    await pane.locator('.ch-head .ch-reopen').waitFor({ state: 'visible' })
    await pane.locator('.ch-head .ch-reserve-btn:disabled').waitFor({ state: 'visible' })
    const closedTip = (await lock.getAttribute('title')) ?? ''
    assert.match(closedTip, /encerrad/i, `the disabled lock's title must say the channel is closed and what to do (reopen it); got "${closedTip}"`)
    same(base, await places(), ['lock', 'addRight', 'members'], 'the channel closed (join became reopen: the add keeps one width)')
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
