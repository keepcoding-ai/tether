// E2E of the Mural and Panel across the four tiers (M19c): same harness as app.efforts-views, with the pane at several widths.
// (copy of M4 T8 header follows) E2E of the Workbench's Mural and Panel (M4 T8): a tetherd in this process on a private home and pipe, with the real channels and the
// real efforts record on its door and two fake `claude` agents (no LLM); the real app on the same pipe, hidden window. Nothing
// touches the person's tether.
//   1. with efforts in every status and one open decision, the Mural lists the decision first and the Done last;
//   2. a status change by request reaches the Mural without reloading (the untouched card keeps its node, the changed one blinks);
//   3. the quick act "mudar status" on a card changes the effort and moves the card;
//   4. the Panel counts each status, lists "Com você" with the question, "Parados", the recent ones and one row per agent, and
//      the filter bar is gone;
//   5. a click on a number goes to the Kanban filtered on that status, and the filter then holds in the Mural.
// Run alone: node --test test/e2e/app.efforts-views.test.ts   (one E2E at a time: the build is remade)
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
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { emitChanges } from '../../extensions/efforts/daemon.ts'
import type { EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { registerEffortVerbs } from '../../extensions/efforts/daemon/verbs.ts'
import { EXT_ID } from '../../extensions/efforts/manifest.ts'
import type { WorkbenchSnapshot } from '../../extensions/efforts/renderer/workbench-pane.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  ext: { efforts: {
    open(): void
    snapshot(): WorkbenchSnapshot | undefined
    opened(): string[]
    request(name: string, args?: unknown): Promise<any>
  } }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = 'C:/atrium/.tmp/tether-efforts/m19/views'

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

