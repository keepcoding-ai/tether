// E2E of the members' box of a channel (the core's rich picker, in pages): a tetherd in this process on a private home and pipe,
// with the channels extension's record and requests on its door and three fake `claude` agents (no LLM); the real app on the same
// pipe, hidden window. Nothing touches the person's tether.
//   1. a narrow pane starts with its members' box closed and no strip; the palette's "Membros do canal…" opens "Membros de #obra" over
//      the conversation, the pack "membros · 2" on, the members marked; the conversation does not move;
//   2. the text and a state chip narrow the pages;
//   3. the pack off lists only the agents outside the channel: marking one and confirming calls it;
//   4. "Chamar agente…" opens the same box with the pack off; with everyone in, it says so;
//   5. "Ensurdecer agente…" marks several members and acts on all, with the notice that offers "Desfazer".
// Run alone: node --test test/e2e/app.channels-members-box.test.ts   (one E2E at a time: the build is remade)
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
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { USER } from '../../extensions/channels/rules.ts'
import type { PaneSnapshot } from '../../extensions/channels/renderer/channel-pane.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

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
declare const window: { __tether: Hooks; tether: { request(req: { t: 'set-slot-identity'; slotId: string; emblem: string | null }): Promise<{ t: string }> } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = process.env.SHOTS_DIR ?? 'C:/atrium/.tmp/tether-agents/broadcast/membros-caixa'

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


test('channel pane: the members in the rich box over the conversation, in pages; search, chips and calling from it', { timeout: 420_000 }, async () => {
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
    assert.ok((await ch.join(USER, id, a)).ok)
    assert.ok((await ch.join(USER, id, b)).ok)
    for (let i = 1; i <= 30; i++) await ch.store.append(id, { kind: 'message', from: { id: a, name: ch.nameOf(a), role: 'member' }, body: `fala ${i}` })

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
    for (const s of [a, b, c]) await page.evaluate(x => window.__tether.openSlot(x), s)
    const pane = page.locator(`.ch-pane[data-channel="${id}"]`)
    const picker = page.locator('dialog.picker[open]')
    const rows = picker.locator('li.pk-item')
    const labels = (): Promise<string[]> => rows.locator('.pk-label').allInnerTexts()
    const chip = (tag: string) => picker.locator(`button.pk-tag[data-tag="${tag}"]`)

    // ---- 1. narrow pane: the members' box starts closed, no strip; the palette's command opens the rich box over the conversation, which does not move ----
    console.log('step 1')
    // The window narrows before the pane opens: a box already open would stay open.
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(520, 760) })
    await page.waitForFunction(() => window.innerWidth <= 560)
    // The dock lays out a little after the window: a pane opened before that is measured once at the old, wide width.
    await page.waitForFunction(() => [...document.querySelectorAll('.dv-dockview')].every(d => d.clientWidth <= 560))
    await page.waitForTimeout(500)
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id, 'obra'] as const)
    await pane.locator('.ch-msgs .ch-msg').first().waitFor()
    await page.waitForFunction(i => document.querySelector(`.ch-pane[data-channel="${i}"]`)?.classList.contains('narrow') === true, id)
    assert.equal(await pane.locator('.ch-members:visible').count(), 0, 'the narrow pane starts with its members\' box closed')
    assert.equal(await pane.locator('.ch-fold:visible').count(), 0, 'nor the narrow strip')
    const convBefore = await pane.locator('.ch-conv').boundingBox()
    assert.match((await pane.locator('.ch-sub').textContent()) ?? '', /^2 membros · dono: /)
    await page.evaluate(i => window.__tether.ext.channels.run('channels.members', { channel: i }), id)
    await picker.waitFor()
    assert.equal(await picker.locator('.pk-title').innerText(), 'Membros de #obra')
    assert.equal(await chip('pack:members').getAttribute('aria-pressed'), 'true', 'the pack of the members starts on')
    assert.equal(await chip('pack:members').innerText(), 'membros · 2')
    await page.waitForFunction(() => document.querySelectorAll('dialog.picker[open] li.pk-item').length === 2)
    assert.deepEqual((await labels()).sort(), [ch.nameOf(a), ch.nameOf(b)].sort())
    assert.equal(await picker.locator('li.pk-item.marked').count(), 2, 'the members are marked (they are in)')
    assert.equal(await picker.locator('.pk-confirm').isDisabled(), true, 'nothing new to call')
    assert.deepEqual(await pane.locator('.ch-conv').boundingBox(), convBefore, 'the conversation did not move')
    await page.screenshot({ path: join(SHOTS, 'caixa-membros-estreito.png') })

    // ---- 2. search and a chip: the text and the state narrow the pages ----
    console.log('step 2')
    await picker.locator('input').fill(ch.nameOf(b).slice(0, 4))
    await page.waitForFunction(() => document.querySelectorAll('dialog.picker[open] li.pk-item').length === 1)
    assert.deepEqual(await labels(), [ch.nameOf(b)])
    await picker.locator('input').fill('')
    await chip('state:asleep').click()
    await page.waitForFunction(() => document.querySelector('dialog.picker[open] .pk-empty:not([hidden])') !== null)
    assert.equal(await rows.count(), 0, 'nobody sleeps')
    await chip('state:asleep').click()
    await chip('state:live').click()
    await page.waitForFunction(() => document.querySelectorAll('dialog.picker[open] li.pk-item').length === 2)
    await chip('state:live').click()

    // ---- 3. the pack off lists only the agents outside: marking one and confirming calls it ----
    console.log('step 3')
    await chip('pack:members').click()
    await page.waitForFunction(() => document.querySelectorAll('dialog.picker[open] li.pk-item').length === 1)
    assert.deepEqual(await labels(), [`${ch.nameOf(c)} · claude`], 'the members are not offered')
    await page.screenshot({ path: join(SHOTS, 'adicionar-so-fora.png') })
    const outside = rows.filter({ hasText: ch.nameOf(c) })
    await outside.click()
    assert.equal(await picker.locator('.pk-confirm').innerText(), 'Chamar 1')
    await picker.locator('.pk-confirm').click()
    await waitUntil(() => ch.store.get(id)!.members[c] !== undefined, 15_000, 'vigia joined')
    assert.ok(ch.store.get(id)!.members[a] !== undefined, 'calling did not take a member out')
    await page.waitForFunction(i => document.querySelector(`.ch-pane[data-channel="${i}"] .ch-sub`)?.textContent?.startsWith('3 membros ·') === true, id)

    // ---- 4. "Chamar agente…" opens the same box with the pack off ----
    console.log('step 4')
    await pane.locator('.ch-bar [data-id="channels.join"]').click()
    await picker.waitFor()
    assert.equal(await picker.locator('.pk-title').innerText(), 'Chamar para #obra')
    assert.equal(await chip('pack:members').getAttribute('aria-pressed'), 'false')
    assert.equal(await chip('pack:members').innerText(), 'membros · 3')
    await picker.locator('.pk-empty:not([hidden])').waitFor()
    assert.equal(await picker.locator('.pk-empty').innerText(), 'Nenhum agente fora do canal.')
    assert.equal(await rows.count(), 0, 'everyone is in already')
    await page.waitForTimeout(500) // the box fades in
    await page.screenshot({ path: join(SHOTS, 'adicionar-todos-dentro.png') })
    await page.keyboard.press('Escape')

    // ---- 5. Ensurdecer on several at once, from the palette's command, with "Desfazer" ----
    console.log('step 5')
    await page.evaluate(i => window.__tether.ext.channels.run('channels.deafen', { channel: i }), id)
    await picker.waitFor()
    assert.equal(await picker.locator('.pk-title').innerText(), 'Ensurdecer em #obra')
    assert.equal(await chip('pack:members').count(), 0, 'a gesture on members has no pack')
    await page.waitForFunction(() => document.querySelectorAll('dialog.picker[open] li.pk-item').length === 3)
    await rows.filter({ hasText: ch.nameOf(a) }).click()
    await rows.filter({ hasText: ch.nameOf(b) }).click()
    await picker.locator('.pk-confirm').click()
    await waitUntil(() => ch.store.get(id)!.members[a]!.deafened !== undefined && ch.store.get(id)!.members[b]!.deafened !== undefined, 15_000, 'both deafened')
    await page.getByText('2 membros ensurdecidos.').first().waitFor()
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
