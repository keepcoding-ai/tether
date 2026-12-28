// E2E of the channel's reading anchor and jump button: a reader in the middle of the history is not moved by lines that come, by
// content that changes height above her, or by the repaint; the "na sola" is 80px; the jump is a round grey button with the count
// in orange ("99+" from a hundred, test/unit/ext.channels-reading-jump.test.ts); her own speech takes her to the end.
// Run alone: node --test test/e2e/app.channels-scroll-anchor.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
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
import { assertOnTop, pickOption, selectText, shootSelect } from './select-kit.ts'

type Hooks = {
  panelIds(): string[]
  activeId(): string | undefined
  currentPane(): string | undefined
  activeDesk(): string
  deskOf(slotId: string): string | undefined
  switchDesk(id: string): void
  activate(slotId: string): void
  openSlot(slotId: string): void
  openMove(slotId: string): void
  ext: { channels: {
    open(channelId: string, name?: string): void
    view(channelId: string): PaneSnapshot | undefined
    kept(channelId: string): boolean
    scrollTo(channelId: string, top: number): void
    loadOlder(channelId: string): Promise<void>
    wearEmblem(paneId: string, emblemId: string | undefined): void
  } }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = 'C:/atrium/.tmp/tether-agents/chat-scroll-anchor'
const SHOTS_B = 'C:/atrium/.tmp/tether-agents/onda-3/u1b'
/** Lines seeded straight into the record (more than two pages of 50). */
const SEEDED = 120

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
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.error(`renderer ${m.type()}: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('channel pane: the reader keeps her place, the jump button, the first line for her', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  mkdirSync(SHOTS_B, { recursive: true })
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
    const running = async (name: string): Promise<string> => {
      const id = (await doorApi.slots.create({ kind: 'claude', cwd: home, name })).slotId
      await waitUntil(() => doorApi.slots.get(id)?.status === 'running' && doorApi.slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
      await waitUntil(() => doorApi.delivery.pathOf(id) === 'inside', 30_000, `${name} opened its stream`)
      return id
    }
    const a = await running('conferente')
    const b = await running('bancada')

    // The record: a channel of the person, two members, one muted (real gestures: they leave system lines), then a long history.
    const made = await ch.create(USER, { name: 'obra', title: 'Obra' })
    assert.ok(made.ok)
    const id = made.channel.id
    assert.ok((await ch.join(USER, id, a)).ok)
    assert.ok((await ch.join(USER, id, b)).ok)
    assert.ok((await ch.mute(USER, id, b)).ok)
    const nameA = ch.nameOf(a)
    const nameB = ch.nameOf(b)
    for (let i = 1; i <= SEEDED; i++) {
      const from = i % 2 === 0 ? { seat: a, id: a, name: nameA } : { seat: b, id: b, name: nameB }
      await ch.store.append(id, { kind: 'message', from: { ...from, role: 'member' }, body: `fala ${i}`, ...(i % 10 === 0 ? { to: [nameA] } : {}) })
    }
    const total = (await ch.store.lastSeq(id))

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function').catch(async (e: unknown) => {
      const seen = await page.evaluate(() => Object.keys(window.__tether.ext ?? {}))
      throw new Error(`the channels hooks never came (extensions with hooks: ${seen.join(', ')}); ${(e as Error).message}`)
    })
    const view = (): Promise<PaneSnapshot | undefined> => page.evaluate(i => window.__tether.ext.channels.view(i), id)
    const state = (): Promise<{ desk: string; active: string | undefined; current: string | undefined }> =>
      page.evaluate(() => ({ desk: window.__tether.activeDesk(), active: window.__tether.activeId(), current: window.__tether.currentPane() }))
    const paneId = `channel:${id}`
    const msgs = page.locator(`.ch-pane[data-channel="${id}"] .ch-msgs`)
    const atEnd = async (): Promise<boolean> => { const s = (await view())!.scroll; return s.height - (s.top + s.client) <= 24 }
    // The page forbids eval (CSP): the test polls the snapshot and judges it here.
    const waitView = async (what: string, fn: (v: PaneSnapshot) => boolean, ms = 15_000): Promise<void> => {
      const end = Date.now() + ms
      for (;;) {
        const s = await view()
        if (s !== undefined && fn(s)) return
        if (Date.now() > end) throw new Error(`timeout: ${what}\n${JSON.stringify(s ? { loaded: s.loaded, scroll: s.scroll, unread: s.unread, last: s.last, tail: s.rows.slice(-4).map(r => r.text) } : s)}`)
        await new Promise(r => setTimeout(r, 100))
      }
    }

    // ---- 0. open: the newest page, at the end ----
    console.log('step 0')
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id, 'obra'] as const)
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), paneId)
    await waitView('pane loaded', v => v.loaded)
    await waitView('at the end', v => v.scroll.client > 0 && v.scroll.height - (v.scroll.top + v.scroll.client) <= 1)
    const say = async (who: string, body: string, to?: string[]): Promise<number> => {
      const r = await ch.say(who, id, { body, ...(to ? { to } : {}) })
      assert.ok(r.ok, `say refused: ${JSON.stringify(r)}`)
      return r.line.seq
    }
    const scrollTo = (top: number) => page.evaluate(([i, t]) => window.__tether.ext.channels.scrollTo(i!, t!), [id, top] as const)
    const frames = () => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    const gap = async (): Promise<number> => { const s = (await view())!.scroll; return s.height - (s.top + s.client) }
    /** The first speech in view (its bottom under the view's top) and how far its top sits under the view's top. */
    const firstVisible = () => page.evaluate(i => {
      const m = document.querySelector<HTMLElement>(`.ch-pane[data-channel="${i}"] .ch-msgs`)!
      const top = m.getBoundingClientRect().top
      for (const e of Array.from(m.querySelectorAll<HTMLElement>('.ch-msg'))) {
        const r = e.getBoundingClientRect()
        if (r.bottom > top) return { seq: Number(e.dataset.seq), off: r.top - top }
      }
      return undefined
    }, id)
    const bar = page.locator(`.ch-pane[data-channel="${id}"] .ch-newbar`)

    // ---- 1. item 7: the reader in the middle does not move ----
    console.log('step 1')
    await scrollTo(((await view())!.scroll.height - (await view())!.scroll.client) / 2)
    await waitView('reading', v => v.scroll.stick === false)
    const before = (await firstVisible())!
    for (let i = 1; i <= 6; i++) await say(a, `chegou ${i}`)
    await waitView('six counted', v => v.unread === 6)
    await frames()
    let now = (await firstVisible())!
    assert.equal(now.seq, before.seq)
    assert.ok(Math.abs(now.off - before.off) <= 1, `lines that came moved the reader (${before.off} -> ${now.off})`)
    // Content above her grows (an image that loads, a block that opens): she stays where she is.
    await page.evaluate(i => {
      const rows = Array.from(document.querySelectorAll<HTMLElement>(`.ch-pane[data-channel="${i}"] .ch-msg`))
      for (const r of rows.slice(0, 3)) r.style.minHeight = '160px'
    }, id)
    await frames()
    now = (await firstVisible())!
    assert.ok(Math.abs(now.off - before.off) <= 1, `growth above moved the reader (${before.off} -> ${now.off})`)
    // A repaint (a line comes) draws the rows again without that growth: she is still where she was.
    await say(a, 'chegou 7')
    await waitView('seven counted', v => v.unread === 7)
    await frames()
    now = (await firstVisible())!
    assert.equal(now.seq, before.seq)
    assert.ok(Math.abs(now.off - before.off) <= 1, `the repaint moved the reader (${before.off} -> ${now.off})`)

    // ---- 2. item 2: the round grey button with the count on its corner ----
    console.log('step 2')
    assert.equal(await bar.isVisible(), true)
    assert.equal((await bar.textContent())!.trim(), '7')
    const look = await bar.evaluate(e => {
      const cs = getComputedStyle(e)
      const n = e.querySelector('.ch-newbar-n')!
      const r = e.getBoundingClientRect()
      const c = e.closest('.ch-pane')!.querySelector('.ch-composer-slot')!.getBoundingClientRect()
      const nr = n.getBoundingClientRect()
      return { w: r.width, h: r.height, radius: cs.borderRadius, bottom: r.bottom, composerTop: c.top, badgeTop: nr.top, badgeRight: nr.right, right: r.right, hasArrow: e.querySelector('svg') !== null }
    })
    assert.ok(Math.abs(look.w - look.h) <= 1 && look.w <= 40, `round: ${look.w}x${look.h}`)
    assert.match(look.radius, /50%|^(1[7-9]|[2-9]\d)px/)
    assert.ok(look.bottom <= look.composerTop, 'above the speaking box')
    assert.ok(look.badgeTop < look.bottom - look.h / 2 && look.badgeRight >= look.right - 2, 'the number sits on the top corner')
    assert.equal(look.hasArrow, true)

    // ---- 3. item 3: her own speech always goes to the end and clears the count ----
    console.log('step 3')
    await say(USER, 'minha fala')
    await waitView('at the end with no count', v => v.unread === 0 && v.scroll.stick && v.scroll.height - (v.scroll.top + v.scroll.client) <= 1)
    assert.equal(await bar.isVisible(), false)

    // ---- 4. item 1: "na sola" is 80px ----
    console.log('step 4')
    await scrollTo((await view())!.scroll.height)
    const maxTop = (await view())!.scroll.height - (await view())!.scroll.client
    await scrollTo(maxTop - 60)
    assert.equal((await view())!.scroll.stick, true, '60px from the end is at the end')
    await say(a, 'acompanha')
    await waitView('followed', v => v.unread === 0 && v.scroll.height - (v.scroll.top + v.scroll.client) <= 1)
    await scrollTo((await view())!.scroll.height - (await view())!.scroll.client - 100)
    assert.equal((await view())!.scroll.stick, false, '100px from the end is reading')
    const held = (await view())!.scroll.top
    await say(a, 'nao acompanha')
    await waitView('counted', v => v.unread === 1)
    assert.ok(Math.abs((await view())!.scroll.top - held) <= 1, 'it did not follow')

    // ---- 5. item 5: the click goes down (glides near, jumps far), clears the count and follows again ----
    console.log('step 5')
    await bar.click()
    await waitView('near click at the end', v => v.unread === 0 && v.scroll.stick && v.scroll.height - (v.scroll.top + v.scroll.client) <= 1)
    assert.equal(await bar.isVisible(), false)
    await scrollTo(0)
    await waitView('reading the top', v => v.scroll.stick === false)
    await say(a, 'longe')
    await waitView('one counted', v => v.unread === 1)
    await bar.click()
    await waitView('far click at the end', v => v.unread === 0 && v.scroll.stick && v.scroll.height - (v.scroll.top + v.scroll.client) <= 1)
    await say(a, 'segue')
    await waitView('follows again', v => v.scroll.height - (v.scroll.top + v.scroll.client) <= 1 && v.rows.at(-1)!.text === 'segue')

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

