// E2E of the efforts in the Regency (M5 T9): a tetherd in this process on a private home and pipe, with the real channels and
// the real efforts record (store, verbs, requests, events) on its door and one fake `claude` agent (test/fixtures/channels/
// agent.cjs, no LLM); the real app on the same pipe, hidden window. Nothing touches the person's tether.
//   1. the Regency's desk holds two fixed tabs: Regência, then Workbench ("Abrir a Workbench" reveals it there);
//   2. an effort made by the screen's `create` request shows in the "Efforts" section, under its status;
//   3. the section's "+" opens "Novo effort" and the effort made there shows too;
//   4. an agent's decision with options is a card in "Esperam você"; answering by an option takes it out of there and off the
//      Workbench's card, and the status does not change;
//   5. an effort in "Para conferir" is a "Conferir" card; "Aceitar" takes it to Concluído;
//   7b. a click made before the channel is there (while it is made, and while the list does not have it) opens it in the
//      centre once it comes, and nothing when the person went elsewhere, the time ran out or the channel was not made.
// Run alone: node --test --test-force-exit test/e2e/app.regency-efforts.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { emitChanges } from '../../extensions/efforts/daemon.ts'
import type { EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { registerEffortVerbs } from '../../extensions/efforts/daemon/verbs.ts'
import { USER } from '../../extensions/efforts/rules.ts'
import { EXT_ID } from '../../extensions/efforts/manifest.ts'
import type { RegencyModel } from '../../extensions/regency/model.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { confirmComputerOff, turnComputerOff } from './computer-off.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  activeDesk(): string
  systemDesks(): { id: string; name: string; panes: string[]; active: boolean }[]
  runCommand(id: string): Promise<string>
  openNote(path: string): Promise<void>
  notes(): { id: string }[]
  uiToast(): { text: string; action?: string } | undefined
  movePaneToDesk(paneId: string, deskId: string): void
  ext: {
    efforts: { open(): void; openEffort(id: string): void; request(name: string, args?: unknown): Promise<any> }
    regency: { model(): RegencyModel; layout(): { channelId?: string; effortFolds?: string[] } | undefined }
  }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = 'C:/atrium/.tmp/tether-efforts/m5'
const DESK = 'regency.main'
const PANE = 'regency:main'
const WORKBENCH = 'efforts:workbench'

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  // computer is off: while on, the app registers a real global Windows shortcut (Ctrl+Alt+Esc) on the person's machine.
  turnComputerOff(home)
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer ${m.type()}: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await confirmComputerOff(home)
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1500, 900) })
  return { app, page }
}

/** A door the test closes and opens: what passes by it waits while it is closed. */
class Gate {
  private shut: PromiseWithResolvers<void> | undefined
  close(): void { this.shut ??= Promise.withResolvers<void>() }
  open(): void { this.shut?.resolve(); this.shut = undefined }
  async pass(): Promise<void> { while (this.shut) await this.shut.promise }
}

