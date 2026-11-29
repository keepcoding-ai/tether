// E2E of the efforts' Workbench (M2 T4): a tetherd in this process on a private home and pipe, with the real channels and the
// real efforts record (store, verbs, the screen's requests, the events) on its door and two fake `claude` agents
// (test/fixtures/channels/agent.cjs, no LLM); the real app on the same pipe, hidden window. Nothing touches the person's tether.
//   1. the app boots with the extension and the command opens the Workbench (one instance; opening again reveals it);
//   2. three efforts made by the screen's own `create` request (and `set`) stand as cards in the right columns, the header counts them;
//   3. `set` of the status moves the card without redrawing the others (an untouched card keeps its very node);
//   4. an agent's `ask` shows the orange mark with the question on the card and the "1 decisão sua" pill, which filters by it;
//   5. the status filter hides the other cards, the bar counts "1 de 3" and the filter is kept in the pane's params;
//   6. the List shows the same efforts and the same count, sorted by clicking a header, and the filter holds across the views;
//   7. a click on a card calls `openEffort` with its id; "Novo effort" creates one from the dialog and it appears in "Na fila".
//   8. the gestures (mouse, configurable in Atalhos): Alt+click on a card asks for the peek; the person moves "espiar" to Shift+click in
//      the Atalhos screen (the file keeps a `mouse` entry); then Alt+click does nothing and Shift+click peeks; a plain click still opens the tab.
// Run alone: node --test test/e2e/app.efforts-workbench.test.ts   (one E2E at a time: the build is remade)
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
  openKeybindings(): void
  keybindingsGestures(): { rows: { command: string; gesture: string | null; user: boolean }[]; dialog?: { gesture: string; conflict: string } }[]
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
const SHOTS = 'C:/atrium/.tmp/tether-efforts/m2'
const M10 = 'C:/atrium/.tmp/tether-efforts/m10'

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

