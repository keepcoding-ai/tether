// E2E of the checklist in the effort's pane: a tetherd in this process on a private home and pipe, with the real channels and the
// real efforts record on its door and one fake `claude` agent (test/fixtures/channels/agent.cjs, no LLM); the real app on the same
// pipe, hidden window (launched through electron.ts, which applies guardAppEnv). Nothing touches the person's tether.
//   1. the two lists come with their levels, states, counts and roles; only "Fica para você" invites to click;
//   2. a step of the milestones takes no focus, click or key: no request, no change in the data, no Activity; its groups open and
//      close; a `check` forced from the screen's client is refused by the daemon;
//   3. in "Fica para você" a click, Enter and Space go between to do and done, and the Activity has it in the person's name; a
//      refusal shows the words and the screen goes back to the truth;
//   4. an agent's milestone shows live, with the focus and the scroll where they were; its `set` in the person's list is refused;
//      the person and the agent at the same moment, each in their own list, lose nothing;
//   5. at the four sizes the second list is under the first and the section stays inside its width.
// Run alone: node --test test/e2e/app.efforts-checklist.test.ts   (one E2E at a time: the build is remade)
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
import { createExecutorIo, fsIo } from '../../src/daemon/ext-io.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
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
const HINT = 'clique num passo para mudar o estado'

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

