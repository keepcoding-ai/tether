// E2E of the "<name> está pensando…" strip of the channel pane: it is laid over the foot of the messages and has no height in the layout.
//   1. with the strip on and off the last message keeps its position, the message list its scrollTop and scrollHeight, and the foot its height;
//   2. the strip lets clicks through (pointer-events: none) and sits just above the box;
//   3. it fades out while the mouse is within 48px of it and comes back when the mouse goes away or leaves the pane.
// The strip is switched on as the pane does it (the `on` class and its words): the busy state of a real agent pane is not what is proved here.
// Run alone: node --test test/e2e/app.channels-thinking-overlay.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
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
const SHOTS = 'C:/atrium/.tmp/tether-agents/chat-thinking-overlay'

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
test('channel pane: the thinking strip is an overlay (no layout change) that fades near the mouse', { timeout: 480_000 }, async () => {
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
    for (let i = 0; i < 40; i++) assert.ok((await ch.say(a, id, { body: `Mensagem ${i}: texto para a lista passar da altura do painel.` })).ok)

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
    const pane = page.locator(`.ch-pane[data-channel="${id}"]`)
    const strip = pane.locator('.ch-thinking')
    const msgs = pane.locator('.ch-msgs')
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id, 'obra'] as const)
    await page.waitForFunction(i => window.__tether.ext.channels.view(i)?.composer?.enabled === true, id)
    await pane.locator('.ch-msg', { hasText: 'Mensagem 39' }).waitFor()
    await msgs.evaluate(e => { e.scrollTop = e.scrollHeight })
    const settle = (ms = 450): Promise<void> => new Promise(r => setTimeout(r, ms))
    await settle()
    const measure = (): Promise<{ lastTop: number; scrollTop: number; scrollHeight: number; footH: number; msgsH: number }> => pane.evaluate(p => {
      const m = p.querySelector('.ch-msgs') as HTMLElement
      const last = [...m.querySelectorAll('.ch-msg')].pop() as HTMLElement
      return { lastTop: last.getBoundingClientRect().top, scrollTop: m.scrollTop, scrollHeight: m.scrollHeight, footH: (p.querySelector('.ch-foot') as HTMLElement).getBoundingClientRect().height, msgsH: m.getBoundingClientRect().height }
    })
    // A screenshot of the hidden window hangs while the dots keep animating: the shots freeze them first.
    const still = (): Promise<void> => strip.evaluate(e => { e.querySelectorAll<HTMLElement>('.ch-thinking-dots').forEach(d => { d.style.animation = 'none' }) })
    // The hidden window paints in bursts: a shot that times out is asked again.
    const shot = async (name: string): Promise<void> => {
      for (let i = 0; ; i++) {
        try { await page.screenshot({ path: join(SHOTS, name), clip: (await pane.boundingBox())!, timeout: 8000 }); return } catch (e) { if (i >= 2) throw e; await settle(300) }
      }
    }
    const opacity = (): Promise<number> => strip.evaluate(e => Number(getComputedStyle(e).opacity))
    // The fade is a CSS transition: it is read until it reaches the value (frames come slowly in the hidden window).
    const expectOpacity = async (want: number, why: string): Promise<void> => {
      const end = Date.now() + 5000
      let got = await opacity()
      while (got !== want && Date.now() < end) { await settle(100); got = await opacity() }
      assert.equal(got, want, why)
    }
    const setOn = (on: boolean): Promise<void> => strip.evaluate((e, on) => {
      if (on) e.replaceChildren(Object.assign(document.createElement('span'), { className: 'ch-thinking-text', textContent: 'conferente está pensando' }), Object.assign(document.createElement('span'), { className: 'ch-thinking-dots', textContent: '…' }))
      e.classList.toggle('on', on)
    }, on)

    // ---- 1. on / off: nothing moves ----
    const off0 = await measure()
    // The fade is 250ms of opacity; after saying so the test reads the end states with the transition off, so it does not depend on the window
    // producing frames (a hidden window may paint none, and a transition does not advance without frames).
    assert.match(await strip.evaluate(e => getComputedStyle(e).transition), /opacity 0.25s/, 'the fade is 250ms')
    await strip.evaluate(e => { e.style.transition = 'none' })
    await expectOpacity(0, 'the strip is invisible when off')
    assert.equal(await strip.evaluate(e => getComputedStyle(e).position), 'absolute')
    await setOn(true)
    await settle()
    const on1 = await measure()
    await expectOpacity(1, 'the strip shows')
    assert.deepEqual(on1, off0, 'the last message, the scroll and the foot did not move when the strip came')
    await still()
    await shot('1-ligado.png')

    // ---- 2. clicks go through; the strip is just above the box ----
    const sb = (await strip.boundingBox())!
    const cb = (await pane.locator('.ch-say').boundingBox())!
    assert.ok(Math.abs(sb.y + sb.height - cb.y) <= 14, `the strip ends at the box (${sb.y + sb.height} vs ${cb.y})`)
    assert.equal(await page.evaluate(([x, y]) => (document.elementFromPoint(x!, y!) as HTMLElement | null)?.closest('.ch-thinking') === null, [sb.x + sb.width / 2, sb.y + sb.height / 2] as const), true, 'clicks pass through')

    // ---- 3. the mouse near it: it goes away; far or out of the pane: it comes back ----
    await page.evaluate(() => { (window as unknown as { __mm: number }).__mm = 0; document.addEventListener('mousemove', () => { (window as unknown as { __mm: number }).__mm++ }, true) })
    await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2 - 30)
    await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2 - 28)
    await settle()
    await expectOpacity(0, 'near the mouse it fades out')
    assert.deepEqual(await measure(), off0, 'nothing moved while it faded')
    await still()
    await shot('2-mouse-perto.png')
    const pb = (await pane.boundingBox())!
    await page.mouse.move(sb.x + sb.width / 2, pb.y + 20)
    await settle()
    await expectOpacity(1, 'far from the mouse it is back')
    await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2 - 20)
    await settle()
    await expectOpacity(0, 'opacity')
    await pane.dispatchEvent('mouseleave')
    await settle()
    await expectOpacity(1, 'leaving the pane brings it back')

    // ---- off again: still nothing moved ----
    await setOn(false)
    await settle()
    assert.deepEqual(await measure(), off0, 'nor when it goes')
    await expectOpacity(0, 'opacity')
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
