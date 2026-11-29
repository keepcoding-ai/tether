// E2E of the effort pane layout (1366x768): wide = document and channel side by side, the channel inside the pane and no field past its edge;
// Real channels and efforts record on the door, two fake `claude` agents (test/fixtures/channels/agent.cjs, no LLM).
// narrow (the pane own width) = one column, Canal | Detalhes switch opening on the Canal. Private home and pipe, hidden window.
// Run alone: node --test test/e2e/app.efforts-narrow.test.ts   (one E2E at a time: the build is remade)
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
const SHOTS = 'C:/atrium/.tmp/tether-efforts/m16'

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

test('efforts effort pane: wide keeps the channel inside, narrow is one column with Canal | Detalhes', { timeout: 420_000 }, async () => {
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

    // The effort with a long "Agora" and a long decision option: the fields that used to pass the pane's right edge.
    const long = 'Um agente termina o botão "procurar pontos mais longe" (raio da origem 250 → 500 → 1000 m), guardado junto com a trajetória e conferido no celular com o túnel ligado e o servidor reiniciado'
    const e1 = (await request('create', { title: 'Onibus JF', owner: ana })).id as string
    await request('set', { effort: e1, now: long, request: long })
    await showWorkbench()
    await page.locator(`.ef-card[data-effort="${e1}"]`).click()
    await page.waitForFunction(i => window.__tether.panelIds().includes(`effort:${i}`), e1)
    await waitEffort(e1, 'channel mounted', x => x.loaded && x.channel.mounted)
    await page.getByRole('button', { name: 'Abrir decisão…' }).click()
    await page.locator('.ef-ep-form [data-field="question"]').fill('Como o app vai para o seu celular?')
    await page.locator('.ef-ep-form [data-field="options"]').fill(`${long}\nOutra`)
    await page.locator('.ef-ep-form button[type="submit"]').click()
    await waitEffort(e1, 'decision block', x => x.decisions.length === 1)

    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setSize(1366, 768) })
    await page.waitForFunction(() => document.documentElement.clientWidth >= 1360 && document.documentElement.clientWidth <= 1370)
    const box = async (sel: string): Promise<{ x: number; y: number; w: number; h: number; r: number }> => page.evaluate(s => {
      const e = document.querySelector(s); if (!e) throw new Error(`no ${s}`)
      const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, r: b.right }
    }, sel)
    const sizeShell = (px: number | null): Promise<void> => page.evaluate(w => {
      const s = document.querySelector<HTMLElement>('.ef-shell'); if (s) s.style.width = w === null ? '' : `${w}px`
    }, px)
    // Nothing of the pane passes its right edge: every visible text field and block ends inside the pane.
    const overflowing = (): Promise<string[]> => page.evaluate(() => {
      const pane = document.querySelector('.ef-ep')!.getBoundingClientRect()
      const out: string[] = []
      for (const e of Array.from(document.querySelectorAll<HTMLElement>('.ef-ep *'))) {
        const b = e.getBoundingClientRect()
        if (b.width === 0 || b.height === 0) continue
        if (e.closest('[hidden]') || e.closest('.ef-ep-toast')) continue
        if (b.right > pane.right + 1) out.push(`${e.className || e.tagName} right=${Math.round(b.right)} pane=${Math.round(pane.right)}`)
      }
      return out.slice(0, 8)
    })

    // ---- wide: document and channel side by side, the channel inside the pane ----
    console.log('wide')
    await sizeShell(null)
    await page.waitForFunction(() => document.querySelector('.ef-ep:not(.narrow)') !== null)
    const pane = await box('.ef-ep'); const side = await box('.ef-ep-side'); const main = await box('.ef-ep-main')
    assert.ok(side.w >= 260 && side.h > 100, `the channel is shown (${JSON.stringify(side)})`)
    assert.ok(side.x >= pane.x - 1 && side.r <= pane.r + 1, `the channel is inside the pane (${JSON.stringify({ pane, side })})`)
    assert.ok(main.r <= side.x + 1, 'the document ends where the channel starts')
    assert.deepEqual(await overflowing(), [], 'no field passes the pane\'s right edge (wide)')
    await page.screenshot({ path: join(SHOTS, 'wide.png') })

    // ---- a window-sized pane of 870 px (what the person had): still two columns ----
    console.log('870')
    await sizeShell(870)
    const p870 = await box('.ef-ep'); const s870 = await box('.ef-ep-side')
    assert.ok(s870.r <= p870.r + 1 && s870.w >= 260, `at 870 px the channel is inside the pane (${JSON.stringify({ p870, s870 })})`)
    assert.deepEqual(await overflowing(), [], 'no field passes the pane\'s right edge (870)')

    // ---- narrow: one column with the Canal | Detalhes switch, opening on the Canal ----
    console.log('narrow')
    await sizeShell(560)
    await page.waitForFunction(() => document.querySelector('.ef-ep.narrow') !== null)
    const tabs = page.locator('.ef-ep-switch [role="tab"]')
    assert.equal(await tabs.count(), 2)
    assert.deepEqual(await tabs.allInnerTexts(), ['Canal', 'Detalhes'])
    assert.equal(await page.locator('.ef-ep-switch [role="tab"][aria-selected="true"]').innerText(), 'Canal', 'opens on the Canal')
    assert.ok(await page.locator('.ef-ep-title').isVisible(), 'the top (title) stays above the switch')
    assert.ok(await page.locator('.ef-ep-dec').isVisible(), 'the open decision stays above the switch')
    assert.ok(await page.locator('.ef-ep-side').isVisible(), 'the channel is shown')
    assert.equal(await page.locator('.ef-ep-places').isVisible(), false, 'the details are not shown')
    const nside = await box('.ef-ep-side'); const npane = await box('.ef-ep')
    assert.ok(nside.r <= npane.r + 1 && nside.h >= 200, `the channel fits (${JSON.stringify({ npane, nside })})`)
    const composer = page.locator('.ef-ep-side textarea, .ef-ep-side [contenteditable="true"], .ef-ep-side input[type="text"]').first()
    assert.ok(await composer.isVisible(), 'the channel\'s writing field is visible')
    const cb = await composer.boundingBox()
    assert.ok(cb && cb.y + cb.height <= npane.y + npane.h + 1, 'the writing field is inside the pane')
    assert.deepEqual(await overflowing(), [], 'no field passes the pane\'s right edge (narrow, Canal)')
    await page.screenshot({ path: join(SHOTS, 'narrow-canal.png') })

    await tabs.nth(1).click()
    await page.waitForFunction(() => document.querySelector('.ef-ep-places')?.getBoundingClientRect().height! > 0)
    assert.equal(await page.locator('.ef-ep-side').isVisible(), false, 'the channel is hidden in Detalhes')
    assert.ok(await page.locator('.ef-pr').isVisible(), 'properties')
    assert.ok(await page.locator('[data-place="ef-place-body"]').isVisible(), 'body')
    assert.ok(await page.locator('[data-place="ef-place-attachments"]').isVisible(), 'attachments')
    assert.ok(await page.locator('.ef-ep-title').isVisible(), 'the top stays in Detalhes')
    assert.deepEqual(await overflowing(), [], 'no field passes the pane\'s right edge (narrow, Detalhes)')
    await page.screenshot({ path: join(SHOTS, 'narrow-detalhes.png') })

    // The choice is in the pane's params: it survives a repaint (the pane is built again from its params).
    const saved = await page.evaluate(i => JSON.stringify(window.__tether.layout()).includes('"narrowTab":"details"'), e1)
    assert.ok(saved, 'the choice is kept in the pane\'s params')

    await tabs.nth(0).click()
    await page.waitForFunction(() => document.querySelector('.ef-ep-side')?.getBoundingClientRect().height! > 100)
    await sizeShell(null)
    await page.waitForFunction(() => document.querySelector('.ef-ep.narrow') === null)
    assert.ok(await page.locator('.ef-ep-side').isVisible() && await page.locator('.ef-ep-places').isVisible(), 'wide again: both shown')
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
