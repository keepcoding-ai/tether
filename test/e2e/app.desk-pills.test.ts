// E2E of the capsule's fixed pills: a click always goes to the pane or desk, never back, and only the active one is lit.
// A tetherd in this process on a private home and pipe (channels and efforts on its door, no agent) and the real app, hidden window:
//   Regency, Workbench (twice), Regency (twice), Browser (twice); the Workbench closed; then a run without the Regency, where the
//   Workbench is a common tab that stays closed until the pill opens it, and a run without efforts, where its pill is gone.
// Run alone: the build is remade.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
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
import { emitChanges } from '../../extensions/efforts/daemon.ts'
import type { EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { registerEffortVerbs } from '../../extensions/efforts/daemon/verbs.ts'
import { EXT_ID } from '../../extensions/efforts/manifest.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  activeDesk(): string
  activeId(): string | undefined
  closePanel(id: string): void
  createDesk(side: 'before' | 'after'): string
  ext: Record<string, Record<string, unknown>>
}
type El = { getAttribute(n: string): string | null; closest(s: string): El | null; getBoundingClientRect(): { left: number; right: number } }
declare const window: { __tether: Hooks }
declare function getComputedStyle(e: El): { backgroundColor: string }
declare const document: { activeElement: El | null; querySelector(s: string): El | null; querySelectorAll(s: string): Iterable<El> }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = process.env.DESK_ICONS_SHOTS_DIR ?? 'C:/atrium/.tmp/tether-desk-icons'
const DESK = 'regency.main'
const PANE = 'regency:main'
const WORKBENCH = 'efforts:workbench'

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
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1500, 900) })
  return { app, page }
}

