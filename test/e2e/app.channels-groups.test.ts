// E2E of the channel groups (Conversas, Mesas, Efforts, Encerrados): a tetherd in this process on a private home and pipe, with the
// real channels and the real efforts record on its door and one fake `claude` agent (test/fixtures/channels/agent.cjs, no LLM); the
// real app on the same pipe, hidden window at 1366x768 (launched through electron.ts, which applies guardAppEnv). Nothing touches
// the person's tether. One scenario, four screens that share one choice of what is folded:
//   1. the "Abrir canal" picker: the current desk's channel on top once, the groups in order with their counts, natural order
//      (canal-2 before canal-10), the effort's channel in Efforts, only Encerrados folded; by the keyboard (arrow to a heading,
//      Enter folds, right opens, left folds) with the focus staying in the field; a search shows the channels of folded groups and
//      leaves the kept choice alone (picker.png);
//   2. the bar's popover: Conversas comes folded (the same choice); a click on its heading opens it, the popover stays and the
//      heading keeps the focus (popover.png);
//   3. the Regency's "Canais" column: the same groups, counts and order; Encerrados opens by the keyboard with the focus on the
//      button (regency.png);
//   4. the window reloaded: Encerrados is still open.
// Room names are lowercase ASCII only (isRoomName), so no capital or accent in a name; the titles carry them.
// Run alone: node --test --test-force-exit --test-concurrency=1 test/e2e/app.channels-groups.test.ts   (one E2E at a time: the build is remade)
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
import { createEffort, readEffort, type EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { registerEffortVerbs } from '../../extensions/efforts/daemon/verbs.ts'
import { EXT_ID } from '../../extensions/efforts/manifest.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type StatusView = { groups: Array<{ id: string; label: string; count: number; closed: boolean }> }
type Hooks = {
  panelIds(): string[]
  runCommand(id: string): Promise<string>
  activeDesk(): string
  ext: { channels: { run(id: string, arg?: unknown): Promise<void>; status(): StatusView } }
}
declare const window: { __tether: Hooks; innerWidth: number; innerHeight: number }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = 'C:/atrium/.tmp/tether-canais-em-grupos/shots'
const REGENCY_CMD = 'desk.system.regency.main'
const REGENCY_PANE = 'regency:main'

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

test('channel groups: picker, popover, Regency column and a reload share one choice', { timeout: 420_000 }, async () => {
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
  // The effort record, as in the real tetherd: its disk goes through the executor; its channel is made by the channels above.
  const effApi = door.apiFor(EXT_ID, own)
  const executor = createExecutor({ mode: 'worker' })
  const store = openEffortsStore({ io: createExecutorIo(executor), home })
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

    // The record: two common channels, two desks' (desk-1 is the one the person is on), an effort's own, a closed one.
    for (const [name, title] of [['canal-10', 'Canal Dez'], ['canal-2', 'Canal Dois']] as const) assert.ok((await ch.create(USER, { name, title })).ok)
    const mesaAtual = await ch.desk.open('desk-1', { name: 'obra', title: 'Obra', owner: agent, panes: [agent] })
    assert.ok(mesaAtual.ok)
    const outraMesa = await ch.desk.open('desk-2', { name: 'oficina', title: 'Oficina', owner: agent, panes: [agent] })
    assert.ok(outraMesa.ok)
    const old = await ch.create(USER, { name: 'antigo', title: 'Antigo' })
    assert.ok(old.ok)
    assert.ok((await ch.close(USER, old.channel.id)).ok)
    const made = await createEffort(ctx, { id: USER, name: 'usuário' }, { title: 'Reforma da casa', owner: agent })
    const view = await readEffort(ctx, made.id)
    assert.ok(view.effort.channel, 'the effort has its own channel')
    assert.ok(view.room, 'the effort channel has a room')
    const effortRoom = view.room!

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    page.setDefaultTimeout(15_000)
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function')
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), agent)
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.unmaximize(); w.setMinimumSize(1, 1); w.setSize(1366, 768) })
    await page.waitForFunction(() => Math.abs(window.innerWidth - 1366) < 20 && Math.abs(window.innerHeight - 768) < 60)

    const until = async (what: string, fn: () => Promise<boolean>, ms = 15_000): Promise<void> => {
      const end = Date.now() + ms
      while (Date.now() < end) { if (await fn()) return; await page.waitForTimeout(80) }
      throw new Error(`timeout: ${what}`)
    }
    // The renderer learns of the effort's link from the efforts feed: wait for the popover's model to say so before drawing anything.
    await until('the effort channel is told apart in the renderer', async () =>
      (await page.evaluate(() => window.__tether.ext.channels.status())).groups.some(g => g.id === 'effort'), 30_000)

    // ---- 1. the picker ----
    console.log('step 1')
    const picker = page.locator('dialog.picker[open]')
    const field = page.locator('dialog.picker .pk-field input')
    interface Line { kind: 'fold' | 'item' | 'sep' | 'other'; group: string; text: string; expanded: string | null; count: string; locked: boolean; selected: boolean; featured: boolean }
    const lines = (): Promise<Line[]> => page.evaluate(() => Array.from(document.querySelectorAll('dialog.picker #picker-list li')).map((li: any) => {
      const fold = li.classList.contains('pk-fold')
      return {
        kind: fold ? 'fold' : li.classList.contains('pk-item') ? 'item' : li.classList.contains('pk-sep') ? 'sep' : 'other',
        group: li.dataset.group ?? '', text: (li.querySelector('.pk-group-label')?.textContent ?? li.querySelector('.pk-label')?.textContent ?? li.textContent ?? '').trim(),
        expanded: li.getAttribute('aria-expanded'), count: li.querySelector('.pk-group-count')?.textContent ?? '',
        locked: li.classList.contains('locked'), selected: li.classList.contains('selected'), featured: li.classList.contains('featured'),
      }
    }))
    const names = (ls: Line[], group?: string): string[] => {
      const out: string[] = []
      let at = ''
      for (const l of ls) {
        if (l.kind === 'fold') at = l.group
        else if (l.kind === 'item' && !l.featured && (group === undefined || at === group)) out.push(/#([a-z0-9-]+)/.exec(l.text)?.[1] ?? l.text)
      }
      return out
    }
    const heads = (ls: Line[]): Line[] => ls.filter(l => l.kind === 'fold')
    const inField = (): Promise<boolean> => page.evaluate(() => document.activeElement?.tagName === 'INPUT' && !!document.activeElement.closest('.pk-field'))
    const expandedOf = async (g: string): Promise<string | null> => heads(await lines()).find(h => h.group === g)?.expanded ?? null

    await page.evaluate(() => window.__tether.ext.channels.run('channels.open'))
    await picker.waitFor()
    await until('the picker is drawn with its groups', async () => heads(await lines()).length === 4)
    let ls = await lines()
    assert.equal(await page.locator('dialog.picker .pk-title').innerText(), 'Abrir canal')
    assert.equal(ls[0]!.featured, true, 'the current desk\'s channel is the top row')
    assert.match(ls[0]!.text, /#obra/)
    assert.equal(ls.filter(l => l.kind === 'item' && /#obra\b/.test(l.text)).length, 1, 'the current desk\'s channel appears once')
    assert.deepEqual(heads(ls).map(h => h.group), ['Conversas', 'Mesas', 'Efforts', 'Encerrados'], 'the groups, in order')
    assert.deepEqual(heads(ls).map(h => h.count), ['2', '1', '1', '1'], 'the counts (the featured row is not counted)')
    assert.deepEqual(heads(ls).map(h => h.expanded), ['true', 'true', 'true', 'false'], 'only Encerrados starts folded')
    assert.deepEqual(names(ls, 'Conversas'), ['canal-2', 'canal-10'], 'natural order: 2 before 10')
    assert.deepEqual(names(ls, 'Mesas'), ['oficina'])
    assert.deepEqual(names(ls, 'Efforts'), [effortRoom], 'the effort\'s channel is in Efforts')
    assert.deepEqual(names(ls, 'Encerrados'), [], 'a folded group draws no rows')
    assert.equal(await inField(), true, 'the focus is in the field')

    // By the keyboard: the arrow reaches a heading, Enter folds, right opens, left folds; the focus stays in the field.
    await page.keyboard.press('ArrowDown')
    await until('a heading is selected', async () => (await lines()).some(l => l.kind === 'fold' && l.selected))
    ls = await lines()
    assert.equal(ls.find(l => l.selected)?.group, 'Conversas', 'the arrow reached the first heading')
    await page.keyboard.press('Enter')
    await until('Enter folded Conversas', async () => (await expandedOf('Conversas')) === 'false')
    assert.equal(await inField(), true, 'the focus stays in the field after Enter')
    assert.equal((await lines()).find(l => l.selected)?.group, 'Conversas', 'the selection stays on the heading')
    assert.deepEqual(names(await lines(), 'Conversas'), [])
    await page.keyboard.press('ArrowRight')
    await until('right opened Conversas', async () => (await expandedOf('Conversas')) === 'true')
    assert.equal(await inField(), true, 'the focus stays in the field after right')
    assert.deepEqual(names(await lines(), 'Conversas'), ['canal-2', 'canal-10'])
    await page.keyboard.press('ArrowLeft')
    await until('left folded Conversas', async () => (await expandedOf('Conversas')) === 'false')
    assert.equal(await inField(), true, 'the focus stays in the field after left')
    assert.deepEqual((await lines()).filter(l => l.kind === 'fold').map(l => l.expanded), ['false', 'true', 'true', 'false'])

    // A search shows the channels of folded groups (the closed one too) and does not touch the kept choice.
    await page.keyboard.type('antigo')
    await until('the closed channel is found', async () => names(await lines()).includes('antigo'))
    ls = await lines()
    assert.deepEqual(heads(ls).map(h => h.group), ['Encerrados'], 'a search draws only the groups with a match')
    assert.equal(heads(ls)[0]!.expanded, 'true', 'its group is open while searching')
    assert.equal(heads(ls)[0]!.locked, true, 'the heading is locked while searching')
    await field.fill('canal')
    await until('the folded group\'s channels are found', async () => names(await lines()).includes('canal-2'))
    ls = await lines()
    assert.deepEqual(names(ls, 'Conversas'), ['canal-2', 'canal-10'])
    assert.equal(heads(ls).find(h => h.group === 'Conversas')?.expanded, 'true')
    await field.fill('')
    await until('the search is cleared and the kept choice is back', async () => {
      const hs = heads(await lines())
      return hs.length === 4 && hs.map(h => h.expanded).join() === 'false,true,true,false'
    })
    assert.equal(await inField(), true)
    await page.waitForTimeout(150)
    await page.screenshot({ path: join(SHOTS, 'picker.png') })
    await page.keyboard.press('Escape')
    await picker.waitFor({ state: 'detached' })

    // ---- 2. the bar's popover ----
    console.log('step 2')
    const statusBtn = page.locator('.status-wrap[data-status="channels.status"] .status-btn')
    await statusBtn.click()
    const pop = page.locator('.status-wrap[data-status="channels.status"] .ch-pop')
    await pop.waitFor()
    const popHeads = (): Promise<Array<{ group: string; expanded: string | null; count: string }>> => page.evaluate(() =>
      Array.from(document.querySelectorAll('.ch-pop .ch-pop-group')).map((h: any) => ({ group: h.dataset.group, expanded: h.getAttribute('aria-expanded'), count: h.querySelector('.ch-pop-group-count')?.textContent ?? '' })))
    let ph = await popHeads()
    assert.deepEqual(ph.map(h => h.group), ['talk', 'desk', 'effort'], 'the popover lists the open channels\' groups in order')
    assert.equal(ph.find(h => h.group === 'talk')?.expanded, 'false', 'Conversas comes folded: the choice is the same')
    assert.equal(ph.find(h => h.group === 'talk')?.count, '2')
    assert.equal(await page.locator('.ch-pop .ch-pop-row[data-group="talk"]').count(), 0, 'a folded group draws no rows')
    await page.locator('.ch-pop .ch-pop-group[data-group="talk"]').click()
    await until('the click opened Conversas', async () => (await popHeads()).find(h => h.group === 'talk')?.expanded === 'true')
    assert.equal(await pop.isVisible(), true, 'the popover stays open')
    const focusDesc = (): Promise<string> => page.evaluate(() => { const e = document.activeElement; return e ? `${e.tagName}.${e.className}[${e.dataset?.group ?? ''}]` : 'none' })
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.group ?? ''), 'talk', `the focus is on the heading (it is on ${await focusDesc()})`)
    assert.deepEqual(await page.locator('.ch-pop .ch-pop-row[data-group="talk"] .ch-pop-name').allInnerTexts(), ['#canal-2', '#canal-10'])
    await page.waitForTimeout(150)
    await page.screenshot({ path: join(SHOTS, 'popover.png') })
    await page.keyboard.press('Escape')
    await pop.waitFor({ state: 'hidden' })

    // ---- 3. the Regency's "Canais" column ----
    console.log('step 3')
    await page.evaluate(c => window.__tether.runCommand(c), REGENCY_CMD)
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), REGENCY_PANE)
    await page.waitForSelector('.rg-cg[data-group]')
    interface Col { heads: Array<{ group: string; label: string; count: string; expanded: string | null }>; rows: Array<{ group: string; name: string }> }
    const column = (): Promise<Col> => page.evaluate(() => ({
      heads: Array.from(document.querySelectorAll('.rg-cg[data-group]')).map((h: any) => ({ group: h.dataset.group, label: (h.getAttribute('aria-label') ?? '').split(',')[0], count: h.querySelector('.rg-cg-n')?.textContent ?? '', expanded: h.getAttribute('aria-expanded') })),
      rows: Array.from(document.querySelectorAll('.rg-conv[data-group]')).map((r: any) => ({ group: r.dataset.group, name: r.querySelector('.rg-t')?.textContent ?? '' })),
    }))
    await page.waitForSelector('.rg-efforts .rg-line[data-channel] .rg-ef')
    let col = await column()
    // The Regency has no Efforts group: the open effort's channel is the line of its effort in Frentes.
    assert.deepEqual(col.heads.map(h => h.label), ['Conversas', 'Mesas', 'Encerrados'], 'the same groups, in the same order, without Efforts')
    assert.deepEqual(col.heads.map(h => h.count), ['2', '2', '1'], 'counts (here the current desk\'s channel is a row too)')
    assert.deepEqual(col.heads.map(h => h.expanded), ['true', 'true', 'false'], 'Conversas is open now (the popover opened it); Encerrados folded')
    const rowsOf = (c: Col, g: string): string[] => c.rows.filter(r => r.group === g).map(r => r.name.replace(/^#/, ''))
    assert.deepEqual(rowsOf(col, 'talk'), ['canal-2', 'canal-10'])
    assert.deepEqual(rowsOf(col, 'desk'), ['obra', 'oficina'])
    assert.deepEqual(rowsOf(col, 'effort'), [], 'the effort\'s channel is not in a group of Canais')
    assert.equal(await page.locator('.rg-efforts .rg-line[data-channel] .rg-ef').count(), 1, 'it is the line of its effort, in Frentes')
    assert.deepEqual(rowsOf(col, 'closed'), [])
    // Encerrados by the keyboard, with the focus on the button.
    await page.locator('.rg-cg[data-group="closed"]').focus()
    await page.keyboard.press('Enter')
    await until('Encerrados opened', async () => (await column()).heads.find(h => h.group === 'closed')?.expanded === 'true')
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.action ?? ''), 'conv-group:closed', 'the focus is on the button')
    col = await column()
    assert.deepEqual(rowsOf(col, 'closed'), ['antigo'])
    await page.waitForTimeout(150)
    await page.screenshot({ path: join(SHOTS, 'regency.png') })

    // ---- 4. the window reloaded ----
    console.log('step 4')
    await page.reload()
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function')
    if (!(await page.evaluate(p => window.__tether.panelIds().includes(p), REGENCY_PANE))) {
      await page.evaluate(c => window.__tether.runCommand(c), REGENCY_CMD)
      await page.waitForFunction(p => window.__tether.panelIds().includes(p), REGENCY_PANE)
    }
    await page.waitForSelector('.rg-cg[data-group="closed"]')
    await until('Encerrados is still open', async () => (await column()).heads.find(h => h.group === 'closed')?.expanded === 'true')
    assert.deepEqual(rowsOf(await column(), 'closed'), ['antigo'])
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
