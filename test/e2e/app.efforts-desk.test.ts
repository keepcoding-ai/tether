// E2E of the effort's desk on the screen (M6 T12): a tetherd in this process on a private home and pipe, with the real efforts record
// on its door and the app's own desk map (no agents extension: the daemon tells in Activity that the ownership was not given); the
// real app on the same pipe, hidden window. Nothing touches the person's tether.
//   1. a desk made in the app and an effort put on it by name: the card and the Mesa property say its name, with the line "o dono
//      do effort manda nesta mesa"; Activity shows the daemon's word on the desk with the desk's icon, kept by "Mudanças";
//   2. the Regency's tree of desks wears the effort's seal (its status); a click opens the effort's tab;
//   4. (after 3, the effort pane is one) "Nova mesa para esta frente" makes a desk named by the title, at the end, out of sight, and gives it to the effort;
//   3. the desk closed: "mesa apagada" on the card and the property, with the id in the tooltip.
// Run alone: node --test test/e2e/app.efforts-desk.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { pickOption, selectText } from './select-kit.ts'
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
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  desks(): { id: string; name: string; panes: string[] }[]
  activeDesk(): string
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  renameDesk(id: string, name: string): void
  closeDesk(id: string): void
  runCommand(id: string): Promise<string>
  ext: { efforts: { open(): void; request(name: string, args?: unknown): Promise<any> } }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = 'C:/atrium/.tmp/tether-efforts/m6'
const DESK = 'regency.main'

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

