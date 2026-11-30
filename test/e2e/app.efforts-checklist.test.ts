// E2E of the checklist in the effort's pane: a tetherd in this process on a private home and pipe, with the real channels and the
// real efforts record on its door and one fake `claude` agent (test/fixtures/channels/agent.cjs, no LLM); the real app on the same
// pipe, hidden window (launched through electron.ts, which applies guardAppEnv). Nothing touches the person's tether.
//   1. an effort with no steps shows no section; the two lists come with their levels, states and leaf counts;
//   2. a click, Enter and Space take a step to its next state, and the Activity has each change in the person's name; clicks in a
//      row never start from an old state; a refusal shows the words and the screen goes back to the truth;
//   3. a group opens and closes (click and keys) with no change in the data, and stays as it was after an event;
//   4. what an agent changes shows live, with the focus and the scroll where they were; an agent's changes and the person's
//      clicks at the same moment are all kept;
//   5. at the four sizes the second list is under the first, and the section stays inside the width it has and adds nothing to the pane's sideways scroll (measured
//      against the same effort before its first step); 44 px rows on a coarse pointer.
// Run alone: node --test test/e2e/app.efforts-checklist.test.ts   (one E2E at a time: the build is remade)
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
import { createExecutorIo, fsIo } from '../../src/daemon/ext-io.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import type { CheckOp } from '../../extensions/efforts/checklist-rules.ts'
import { emitChanges } from '../../extensions/efforts/daemon.ts'
import { checkEffort } from '../../extensions/efforts/daemon/checklist.ts'
import type { EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { registerEffortVerbs } from '../../extensions/efforts/daemon/verbs.ts'
import { EXT_ID } from '../../extensions/efforts/manifest.ts'
import type { EffortSnapshot } from '../../extensions/efforts/renderer/effort-pane.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  ext: { efforts: {
    openEffort(id: string): void
    effort(id: string): EffortSnapshot | undefined
    request(name: string, args?: unknown): Promise<any>
  } }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = process.env.CHECKLIST_SHOTS ?? 'C:/atrium/.tmp/todo-no-effort/prints'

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

