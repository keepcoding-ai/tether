// E2E of the channel stars ("Favoritos"): a tetherd in this process on a private home and pipe, with the real channels and the real
// efforts record on its door and one fake `claude` agent (test/fixtures/channels/agent.cjs, no LLM); the real app on the same pipe,
// hidden window at 1366x768 (launched through electron.ts, which applies guardAppEnv). Nothing touches the person's tether.
// One scenario, the star on every screen:
//   1. the Regency before any star: Frentes then Canais, the open effort's channel is not in Canais and its line tells the unread;
//      the channel of an effort done before today (a store clock set back) is in "Efforts concluídos", folded;
//   2. by the keyboard the star goes on the open effort (row, Tab to the tab button, Tab to the star, Enter): Favoritos between
//      "Esperam você" and Frentes, once, with title and status, out of Frentes; the focus on its star; a conversation and a desk
//      channel starred too (alphabetical, mixed, never twice); the row opens the channel, the star does not move the centre, the
//      button opens the effort's tab (regency.png);
//   3. Favoritos folded tells its count and unread, then opens again;
//   4. the bar's popover: Favoritos first; the star of a channel with none keeps the popover open and the focus on it, in the new
//      group (popover.png);
//   5. the "Abrir canal" picker: the current desk's channel on top once even with a star, Favoritos the first group (picker.png);
//   6. the channel's own menu: "Tirar dos favoritos" gives the channel back to its group and writes no line;
//   7. a starred channel closed at the tetherd goes to Encerrados and leaves Favoritos; reopened, it comes back;
//   8. the window reloaded and the store reopened: the stars are still there.
// Room names are lowercase ASCII only (isRoomName), so no capital or accent in a name; the titles carry them.
// Run alone: node --test --test-force-exit --test-concurrency=1 test/e2e/app.channels-stars.test.ts   (one E2E at a time: the build is remade)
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
import { startDaemon } from '../../src/daemon/server.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { USER } from '../../extensions/channels/rules.ts'
import { emitChanges } from '../../extensions/efforts/daemon.ts'
import { closeEffort, createEffort, readEffort, type EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { registerEffortVerbs } from '../../extensions/efforts/daemon/verbs.ts'
import { EXT_ID } from '../../extensions/efforts/manifest.ts'
import { STATUS_LABEL } from '../../extensions/efforts/rules.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { revealCtxItem } from './ctx-menu-helpers.ts'
import { killElectron } from './electron.ts'

type Marks = { unread: number; toMe: number }
type Hooks = {
  panelIds(): string[]
  runCommand(id: string): Promise<string>
  systemDesks(): { id: string }[]
  switchDesk(id: string): void
  deskOf(slotId: string): string | undefined
  activeDesk(): string
  ext: {
    channels: { run(id: string, arg?: unknown): Promise<void>; marks(id: string): Marks }
    regency: { layout(): { channelId?: string } | undefined }
  }
}
declare const window: { __tether: Hooks; innerWidth: number; innerHeight: number }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = 'C:/atrium/.tmp/tether-canais-em-grupos/shots2'
const REGENCY_CMD = 'desk.system.regency.main'
const REGENCY_PANE = 'regency:main'
const REGENCY_DESK = 'regency.main'
const DAY = 86_400_000

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('ELECTRON_') || k.toUpperCase().startsWith('CLAUDE') || k.toUpperCase().startsWith('TETHER_')) continue
    env[k] = v
  }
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