test('fixed pills: a click always goes to its pane, and only the active one is lit', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['regency', 'efforts'] } })) // both are off until the settings turn them on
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
      env.OPEN_STREAM = '0'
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
  const chApi = door.apiFor('channels', own)
  own.add(chApi.delivery.enable())
  const api: ChannelsApi = { slots: chApi.slots, attention: chApi.attention, delivery: chApi.delivery, events: chApi.events, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  for (const d of registerChannelRequests(chApi, Promise.resolve(ch))) own.add(d)
  const doorApi = door.apiFor(EXT_ID, own)
  const store = openEffortsStore({ io: fsIo, home })
  await store.ready
  const ctx: EffortsCtx = { store, slots: doorApi.slots, channels: () => Promise.resolve(ch), log: m => logs.push(m) }
  own.add({ dispose: emitChanges({ events: doorApi.events, log: m => logs.push(m) }, ctx) })
  for (const d of registerEffortVerbs({ verbs: doorApi.verbs, log: m => logs.push(m) }, Promise.resolve(ctx))) own.add(d)
  for (const d of registerEffortRequests(doorApi, Promise.resolve(ctx))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    const ana = (await doorApi.slots.create({ kind: 'claude', cwd: home, name: 'ana' })).slotId
    await waitUntil(() => doorApi.slots.get(ana)?.status === 'running', 30_000, 'ana running')

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.regency?.model === 'function' && typeof window.__tether.ext?.efforts?.request === 'function')
    const until = async (what: string, fn: () => Promise<boolean>, ms = 15_000): Promise<void> => {
      const end = Date.now() + ms
      while (Date.now() < end) { if (await fn()) return; await page.waitForTimeout(100) }
      throw new Error(`timeout: ${what}`)
    }
    type Now = { desk: string; active: string | undefined; lit: (string | null)[]; panes: number; focus: string }
    const now = (): Promise<Now> => page.evaluate(() => ({
      desk: window.__tether.activeDesk(),
      active: window.__tether.activeId(),
      lit: [...document.querySelectorAll('#desk-switch .seg.sys[aria-current="true"]')].map(e => e.getAttribute('data-system')),
      panes: window.__tether.panelIds().filter(p => p === 'efforts:workbench').length,
      focus: document.activeElement?.closest('.rg') ? 'regency' : document.activeElement?.closest('.ef-wb') ? 'workbench' : 'other',
    }))
    const pill = (id: string): string => `#desk-switch .seg.sys[data-system="${id}"]`
    const go = async (id: string, want: Partial<Now>): Promise<void> => {
      await page.click(pill(id))
      const ok = async (): Promise<boolean> => { const n = await now(); return Object.entries(want).every(([k, v]) => JSON.stringify(n[k as keyof Now]) === JSON.stringify(v)) }
      await until(`${id}: ${JSON.stringify(want)}`, ok).catch(async e => { throw new Error(`${(e as Error).message}; now ${JSON.stringify(await now())}`) })
      await page.waitForTimeout(250)
      assert.ok(await ok(), `${id} settled: ${JSON.stringify(await now())}`)
    }
    const regency = { desk: DESK, active: PANE, lit: [DESK], focus: 'regency', panes: 1 }
    const bench = { desk: DESK, active: WORKBENCH, lit: ['efforts.workbench'], focus: 'workbench', panes: 1 }
    const shot = (name: string): Promise<unknown> => page.locator('#toolbar').screenshot({ path: join(SHOTS, name) })

    console.log('step 1: Regency and Workbench')
    await page.click(pill(DESK))
    await until('the Workbench is docked', async () => (await now()).panes === 1)
    await go(DESK, regency)
    await shot('larga-regencia.png')
    await go('efforts.workbench', bench)
    await shot('larga-bancada.png')
    await go('efforts.workbench', bench)
    await go(DESK, regency)
    await go(DESK, regency)
    // A tab change alone moves the light.
    await page.locator('.dv-tab:has(.tether-tab[data-pane-type="efforts-workbench"])').click()
    await until('the tab lights its pill', async () => JSON.stringify((await now()).lit) === '["efforts.workbench"]')

    console.log('step 2: closed on the Regency desk (which makes it again by itself): one tab, in front')
    await page.evaluate(id => { window.__tether.closePanel(id) }, WORKBENCH)
    await go('efforts.workbench', bench)

    console.log('step 3: Browser')
    // The Browser is a popup over the desk below (special-desk-rules.ts POPUP_SYSTEM_DESK_IDS): its pill opens it and the
    // same pill again closes it, back to the desk the person was on (the popup is the only thing lit while it is open).
    await go('browser.desk', { desk: 'browser.desk', lit: ['browser.desk'] })
    await go('browser.desk', { desk: 'desk-1', lit: [] })
    await go('browser.desk', { desk: 'browser.desk', lit: ['browser.desk'] })
    await go('efforts.workbench', bench)

    console.log('step 4: narrow')
    for (let n = 0; n < 4; n++) await page.evaluate(() => window.__tether.createDesk('after'))
    await go('efforts.workbench', bench)
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(820, 700) })
    await page.mouse.move(400, 500)
    await page.waitForTimeout(800)
    assert.equal(await page.locator('#desk-switch .desk-segs .seg.on').count(), 0, 'no common desk is on')
    const painted = await page.evaluate(() => [...document.querySelectorAll('#desk-switch .desk-segs .seg')].map(e => getComputedStyle(e).backgroundColor))
    assert.deepEqual([...new Set(painted)], ['rgba(0, 0, 0, 0)'], 'no common desk is painted')
    await shot('estreita-bancada.png')
    await go(DESK, regency)
    await page.mouse.move(400, 500)
    await page.waitForTimeout(300)
    await shot('estreita-regencia.png')
    const clipped = await page.evaluate(() => {
      const box = document.querySelector('#toolbar')!.getBoundingClientRect()
      return [...document.querySelectorAll('#desk-switch > .seg:not([hidden]), #desk-switch .desk-segs .seg')].filter(e => { const r = e.getBoundingClientRect(); return r.left < box.left || r.right > box.right }).length
    })
    assert.equal(clipped, 0, 'nothing in the capsule is cut')

    const relaunch = async (disabled: string[]): Promise<void> => {
      await killElectron(app!, root)
      app = undefined
      writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['regency', 'efforts'], disabled } })) // a choice in both lists is off
      ;({ app, page } = await launch(home, pipe))
    }
    console.log('step 5: without the Regency the Workbench stays closed until the click')
    await relaunch(['regency'])
    assert.equal(await page.locator(pill(DESK)).count(), 0)
    assert.equal((await now()).panes, 0)
    const loose = { active: WORKBENCH, lit: ['efforts.workbench'], panes: 1, focus: 'workbench' }
    await go('efforts.workbench', loose)
    await go('efforts.workbench', loose)
    await page.evaluate(id => { window.__tether.closePanel(id) }, WORKBENCH)
    await until('closed', async () => (await now()).panes === 0)
    await page.waitForTimeout(1000)
    assert.deepEqual([(await now()).panes, (await now()).lit], [0, []], 'it stays closed, its pill off')
    await go('efforts.workbench', loose)

    console.log('step 6: without efforts its pill is gone')
    await relaunch(['efforts'])
    await page.waitForSelector(pill(DESK))
    assert.equal(await page.locator(pill('efforts.workbench')).count(), 0)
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
