// E2E of the effort's pane (M3 T6): a tetherd in this process on a private home and pipe, with the real channels and the real
// efforts record on its door and two fake `claude` agents (test/fixtures/channels/agent.cjs, no LLM); the real app on the same pipe,
// hidden window. Nothing touches the person's tether.
//   1. a click on a card of the Workbench opens the effort's tab with its title; the channel is embedded beside it;
//   2. the title edited in place (Enter) changes the tab and the card;
//   3. the status selector moves the card to its column;
//   4. "Abrir decisão…" makes the block here and the mark on the card; answering by option removes the block and the mark;
//   5. "Trocar dono…" changes the owner on the pane and on the card;
//   6. Alt+click on a card of another effort peeks it in the quick view and opens no tab.
// Run alone: node --test test/e2e/app.efforts-effort.test.ts   (one E2E at a time: the build is remade)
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
import type { EffortSnapshot } from '../../extensions/efforts/renderer/effort-pane.ts'
import type { WorkbenchSnapshot } from '../../extensions/efforts/renderer/workbench-pane.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  ext: { efforts: {
    open(): void
    snapshot(): WorkbenchSnapshot | undefined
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
const SHOTS = 'C:/atrium/.tmp/tether-efforts/m3'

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

test('efforts effort pane: open by click, title, status, decision, owner, channel, quick view', { timeout: 420_000 }, async () => {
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
    const request = (name: string, args?: unknown): Promise<any> => page.evaluate(([n, a]) => window.__tether.ext.efforts.request(n as string, a), [name, args] as const)
    // The page forbids eval (CSP): poll the snapshot and judge it here.
    const waitEffort = async (id: string, what: string, fn: (s: EffortSnapshot) => boolean, ms = 15_000): Promise<EffortSnapshot> => {
      const end = Date.now() + ms
      for (;;) {
        const s = await page.evaluate(i => window.__tether.ext.efforts.effort(i), id)
        if (s !== undefined && fn(s)) return s
        if (Date.now() > end) throw new Error(`timeout: ${what}\n${JSON.stringify(s)}`)
        await new Promise(r => setTimeout(r, 100))
      }
    }
    const wb = async (what: string, fn: (s: WorkbenchSnapshot) => boolean): Promise<WorkbenchSnapshot> => {
      const end = Date.now() + 15_000
      for (;;) {
        const s = await page.evaluate(() => window.__tether.ext.efforts.snapshot())
        if (s !== undefined && fn(s)) return s
        if (Date.now() > end) throw new Error(`timeout: ${what}\n${JSON.stringify(s)}`)
        await new Promise(r => setTimeout(r, 100))
      }
    }
    const col = (s: WorkbenchSnapshot, status: string): string[] => s.columns.find(c => c.status === status)!.ids
    const showWorkbench = async (): Promise<void> => { await page.evaluate(() => window.__tether.ext.efforts.open()); await wb('loaded', s => s.loaded) }

    const e1 = (await request('create', { title: 'Levantar a planta', owner: ana })).id as string
    const e2 = (await request('create', { title: 'Cobrir a laje', owner: bia })).id as string
    await showWorkbench()
    await wb('both cards', s => col(s, 'queued').includes(e1) && col(s, 'queued').includes(e2))

    // ---- 1. a click opens the effort's tab; the channel is beside it ----
    console.log('step 1')
    await page.locator(`.ef-card[data-effort="${e1}"]`).click()
    await page.waitForFunction(i => window.__tether.panelIds().includes(`effort:${i}`), e1)
    let s = await waitEffort(e1, 'loaded', x => x.loaded && x.title !== '')
    assert.equal(s.title, 'Levantar a planta')
    assert.equal(s.tabTitle, 'Levantar a planta')
    assert.equal(s.owner, 'ana')
    assert.deepEqual(s.places, ['ef-place-body', 'ef-place-attachments', 'ef-place-code', 'ef-place-activity'], 'the document\'s places are there, in order')
    s = await waitEffort(e1, 'channel mounted', x => x.channel.mounted)
    assert.equal(await page.locator('.ef-ep .ef-ep-side-n').count(), 0, 'the pane adds no header of its own over the channel view')
    await page.screenshot({ path: join(SHOTS, 'effort-pane.png') })

    // ---- 2. the title in place changes the tab and the card ----
    console.log('step 2')
    const title = page.locator('.ef-ep-title')
    await title.fill('Levantar a planta baixa')
    await title.press('Enter')
    s = await waitEffort(e1, 'tab title', x => x.tabTitle === 'Levantar a planta baixa')
    await showWorkbench()
    await page.waitForFunction(i => document.querySelector(`.ef-card[data-effort="${i}"] .ef-card-t`)?.textContent === 'Levantar a planta baixa', e1)

    // ---- 3. the status selector moves the card ----
    console.log('step 3')
    await page.locator(`.ef-card[data-effort="${e1}"]`).click()
    await pickOption(page, page.locator('.ef-ep-status'), 'Andando')
    await waitEffort(e1, 'status', x => x.status === 'doing')
    await showWorkbench()
    await wb('card in Andando', x => col(x, 'doing').includes(e1))
    await page.locator(`.ef-card[data-effort="${e1}"]`).click()

    // ---- 4. a decision: block and mark, then the answer by option ----
    console.log('step 4')
    await page.getByRole('button', { name: 'Abrir decisão…' }).click()
    await page.locator('.ef-ep-form [data-field="question"]').fill('Telha ou laje?')
    await page.locator('.ef-ep-form [data-field="options"]').fill('Telha\nLaje')
    await page.locator('.ef-ep-form button[type="submit"]').click()
    s = await waitEffort(e1, 'decision block', x => x.decisions.length === 1)
    assert.deepEqual(s.decisions, ['Telha ou laje?'])
    await page.screenshot({ path: join(SHOTS, 'effort-decision.png') })
    await showWorkbench()
    await page.waitForFunction(i => document.querySelector(`.ef-card[data-effort="${i}"] .ef-dm-tx`)?.textContent === 'Telha ou laje?', e1)
    await page.locator(`.ef-card[data-effort="${e1}"]`).click()
    await page.locator('.ef-ep-opt[data-choice="1"]').click()
    await waitEffort(e1, 'decision gone', x => x.decisions.length === 0)
    await showWorkbench()
    await page.waitForFunction(i => document.querySelector(`.ef-card[data-effort="${i}"] .ef-dm`) === null, e1)
    // The answer comes back: "Reabrir" opens the decision again (block and mark), and the old answer is in the Activity.
    await page.locator(`.ef-card[data-effort="${e1}"]`).click()
    await page.getByRole('button', { name: /Decisões \(1\)/ }).click()
    await page.locator('.ef-ep-done[data-answered="d1"] .ef-ep-done-b').click()
    await page.getByRole('button', { name: /Reabrir a decisão/ }).click()
    await waitEffort(e1, 'decision reopened', x => x.decisions.length === 1)
    await showWorkbench()
    await page.waitForFunction(i => document.querySelector(`.ef-card[data-effort="${i}"] .ef-dm-tx`)?.textContent === 'Telha ou laje?', e1)
    await page.locator(`.ef-card[data-effort="${e1}"]`).click()
    await page.waitForFunction(() => /reabriu a decisão d1; a resposta era Laje/.test(document.querySelector('.ef-ep')?.textContent ?? ''))
    await page.locator('.ef-ep-opt[data-choice="1"]').click()
    await waitEffort(e1, 'decision answered again', x => x.decisions.length === 0)
    // "Outra resposta": a decision with options is answered by free text too (the person disagrees with all of them).
    await request('ask', { effort: e1, question: 'Qual cor?', options: ['Azul', 'Verde'] })
    await page.waitForSelector('.ef-ep-dec[data-decision="d2"] .ef-ep-free')
    const free = page.locator('.ef-ep-dec[data-decision="d2"] .ef-ep-free')
    assert.equal(await free.getAttribute('placeholder'), 'Outra resposta')
    await free.fill('Nenhuma das duas')
    await free.press('Shift+Enter')
    await free.pressSequentially('um cinza grafite')
    await free.press('Enter')
    await waitEffort(e1, 'free answer closed it', x => x.decisions.length === 0)
    const freeRead = await request('read', { effort: e1 })
    assert.equal(freeRead.decisions[1].answer, 'Nenhuma das duas\num cinza grafite')
    assert.equal(freeRead.decisions[1].choice, undefined)
    await page.locator('.ef-ep-done[data-answered="d2"] .ef-ep-done-b').click()
    await page.waitForFunction(() => /Nenhuma das duas\s*um cinza grafite/.test(document.querySelector('.ef-ep-done[data-answered="d2"]')?.textContent ?? ''))
    await page.waitForFunction(() => /respondeu a decisão d2: Nenhuma das duas\s*um cinza grafite/.test(document.querySelector('.ef-ep')?.textContent ?? ''))
    await showWorkbench()

    // ---- 5. the owner ----
    console.log('step 5')
    await page.locator(`.ef-card[data-effort="${e1}"]`).click()
    await page.getByRole('button', { name: 'Trocar dono…' }).click()
    await page.locator('.ef-ep-pop .ef-pop-row', { hasText: 'bia' }).click()
    await waitEffort(e1, 'owner bia', x => x.owner === 'bia')
    await showWorkbench()
    await page.waitForFunction(i => document.querySelector(`.ef-card[data-effort="${i}"] .ef-who-nm`)?.textContent === 'bia', e1)

    // ---- 6. Alt+click peeks and opens no tab ----
    console.log('step 6')
    await page.locator(`.ef-card[data-effort="${e2}"]`).click({ modifiers: ['Alt'] })
    await page.waitForSelector('#peek[data-open="true"]')
    assert.equal((await page.evaluate(() => window.__tether.panelIds())).includes(`effort:${e2}`), false, 'peeking opens no tab')
    await waitEffort(e2, 'peeked effort loaded', x => x.loaded && x.title === 'Cobrir a laje')
    await page.screenshot({ path: join(SHOTS, 'effort-quickview.png') })
    await page.keyboard.press('Escape')
    await page.waitForSelector('#peek[data-open="true"]', { state: 'detached' }).catch(() => {})
    assert.equal(await page.locator('#peek[data-size]').count(), 0, 'closed: no size mark left')

    // ---- 7. Alt peeks small, Ctrl+click peeks large, Esc reduces ----
    console.log('step 7')
    // A common laptop window: the large peek must work there, whatever this machine's screen is.
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setSize(1366, 768) })
    await page.waitForFunction(() => document.documentElement.clientWidth >= 1360 && document.documentElement.clientWidth <= 1370)
    const sizeOf = (): Promise<string | null> => page.evaluate(() => document.querySelector('#peek')?.getAttribute('data-size') ?? null)
    await page.locator(`.ef-card[data-effort="${e2}"]`).click({ modifiers: ['Alt'] })
    await page.waitForSelector('#peek[data-open="true"]')
    assert.equal(await sizeOf(), 'docked', 'Alt peeks small')
    await page.keyboard.press('Escape')
    await page.waitForSelector('#peek[data-open="true"]', { state: 'detached' }).catch(() => {})
    await page.locator(`.ef-card[data-effort="${e2}"]`).click({ modifiers: ['Control'] })
    await page.waitForSelector('#peek[data-open="true"]')
    await page.waitForFunction(() => document.querySelector('#peek')?.getAttribute('data-size') === 'large')
    await page.screenshot({ path: join(SHOTS, 'effort-quickview-large.png') })
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.querySelector('#peek')?.getAttribute('data-size') === 'docked')
    await page.keyboard.press('Escape')
    await page.waitForSelector('#peek[data-open="true"]', { state: 'detached' }).catch(() => {})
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
