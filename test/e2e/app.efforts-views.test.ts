// E2E of the Workbench's Mural and Panel (M4 T8): a tetherd in this process on a private home and pipe, with the real channels and the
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
import { pickOption } from './select-kit.ts'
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
const SHOTS = 'C:/atrium/.tmp/tether-efforts/m4'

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

test('efforts views: the Mural orders and follows live, the Panel counts and leads to the Kanban', { timeout: 420_000 }, async () => {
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

    // Efforts in every status; the first (queued) has the person's decision.
    const mk = async (title: string, owner: string, status?: string): Promise<string> => {
      const e = await request('create', { title, owner })
      if (status) await request('set', { effort: e.id, status })
      // `updated` has the second's grain at least: keep the creations apart so "newest first" is not a tie.
      await new Promise(r => setTimeout(r, 1100))
      return e.id as string
    }
    const e5 = await mk('Entregar a obra', ana, 'done')
    const e4 = await mk('Esperar o alvará', bia, 'stalled')
    const e3 = await mk('Conferir o orçamento', ana, 'review')
    const e2 = await mk('Cobrir a laje', bia, 'doing')
    const e6 = await mk('Comprar a telha', ana)
    const e1 = await mk('Levantar a planta', ana)
    const ask = door.verbs.find('efforts', 'ask')
    assert.ok(ask)
    const asked = await door.verbs.run(ask, { slotId: ana, state: doorApi.slots.get(ana)!, via: 'mcp', proven: true }, { effort: e1, question: 'Telha ou laje?' })
    assert.equal(asked.isError, undefined, asked.text)
    await waitSnap('the decision on the board', x => x.pill !== undefined && x.columns.reduce((n, c) => n + c.ids.length, 0) >= 5)

    // ---- 1. the Mural: decisions first, Done last ----
    console.log('step 1')
    await page.locator('.ef-seg button[data-view="mural"]').click()
    let s = await waitSnap('the Mural order', x => x.view === 'mural' && x.mural.length === 6)
    // e1 decides first; then Andando, Para conferir, Parado, Na fila (e6), and the Done at the end.
    assert.deepEqual(s.mural, [e1, e2, e3, e4, e6, e5])
    const c1 = page.locator(`.ef-mc[data-effort="${e1}"]`)
    assert.match(await c1.locator('.ef-mc-q-tx').innerText(), /Telha ou laje\?/)
    assert.match(await c1.locator('.ef-mc-flag').innerText(), /Decisão sua/)
    assert.match(await c1.locator('.ef-who-nm').innerText(), /ana/)
    assert.equal(await page.locator(`.ef-mc[data-effort="${e5}"].done`).count(), 1, 'the Done is drawn faded')
    assert.equal(await page.locator('.ef-fbar').isVisible(), true, 'the bar stays on the Mural')
    await page.screenshot({ path: join(SHOTS, 'mural.png') })

    // ---- 2. a status change by request arrives without a reload ----
    console.log('step 2')
    await page.evaluate(i => { (document.querySelector(`.ef-mc[data-effort="${i}"]`) as unknown as { __kept: number }).__kept = 7 }, e3)
    await request('set', { effort: e6, status: 'doing' })
    s = await waitSnap('e6 moved up among the doing', x => x.mural.indexOf(e6) === 1)
    assert.deepEqual(s.mural, [e1, e6, e2, e3, e4, e5], 'the newest of Andando first')
    assert.equal(await page.evaluate(i => (document.querySelector(`.ef-mc[data-effort="${i}"]`) as unknown as { __kept?: number }).__kept, e3), 7, 'a card nobody touched is the same node')
    await page.waitForSelector(`.ef-mc[data-effort="${e6}"].flash`, { timeout: 3000 })

    // ---- 3. the quick act on a card changes the status ----
    console.log('step 3')
    const card6 = page.locator(`.ef-mc[data-effort="${e6}"]`)
    await card6.hover()
    await pickOption(page, card6.locator('.ef-mc-sel'), 'Para conferir')
    s = await waitSnap('e6 in Para conferir', x => x.mural.join() === [e1, e2, e6, e3, e4, e5].join())
    assert.equal(await page.locator(`.ef-mc[data-effort="${e6}"]`).getAttribute('data-status'), 'review')
    await page.locator(`.ef-mc[data-effort="${e2}"]`).click({ position: { x: 40, y: 60 } })
    assert.equal((await page.evaluate(() => window.__tether.ext.efforts.opened())).at(-1), e2, 'a click on a card opens the effort')

    // ---- 4. the Panel ----
    console.log('step 4')
    // The click above opened the effort in its own tab: bring the Workbench back.
    await page.evaluate(() => window.__tether.ext.efforts.open())
    await page.locator('.ef-seg button[data-view="panel"]').click()
    s = await waitSnap('the Panel', x => x.view === 'panel' && Object.keys(x.panel.counts).length === 5)
    assert.deepEqual(s.panel.counts, { queued: '1', doing: '1', stalled: '1', review: '2', done: '1' })
    // The only effort with a decision is e1 (still in the queue): "Com você" lists it with the question.
    assert.deepEqual(s.panel.withYou, [e1])
    assert.match(await page.locator('.ef-p-you .ef-prow-q-tx').innerText(), /Telha ou laje\?/)
    assert.match(await page.locator('.ef-p-you .ef-prow-asked').innerText(), /ana/)
    assert.deepEqual(s.panel.stalled, [e4])
    assert.equal(s.panel.recent.length, 6)
    assert.equal(s.panel.recent[0], e6, 'the last touched first (e6 was the last to change)')
    assert.equal(s.panel.owners.length, 2)
    // ana owns e1 (Na fila), e3 and e6 (Para conferir) and e5 (Concluído); bia owns e2 (Andando) and e4 (Parado).
    assert.equal(s.panel.owners.find(o => o.startsWith('ana'))!.replace(/\s+/g, ' '), 'ana: Na fila 1Para conferir 2Concluído 1')
    assert.equal(s.panel.owners.find(o => o.startsWith('bia'))!.replace(/\s+/g, ' '), 'bia: Andando 1Parado 1')
    assert.equal(s.panel.barHidden, true, 'the filter bar is gone on the Panel')
    assert.equal(await page.locator('.ef-fbar').isVisible(), false)
    await page.screenshot({ path: join(SHOTS, 'painel.png') })

    // ---- 5. a number leads to the Kanban filtered ----
    console.log('step 5')
    await page.locator('.ef-stat[data-status="review"]').click()
    s = await waitSnap('the Kanban on Para conferir', x => x.view === 'kanban' && x.filter.status === 'review')
    assert.deepEqual([...s.columns.find(c => c.status === 'review')!.ids].sort(), [e3, e6].sort())
    assert.equal(s.columns.find(c => c.status === 'doing')!.ids.length, 0)
    await page.locator('.ef-seg button[data-view="mural"]').click()
    s = await waitSnap('the Mural with the filter', x => x.view === 'mural' && x.mural.length === 2)
    assert.deepEqual([...s.mural].sort(), [e3, e6].sort(), 'the bar\'s filter holds in the Mural')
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