test('regency with efforts: the Workbench tab, the section, decisions and "Conferir"', { timeout: 420_000 }, async () => {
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
  const api: ChannelsApi = { slots: chApi.slots, attention: chApi.attention, delivery: chApi.delivery, events: chApi.events, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  // Two things of the channels wait while the test says so: the making of an effort's channel, and the screen's list of them.
  const making = new Gate()
  const listing = new Gate()
  let refuseNext = false
  const openLinked = ch.linked.open.bind(ch.linked)
  ch.linked.open = async (...args) => {
    await making.pass()
    if (refuseNext) { refuseNext = false; throw new Error('the test refuses this channel') }
    return openLinked(...args)
  }
  const handle: typeof chApi.requests.handle = (name, fn) =>
    chApi.requests.handle(name, name === 'list' ? async (args: Parameters<typeof fn>[0], c) => { await listing.pass(); return fn(args, c) } : fn)
  for (const d of registerChannelRequests({ ...chApi, requests: { ...chApi.requests, handle } }, Promise.resolve(ch))) own.add(d)
  const doorApi = door.apiFor(EXT_ID, own)
  const store = openEffortsStore({ io: fsIo, home })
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
    await page.waitForFunction(() => typeof window.__tether.ext?.regency?.model === 'function' && typeof window.__tether.ext?.efforts?.request === 'function')
    const model = (): Promise<RegencyModel> => page.evaluate(() => window.__tether.ext.regency.model())
    const request = (name: string, args?: unknown): Promise<any> => page.evaluate(([n, a]) => window.__tether.ext.efforts.request(n as string, a), [name, args] as const)
    const until = async (what: string, fn: () => Promise<boolean>, ms = 15_000): Promise<void> => {
      const end = Date.now() + ms
      while (Date.now() < end) { if (await fn()) return; await page.waitForTimeout(100) }
      throw new Error(`timeout: ${what}`)
    }
    const deskPanes = async (): Promise<string[]> => (await page.evaluate(() => window.__tether.systemDesks())).find(d => d.id === DESK)?.panes ?? []
    const groupIds = (m: RegencyModel, status: string): string[] => m.efforts?.groups.find(g => g.status === status)?.rows.map(r => r.target.id) ?? []

    // ---- 1. two fixed tabs on the Regency's desk ----
    console.log('step 1')
    await page.evaluate(d => window.__tether.runCommand(`desk.system.${d}`), DESK)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, DESK)
    await until('Regência and Workbench on the desk', async () => JSON.stringify(await deskPanes()) === JSON.stringify([PANE, WORKBENCH]))
    assert.equal(await page.locator('.tether-tab[data-pane-type="efforts-workbench"] .tab-fixed').count(), 1, 'the Workbench tab wears the pin, no close')
    assert.equal(await page.locator('.tether-tab[data-pane-type="efforts-workbench"] .close').count(), 0)
    await page.evaluate(() => window.__tether.ext.efforts.open())
    await until('the command revealed it there, no second one', async () => (await page.evaluate(() => window.__tether.panelIds())).filter(p => p === WORKBENCH).length === 1 && (await deskPanes()).includes(WORKBENCH))
    // Back to the Regency's tab.
    await page.locator('.dv-tab:has(.tether-tab[data-pane-type="regency"])').click()
    await page.waitForSelector('.rg .rg-efforts:not([hidden])')

    // ---- 2. an effort by the request shows in the section ----
    console.log('step 2')
    const e1 = (await request('create', { title: 'Levantar a planta', owner: ana })).id as string
    await until('e1 in Na fila', async () => groupIds(await model(), 'queued').includes(e1))
    await page.waitForSelector(`.rg-efforts .rg-ef[data-target="effort:${e1}"]`)
    assert.match(await page.locator(`.rg-ef[data-target="effort:${e1}"]`).innerText(), /Levantar a planta/)

    // ---- 3. the "+" creates by the dialog ----
    console.log('step 3')
    await page.locator('.rg-ef-new').click()
    await page.locator('.ef-dialog .ef-input[type="text"]').fill('Pintar a fachada')
    await pickOption(page, page.locator('.ef-dialog .tsel').first(), 'ana')
    await page.locator('.ef-dialog .ef-btn.solid').click()
    await until('the dialog closed', async () => (await page.locator('.ef-dialog').count()) === 0)
    await until('the new effort in the section', async () => (await model()).efforts?.groups.find(g => g.status === 'queued')?.count === 2)
    await page.waitForSelector('.rg-ef:has-text("Pintar a fachada")')

    // ---- 4. a decision: the card, answered by an option ----
    console.log('step 4')
    await request('set', { effort: e1, status: 'doing' })
    const ask = door.verbs.find('efforts', 'ask')
    assert.ok(ask)
    const asked = await door.verbs.run(ask, { slotId: ana, state: doorApi.slots.get(ana)!, via: 'mcp', proven: true }, { effort: e1, question: 'Telha ou laje?', options: ['Telha', 'Laje'] })
    assert.equal(asked.isError, undefined, asked.text)
    await until('the decision in "Esperam você"', async () => (await model()).waiting.some(w => w.reason === 'decision' && w.target.id === e1))
    const card = page.locator(`.rg-waiting .rg-dec[data-target="effort:${e1}"]`)
    await card.waitFor()
    assert.match(await card.innerText(), /Telha ou laje\?/)
    assert.match(await card.innerText(), /Levantar a planta/)
    assert.match(await card.innerText(), /ana/)
    await page.waitForSelector(`.rg-ef[data-target="effort:${e1}"] .rg-qm`)
    await page.screenshot({ path: join(SHOTS, 'regencia-efforts.png') })
    await card.locator('.rg-dec-opt', { hasText: 'Laje' }).click()
    await until('the card left "Esperam você"', async () => !(await model()).waiting.some(w => w.reason === 'decision') && (await card.count()) === 0)
    const read = await request('read', { effort: e1 })
    assert.equal(read.decisions[0].choice, 1, 'answered "Laje"')
    assert.equal(read.effort.status, 'doing', 'answering does not change the status')
    await until('the Workbench card lost its mark', async () => (await page.locator(`.ef-card[data-effort="${e1}"] .ef-qm`).count()) === 0)
    await until('the section lost its mark', async () => (await page.locator(`.rg-ef[data-target="effort:${e1}"] .rg-qm`).count()) === 0)

    // Reopening brings the decision back to "Esperam você"; answering again leaves the state as step 5 expects.
    await request('unanswer', { effort: e1, decision: 'd1' })
    await until('the decision is back in "Esperam você"', async () => (await model()).waiting.some(w => w.reason === 'decision' && w.target.id === e1))
    await card.waitFor()
    await card.locator('.rg-dec-opt', { hasText: 'Laje' }).click()
    await until('the card left again', async () => !(await model()).waiting.some(w => w.reason === 'decision') && (await card.count()) === 0)

    // "Outra resposta": the card answers by free text too, with options on it (the person disagrees with all of them).
    const asked2 = await door.verbs.run(ask, { slotId: ana, state: doorApi.slots.get(ana)!, via: 'mcp', proven: true }, { effort: e1, question: 'Qual cor?', options: ['Azul', 'Verde'] })
    assert.equal(asked2.isError, undefined, asked2.text)
    const card2 = page.locator(`.rg-waiting .rg-dec[data-target="effort:${e1}"][data-decision="d2"]`)
    await card2.waitFor()
    const freeIn = card2.locator('.rg-dec-in')
    assert.equal(await freeIn.getAttribute('placeholder'), 'Outra resposta')
    await freeIn.fill('Nenhuma das duas')
    await freeIn.press('Shift+Enter')
    await freeIn.pressSequentially('um cinza grafite')
    await freeIn.press('Enter')
    await until('the free answer left "Esperam você"', async () => !(await model()).waiting.some(w => w.reason === 'decision') && (await card2.count()) === 0)
    const freeRead = await request('read', { effort: e1 })
    assert.equal(freeRead.decisions[1].answer, 'Nenhuma das duas\num cinza grafite')
    assert.equal(freeRead.decisions[1].choice, undefined)
    const acts = await request('activity', { effort: e1 })
    assert.ok(acts.some((a: { to?: string }) => a.to === 'd2: Nenhuma das duas\num cinza grafite'), 'the Activity holds the whole text')

    // ---- 5. "Conferir": Aceitar takes it to Concluído ----
    console.log('step 5')
    await request('set', { effort: e1, status: 'review' })
    const rev = page.locator(`.rg-waiting .rg-rev[data-target="effort:${e1}"]`)
    await rev.waitFor()
    assert.match(await rev.innerText(), /Conferir/)
    await page.screenshot({ path: join(SHOTS, 'regencia-conferir.png') })
    await rev.locator('.rg-accept').click()
    await until('done', async () => (await request('read', { effort: e1 })).effort.status === 'done')
    await until('out of "Esperam você", counted in Concluído', async () => {
      const m = await model()
      return !m.waiting.some(w => w.target.id === e1) && m.efforts?.groups.find(g => g.status === 'done')?.count === 1
    })
    assert.equal((await model()).efforts!.groups.find(g => g.status === 'done')!.collapsed, true, 'Concluído starts folded')

    // ---- 6. an effort's tab opened from the Workbench is born on the Regency's desk, in front ----
    console.log('step 6')
    await page.evaluate(() => window.__tether.ext.efforts.open())
    await page.waitForSelector(`.ef-card[data-effort="${e1}"]`)
    await page.locator(`.ef-card[data-effort="${e1}"]`).click()
    await until('the effort tab beside the fixed ones', async () => JSON.stringify(await deskPanes()) === JSON.stringify([PANE, WORKBENCH, `effort:${e1}`]))
    await page.locator('.ef-ep-title').waitFor({ state: 'visible' })
    assert.equal(await page.evaluate(() => window.__tether.activeDesk()), DESK, 'the Regency stays in front')
    // Closed, the next click on the card makes it again (no second one).
    await page.locator('.tether-tab[data-pane-type="efforts-effort"] .close').click()
    await until('closed', async () => !(await deskPanes()).includes(`effort:${e1}`))

    // Another way in (no pointing at the Regency) follows the common affinity: the tab does not stay on the Regency's desk.
    const e2 = (await request('create', { title: 'Pintar a fachada de novo', owner: ana })).id as string
    await page.evaluate(id => window.__tether.ext.efforts.openEffort(id), e2)
    await until('the plain open exists', async () => (await page.evaluate(() => window.__tether.panelIds())).includes(`effort:${e2}`))
    assert.ok(!(await deskPanes()).includes(`effort:${e2}`), 'a plain open does not go to the Regency')

    // Any other tab put on the Regency's desk is still sent back.
    const notePath = join(SHOTS, 'intruso.md')
    mkdirSync(SHOTS, { recursive: true })
    writeFileSync(notePath, '# intruso\n')
    await page.evaluate(p => window.__tether.openNote(p), notePath)
    await page.waitForFunction(() => window.__tether.notes().length === 1)
    const noteId = await page.evaluate(() => window.__tether.notes()[0]!.id)
    await page.evaluate(([p, d]) => window.__tether.movePaneToDesk(p!, d!), [noteId, DESK] as const)
    await page.waitForTimeout(500)
    assert.ok(!(await deskPanes()).includes(noteId), 'the stranger went back')

    // ---- 7. a click on an effort chooses its channel in the centre; the gestures and the menu keep the effort ----
    console.log('step 7')
    await page.evaluate(d => window.__tether.runCommand(`desk.system.${d}`), DESK)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, DESK)
    await page.locator('.dv-tab:has(.tether-tab[data-pane-type="regency"])').click()
    await page.waitForSelector('.rg .rg-efforts:not([hidden])')
    const e3 = (await request('create', { title: 'Trocar o telhado', owner: ana })).id as string
    const chan3 = (await request('read', { effort: e3 })).effort.channel as string
    assert.ok(chan3, 'the effort has a channel')
    const row3 = page.locator(`.rg-ef[data-target="effort:${e3}"]`)
    await row3.waitFor()
    await until('the channel is known on the screen', async () => (await model()).conversations.open.some(c => c.target.id === chan3))
    await until('the row has its channel mark ready', async () => (await model()).efforts?.groups.some(g => g.rows.some(r => r.target.id === e3)) === true)
    // The row is painted on the frame after the model has the channel.
    await until('the row says what its click does', async () => /\nClique abre o canal · /.test(await row3.getAttribute('title') ?? ''))
    assert.match(await row3.getAttribute('title') ?? '', /Clique abre o canal · Alt espia · Ctrl espia ampliado\nEnter faz o mesmo que o clique · Espaço espia\nO botão ao lado abre a guia$/)
    await row3.click()
    await until('the centre shows the effort\'s channel', async () => (await page.evaluate(() => window.__tether.ext.regency.layout()))?.channelId === chan3)
    assert.equal(await page.evaluate(() => window.__tether.activeDesk()), DESK, 'the Regency stays in front')
    assert.ok(!(await page.evaluate(() => window.__tether.panelIds())).includes(`effort:${e3}`), 'no tab was opened')
    await until('the row is selected', async () => (await row3.getAttribute('aria-current')) === 'true')
    // Alt+click peeks the effort and keeps the centre.
    await row3.click({ modifiers: ['Alt'] })
    await page.locator('.ef-ep-title').first().waitFor({ state: 'visible' })
    await page.keyboard.press('Escape')
    // The row's menu: "Abrir como guia" opens the effort's tab.
    await row3.click({ button: 'right' })
    await page.locator('#ctx-menu').waitFor()
    await page.locator('#ctx-menu', { hasText: 'Abrir como guia' }).getByText('Abrir como guia').click()
    await until('the effort tab opened', async () => (await page.evaluate(() => window.__tether.panelIds())).includes(`effort:${e3}`))

    // ---- 7b. a click before the channel is there ----
    console.log('step 7b')
    const regencyTab = page.locator('.dv-tab:has(.tether-tab[data-pane-type="regency"])')
    await regencyTab.click()
    await page.waitForSelector('.rg .rg-efforts:not([hidden])')
    const centre = async (): Promise<string | undefined> => (await page.evaluate(() => window.__tether.ext.regency.layout()))?.channelId
    const toast = (): Promise<string | undefined> => page.evaluate(() => window.__tether.uiToast()?.text)
    const tabOf = async (id: string): Promise<boolean> => (await page.evaluate(() => window.__tether.panelIds())).includes(`effort:${id}`)
    const rowNamed = (title: string) => page.locator('.rg-efforts .rg-ef', { hasText: title })
    const says = (title: string, words: string): Promise<void> =>
      until(`"${title}" says "${words}"`, async () => (await rowNamed(title).getAttribute('title') ?? '').includes(`\n${words} · Alt espia`))
    const busy = async (title: string): Promise<boolean> => (await rowNamed(title).getAttribute('aria-busy')) === 'true'
    const frames = (): Promise<void> => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    const SOON = 'Clique abre o canal assim que ele chegar'
    const channelOf = async (id: string): Promise<string | undefined> => (await request('read', { effort: id })).effort.channel
    assert.equal(await centre(), chan3)

    // While the channel is being made: the effort is announced, its `create` has no answer yet.
    making.close()
    let answered = false
    const creating = request('create', { title: 'Canal em criação', owner: ana }).then(r => { answered = true; return r.id as string })
    await says('Canal em criação', SOON)
    const eA = (await rowNamed('Canal em criação').getAttribute('data-target'))!.slice('effort:'.length)
    await rowNamed('Canal em criação').click()
    await until('the row is busy', () => busy('Canal em criação'))
    await says('Canal em criação', 'O canal vai abrir assim que chegar')
    assert.equal(answered, false, 'the channel was not made yet')
    assert.equal(await centre(), chan3, 'nothing changed in the centre meanwhile')
    assert.equal(await tabOf(eA), false, 'no tab was opened')
    await page.screenshot({ path: join(SHOTS, 'clique-a-espera.png') })
    making.open()
    assert.equal(await creating, eA)
    const chanA = await channelOf(eA)
    assert.ok(chanA)
    await until('its channel is in the centre', async () => (await centre()) === chanA)
    await until('the row is selected, no longer busy', async () => (await rowNamed('Canal em criação').getAttribute('aria-current')) === 'true' && !(await busy('Canal em criação')))
    assert.equal(await tabOf(eA), false)
    assert.equal(await page.locator('.rg-embed').isVisible(), true)
    await page.screenshot({ path: join(SHOTS, 'clique-canal-aberto.png') })

    // The channel exists, and the screen's list does not have it yet.
    listing.close()
    const eB = (await request('create', { title: 'Canal fora da lista', owner: ana })).id as string
    const chanB = await channelOf(eB)
    assert.ok(chanB)
    await says('Canal fora da lista', SOON)
    await rowNamed('Canal fora da lista').click()
    await until('the row is busy', () => busy('Canal fora da lista'))
    assert.equal(await centre(), chanA)
    assert.equal(await tabOf(eB), false)
    listing.open()
    await until('its channel is in the centre', async () => (await centre()) === chanB)
    assert.equal(await tabOf(eB), false)

    // The person chooses another channel meanwhile: the one that comes later does not take its place.
    listing.close()
    const eC = (await request('create', { title: 'Escolhi outro canal', owner: ana })).id as string
    await says('Escolhi outro canal', SOON)
    await rowNamed('Escolhi outro canal').click()
    await until('the row is busy', () => busy('Escolhi outro canal'))
    await rowNamed('Canal em criação').click()
    await until('the other channel is in the centre', async () => (await centre()) === chanA)
    assert.equal(await busy('Escolhi outro canal'), false, 'the click that waited was dropped')
    listing.open()
    await says('Escolhi outro canal', 'Clique abre o canal')
    await frames()
    assert.equal(await centre(), chanA, 'the centre stays where the person went')
    assert.equal(await tabOf(eC), false)

    // She goes to the Workbench (another tab of the same desk) and comes back: nothing changed here either.
    listing.close()
    const eD = (await request('create', { title: 'Fui para a Bancada', owner: ana })).id as string
    const chanD = await channelOf(eD)
    await says('Fui para a Bancada', SOON)
    await rowNamed('Fui para a Bancada').click()
    await until('the row is busy', () => busy('Fui para a Bancada'))
    await page.locator('.dv-tab:has(.tether-tab[data-pane-type="efforts-workbench"])').click()
    await page.locator('.rg').waitFor({ state: 'hidden' })
    listing.open()
    await until('its channel is known', async () => (await model()).conversations.open.some(c => c.target.id === chanD))
    await frames()
    assert.equal(await centre(), chanA, 'the centre did not change while she was away')
    await regencyTab.click()
    await says('Fui para a Bancada', 'Clique abre o canal')
    await frames()
    assert.equal(await centre(), chanA, 'nor when she came back')

    // The list does not bring it in time: she is told, nothing opens by itself, and the next click (the channel known) opens it.
    listing.close()
    const eE = (await request('create', { title: 'Canal que demorou', owner: ana })).id as string
    const chanE = await channelOf(eE)
    await says('Canal que demorou', SOON)
    await rowNamed('Canal que demorou').click()
    await until('told that it is not available', async () => (await toast()) === 'O canal desta frente ainda não está disponível')
    assert.equal(await busy('Canal que demorou'), false)
    listing.open()
    await says('Canal que demorou', 'Clique abre o canal')
    await frames()
    assert.equal(await centre(), chanA, 'the channel that came late opened nothing')
    assert.equal(await tabOf(eE), false)
    await rowNamed('Canal que demorou').click()
    await until('the next click opens it', async () => (await centre()) === chanE)

    // The channel is not made: she is told, nothing opens by itself, and the next click opens the tab.
    making.close()
    refuseNext = true
    const failing = request('create', { title: 'Canal que falhou', owner: ana }).then(r => r.id as string)
    await says('Canal que falhou', SOON)
    await rowNamed('Canal que falhou').click()
    await until('the row is busy', () => busy('Canal que falhou'))
    making.open()
    const eF = await failing
    await until('told that it has no channel', async () => (await toast()) === 'Esta frente ficou sem canal. Clique de novo para abrir a guia')
    assert.equal(await centre(), chanE)
    assert.equal(await tabOf(eF), false, 'nothing opened by itself')
    await says('Canal que falhou', 'Clique abre a guia')
    await rowNamed('Canal que falhou').click()
    await until('the next click opens the tab', () => tabOf(eF))
    assert.equal(await centre(), chanE)

    // A closed channel opens in the centre, to be read.
    await regencyTab.click()
    await rowNamed('Canal fora da lista').waitFor()
    assert.ok((await ch.close(USER, chanB)).ok)
    await until('its channel is closed on the screen', async () => !(await model()).conversations.open.some(c => c.target.id === chanB))
    await says('Canal fora da lista', 'Clique abre o canal')
    await rowNamed('Canal fora da lista').click()
    await until('the closed channel is in the centre', async () => (await centre()) === chanB)
    await page.locator('.rg-closed-bar:not([hidden])').waitFor()
    assert.equal(await tabOf(eB), false)

    // ---- 8. "Canais" folds like the other sections, is kept, and sums the unread when folded ----
    console.log('step 8')
    await page.locator('.dv-tab:has(.tether-tab[data-pane-type="regency"])').click()
    const chanToggle = page.locator('.rg-chan-tg')
    await chanToggle.waitFor()
    assert.equal(await chanToggle.getAttribute('aria-expanded'), 'true')
    await chanToggle.click()
    await until('folded', async () => (await page.locator('.rg-chan-tg').getAttribute('aria-expanded')) === 'false')
    assert.equal(await page.locator('.rg-conv').count(), 0, 'the rows are hidden')
    assert.ok((await page.evaluate(() => window.__tether.ext.regency.layout()))?.effortFolds?.includes('channels'), 'kept in the layout')
    await until('the fold reached layout.json', async () => { try { return JSON.stringify(JSON.parse(readFileSync(join(home, 'layout.json'), 'utf8')).systemDesks?.[DESK] ?? null).includes('channels') } catch { return false } })
    await page.reload()
    await page.waitForSelector('.rg-chan-tg')
    assert.equal(await page.locator('.rg-chan-tg').getAttribute('aria-expanded'), 'false', 'still folded after reload')
    await page.locator('.rg-chan-tg').click()
    await until('open again', async () => (await page.locator('.rg-chan-tg').getAttribute('aria-expanded')) === 'true')
  } finally {
    contribution.channels = savedChannels
    making.open()
    listing.open()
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