test('efforts tiers: the Mural and the Panel lay out by the pane width, nothing past it', { timeout: 420_000 }, async () => {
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
  const api: ChannelsApi = { slots: chApi.slots, attention: chApi.attention, delivery: chApi.delivery, events: { emit: () => {} }, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  const doorApi = door.apiFor(EXT_ID, own)
  const store = openEffortsStore({ io: fsIo, home })
  await store.ready
  const ctx: EffortsCtx = { store, slots: doorApi.slots, channels: () => Promise.resolve(ch), log: m => logs.push(m) }
  own.add({ dispose: emitChanges({ events: doorApi.events, log: m => logs.push(m) }, ctx) })
  for (const d of registerEffortVerbs({ verbs: doorApi.verbs, log: m => logs.push(m) }, Promise.resolve(ctx))) own.add(d)
  for (const d of registerEffortRequests(doorApi, Promise.resolve(ctx))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    const running = async (name: string): Promise<string> => {
      const id = (await doorApi.slots.create({ kind: 'claude', cwd: home, name })).slotId
      await waitUntil(() => doorApi.slots.get(id)?.status === 'running', 30_000, `${name} running`)
      return id
    }
    const ana = await running('ana')
    const bia = await running('bia')

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.efforts?.open === 'function')
    const snap = (): Promise<WorkbenchSnapshot | undefined> => page.evaluate(() => window.__tether.ext.efforts.snapshot())
    const request = (name: string, args?: unknown): Promise<any> => page.evaluate(([n, a]) => window.__tether.ext.efforts.request(n as string, a), [name, args] as const)
    // The page forbids eval (CSP): the test polls the snapshot and judges it here.
    const waitSnap = async (what: string, fn: (s: WorkbenchSnapshot) => boolean, ms = 15_000): Promise<WorkbenchSnapshot> => {
      const end = Date.now() + ms
      for (;;) {
        const s = await snap()
        if (s !== undefined && fn(s)) return s
        if (Date.now() > end) throw new Error(`timeout: ${what}\n${JSON.stringify(s)}`)
        await new Promise(r => setTimeout(r, 100))
      }
    }

    await page.evaluate(() => window.__tether.ext.efforts.open())
    await page.waitForFunction(() => window.__tether.panelIds().includes('efforts:workbench'))
    await waitSnap('loaded', x => x.loaded)
    const owners = [ana, bia]
    for (let i = 0; i < 7; i++) {
      const e = await request('create', { title: `Frente de numero ${i + 1} com titulo comprido para testar`, owner: owners[i % 2] })
      if (i % 3 === 1) await request('set', { effort: e.id, status: 'doing' })
    }
    await waitSnap('seven efforts', x => x.columns.reduce((n, c) => n + c.ids.length, 0) >= 7)

    // The pane at a width: the Workbench element is given that width (the tier is measured on it).
    const widths: Array<[string, number, string]> = [['terco', 455, 'mobile'], ['meia', 683, 'mobile'], ['tablet', 1000, 'tablet'], ['inteira', 1366, 'desktop'], ['larga', 2600, 'wide']]
    const setWidth = (w: number): Promise<void> => page.evaluate(x => { (document.querySelector('.ef-wb') as HTMLElement).style.width = `${x}px` }, w)
    const probe = (sel: string): Promise<{ tier: string; sw: number; cw: number; cols: number; titles: number[] }> => page.evaluate(q => {
      const wb = document.querySelector('.ef-wb') as HTMLElement
      const main = wb.querySelector('.ef-main') as HTMLElement
      const r = document.querySelector(q) as HTMLElement
      const cs = getComputedStyle(r)
      const cols = cs.display === 'grid' ? cs.gridTemplateColumns.split(' ').length : 0
      return { tier: wb.dataset.tier ?? '', sw: main.scrollWidth, cw: main.clientWidth, cols, titles: Array.from(wb.querySelectorAll<HTMLElement>('.ef-mc-t, .ef-prow-t')).filter(t => t.offsetParent !== null).map(t => t.clientWidth) }
    }, sel)
    const expectCols: Record<string, number> = { mobile: 1, tablet: 2, desktop: 3, wide: 5 }

    for (const view of ['mural', 'panel'] as const) {
      await page.locator(`.ef-seg button[data-view="${view}"]`).click()
      await waitSnap(`the ${view}`, x => x.view === view)
      for (const [name, w, tier] of widths) {
        await setWidth(w)
        await page.waitForFunction(t => (document.querySelector('.ef-wb') as HTMLElement).dataset.tier === t, tier)
        await new Promise(r => setTimeout(r, 150))
        const p = await probe(view === 'mural' ? '.ef-mu-grid' : '.ef-pboxes')
        console.log(view, name, JSON.stringify(p))
        assert.equal(p.tier, tier, `${view} ${name}: tier`)
        assert.ok(p.sw <= p.cw, `${view} ${name}: nothing past the pane (${p.sw} > ${p.cw})`)
        assert.ok(p.titles.every(t => t >= 100), `${view} ${name}: titles readable ${p.titles}`)
        if (view === 'mural') {
          const want = expectCols[tier]!
          if (tier === 'desktop') assert.ok(p.cols >= 3 && p.cols <= 4, `desktop columns ${p.cols}`)
          else if (tier === 'wide') assert.ok(p.cols >= want, `wide columns ${p.cols}`)
          else assert.equal(p.cols, want, `${name} columns`)
        } else {
          const stats = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('.ef-stat')).map(e => Math.round(e.getBoundingClientRect().top)))
          const perRow = stats.filter(t => t === stats[0]).length
          const want: Record<string, number> = { mobile: 2, tablet: 3, desktop: 5, wide: 1 }
          assert.equal(perRow, want[tier], `${view} ${name}: numbers per row`)
          assert.equal(p.cols, tier === 'mobile' ? 1 : tier === 'tablet' ? 2 : 3, `${name}: list columns`)
        }
        await page.screenshot({ path: join(SHOTS, `${view}-${name}.png`) })
      }
      await setWidth(1366)
    }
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