test('efforts checklist: two trees, click and keys, groups, live changes, four sizes', { timeout: 420_000 }, async () => {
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
  // The record's disk goes through the executor, as in the real tetherd: reads and renames of a file take turns. With `fsIo` (a
  // thread pool) the pane's read crosses an agent's write, and Windows refuses the rename over an open file.
  const executor = createExecutor({ mode: 'worker' })
  const store = openEffortsStore({ io: createExecutorIo(executor), home })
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
    await page.waitForFunction(() => typeof window.__tether.ext?.efforts?.openEffort === 'function')
    const request = (name: string, args?: unknown): Promise<any> => page.evaluate(([n, a]) => window.__tether.ext.efforts.request(n as string, a), [name, args] as const)
    const until = async <T>(what: string, read: () => Promise<T>, fn: (v: T) => boolean): Promise<T> => {
      const end = Date.now() + 15_000
      for (;;) {
        const v = await read()
        if (fn(v)) return v
        if (Date.now() > end) throw new Error(`timeout: ${what}\n${JSON.stringify(v)}`)
        await new Promise(r => setTimeout(r, 60))
      }
    }
    const size = async (w: number, h: number): Promise<void> => {
      await app!.evaluate(({ BrowserWindow }, s) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setMinimumSize(1, 1); win?.setSize(s.w, s.h) }, { w, h })
      await page.waitForFunction(ww => Math.abs(document.documentElement.clientWidth - ww) < 20, w)
    }
    const row = (id: string) => page.locator(`.ef-cl-row[data-item="${id}"]`)
    interface Drawn { id: string; text: string; state: string; level: string; expanded: string | null; n: string }
    const drawn = (list: string): Promise<{ count: string; rows: Drawn[] }> => page.evaluate(l => {
      const box = document.querySelector(`.ef-cl-list[data-list="${l}"]:not([hidden])`)
      return {
        count: box?.querySelector('.ef-cl-count')?.textContent ?? '',
        rows: Array.from(box?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []).map(r => ({
          id: r.dataset.item ?? '', text: r.querySelector('.ef-cl-text')?.textContent ?? '', state: r.dataset.state ?? '',
          level: r.getAttribute('aria-level') ?? '', expanded: r.getAttribute('aria-expanded'), n: r.querySelector<HTMLElement>('.ef-cl-n:not([hidden])')?.textContent ?? '',
        })),
      }
    }, list)
    const focused = (): Promise<string | undefined> => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.item)

    const effort = (await request('create', { title: 'Reformar a casa da praia', owner: ana })).id as string
    // What an agent does, through the operation its verb calls (signed by her, not by the screen).
    const agent = async (op: CheckOp): Promise<string> => (await checkEffort(ctx, { id: ana, name: 'ana' }, effort, op)).item.id
    const inData = async (id: string): Promise<string | undefined> => {
      type Item = { id: string; state: string; items?: Item[] }
      const find = (items: Item[]): Item | undefined => { for (const i of items) { const hit = i.id === id ? i : find(i.items ?? []); if (hit) return hit } return undefined }
      const r = await request('read', { effort })
      return find([...r.checklist.agent, ...r.checklist.user])?.state
    }
    const changes = async (): Promise<{ by: string; byName: string; from?: string; to?: string }[]> =>
      ((await request('activity', { effort, limit: 100 })) as any[]).filter(a => a.field === 'checklist')

    // ---- 1. nothing while empty; then the two lists ----
    console.log('step 1')
    await size(1400, 900)
    await page.evaluate(i => window.__tether.ext.efforts.openEffort(i), effort)
    await page.waitForFunction(i => window.__tether.ext.efforts.effort(i)?.loaded === true, effort)
    assert.equal(await page.locator('.ef-place-checklist').isVisible(), false, 'no steps, no section')
    // The pane's own sideways scroll at each size, before the first step: what the section may not make worse.
    const SIZES = [['celular', 390, 844, 'mobile'], ['tablet', 1000, 800, 'tablet'], ['desktop', 1440, 900, 'desktop'], ['tv', 2700, 1400, 'wide']] as const
    const sideways = (): Promise<{ over: number; scroll: number; client: number; past: string[] }> => page.evaluate(() => {
      const m = document.querySelector<HTMLElement>('.ef-ep-main')!
      const edge = m.getBoundingClientRect().left + m.clientWidth
      const past = Array.from(m.querySelectorAll<HTMLElement>('*')).map(e => ({ e, r: e.getBoundingClientRect() })).filter(x => x.r.width > 0 && x.r.right > edge + 1)
      return { over: Math.max(0, m.scrollWidth - m.clientWidth), scroll: m.scrollWidth, client: m.clientWidth, past: past.slice(0, 6).map(x => `${x.e.className || x.e.tagName} ${Math.round(x.r.right)}>${Math.round(edge)}`) }
    })
    const bare = new Map<string, number>()
    for (const [name, w, h, tier] of SIZES) {
      await size(w, h)
      await page.waitForFunction(t => document.querySelector<HTMLElement>('.ef-place-checklist')?.dataset.tier === t, tier)
      await new Promise(r => setTimeout(r, 300))
      const m = await sideways()
      bare.set(name, m.over)
      console.log(`sideways without steps (${name}): ${JSON.stringify(m)}`)
    }
    await size(1400, 900)

    const long = 'Trocar o encanamento do banheiro de cima até o registro geral, sem quebrar o azulejo novo: https://exemplo.com/obras/banheiro/encanamento/orcamento-completo-com-todas-as-pecas-e-medidas.pdf'
    const plan = await agent({ op: 'add', text: 'Planejar a obra' })
    const planA = await agent({ op: 'add', text: 'Medir os cômodos', parent: plan })
    const planB = await agent({ op: 'add', text: 'Desenhar a planta nova', parent: plan })
    const works = await agent({ op: 'add', text: 'Executar a obra' })
    const water = await agent({ op: 'add', text: 'Água e esgoto', parent: works })
    const up = await agent({ op: 'add', text: 'Andar de cima', parent: water })
    const bath = await agent({ op: 'add', text: 'Banheiro', parent: up })
    const pipes = await agent({ op: 'add', text: 'Encanamento', parent: bath })
    const deep = await agent({ op: 'add', text: long, parent: pipes })
    const power = await agent({ op: 'add', text: 'Refazer o quadro de luz', parent: works })
    const paint = await agent({ op: 'add', text: 'Pintar as paredes', parent: works })
    const hand = await agent({ op: 'add', text: 'Entregar as chaves' })
    await agent({ op: 'set', item: planA, state: 'done' })
    await agent({ op: 'set', item: planB, state: 'done' })
    await agent({ op: 'set', item: power, state: 'doing' })
    const tile = await agent({ op: 'add', text: 'Escolher o piso da sala na loja', list: 'user' })
    const docs = await agent({ op: 'add', text: 'Papéis da prefeitura', list: 'user' })
    const permit = await agent({ op: 'add', text: 'Assinar o alvará', list: 'user', parent: docs })
    await agent({ op: 'set', item: permit, state: 'done' })

    let marks = await until('the milestones', () => drawn('agent'), v => v.rows.length === 12 && v.rows.find(r => r.id === power)?.state === 'doing')
    assert.equal(marks.count, '2 de 6')
    assert.deepEqual(marks.rows.map(r => [r.id, r.level]), [
      [plan, '1'], [planA, '2'], [planB, '2'], [works, '1'], [water, '2'], [up, '3'], [bath, '4'], [pipes, '5'], [deep, '6'], [power, '2'], [paint, '2'], [hand, '1'],
    ])
    assert.deepEqual(marks.rows.filter(r => r.expanded !== null).map(r => [r.id, r.n, r.state]), [
      [plan, '2 de 2', 'done'], [works, '0 de 3', 'doing'], [water, '0 de 1', 'queued'], [up, '0 de 1', 'queued'], [bath, '0 de 1', 'queued'], [pipes, '0 de 1', 'queued'],
    ])
    const left = await until('what is left for the person', () => drawn('user'), v => v.count === '1 de 2')
    assert.deepEqual(left.rows.map(r => r.id), [tile, docs, permit])
    assert.equal(await page.getByRole('tree', { name: 'Marcos' }).count(), 1)
    assert.equal(await page.getByRole('tree', { name: 'Fica para você' }).count(), 1)
    assert.equal(await row(power).getAttribute('aria-label'), 'Refazer o quadro de luz: fazendo')
    const order = await page.evaluate(() => Array.from(document.querySelector('.ef-ep-places')!.children).map(c => (c as HTMLElement).dataset.place))
    assert.deepEqual(order.slice(0, 2), ['ef-place-checklist', 'ef-place-body'], 'the checklist opens the document')
    await page.screenshot({ path: join(SHOTS, 'previa-desktop.png') })

    // ---- 2. a step by click, Enter and Space; the Activity in the person's name ----
    console.log('step 2')
    const before = (await changes()).length
    await row(paint).click()
    await until('doing in the data', () => inData(paint), s => s === 'doing')
    await row(paint).press('Enter')
    await until('done in the data', () => inData(paint), s => s === 'done')
    await until('the new count', () => drawn('agent'), v => v.count === '3 de 6' && v.rows.find(r => r.id === works)?.n === '1 de 3')
    await row(paint).press('Space')
    await until('back to do', () => inData(paint), s => s === 'queued')
    const mine = (await changes()).filter(c => c.by !== ana)
    assert.equal((await changes()).length, before + 3)
    assert.deepEqual(mine.map(c => c.to).sort(), [`${paint}: doing`, `${paint}: done`, `${paint}: queued`].sort())
    assert.ok(mine.every(c => c.by === 'user'), `signed by the person: ${JSON.stringify(mine)}`)
    await page.locator('.ef-ac-line', { hasText: 'você marcou o passo "Pintar as paredes" como feito' }).waitFor()
    // Two clicks with nothing between them: queued, doing, done.
    await page.evaluate(id => { const r = document.querySelector<HTMLElement>(`.ef-cl-row[data-item="${id}"]`)!; r.click(); r.click() }, hand)
    assert.equal(await row(hand).getAttribute('data-state'), 'done', 'the second click started from the first one')
    await until('both clicks in the data', () => inData(hand), s => s === 'done')
    // Five more, each after the last one shows: two rounds less one state, whatever the reads between them brought.
    for (let i = 0; i < 5; i++) await row(hand).click()
    await until('five clicks later', () => inData(hand), s => s === 'doing')
    assert.equal(await row(hand).getAttribute('data-state'), 'doing')
    // A step that became a group an instant ago: the daemon refuses, the pane says why and shows what is there.
    const kid = await page.evaluate(async ([e, id]) => {
      const added = await window.__tether.ext.efforts.request('check', { effort: e, op: 'add', text: 'Conferir as fechaduras', parent: id })
      return added.item.id as string
    }, [effort, hand] as const)
    await until('the step is a group now', () => drawn('agent'), v => v.rows.find(r => r.id === hand)?.expanded === 'true' && v.rows.some(r => r.id === kid))
    const gone = await agent({ op: 'add', text: 'Passo que some' })
    await row(gone).waitFor()
    const held = store.check.bind(store)
    store.check = async () => { throw new Error('o registro não respondeu') }
    await row(gone).click()
    await page.locator('.ef-ep-toast:not([hidden])').waitFor()
    await until('the truth again', () => row(gone).getAttribute('data-state'), s => s === 'queued')
    store.check = held
    await row(gone).click()
    await until('it works again', () => inData(gone), s => s === 'doing')
    await agent({ op: 'remove', item: gone })
    await row(gone).waitFor({ state: 'detached' })
    assert.equal(await focused(), kid, 'the focused step went away: the focus is on its neighbour')

    // ---- 3. a group only opens and closes ----
    console.log('step 3')
    const dataBefore = JSON.stringify((await request('read', { effort })).checklist)
    const entries = (await changes()).length
    await row(plan).click()
    assert.equal(await row(plan).getAttribute('aria-expanded'), 'false')
    assert.equal(await row(planA).count(), 0)
    await row(works).focus()
    await page.keyboard.press('Space')
    assert.equal(await row(works).getAttribute('aria-expanded'), 'false')
    await page.keyboard.press('Enter')
    assert.equal(await row(works).getAttribute('aria-expanded'), 'true')
    await page.keyboard.press('ArrowRight')
    assert.equal(await focused(), water)
    await page.keyboard.press('ArrowLeft')
    assert.equal(await row(water).getAttribute('aria-expanded'), 'false')
    await page.keyboard.press('ArrowUp')
    assert.equal(await focused(), works)
    assert.equal(JSON.stringify((await request('read', { effort })).checklist), dataBefore, 'opening and closing changes no data')
    assert.equal((await changes()).length, entries)
    await agent({ op: 'set', item: planB, state: 'doing' })
    await until('the closed group follows its steps', () => drawn('agent'), v => v.rows.find(r => r.id === plan)?.n === '1 de 2')
    assert.equal(await row(plan).getAttribute('aria-expanded'), 'false', 'still closed after the event')
    assert.equal(await row(water).getAttribute('aria-expanded'), 'false')
    assert.equal(await row(deep).count(), 0)
    await row(water).click()
    await row(deep).waitFor()

    // ---- 4. an agent's change, live, with the focus and the scroll kept ----
    console.log('step 4')
    await size(1400, 500)
    await row(tile).focus()
    const main = page.locator('.ef-ep-main')
    await main.evaluate(m => { m.scrollTop = 120 })
    const scroll = await main.evaluate(m => m.scrollTop)
    assert.ok(scroll > 0, 'there is something to scroll')
    await page.evaluate(id => { (document.querySelector(`.ef-cl-row[data-item="${id}"]`) as any).mark = 'same' }, tile)
    await agent({ op: 'set', item: tile, state: 'doing' })
    await until('the agent\'s change is here', () => row(tile).getAttribute('aria-checked'), v => v === 'mixed')
    const extra = await agent({ op: 'add', text: 'Levar as amostras', list: 'user' })
    await row(extra).waitFor()
    await agent({ op: 'move', item: tile, list: 'user', parent: null, position: 2 })
    await until('moved', () => drawn('user'), v => v.rows.map(r => r.id).indexOf(tile) > v.rows.map(r => r.id).indexOf(docs))
    assert.equal(await focused(), tile, 'the focus stayed on the step')
    assert.equal(await page.evaluate(id => (document.querySelector(`.ef-cl-row[data-item="${id}"]`) as any).mark, tile), 'same', 'the row is the same node')
    assert.equal(await main.evaluate(m => m.scrollTop), scroll, 'the scroll stayed')
    // The person's clicks and the agent's gestures on the same effort, at the same moment: none is lost, in the data, on the
    // screen or in the Activity.
    const count = (await changes()).length
    const [, , , born] = await Promise.all([
      page.evaluate(ids => { for (const id of ids) document.querySelector<HTMLElement>(`.ef-cl-row[data-item="${id}"]`)!.click() }, [paint, deep]),
      agent({ op: 'set', item: power, state: 'done' }),
      agent({ op: 'set', item: planA, state: 'queued' }),
      agent({ op: 'add', text: 'Limpar a obra', parent: works }),
    ])
    const expected: [string, string][] = [[paint, 'doing'], [deep, 'doing'], [power, 'done'], [planA, 'queued'], [born, 'queued']]
    await until('every gesture in the data', async () => Promise.all(expected.map(([id]) => inData(id))), v => v.every((s, i) => s === expected[i]![1]))
    await until('every gesture on the screen', () => drawn('agent'), v => expected.every(([id, s]) => id === planA || v.rows.find(r => r.id === id)?.state === s))
    const all = await until('every gesture in the Activity', changes, v => v.length === count + 5)
    assert.equal(all.filter(c => c.by === 'user' && [`${paint}: doing`, `${deep}: doing`].includes(c.to ?? '')).length, 3, 'the two clicks now and the first one of step 2')

    // ---- 5. the four sizes ----
    console.log('step 5')
    const pastEdge = (): Promise<string[]> => page.evaluate(() => {
      const out: string[] = []
      // The width the document gives its sections: inside the padding of `.ef-ep-main`.
      const main = document.querySelector<HTMLElement>('.ef-ep-main')!
      const edge = main.getBoundingClientRect().left + main.clientWidth - parseFloat(getComputedStyle(main).paddingRight)
      for (const e of Array.from(document.querySelectorAll<HTMLElement>('.ef-place-checklist, .ef-place-checklist *'))) {
        const b = e.getBoundingClientRect()
        if (b.width === 0 || e.closest('svg') || e.matches('.ef-ep-doc-hint')) continue
        if (b.right > edge + 1) out.push(`${e.className} right=${Math.round(b.right)} edge=${Math.round(edge)}`)
        if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline') out.push(`${e.className} scrolls ${e.scrollWidth}>${e.clientWidth}`)
      }
      return out.slice(0, 8)
    })
    const theme = async (t: 'dark' | 'light'): Promise<void> => {
      await page.evaluate(x => { (window as any).tether.setTheme(x) }, t)
      await page.waitForFunction(x => document.documentElement.dataset.theme === x, t)
    }
    await theme('dark')
    // The refusal's words of step 2 stay for a few seconds: the prints wait for them to go.
    await page.locator('.ef-ep-toast').waitFor({ state: 'hidden' })
    for (const [name, w, h, tier] of SIZES) {
      await size(w, h)
      await page.waitForFunction(t => document.querySelector<HTMLElement>('.ef-place-checklist')?.dataset.tier === t, tier)
      await row(deep).waitFor()
      await page.locator('.ef-place-checklist').evaluate(e => { e.scrollIntoView({ block: 'start' }) })
      await new Promise(r => setTimeout(r, 300))
      await page.screenshot({ path: join(SHOTS, `${name}.png`) })
      const [first, second] = await Promise.all(['agent', 'user'].map(l => page.locator(`.ef-cl-list[data-list="${l}"]`).boundingBox()))
      assert.ok(second!.y >= first!.y + first!.height + 16 && Math.abs(second!.x - first!.x) < 1, `"Fica para você" comes under "Marcos", with air between (${name}): ${JSON.stringify({ first, second })}`)
      const m = await sideways()
      console.log(`sideways with steps (${name}): ${JSON.stringify(m)}`)
      assert.deepEqual(await pastEdge(), [], `the section stays inside its width (${name})`)
      assert.ok(m.over <= bare.get(name)!, `the section adds no sideways scroll (${name}): ${m.over} > ${bare.get(name)}`)
      if (name === 'desktop') {
        await theme('light')
        await page.screenshot({ path: join(SHOTS, 'desktop-claro.png') })
        await theme('dark')
      }
    }
    // A coarse pointer: every row is a 44 px target.
    await size(390, 844)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    await page.waitForFunction(() => matchMedia('(pointer: coarse)').matches)
    const small = await page.evaluate(() => Array.from(document.querySelectorAll('.ef-cl-row, .ef-place-checklist .ef-ep-doc-fold')).map(r => r.getBoundingClientRect().height).filter(x => x < 44))
    assert.deepEqual(small, [], 'every target of the section is at least 44 px on a coarse pointer')
  } finally {
    contribution.channels = savedChannels
    if (app) await killElectron(app, root).catch(() => {})
    ch.dispose()
    await door.delivery.flush().catch(() => {})
    own.dispose()
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    await executor.close()
    await removeHome(home)
  }
})