test('channel stars: Regency, popover, picker, menu, close and reload', { timeout: 420_000 }, async () => {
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
  const chApi = door.apiFor('channels', own)
  own.add(chApi.delivery.enable())
  const api: ChannelsApi = { slots: chApi.slots, attention: chApi.attention, delivery: chApi.delivery, events: chApi.events, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  for (const d of registerChannelRequests(chApi, Promise.resolve(ch))) own.add(d)
  // The effort record, as in the real tetherd. Its clock is set back while the old effort is made: "done before today" is a date.
  let clockBack = true
  const effApi = door.apiFor(EXT_ID, own)
  const executor = createExecutor({ mode: 'worker' })
  const store = openEffortsStore({ io: createExecutorIo(executor), home, now: () => new Date(Date.now() - (clockBack ? 3 * DAY : 0)) })
  await store.ready
  const ctx: EffortsCtx = { store, slots: effApi.slots, channels: () => Promise.resolve(ch), log: m => logs.push(m) }
  own.add({ dispose: emitChanges({ events: effApi.events, log: m => logs.push(m) }, ctx) })
  for (const d of registerEffortVerbs({ verbs: effApi.verbs, log: m => logs.push(m) }, Promise.resolve(ctx))) own.add(d)
  for (const d of registerEffortRequests(effApi, Promise.resolve(ctx))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    const agent = (await chApi.slots.create({ kind: 'claude', cwd: home, name: 'conferente', desk: 'desk-1' })).slotId
    await waitUntil(() => chApi.slots.get(agent)?.status === 'running' && chApi.slots.readScreen(agent).data.includes('READY'), 30_000, 'agent running')
    await waitUntil(() => chApi.delivery.pathOf(agent) === 'inside', 30_000, 'agent opened its stream')

    // The record: two conversations, two desks' (desk-1 is the one the person is on), an open effort, an effort done days ago
    // with its channel still open, a closed channel.
    const idOf = async (name: string): Promise<string> => { const r = await ch.create(USER, { name }); assert.ok(r.ok); return r.channel.id }
    const c10 = await idOf('canal-10')
    const c2 = await idOf('canal-2')
    assert.ok((await ch.join(USER, c10, agent)).ok)
    const obra = await ch.desk.open('desk-1', { name: 'obra', title: 'Obra', owner: agent, panes: [agent] })
    assert.ok(obra.ok)
    const oficina = await ch.desk.open('desk-2', { name: 'oficina', title: 'Oficina', owner: agent, panes: [agent] })
    assert.ok(oficina.ok)
    const old = await ch.create(USER, { name: 'antigo' })
    assert.ok(old.ok)
    assert.ok((await ch.close(USER, old.channel.id)).ok)
    const person = { id: USER, name: 'usuário' }
    const past = await createEffort(ctx, person, { title: 'Casa antiga', owner: agent })
    await closeEffort(ctx, person, past.id)
    const pastView = await readEffort(ctx, past.id)
    assert.equal(pastView.effort.status, 'done')
    assert.ok(pastView.effort.channel, 'the old effort keeps its channel open')
    clockBack = false
    const made = await createEffort(ctx, person, { title: 'Reforma da casa', owner: agent })
    const view = await readEffort(ctx, made.id)
    const effortCh = view.effort.channel!
    assert.ok(effortCh, 'the effort has its own channel')

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function')
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), agent)
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.unmaximize(); w.setMinimumSize(1, 1); w.setSize(1366, 768) })
    await page.waitForFunction(() => Math.abs(window.innerWidth - 1366) < 20 && Math.abs(window.innerHeight - 768) < 60)

    const until = async (what: string, fn: () => Promise<boolean>, ms = 15_000): Promise<void> => {
      const end = Date.now() + ms
      while (Date.now() < end) { if (await fn()) return; await page.waitForTimeout(80) }
      throw new Error(`timeout: ${what}`)
    }
    // Two frames: what was asked of the screen has been drawn and redrawn (a condition, not a wait of fixed time).
    const settle = (): Promise<void> => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    // The Regency in front: the command is asked again while its list is not on the screen (a desk change can land after it).
    // The command toggles the desk (opens or closes it), so it runs only when the desk is not there; otherwise one switch, then waits.
    const toRegency = async (): Promise<void> => {
      const there = await page.evaluate(d => window.__tether.systemDesks().some(x => x.id === d), REGENCY_DESK)
      if (there) await page.evaluate(d => window.__tether.switchDesk(d), REGENCY_DESK)
      else await page.evaluate(c => window.__tether.runCommand(c), REGENCY_CMD)
      await until('the Regency desk is the active one', async () => (await page.evaluate(() => window.__tether.activeDesk())) === REGENCY_DESK, 30_000)
      // An effort's tab opens inside this very desk and covers the Regency's tab: the person clicks the Regency's tab (once).
      const list = page.locator('.rg-efforts').first()
      await until('the Regency\'s pane is drawn', async () => (await list.count()) === 1 || (await page.locator('.dv-tab:has(.tether-tab[data-pane-type="regency"])').count()) === 1, 30_000)
      if (!(await list.isVisible())) await page.locator('.dv-tab:has(.tether-tab[data-pane-type="regency"])').click()
      await until('the Regency\'s list is visible', async () => (await list.isVisible()), 30_000)
    }

    // The agent speaks in two channels the person has not opened: unread for her.
    for (const id of [c10, effortCh]) assert.ok((await ch.say(agent, id, { body: 'novidade para a pessoa' })).ok)
    for (const id of [c10, effortCh]) await until('the line is unread', async () => (await page.evaluate(i => window.__tether.ext.channels.marks(i), id)).unread === 1)

    // ---- 1. the Regency, before any star ----
    console.log('step 1')
    // The app has settled: the agent's pane is there and has its desk.
    await until('the agent\'s pane has its desk', async () => (await page.evaluate(a => window.__tether.deskOf(a), agent)) !== undefined)
    await toRegency()
    await page.waitForSelector(`.rg-efforts .rg-line[data-channel="${effortCh}"]`)
    // The sections that have something, from top to bottom.
    const order = (): Promise<string[]> => page.evaluate(() => ['rg-waiting', 'rg-favs', 'rg-efforts', 'rg-convs']
      .map(c => ({ c, el: document.querySelector(`.rg-left .${c}`) as HTMLElement | null }))
      .filter(x => x.el && !x.el.hidden && x.el.childElementCount > 0)
      .sort((a, b) => a.el!.getBoundingClientRect().top - b.el!.getBoundingClientRect().top)
      .map(x => x.c))
    const noWaiting = (o: string[]): string[] => o.filter(c => c !== 'rg-waiting')
    let o = await order()
    assert.deepEqual(noWaiting(o), ['rg-efforts', 'rg-convs'], 'Frentes, then Canais, no Favoritos')
    if (o.includes('rg-waiting')) assert.equal(o[0], 'rg-waiting', 'Esperam você is first')
    interface Col { heads: Array<{ group: string; label: string; count: string; expanded: string | null }>; rows: Array<{ group: string; name: string; channel: string }> }
    const column = (): Promise<Col> => page.evaluate(() => ({
      heads: Array.from(document.querySelectorAll('.rg-convs .rg-cg[data-group]')).map((h: any) => ({ group: h.dataset.group, label: (h.getAttribute('aria-label') ?? '').split(',')[0], count: h.querySelector('.rg-cg-n')?.textContent ?? '', expanded: h.getAttribute('aria-expanded') })),
      rows: Array.from(document.querySelectorAll('.rg-convs .rg-line[data-channel]')).map((l: any) => ({ group: l.querySelector('.rg-conv')?.dataset.group ?? '', name: l.querySelector('.rg-t')?.textContent ?? '', channel: l.dataset.channel })),
    }))
    let col = await column()
    assert.ok(!col.rows.some(r => r.channel === effortCh), 'the open effort\'s channel is not in Canais')
    const done = col.heads.find(h => h.group === 'effort-done')
    assert.ok(done, 'the channel of the effort done before today has its group')
    assert.equal(done.label, 'Efforts concluídos')
    assert.equal(done.count, '1')
    assert.equal(done.expanded, 'false', 'Efforts concluídos starts folded')
    assert.ok(!col.rows.some(r => r.group === 'effort-done'), 'a folded group draws no rows')
    const efRow = page.locator(`.rg-efforts .rg-ef[data-target="effort:${made.id}"]`)
    assert.equal(await efRow.locator('.rg-mk .cnt').innerText(), '1', 'the effort\'s line tells the unread')
    assert.equal(await efRow.locator('.rg-mk .cnt').getAttribute('title'), '1 fala não lida')
    const frentesN = (): Promise<string> => page.locator('.rg-efforts .rg-ef-tg .cnt').first().innerText()
    assert.equal(await frentesN(), '1', 'Frentes counts the open effort (the old one is done)')

    // ---- 2. the star by the keyboard, then by the pointer ----
    console.log('step 2')
    const part = (): Promise<string> => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset?.part ?? '')
    await efRow.focus()
    await page.keyboard.press('Tab')
    assert.equal(await part(), 'tab', 'Tab from the row reaches the effort\'s tab button')
    await page.keyboard.press('Tab')
    assert.equal(await part(), 'star', 'the next Tab reaches the star')
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-pressed')), 'false')
    await page.keyboard.press('Enter')
    const favLine = (id: string) => page.locator(`.rg-favs .rg-line[data-channel="${id}"]`)
    await favLine(effortCh).waitFor()
    await until('Frentes lost the effort', async () => (await page.locator(`.rg-efforts .rg-line[data-channel="${effortCh}"]`).count()) === 0)
    await until('the focus is on the star of the line in Favoritos', async () => page.evaluate(id => {
      const e = document.activeElement as HTMLElement | null
      return e?.dataset?.part === 'star' && e.closest('.rg-favs') !== null && e.closest<HTMLElement>('.rg-line')?.dataset.channel === id
    }, effortCh))
    await settle()
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.closest('.rg-favs') !== null && (document.activeElement as HTMLElement).dataset.part), 'star', 'the focus stays on the star after the redraws')
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-pressed')), 'true')
    o = await order()
    assert.deepEqual(noWaiting(o), ['rg-favs', 'rg-efforts', 'rg-convs'], 'Favoritos between Esperam você and Frentes')
    assert.equal(await page.locator(`.rg-favs .rg-line[data-channel="${effortCh}"]`).count(), 1, 'the effort is in Favoritos once')
    assert.equal(await favLine(effortCh).locator('.rg-t').innerText(), 'Reforma da casa')
    assert.equal(await favLine(effortCh).locator('.rg-efst').innerText(), STATUS_LABEL.queued, 'with its status')
    assert.equal(await page.locator('.rg-efforts .rg-ef-tg .cnt').count(), 0, 'Frentes has no open effort left to count')

    // The row opens the channel in the centre; the stars of a conversation and a desk channel (pointer) leave the centre alone.
    await favLine(effortCh).locator('.rg-ef').click()
    await until('the centre shows the effort\'s channel', async () => (await page.evaluate(() => window.__tether.ext.regency.layout()))?.channelId === effortCh)
    for (const id of [c10, obra.channel.id]) {
      await page.locator(`.rg-convs .rg-line[data-channel="${id}"] .rg-lb-star`).click()
      await favLine(id).waitFor()
    }
    await until('Canais lost the starred ones', async () => (await column()).rows.every(r => ![c10, obra.channel.id, effortCh].includes(r.channel)))
    assert.equal((await page.evaluate(() => window.__tether.ext.regency.layout()))?.channelId, effortCh, 'a star does not change the centre')
    const favNames = (): Promise<string[]> => page.locator('.rg-favs .rg-line .rg-t').allInnerTexts()
    assert.deepEqual(await favNames(), ['canal-10', 'obra', 'Reforma da casa'], 'alphabetical by the name shown, the kinds mixed')
    assert.equal(await page.locator('.rg-favs .rg-line').count(), 3)
    assert.equal(await page.locator('.rg-efforts .rg-line[data-channel], .rg-convs .rg-line[data-channel="' + c10 + '"]').count(), 0, 'nothing in Favoritos is in another section')
    // The button beside the row opens the effort's tab.
    await favLine(effortCh).locator('.rg-lb-tab').click()
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), `effort:${made.id}`)
    await toRegency()
    await page.waitForSelector('.rg-favs .rg-line')
    await until('the Regency is in front with its three favorites', async () => (await page.locator('.rg-favs .rg-line:visible').count()) === 3)
    await settle()
    await page.screenshot({ path: join(SHOTS, 'regency.png') })

    // ---- 3. Favoritos folded ----
    console.log('step 3')
    const favHead = page.locator('.rg-favs .rg-fav-tg')
    await favHead.click()
    await until('Favoritos folded', async () => (await favHead.getAttribute('aria-expanded')) === 'false')
    assert.equal(await page.locator('.rg-favs .rg-line').count(), 0)
    assert.equal(await favHead.locator('.cnt').first().innerText(), '3', 'the folded head tells the count')
    assert.equal(await favHead.locator('.rg-mk .cnt').innerText(), '1', 'and the unread it hides')
    assert.match(await favHead.getAttribute('aria-label') ?? '', /3 favoritos.*1 fala não lida/)
    await favHead.click()
    await until('Favoritos open again', async () => (await page.locator('.rg-favs .rg-line').count()) === 3)

    // ---- 4. the bar's popover ----
    console.log('step 4')
    const seq2 = await ch.store.lastSeq(c2)
    const statusBtn = page.locator('.status-wrap[data-status="channels.status"] .status-btn')
    await statusBtn.click()
    const pop = page.locator('.status-wrap[data-status="channels.status"] .ch-pop')
    await pop.waitFor()
    const popGroups = (): Promise<string[]> => page.evaluate(() => Array.from(document.querySelectorAll('.ch-pop .ch-pop-group')).map((h: any) => h.dataset.group))
    assert.equal((await popGroups())[0], 'star', 'Favoritos is the first group of the popover')
    const star2 = pop.locator(`.ch-pop-star[data-channel="${c2}"]`)
    assert.equal(await star2.getAttribute('aria-pressed'), 'false')
    await star2.click()
    await until('canal-2 went to Favoritos in the popover', async () => (await pop.locator(`.ch-pop-star[data-channel="${c2}"]`).getAttribute('data-group')) === 'star')
    await settle()
    assert.equal(await pop.isVisible(), true, 'the popover stays open')
    assert.equal(await page.evaluate(c => { const e = document.activeElement as HTMLElement | null; return e?.classList.contains('ch-pop-star') === true && e.dataset.channel === c && e.dataset.group === 'star' }, c2), true, 'the focus is on the star, in the new group')
    assert.equal(await pop.locator(`.ch-pop-star[data-channel="${c2}"]`).getAttribute('aria-pressed'), 'true')
    await page.screenshot({ path: join(SHOTS, 'popover.png') })
    await page.keyboard.press('Escape')
    await pop.waitFor({ state: 'hidden' })

    // ---- 5. the picker ----
    console.log('step 5')
    const picker = page.locator('dialog.picker[open]')
    interface Line { kind: 'fold' | 'item' | 'other'; group: string; text: string; featured: boolean }
    const lines = (): Promise<Line[]> => page.evaluate(() => Array.from(document.querySelectorAll('dialog.picker #picker-list li')).map((li: any) => ({
      kind: li.classList.contains('pk-fold') ? 'fold' : li.classList.contains('pk-item') ? 'item' : 'other',
      group: li.dataset.group ?? '', text: (li.querySelector('.pk-group-label')?.textContent ?? li.querySelector('.pk-label')?.textContent ?? li.textContent ?? '').trim(),
      featured: li.classList.contains('featured'),
    })))
    // The current desk is the agent's: switch to it (the picker features the active desk's channel), and #obra is that desk's channel.
    const agentDesk = await page.evaluate(a => window.__tether.deskOf(a), agent)
    assert.ok(agentDesk, 'the agent\'s pane has a desk')
    await page.evaluate(d => window.__tether.switchDesk(d), agentDesk)
    await until('the agent\'s desk is the active desk', async () => (await page.evaluate(() => window.__tether.activeDesk())) === agentDesk)
    assert.equal(ch.store.get(obra.channel.id)?.desk, agentDesk, '#obra is the channel of the agent\'s desk')
    await page.evaluate(() => window.__tether.ext.channels.run('channels.open'))
    await picker.waitFor()
    await until('the picker is drawn', async () => (await lines()).some(l => l.kind === 'fold'))
    const ls = await lines()
    assert.equal(ls[0]!.featured, true, 'the current desk\'s channel is the top row')
    assert.match(ls[0]!.text, /#obra/)
    assert.equal(ls.filter(l => l.kind === 'item' && /#obra\b/.test(l.text)).length, 1, 'the current desk\'s channel appears once, star or not')
    const heads = ls.filter(l => l.kind === 'fold')
    assert.equal(heads[0]!.group, 'Favoritos', 'Favoritos is the first group')
    const inFavs: string[] = []
    let at = ''
    for (const l of ls) {
      if (l.kind === 'fold') at = l.group
      else if (l.kind === 'item' && !l.featured && at === 'Favoritos') inFavs.push(/#([a-z0-9-]+)/.exec(l.text)?.[1] ?? l.text)
    }
    assert.deepEqual(inFavs, ['canal-2', 'canal-10', view.room!], 'the starred ones, in natural order')
    await settle()
    await page.screenshot({ path: join(SHOTS, 'picker.png') })
    await page.keyboard.press('Escape')
    await picker.waitFor({ state: 'detached' })

    // ---- 6. the channel's own menu ----
    console.log('step 6')
    await page.evaluate(i => window.__tether.ext.channels.run('channels.open', { channel: i }), c2)
    const pane2 = page.locator(`.ch-pane[data-channel="${c2}"]`)
    await pane2.waitFor()
    await pane2.locator('.ch-bar .ch-more').click()
    await page.waitForSelector('#ctx-menu li')
    const items = (await page.locator('#ctx-menu li').allInnerTexts()).map(t => t.trim())
    assert.ok(items.includes('Tirar dos favoritos'), `the menu offers to take the star off: ${items.join(' | ')}`)
    assert.ok(!items.includes('Pôr nos favoritos'))
    await (await revealCtxItem(page, 'Tirar dos favoritos')).click()
    await waitUntil(() => ch.store.get(c2)?.starred !== true, 10_000, 'the star of canal-2 is off')
    assert.equal(await ch.store.lastSeq(c2), seq2, 'the star wrote no line in the channel')
    await toRegency()
    await until('canal-2 is back in Conversas', async () => (await column()).rows.some(r => r.channel === c2 && r.group === 'talk'))
    assert.equal(await favLine(c2).count(), 0)

    // ---- 7. a starred channel closed at the tetherd ----
    console.log('step 7')
    assert.ok((await ch.close(USER, c10)).ok)
    await until('canal-10 left Favoritos and went to Encerrados', async () => (await favLine(c10).count()) === 0 && (await column()).heads.find(h => h.group === 'closed')?.count === '2')
    await page.locator('.rg-convs .rg-cg[data-group="closed"]').click()
    await until('Encerrados is open with it', async () => (await column()).rows.some(r => r.group === 'closed' && r.name === 'canal-10'))
    assert.ok((await ch.reopen(USER, c10)).ok)
    await until('canal-10 is back in Favoritos', async () => (await favLine(c10).count()) === 1 && !(await column()).rows.some(r => r.group === 'closed' && r.name === 'canal-10'))

    // ---- 8. the window reloaded, the store reopened ----
    console.log('step 8')
    await page.reload()
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function')
    await page.waitForFunction(a => window.__tether.deskOf(a) !== undefined, agent)
    await toRegency()
    await until('the stars are still there', async () => (await favNames().catch(() => [])).join() === 'canal-10,obra,Reforma da casa')
    const reopened = await openStore(fsIo, home)
    for (const id of [c10, obra.channel.id, effortCh]) assert.equal(reopened.get(id)?.starred, true, `the star of ${id} is on disk`)
    assert.notEqual(reopened.get(c2)?.starred, true, 'canal-2 has no star on disk')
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