test('efforts workbench: cards in columns, live moves, filter, list, new effort', { timeout: 420_000 }, async () => {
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
    await page.waitForFunction(() => typeof window.__tether.ext?.efforts?.open === 'function').catch(async (e: unknown) => {
      const seen = await page.evaluate(() => Object.keys(window.__tether.ext ?? {}))
      throw new Error(`the efforts hooks never came (extensions with hooks: ${seen.join(', ')}); ${(e as Error).message}`)
    })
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
    const col = (s: WorkbenchSnapshot, status: string): string[] => s.columns.find(c => c.status === status)!.ids

    // ---- 1. the command opens the Workbench, one instance ----
    console.log('step 1')
    await page.evaluate(() => window.__tether.ext.efforts.open())
    await page.waitForFunction(() => window.__tether.panelIds().includes('efforts:workbench'))
    await page.evaluate(() => window.__tether.ext.efforts.open())
    assert.equal((await page.evaluate(() => window.__tether.panelIds())).filter(p => p === 'efforts:workbench').length, 1, 'opening again reveals the one that exists')
    let s = await waitSnap('loaded', x => x.loaded)
    assert.equal(s.title.startsWith('Workbench'), true)
    assert.deepEqual(s.columns.map(c => c.status), ['queued', 'doing', 'stalled', 'review', 'done'])
    assert.ok(s.columns.every(c => c.narrow), 'with nobody, every column is narrow')

    // ---- 2. three efforts by the screen's `create` request ----
    console.log('step 2')
    const mk = async (title: string, owner: string, status?: string): Promise<string> => {
      const e = await request('create', { title, owner })
      if (status) await request('set', { effort: e.id, status })
      return e.id as string
    }
    const e1 = await mk('Levantar a planta', ana)
    const e2 = await mk('Cobrir a laje', bia, 'doing')
    const e3 = await mk('Conferir o orçamento', ana, 'review')
    s = await waitSnap('three cards in three columns', x => col(x, 'queued').includes(e1) && col(x, 'doing').includes(e2) && col(x, 'review').includes(e3))
    assert.equal(s.count.replace(/\s+/g, ' '), '3 de 3')
    assert.match(await page.locator('.ef-wb .ef-sub').innerText(), /^3 efforts$/)
    assert.equal(s.columns.find(c => c.status === 'stalled')!.narrow, true, 'the column with nobody is narrow')
    assert.equal(s.columns.find(c => c.status === 'queued')!.narrow, false)
    const card1 = page.locator(`.ef-card[data-effort="${e1}"]`)
    assert.match(await card1.innerText(), /Levantar a planta/)
    assert.match(await card1.locator('.ef-who-nm').innerText(), /ana/)
    assert.equal(await card1.locator('.ef-desk.none').count(), 1, 'no desk: "sem mesa" in italic')
    await page.screenshot({ path: join(SHOTS, 'workbench.png') })

    // ---- 3. a status change moves the card, the others keep their nodes ----
    console.log('step 3')
    await page.evaluate(i => { (document.querySelector(`.ef-card[data-effort="${i}"]`) as unknown as { __kept: number }).__kept = 7 }, e3)
    await request('set', { effort: e1, status: 'doing' })
    s = await waitSnap('card moved to Andando', x => col(x, 'doing').includes(e1) && !col(x, 'queued').includes(e1))
    assert.equal(s.columns.find(c => c.status === 'doing')!.count, '2')
    assert.equal(await page.evaluate(i => (document.querySelector(`.ef-card[data-effort="${i}"]`) as unknown as { __kept?: number }).__kept, e3), 7, 'a card nobody touched is the same node')

    // ---- 4. an agent's decision: the mark on the card, the pill ----
    console.log('step 4')
    const ask = door.verbs.find('efforts', 'ask')
    assert.ok(ask)
    const asked = await door.verbs.run(ask, { slotId: bia, state: doorApi.slots.get(bia)!, via: 'mcp', proven: true }, { effort: e2, question: 'Telha ou laje?' })
    assert.equal(asked.isError, undefined, asked.text)
    s = await waitSnap('the pill', x => x.pill !== undefined)
    assert.match(s.pill!, /1\s*decisão sua/)
    await page.waitForFunction(i => document.querySelector(`.ef-card[data-effort="${i}"] .ef-dm-tx`)?.textContent === 'Telha ou laje?', e2)
    assert.equal(await page.locator(`.ef-card[data-effort="${e2}"] .ef-qm`).innerText(), '?')
    await page.locator('.ef-pill').click()
    s = await waitSnap('only the effort with a decision', x => x.filter.decisions && col(x, 'doing').length === 1 && col(x, 'review').length === 0)
    assert.deepEqual(col(s, 'doing'), [e2])
    await page.locator('.ef-pill').click()
    await waitSnap('pill off', x => !x.filter.decisions && col(x, 'review').includes(e3))

    // ---- 5. the status filter ----
    console.log('step 5')
    await page.locator('.ef-fbar select[aria-label="Status"]').selectOption('review')
    s = await waitSnap('only Para conferir', x => x.filter.status === 'review' && col(x, 'doing').length === 0)
    assert.deepEqual(col(s, 'review'), [e3])
    assert.equal(s.count.replace(/\s+/g, ' '), '1 de 3')
    assert.equal(s.columns.find(c => c.status === 'doing')!.count, '0/2', 'a column the filter emptied says "filtrados/total"')

    // ---- 6. the List: the same count, the filter holds, sorting by a header ----
    console.log('step 6')
    await page.locator('.ef-seg button[data-view="list"]').click()
    s = await waitSnap('the list with the filter', x => x.view === 'list' && x.rows.length === 1)
    assert.deepEqual(s.rows, [e3])
    assert.equal(s.count.replace(/\s+/g, ' '), '1 de 3')
    await page.locator('.ef-clear').click()
    s = await waitSnap('the list without the filter', x => x.rows.length === 3)
    assert.equal(s.count.replace(/\s+/g, ' '), '3 de 3')
    await page.locator('.ef-th[data-sort="title"]').click()
    s = await waitSnap('sorted by title', x => x.sort.key === 'title')
    assert.deepEqual(s.rows, [e2, e3, e1], 'Cobrir, Conferir, Levantar')
    await page.screenshot({ path: join(SHOTS, 'workbench-lista.png') })
    await page.locator('.ef-seg button[data-view="kanban"]').click()
    await waitSnap('back to the board', x => x.view === 'kanban')

    // ---- 7. open and create ----
    console.log('step 7')
    await page.locator(`.ef-card[data-effort="${e1}"]`).click()
    assert.deepEqual(await page.evaluate(() => window.__tether.ext.efforts.opened()), [e1], 'a click calls openEffort with the id')
    // The click opened the effort's tab over the board: back to the Workbench.
    await page.evaluate(() => window.__tether.ext.efforts.open())
    await page.getByRole('button', { name: 'Novo effort' }).click()
    await page.locator('.ef-dialog .ef-input[type="text"]').fill('Pintar a fachada')
    await page.locator('.ef-dialog select').first().selectOption(ana)
    await page.locator('.ef-dialog .ef-btn.solid').click()
    s = await waitSnap('the new effort in Na fila', x => x.columns.find(c => c.status === 'queued')!.ids.length === 1)
    assert.equal(s.count.replace(/\s+/g, ' '), '4 de 4')
    assert.equal(await page.locator('.ef-dialog').count(), 0, 'the dialog closed')

    // ---- 8. gestures: "espiar" moved to Shift+click in the Atalhos screen ----
    console.log('step 8')
    mkdirSync(M10, { recursive: true })
    const openedNow = (): Promise<string[]> => page.evaluate(() => window.__tether.ext.efforts.opened())
    const card2 = page.locator(`.ef-card[data-effort="${e2}"]`)
    const peekCloses = async (): Promise<void> => { await page.keyboard.press('Escape'); await new Promise(r => setTimeout(r, 400)) }
    let n = (await openedNow()).length
    await card2.click({ modifiers: ['Alt'] })
    assert.equal((await openedNow()).length, n + 1, 'by default Alt+click peeks (openEffort is asked)')
    await peekCloses()
    await card2.click({ modifiers: ['Shift'] })
    assert.equal((await openedNow()).length, n + 1, 'by default Shift+click means nothing on a card')
    await page.evaluate(() => window.__tether.openKeybindings())
    await page.waitForSelector('#peek .kb-pane [data-keybindings="gestures"] tr[data-gesture="efforts.card.peek"]')
    await page.click('#peek tr[data-gesture="efforts.card.peek"] button[data-a="edit"]')
    await page.waitForSelector('.kb-veil [data-gesture-capture]')
    await page.click('.kb-veil [data-gesture-capture]', { modifiers: ['Shift'] })
    await page.waitForFunction(() => window.__tether.keybindingsGestures().some(g => g.dialog?.gesture === 'Shift+Click'))
    await page.click('.kb-veil [data-x=ok]')
    await page.waitForFunction(() => window.__tether.keybindingsGestures().some(g => g.rows.some(r => r.command === 'efforts.card.peek' && r.gesture === 'Shift+Click' && r.user)))
    await peekCloses()
    await page.evaluate(() => window.__tether.ext.efforts.open())
    await page.waitForSelector(`.ef-card[data-effort="${e2}"]`)
    n = (await openedNow()).length
    await card2.click({ modifiers: ['Alt'] })
    assert.equal((await openedNow()).length, n, 'Alt+click no longer peeks')
    await card2.click({ modifiers: ['Shift'] })
    assert.equal((await openedNow()).length, n + 1, 'Shift+click peeks now')
    assert.equal((await openedNow()).at(-1), e2)
    await page.screenshot({ path: join(M10, 'workbench-espiar-shift.png') })
    await peekCloses()
    await card2.click()
    assert.equal((await openedNow()).length, n + 2, 'a plain click still opens the tab')
    assert.ok((await page.evaluate(() => window.__tether.panelIds())).includes(`effort:${e2}`), 'the effort tab is there')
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