test('efforts desk: the name, the rule line, the seal on the Regency tree, "mesa apagada"', { timeout: 420_000 }, async () => {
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
  const ctx: EffortsCtx = { store, slots: doorApi.slots, channels: () => Promise.resolve(ch), desks: doorApi.desks, log: m => logs.push(m) }
  own.add({ dispose: emitChanges({ events: doorApi.events, log: m => logs.push(m) }, ctx) })
  for (const d of registerEffortVerbs({ verbs: doorApi.verbs, log: m => logs.push(m) }, Promise.resolve(ctx))) own.add(d)
  for (const d of registerEffortRequests(doorApi, Promise.resolve(ctx))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    const ana = (await doorApi.slots.create({ kind: 'claude', cwd: home, name: 'ana' })).slotId
    await waitUntil(() => doorApi.slots.get(ana)?.status === 'running', 30_000, 'ana running')

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.efforts?.request === 'function')
    const request = (name: string, args?: unknown): Promise<any> => page.evaluate(([n, a]) => window.__tether.ext.efforts.request(n as string, a), [name, args] as const)
    const until = async (what: string, fn: () => Promise<boolean>, ms = 15_000): Promise<void> => {
      const end = Date.now() + ms
      while (Date.now() < end) { if (await fn()) return; await page.waitForTimeout(100) }
      throw new Error(`timeout: ${what}`)
    }

    // ---- 1. a desk made in the app, an effort put on it by name ----
    console.log('step 1')
    const [d1] = await page.evaluate(() => window.__tether.desks().map(d => d.id)) as [string]
    const deskId = await page.evaluate(d => window.__tether.createDesk('after', d), d1)
    await page.evaluate(d => window.__tether.renameDesk(d, 'Obra'), deskId)
    await waitUntil(() => doorApi.desks.map()?.desks.some(d => d.id === deskId && d.name === 'Obra') === true, 15_000, 'the daemon knows the desk')
    const eid = (await request('create', { title: 'Levantar a planta', owner: ana })).id as string
    await request('set', { effort: eid, desk: 'Obra', deskCreated: true })
    assert.equal((await request('read', { effort: eid })).effort.desk, deskId, 'the id is what is stored')

    await page.evaluate(d => window.__tether.runCommand(`desk.system.${d}`), DESK)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, DESK)
    await page.evaluate(() => window.__tether.ext.efforts.open())
    const card = page.locator(`.ef-card[data-effort="${eid}"]`)
    await card.waitFor()
    await until('the card says Obra', async () => (await card.locator('.ef-desk-nm').innerText()) === 'Obra')
    await card.click()
    const sel = page.locator('.ef-pr-v .tsel[data-label="Mesa"]')
    await sel.waitFor()
    await until('the property says Obra', async () => (await selectText(sel)) === 'Obra')
    assert.equal(await page.locator('.ef-pr-deskrule').isVisible(), true)
    assert.equal(await page.locator('.ef-pr-deskrule').innerText(), 'o dono da frente manda nesta mesa')
    await sel.click()
    await page.locator('#ctx-menu').waitFor()
    assert.equal((await page.locator('#ctx-menu li[role^=menuitem]').allInnerTexts()).filter(x => x.trim() === 'Sem mesa').length, 1, 'the option "Sem mesa" is offered')
    await page.keyboard.press('Escape')
    await page.locator('#ctx-menu').waitFor({ state: 'detached' })
    await page.screenshot({ path: join(SHOTS, 'propriedade-mesa.png') })

    // The daemon's word on the desk (no agents extension here) is a line with the desk's icon, kept by "Mudanças".
    await until('the activity line of the desk', async () => (await page.locator('.ef-ac-line[data-desk="true"]').count()) === 1)
    await page.locator('.ef-ac-filter[data-filter="changes"]').click()
    assert.equal(await page.locator('.ef-ac-line[data-desk="true"]').count(), 1, 'Mudanças keeps it')
    assert.equal(await page.locator('.ef-ac-line[data-desk="true"] svg').count(), 1, 'with the desk icon')
    await page.locator('.ef-ac-filter[data-filter="notes"]').click()
    assert.equal(await page.locator('.ef-ac-line[data-desk="true"]').count(), 0, 'Anotações does not')
    await page.locator('.ef-ac-filter[data-filter="all"]').click()

    // ---- 2. the seal on the Regency's tree ----
    console.log('step 2')
    // The card's click opened the effort's tab on the Regency's desk, which stays in front.
    assert.equal(await page.evaluate(() => window.__tether.activeDesk()), DESK, 'the effort opened on the Regency desk')
    await page.locator('.dv-tab:has(.tether-tab[data-pane-type="regency"])').click()
    // The Regency's pane is narrow beside the effort's tab: the tree sits in its "Mesas" place.
    if (await page.locator('.rg-tab[data-tab="tether"]').isVisible()) await page.locator('.rg-tab[data-tab="tether"]').click()
    const seal = page.locator(`.rg-group[data-desk="${deskId}"] .rg-desk-ef`)
    await seal.waitFor().catch(async e => { await page.screenshot({ path: join(SHOTS, 'debug-selo.png') }); throw e })
    assert.match(await seal.innerText(), /Na fila/)
    assert.match(await seal.getAttribute('title') ?? '', /Levantar a planta/)
    await page.screenshot({ path: join(SHOTS, 'selo-na-regencia.png') })
    await request('set', { effort: eid, status: 'doing' })
    await until('the seal follows the status', async () => /Andando/.test(await seal.innerText()))
    // A plain click on an effort chooses its channel in the centre (the effort has one here); Alt peeks it: the seal opens the effort.
    await seal.click({ modifiers: ['Alt'] })
    await page.locator('.ef-ep-title').waitFor({ state: 'visible' })

    // ---- 3. the desk is gone ----
    console.log('step 3')
    await page.evaluate(d => window.__tether.closeDesk(d), deskId)
    // The effort's tab lives on the Regency's desk (opened from the Workbench), not on "Obra": the empty desk closes without asking.
    assert.equal(await page.locator('dialog.ask[data-dialog="close-desk"][open]').count(), 0, 'nothing to ask: the tab is not on the closed desk')
    await until('the daemon lost the desk', async () => doorApi.desks.map()?.desks.some(d => d.id === deskId) !== true)
    await until('the property says mesa apagada', async () => (await selectText(sel)) === 'mesa apagada').catch(async e => {
      console.error(await sel.evaluate(s => `${s.outerHTML} focus=${document.activeElement === s}`))
      throw e
    })
    assert.equal(await sel.getAttribute('title'), deskId, 'the id stays in the tooltip')
    assert.equal(await page.locator('.ef-pr-deskrule').isVisible(), false)
    await page.evaluate(() => window.__tether.ext.efforts.open())
    await until('the card says mesa apagada', async () => (await card.locator('.ef-desk-nm').innerText()) === 'mesa apagada')
    assert.match(await card.locator('.ef-desk').getAttribute('title') ?? '', new RegExp(deskId))
    assert.equal(await card.locator('.ef-desk.gone').count(), 1)
    await page.screenshot({ path: join(SHOTS, 'mesa-apagada.png') })

    // ---- 4. "Nova mesa para esta frente": the desk is born with the title, at the end, out of sight, and given to the effort ----
    console.log('step 4')
    const eid2 = (await request('create', { title: 'Mapa do terreno', owner: ana })).id as string
    await page.evaluate(() => window.__tether.ext.efforts.open())
    const card2 = page.locator(`.ef-card[data-effort="${eid2}"]`)
    await card2.waitFor()
    await card2.click()
    const sel2 = page.locator('.ef-pr-v .tsel[data-label="Mesa"]')
    await sel2.waitFor()
    await sel2.click()
    await page.locator('#ctx-menu').waitFor()
    assert.equal((await page.locator('#ctx-menu li[role^=menuitem]').allInnerTexts()).at(-1)?.trim(), 'Nova mesa para esta frente', 'the option is the last one')
    await page.keyboard.press('Escape')
    await page.locator('#ctx-menu').waitFor({ state: 'detached' })
    const before = await page.evaluate(() => window.__tether.desks().map(d => d.id))
    const front = await page.evaluate(() => window.__tether.activeDesk())
    await pickOption(page, sel2, 'Nova mesa para esta frente')
    await until('a desk named by the title is at the end of the row', async () => {
      const ds = await page.evaluate(() => window.__tether.desks().map(d => ({ id: d.id, name: d.name })))
      return ds.length === before.length + 1 && ds.at(-1)?.name === 'Mapa do terreno'
    })
    const made = (await page.evaluate(() => window.__tether.desks().map(d => d.id))).at(-1)!
    assert.equal(await page.evaluate(() => window.__tether.activeDesk()), front, 'the new desk is not brought to the front')
    await until('the effort holds the new desk', async () => (await request('read', { effort: eid2 })).effort.desk === made).catch(async e => {
      console.error('deskerr:', await page.locator('.ef-pr-deskerr').allInnerTexts(), 'map:', JSON.stringify(doorApi.desks.map()?.desks), 'made:', made)
      throw e
    })
    await until('the property shows the new desk', async () => (await selectText(sel2)) === 'Mapa do terreno')
    await page.screenshot({ path: join(SHOTS, 'nova-mesa-do-effort.png') })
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
