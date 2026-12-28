// E2E of the pause in sight (#46): a tetherd in this process on a private home and pipe, with the channels extension and three
// fake `claude` agents (no LLM); the real app on the same pipe, hidden window. Nothing touches the person's tether.
//   1. a pause of the three: the band under the toolbar ("desde HH:MM", Retomar) and a mark on each agent's tab; one stops with a note;
//   2. the person speaks to the channel: her speech says "guardada";
//   3. the Sessões menu has the state on top ("Retomar todos", "Cancelar pausa") and the groups; the follow screen its state band;
//   4. the app is closed and opened again: still paused (read from the tetherd);
//   5. everyone stopped, "Retomar": the band goes and the speech reaches the agent ("guardada" goes).
// Run alone: node --test test/e2e/app.pause-visible.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
import { slotAttentionPath, slotPauseReportPath } from '../../src/core/paths.ts'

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
    run(id: string, arg?: unknown): void
  } }
}
declare const window: { __tether: Hooks; tether: { request(req: unknown): Promise<unknown> } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = process.env.SHOTS_DIR ?? 'C:/atrium/.tmp/tether-agents/pausa-a-vista'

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


test('the pause in sight: band, tab marks, the held speech, the menu and the follow screen, after a restart too', { timeout: 420_000 }, async () => {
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
    const c = await running('vigia')

    const made = await ch.create(USER, { name: 'obra', title: 'Obra' })
    assert.ok(made.ok)
    const id = made.channel.id
    for (const s of [b, c]) assert.ok((await ch.join(USER, id, s)).ok)
    await ch.store.append(id, { kind: 'message', from: { seat: b, id: b, name: ch.nameOf(b), role: 'member' }, body: 'Pronto para a próxima.' })

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1280, 820) })
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
    for (const s of [a, b, c]) await page.evaluate(x => window.__tether.openSlot(x), s)
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id, 'obra'] as const)
    const pane = page.locator(`.ch-pane[data-channel="${id}"]`)
    await pane.locator('.ch-msgs .ch-msg').first().waitFor()
    const band = page.locator('#pause-band')
    assert.equal(await band.isVisible(), false, 'no band while the tether runs')

    // ---- 1. the pause: the band and the tab marks; one stops and leaves a note ----
    console.log('step 1')
    // conferente is mid-turn: the pause asks it to stop at its step (the others are idle: the pause holds them at once).
    writeFileSync(slotAttentionPath(home, a), JSON.stringify({ ts: new Date().toISOString(), kind: 'start' }))
    await waitUntil(() => daemon.slots().find(s => s.slotId === a)?.turn === 'busy', 10_000, 'conferente busy')
    const r = await page.evaluate(ids => window.tether.request({ t: 'pause-start', slotIds: ids }), [a, b, c]) as { t: string; pause?: { id: string } }
    assert.notEqual(r.t, 'error')
    const batchId = r.pause!.id
    const report = (slot: string, kind: string, text?: string): void => {
      appendFileSync(slotPauseReportPath(home, slot), JSON.stringify({ ts: new Date().toISOString(), batchId, kind, ...(text ? { text } : {}) }) + '\n')
    }
    report(a, 'delivered')
    report(a, 'ack', 'fechando o passo')
    report(a, 'done', 'conferir os dois ramos e seguir do passo 3')
    await band.waitFor()
    await page.waitForFunction(() => document.querySelectorAll('.tether-tab .tab-pause').length >= 3)
    await page.waitForFunction(() => document.querySelector('.tether-tab .tab-pause[data-state="stopped"]') !== null)
    assert.match(await band.locator('strong').innerText(), /^(Tether pausado|Pausando o tether) desde \d\d:\d\d$/)
    assert.equal(await band.locator('.pb-resume').innerText(), 'Retomar')

    // ---- 2. the person speaks: "guardada" ----
    console.log('step 2')
    const said = await ch.say(USER, id, { body: 'Quando voltarem, conferem o ramo?' })
    assert.ok(said.ok)
    await pane.locator('.ch-held', { hasText: 'guardada' }).waitFor()
    await page.screenshot({ path: join(SHOTS, 'janela-pausada.png') })

    // ---- 3. the Sessões menu and the follow screen ----
    console.log('step 3')
    await page.locator('#btn-sessions').click()
    const menu = page.locator('#quick-menu')
    await menu.locator('.qm-state.paused').waitFor()
    assert.equal(await menu.locator('[data-act="resume-all"]').innerText(), 'Retomar todos')
    assert.equal(await menu.locator('[data-act="cancel-pause"]').innerText(), 'Cancelar pausa')
    await menu.locator('.qm-plabel', { hasText: 'PAROU NA PAUSA · 1' }).waitFor()
    await menu.locator('.qm-prow-note', { hasText: 'conferir os dois ramos' }).waitFor()
    await menu.locator('.qm-plabel', { hasText: 'SEGURADAS PELA PAUSA · 2' }).waitFor()
    assert.equal(await menu.locator('.qm-ft [data-act="pause"]').count(), 0, '"Pausar todos…" left the footer')
    await page.screenshot({ path: join(SHOTS, 'menu-sessoes-pausado.png') })
    await page.keyboard.press('Escape')
    await band.locator('.pb-who').click()
    const dlg = page.locator('dialog.pause-dlg[open]')
    await dlg.locator('.pd-foot.paused').waitFor()
    const headBox = (await dlg.locator('header').boundingBox())!
    const stateBox = (await dlg.locator('.pd-foot').boundingBox())!
    const bodyBox = (await dlg.locator('.pd-body').boundingBox())!
    assert.ok(stateBox.y >= headBox.y + headBox.height - 1 && stateBox.y + stateBox.height <= bodyBox.y + 1, 'the state band sits under the title, over the sessions')
    await page.screenshot({ path: join(SHOTS, 'acompanhamento-pausado.png') })
    await page.keyboard.press('Escape')

    // ---- 4. the app comes back paused ----
    console.log('step 4')
    await killElectron(app, root)
    ;({ app, page } = await launch(home, pipe))
    await page.locator('#pause-band').waitFor()
    await page.waitForFunction(() => document.querySelectorAll('.tether-tab .tab-pause').length >= 3)
    await page.screenshot({ path: join(SHOTS, 'janela-reaberta-pausada.png') })

    // ---- 5. everyone stopped; "Retomar": the band goes and the speech reaches the agent ----
    console.log('step 5')
    await page.locator('#pause-band .pb-resume').click()
    await page.locator('#pause-band').waitFor({ state: 'hidden', timeout: 60_000 })
    await waitUntil(() => existsSync(join(home, `chan-${b}.log`)) && readFileSync(join(home, `chan-${b}.log`), 'utf8').includes('conferem o ramo'), 60_000, 'the held speech reached b')
    assert.equal(await page.locator('.tether-tab .tab-pause').count(), 0, 'no tab mark once resumed')
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id, 'obra'] as const)
    await page.waitForFunction(i => document.querySelector(`.ch-pane[data-channel="${i}"] .ch-msg`) !== null && document.querySelector(`.ch-pane[data-channel="${i}"] .ch-held`) === null, id, { timeout: 30_000 })
    await page.screenshot({ path: join(SHOTS, 'janela-retomada.png') })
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
