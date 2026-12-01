// E2E of the Workbench's Kanban and List on the four tiers (M19a): a tetherd in this process on a private home and pipe, the real
// efforts record, two fake `claude` agents (no LLM); the real app on the same pipe, hidden window of 1366x768. The pane is drawn
// whole, at half and at a third of its width (the pane's own width: the test narrows `.ef-wb`), and in each width:
//   - nothing goes past the pane (scrollWidth <= clientWidth of the view's area);
//   - each effort's title is readable (the title's box is wide enough for about 12 characters, whole);
//   - the pane records the expected tier in `data-tier`, and the Kanban/List draw that tier's design.
// Shots of the three widths go to C:/atrium/.tmp/tether-efforts/m19/board/.
// Run alone: node --test test/e2e/app.efforts-tiers-board.test.ts   (one E2E at a time: the build is remade)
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
const SHOTS = 'C:/atrium/.tmp/tether-efforts/m19/board'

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

test('efforts board: the Kanban and the List follow the four tiers by the pane width', { timeout: 420_000 }, async () => {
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
    await mk('Revisar a documentação completa do projeto da obra com a equipe', bia)

    const root$ = '.ef-wb:not(.ef-ep)'
    // The pane's own width: `.ef-wb` is narrowed to `px` (null: whole), and the test waits for its tier to settle.
    const narrow = async (px: number | null, tier: string): Promise<void> => {
      await page.evaluate(([sel, w]) => { const e = document.querySelector<HTMLElement>(sel as string)!; e.style.width = w === null ? '' : `${w as number}px`; e.style.maxWidth = '100%' }, [root$, px] as const)
      await page.waitForFunction(([sel, t]) => document.querySelector<HTMLElement>(sel as string)?.dataset.tier === t, [root$, tier] as const)
      await new Promise(r => setTimeout(r, 400))
    }
    // What the view's area holds, as numbers (the page forbids eval, so a plain function is sent).
    const measure = (titleSel: string): Promise<{ over: number; titles: number; minTitle: number; wb: number }> => page.evaluate(([sel, tsel]) => {
      const main = document.querySelector<HTMLElement>(`${sel} .ef-main`)!
      const wb = document.querySelector<HTMLElement>(sel as string)!
      const titles = Array.from(document.querySelectorAll<HTMLElement>(`${sel} ${tsel}`)).filter(t => t.getClientRects().length > 0 && t.offsetParent !== null)
      return {
        over: main.scrollWidth - main.clientWidth, titles: titles.length, wb: wb.clientWidth,
        minTitle: titles.length === 0 ? 0 : Math.min(...titles.map(t => t.getBoundingClientRect().width)),
      }
    }, [root$, titleSel] as const)
    const READABLE = 90 // about 12 characters at 12.5px
    const widths: [string, number | null, string][] = [['whole', null, 'desktop'], ['tablet', 1000, 'tablet'], ['half', 683, 'mobile'], ['third', 455, 'mobile']]
    const whole = await page.evaluate(sel => document.querySelector<HTMLElement>(sel)!.clientWidth, root$)
    console.log('pane width', whole)
    widths[0]![2] = whole >= 2560 ? 'wide' : whole >= 1280 ? 'desktop' : whole >= 768 ? 'tablet' : 'mobile'
    widths[2]![1] = Math.round(whole / 2)
    widths[3]![1] = Math.round(whole / 3)
    widths[2]![2] = widths[2]![1]! < 768 ? 'mobile' : widths[2]![1]! < 1280 ? 'tablet' : 'desktop'
    widths[3]![2] = widths[3]![1]! < 768 ? 'mobile' : 'tablet'

    for (const [name, px, tier] of widths) {
      console.log('width', name, px, tier)
      await narrow(px, tier)
      // ---- Kanban ----
      await page.locator('.ef-seg button[data-view="kanban"]').click()
      await waitSnap('the Kanban', x => x.view === 'kanban')
      await new Promise(r => setTimeout(r, 300))
      let m = await measure('.ef-col .ef-card-t')
      assert.ok(m.over <= 0, `${name}: the Kanban goes past the pane by ${m.over}px`)
      assert.ok(m.titles >= 1 && m.minTitle >= READABLE, `${name}: the Kanban titles are cut (${m.titles} titles, narrowest ${m.minTitle}px)`)
      const cols = await page.evaluate(sel => Array.from(document.querySelectorAll<HTMLElement>(`${sel} .ef-col`)).map(c => ({ status: c.dataset.status!, shown: c.getClientRects().length > 0, empty: c.classList.contains('empty'), top: Math.round(c.getBoundingClientRect().top) })), root$)
      const shown = cols.filter(c => c.shown)
      if (tier === 'mobile') {
        assert.equal(shown.length, 1, `${name}: the mobile Kanban shows one column at a time`)
        assert.equal(await page.locator(`${root$} .ef-col-tab`).count(), 5)
        assert.equal(await page.locator(`${root$} .ef-col-tabs`).isVisible(), true)
        const labels = await page.locator(`${root$} .ef-col-tab`).allInnerTexts()
        assert.ok(labels.every(t => /\d/.test(t)), `${name}: each tab carries its count: ${labels.join(' | ')}`)
        const other = shown[0]!.status === 'done' ? 'doing' : 'done'
        await page.locator(`${root$} .ef-col-tab[data-status="${other}"]`).click()
        await page.waitForFunction(([sel, st]) => document.querySelector(`${sel} .ef-col.active`)?.getAttribute('data-status') === st, [root$, other] as const)
        assert.equal((await page.evaluate(sel => Array.from(document.querySelectorAll<HTMLElement>(`${sel} .ef-col`)).filter(c => c.getClientRects().length > 0).length, root$)), 1)
        m = await measure('.ef-col .ef-card-t')
        assert.ok(m.over <= 0, `${name}: the tab's column goes past the pane`)
      } else {
        assert.equal(await page.locator(`${root$} .ef-col-tabs`).isVisible(), false, `${name}: no tabs outside mobile`)
        assert.equal(shown.length, 5, `${name}: the five columns are drawn`)
        if (tier === 'desktop' || tier === 'wide') assert.equal(new Set(shown.map(c => c.top)).size, 1, `${name}: the columns stand side by side`)
        assert.equal(await page.locator(`${root$} .ef-wide-only`).first().isVisible().catch(() => false), tier === 'wide' && (await page.locator(`${root$} .ef-wide-only`).count()) > 0)
      }
      await page.screenshot({ path: join(SHOTS, `kanban-${name}.png`) })

      // ---- List ----
      await page.locator('.ef-seg button[data-view="list"]').click()
      await waitSnap('the List', x => x.view === 'list' && x.rows.length >= 7)
      await new Promise(r => setTimeout(r, 300))
      m = await measure('tr.ef-row td.ef-c-title')
      assert.ok(m.over <= 0, `${name}: the List goes past the pane by ${m.over}px`)
      assert.ok(m.titles >= 7 && m.minTitle >= READABLE, `${name}: the List titles are cut (${m.titles} titles, narrowest ${m.minTitle}px)`)
      const heads = await page.evaluate(sel => Array.from(document.querySelectorAll<HTMLElement>(`${sel} .ef-tb th`)).filter(t => t.getClientRects().length > 0).map(t => t.dataset.col), root$)
      const expected: Record<string, string[]> = {
        mobile: ['title', 'status', 'owner', 'decision', 'updated'], // the headers are sort chips, the rows are cards
        tablet: ['title', 'status', 'owner', 'decision'],
        desktop: ['title', 'status', 'owner', 'decision', 'labels', 'desk', 'updated'],
        wide: ['title', 'status', 'owner', 'decision', 'now', 'labels', 'desk', 'updated'],
      }
      assert.deepEqual(heads, expected[tier], `${name}: the List's columns for ${tier}`)
      if (tier === 'mobile') {
        const disp = await page.evaluate(sel => getComputedStyle(document.querySelector(`${sel} .ef-tb`)!).display, root$)
        assert.equal(disp, 'block', `${name}: no table on mobile`)
      }
      await page.screenshot({ path: join(SHOTS, `list-${name}.png`) })
    }
    await narrow(null, widths[0]![2])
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