test('efforts checklist: the milestones are read only, the person marks her own list', { timeout: 420_000 }, async () => {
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
  // The record's disk goes through the executor, as in the real tetherd: reads and renames of a file take turns. With `fsIo` (a
  // thread pool) the pane's read crosses an agent's write, and Windows refuses the rename over an open file.
  const executor = createExecutor({ mode: 'worker' })
  const store = openEffortsStore({ io: createExecutorIo(executor), home })
  await store.ready
  const ctx: EffortsCtx = { store, slots: doorApi.slots, channels: () => Promise.resolve(ch), log: m => logs.push(m) }
  own.add({ dispose: emitChanges({ events: doorApi.events, log: m => logs.push(m) }, ctx) })
  for (const d of registerEffortVerbs({ verbs: doorApi.verbs, log: m => logs.push(m) }, Promise.resolve(ctx))) own.add(d)
  // Every `check` the screen sends is counted as it arrives, before any rule may refuse it.
  let asks = 0
  const requests: TetherDaemon['requests'] = {
    ...doorApi.requests,
    handle: <A>(name: string, fn: Parameters<typeof doorApi.requests.handle<A>>[1]) => doorApi.requests.handle<A>(name, (args, rctx) => { if (name === 'check') asks++; return fn(args, rctx) }),
  }
  for (const d of registerEffortRequests({ requests }, Promise.resolve(ctx))) own.add(d)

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
    interface Drawn { id: string; state: string; level: number; expanded: string | null; n: string }
    const drawn = (list: string): Promise<{ count: string; rows: Drawn[] }> => page.evaluate(l => {
      const box = document.querySelector(`.ef-cl-list[data-list="${l}"]:not([hidden])`)
      return {
        count: box?.querySelector('.ef-cl-count')?.textContent ?? '',
        rows: Array.from(box?.querySelectorAll<HTMLElement>('.ef-cl-row') ?? []).map(r => ({
          id: r.dataset.item ?? '', state: r.dataset.state ?? '', level: Number(r.style.getPropertyValue('--ck-level')) + 1,
          expanded: r.getAttribute('aria-expanded'), n: r.querySelector<HTMLElement>('.ef-cl-n:not([hidden])')?.textContent ?? '',
        })),
      }
    }, list)
    const focused = (): Promise<string | undefined> => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.item)

    const effort = (await request('create', { title: 'Reformar a casa da praia', owner: ana })).id as string
    // What an agent does, through the operation its verb calls (signed by her, not by the screen).
    const agent = async (op: CheckOp): Promise<string> => (await checkEffort(ctx, { id: ana, name: 'ana' }, effort, op)).item.id
    const lists = async (): Promise<string> => JSON.stringify((await request('read', { effort })).checklist)
    const inData = async (id: string): Promise<string | undefined> => {
      type Item = { id: string; state: string; items?: Item[] }
      const find = (items: Item[]): Item | undefined => { for (const i of items) { const hit = i.id === id ? i : find(i.items ?? []); if (hit) return hit } return undefined }
      const r = await request('read', { effort })
      return find([...r.checklist.agent, ...r.checklist.user])?.state
    }
    const changes = async (): Promise<{ by: string; to?: string }[]> =>
      ((await request('activity', { effort, limit: 100 })) as any[]).filter(a => a.field === 'checklist')

    // ---- 1. the two lists ----
    console.log('step 1')
    await size(1440, 900)
    await page.evaluate(i => window.__tether.ext.efforts.openEffort(i), effort)
    await page.waitForFunction(i => window.__tether.ext.efforts.effort(i)?.loaded === true, effort)
    assert.equal(await page.locator('.ef-place-checklist').isVisible(), false, 'no steps, no section')

    const long = 'Trocar o encanamento do banheiro de cima até o registro geral: https://exemplo.com/obras/banheiro/encanamento/orcamento-completo-com-todas-as-pecas-e-medidas.pdf'
    const plan = await agent({ op: 'add', text: 'Planejar a obra' })
    const planA = await agent({ op: 'add', text: 'Medir os cômodos', parent: plan })
    const works = await agent({ op: 'add', text: 'Executar a obra' })
    const water = await agent({ op: 'add', text: 'Água e esgoto', parent: works })
    const deep = await agent({ op: 'add', text: long, parent: water })
    const power = await agent({ op: 'add', text: 'Refazer o quadro de luz', parent: works })
    const paint = await agent({ op: 'add', text: 'Pintar as paredes' })
    await agent({ op: 'set', item: planA, state: 'done' })
    await agent({ op: 'set', item: power, state: 'doing' })
    await until('the milestones', () => drawn('agent'), v => v.rows.length === 7 && v.rows.find(r => r.id === power)?.state === 'doing')
    assert.equal(await page.getByText(HINT).isVisible(), false, 'no invitation while her list is empty')

    const tile = await agent({ op: 'add', text: 'Escolher o piso da sala na loja', list: 'user' })
    const docs = await agent({ op: 'add', text: 'Papéis da prefeitura', list: 'user' })
    const permit = await agent({ op: 'add', text: 'Assinar o alvará', list: 'user', parent: docs })
    await request('check', { effort, op: 'set', item: permit, state: 'done' })
    const left = await until('what is left for the person', () => drawn('user'), v => v.count === '1 de 2')
    assert.deepEqual(left.rows.map(r => r.id), [tile, docs, permit])
    const marks = await drawn('agent')
    assert.equal(marks.count, '1 de 4')
    assert.deepEqual(marks.rows.map(r => [r.id, r.level, r.state, r.expanded]), [
      [plan, 1, 'done', 'true'], [planA, 2, 'done', null], [works, 1, 'doing', 'true'], [water, 2, 'queued', 'true'],
      [deep, 3, 'queued', null], [power, 2, 'doing', null], [paint, 1, 'queued', null],
    ])
    const hints = page.getByText(HINT)
    assert.equal(await hints.count(), 1)
    assert.equal(await page.locator('.ef-cl-list[data-list="user"]').getByText(HINT).isVisible(), true)

    // The roles: a list of plain texts and group buttons for the milestones, a tree for hers.
    const milestones = page.getByRole('list', { name: 'Marcos', exact: true })
    assert.equal(await milestones.getByRole('listitem').count(), 7)
    assert.equal(await milestones.getByRole('button').count(), 3)
    assert.equal(await milestones.getByRole('button', { name: 'Executar a obra, nível 1: fazendo, 0 de 2', exact: true }).getAttribute('aria-expanded'), 'true')
    assert.equal(await milestones.locator('[aria-checked], [role="treeitem"], [role="checkbox"]').count(), 0)
    assert.equal(await row(power).locator('.ef-cl-words').textContent(), ', nível 2: fazendo')
    const hers = page.getByRole('tree', { name: 'Fica para você', exact: true })
    assert.equal(await hers.getByRole('treeitem').count(), 3)
    assert.equal(await row(permit).getAttribute('aria-checked'), 'true')
    for (const id of [planA, deep, power, paint]) {
      const look = await row(id).evaluate(r => ({ tab: r.getAttribute('tabindex'), title: r.getAttribute('title'), role: r.getAttribute('role'), cursor: getComputedStyle(r).cursor }))
      assert.deepEqual(look, { tab: null, title: null, role: null, cursor: 'default' }, 'a milestone\'s step looks and acts as text')
    }
    await page.locator('.ef-place-checklist').evaluate(e => { e.scrollIntoView({ block: 'start' }) })
    for (const l of ['agent', 'user']) {
      const inside = await page.locator(`.ef-cl-list[data-list="${l}"]`).evaluate(e => { const b = e.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight })
      assert.ok(inside, `the print shows the whole list (${l})`)
    }
    await page.screenshot({ path: join(SHOTS, 'donos-desktop.png') })

    // ---- 2. the milestones: only the groups answer ----
    console.log('step 2')
    const data = await lists()
    const entries = (await changes()).length
    const sent = asks
    const still = await row(paint).evaluate(r => getComputedStyle(r).backgroundColor)
    await row(paint).hover()
    assert.equal(await row(paint).evaluate(r => getComputedStyle(r).backgroundColor), still, 'no hover')
    for (const id of [paint, power]) {
      await row(id).click()
      await row(id).locator('.ef-cl-mark').click()
      assert.notEqual(await focused(), id, 'a click gives it no focus')
      await row(id).evaluate(r => { r.focus() })
      assert.notEqual(await focused(), id, 'nor does focus()')
      for (const key of ['Enter', ' ']) await row(id).evaluate((r, k) => { r.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })) }, key)
    }
    await row(plan).click()
    assert.equal(await row(plan).getAttribute('aria-expanded'), 'false')
    assert.equal(await row(planA).count(), 0)
    assert.equal(await focused(), plan)
    await page.keyboard.press('Enter')
    assert.equal(await row(plan).getAttribute('aria-expanded'), 'true')
    await page.keyboard.press('ArrowDown')
    assert.equal(await focused(), works, 'the arrows skip the step in between')
    await page.keyboard.press('Space')
    assert.equal(await row(works).getAttribute('aria-expanded'), 'false')
    await page.keyboard.press('ArrowRight')
    assert.equal(await row(works).getAttribute('aria-expanded'), 'true')
    await page.keyboard.press('ArrowRight')
    assert.equal(await focused(), water)
    await page.keyboard.press('ArrowLeft')
    assert.equal(await row(water).getAttribute('aria-expanded'), 'false')
    await page.keyboard.press('Tab')
    assert.equal(await focused(), tile, 'Tab goes from the milestones\' group to her list')
    // A round trip to the daemon: a request sent before it would have arrived.
    assert.equal(await lists(), data, 'nothing changed')
    assert.equal(asks, sent, 'no request left the screen')
    assert.equal((await changes()).length, entries)
    const refusal = await page.evaluate(async a => {
      try { await window.__tether.ext.efforts.request('check', a); return 'taken' } catch (e) { return `${(e as { code?: string }).code ?? ''} ${(e as Error).message}` }
    }, { effort, op: 'set', item: paint, state: 'done' })
    assert.match(refusal, /agent-only|Marcos: só o agente marca/, 'the daemon refuses the person in the milestones')
    assert.equal(asks, sent + 1, 'the refusal came from the daemon')
    assert.equal(await lists(), data)
    assert.equal((await changes()).length, entries)

    // ---- 3. her list: to do and done ----
    console.log('step 3')
    await row(tile).click()
    await until('done in the data', () => inData(tile), s => s === 'done')
    await until('the new count', () => drawn('user'), v => v.count === '2 de 2')
    assert.equal(await row(tile).getAttribute('aria-checked'), 'true')
    await row(tile).press('Enter')
    await until('back to do', () => inData(tile), s => s === 'queued')
    await row(tile).press('Space')
    await until('done again', () => inData(tile), s => s === 'done')
    await row(tile).click()
    await until('to do again', () => inData(tile), s => s === 'queued')
    const mine = await until('the four gestures in the Activity', changes, v => v.length === entries + 4)
    assert.equal(mine.filter(c => c.by === 'user' && c.to === `${tile}: done`).length, 2)
    assert.equal(mine.filter(c => c.by === 'user' && c.to === `${tile}: queued`).length, 2)
    // Two clicks with nothing between them: the second starts from the first one.
    await page.evaluate(id => { const r = document.querySelector<HTMLElement>(`.ef-cl-row[data-item="${id}"]`)!; r.click(); r.click(); r.click() }, tile)
    assert.equal(await row(tile).getAttribute('data-state'), 'done')
    await until('the last click in the data', () => inData(tile), s => s === 'done')
    // A refusal: the words, and the truth again.
    const held = store.check.bind(store)
    store.check = async () => { throw new Error('o registro não respondeu') }
    await row(tile).click()
    await page.locator('.ef-ep-toast:not([hidden])').waitFor()
    await until('the truth again', () => row(tile).getAttribute('data-state'), s => s === 'done')
    store.check = held
    const beforeFold = asks
    await row(docs).click()
    assert.equal(await row(docs).getAttribute('aria-expanded'), 'false')
    await row(docs).click()
    assert.equal(await row(docs).getAttribute('aria-expanded'), 'true')
    await row(permit).waitFor()
    assert.equal(await inData(permit), 'done')
    assert.equal(asks, beforeFold, 'a group only opens and closes')

    // ---- 4. the agent, live, and both at once ----
    console.log('step 4')
    await size(1400, 500)
    await row(tile).focus()
    const main = page.locator('.ef-ep-main')
    await main.evaluate(m => { m.scrollTop = 120 })
    const scroll = await main.evaluate(m => m.scrollTop)
    assert.ok(scroll > 0, 'there is something to scroll')
    await agent({ op: 'set', item: paint, state: 'doing' })
    await until('the agent\'s milestone is here', () => row(paint).locator('.ef-cl-words').textContent(), v => v === ', nível 1: fazendo')
    assert.equal(await row(water).getAttribute('aria-expanded'), 'false', 'still closed after the event')
    assert.equal(await focused(), tile, 'the focus stayed on the step')
    assert.equal(await main.evaluate(m => m.scrollTop), scroll, 'the scroll stayed')
    const kept = await lists()
    await assert.rejects(agent({ op: 'set', item: tile, state: 'queued' }), { code: 'person-only' })
    assert.equal(await lists(), kept)
    const count = (await changes()).length
    await Promise.all([
      page.evaluate(ids => { for (const id of ids) document.querySelector<HTMLElement>(`.ef-cl-row[data-item="${id}"]`)!.click() }, [tile, permit]),
      agent({ op: 'set', item: paint, state: 'done' }),
      agent({ op: 'set', item: power, state: 'done' }),
    ])
    const expected: [string, string][] = [[tile, 'queued'], [permit, 'queued'], [paint, 'done'], [power, 'done']]
    await until('every gesture in the data', async () => Promise.all(expected.map(([id]) => inData(id))), v => v.every((s, i) => s === expected[i]![1]))
    await until('every gesture on the screen', async () => [...(await drawn('agent')).rows, ...(await drawn('user')).rows], v => expected.every(([id, s]) => v.find(r => r.id === id)?.state === s))
    await until('every gesture in the Activity', changes, v => v.length === count + 4)

    // ---- 5. the four sizes ----
    console.log('step 5')
    await row(water).click()
    await row(deep).waitFor()
    for (const [name, w, h, tier] of [['celular', 390, 844, 'mobile'], ['tablet', 1000, 800, 'tablet'], ['desktop', 1440, 900, 'desktop'], ['tv', 2700, 1400, 'wide']] as const) {
      await size(w, h)
      await page.waitForFunction(t => document.querySelector<HTMLElement>('.ef-place-checklist')?.dataset.tier === t, tier)
      await new Promise(r => setTimeout(r, 300))
      const [first, second] = await Promise.all(['agent', 'user'].map(l => page.locator(`.ef-cl-list[data-list="${l}"]`).boundingBox()))
      assert.ok(second!.y >= first!.y + first!.height + 16 && Math.abs(second!.x - first!.x) < 1, `"Fica para você" comes under "Marcos", with air between (${name}): ${JSON.stringify({ first, second })}`)
      const past = await page.evaluate(() => {
        // The width the document gives its sections: inside the padding of `.ef-ep-main`.
        const m = document.querySelector<HTMLElement>('.ef-ep-main')!
        const edge = m.getBoundingClientRect().left + m.clientWidth - parseFloat(getComputedStyle(m).paddingRight)
        return Array.from(document.querySelectorAll<HTMLElement>('.ef-place-checklist, .ef-place-checklist *'))
          .filter(e => !e.closest('svg') && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().right > edge + 1).map(e => e.className).slice(0, 8)
      })
      assert.deepEqual(past, [], `the section stays inside its width (${name})`)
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
    await executor.close()
    await removeHome(home)
  }
})
