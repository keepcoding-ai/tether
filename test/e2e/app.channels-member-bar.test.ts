// E2E of the action bar on a member's row of "Membros de #canal": a tetherd in this process on a private home and pipe, with the
// channels extension's record and requests on its door and three fake `claude` agents (no LLM); the real app on the same pipe,
// hidden window. Nothing touches the person's tether.
//   1. each member's row has Calar and Tirar as buttons and the "⋯" last; the agent outside the channel has none;
//   2. the "⋯" opens the menu without the strip; the right button opens it whole, with the strip;
//   3. Ensurdecer pinned in the menu is a button on every row at once, and unpinned it leaves every row;
//   4. Calar on the bar acts with the box open, and the row says so;
//   5. a short row folds the bar, keeps the "⋯" and runs nothing past the row; Tirar closes the box and offers "Desfazer".
// Run alone: node --test test/e2e/app.channels-member-bar.test.ts   (one E2E at a time: the build is remade)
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
const SHOTS = 'C:/atrium/.tmp/tether-agents/barra-do-membro'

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


test('members box: each row has the action bar, the menu opens by its "⋯" and whole by the right button, a pin reaches every row', { timeout: 420_000 }, async () => {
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

    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id, 'obra'] as const)
    await pane.locator('.ch-msgs .ch-msg').first().waitFor()
    const rowOf = (agent: string) => rows.filter({ hasText: ch.nameOf(agent) })
    /** The buttons of a row's bar that show, in order ("⋯" for the more). */
    const barOf = (agent: string): Promise<string[]> => rowOf(agent).locator('.pk-bar button.ab-act').evaluateAll(bs => bs.filter(x => x.getClientRects().length > 0).map(x => (x.classList.contains('pk-more') ? '⋯' : (x as HTMLElement).dataset.id!)))
    const bars = async (want: string[], why: string): Promise<void> => {
      for (const agent of [a, b]) {
        let got: string[] = []
        for (let n = 0; n < 40; n++) { got = await barOf(agent); if (JSON.stringify(got) === JSON.stringify(want)) break; await page.waitForTimeout(50) }
        assert.deepEqual(got, want, `${why}: ${ch.nameOf(agent)}`)
      }
    }
    const menu = page.locator('dialog.picker #ctx-menu')
    const closeMenu = async (): Promise<void> => { await page.keyboard.press('Escape'); await menu.waitFor({ state: 'detached' }) }
    /** The right button on a member's row, then the pin of the menu's row `rowId`. */
    const togglePin = async (agent: string, rowId: string): Promise<void> => {
      await rowOf(agent).locator('.pk-label').click({ button: 'right' })
      const r = menu.locator(`:scope > li[data-row-id="${rowId}"]`)
      await r.hover()
      await r.locator('.ctx-mark[data-mark="pin"]').click()
      await closeMenu()
    }

    // ---- 1. the bar on each member's row ----
    console.log('step 1')
    await pane.locator('.ch-sub button.ch-count').click()
    await picker.waitFor()
    await rowOf(a).locator('.pk-more').waitFor()
    await bars(['channels.mute', 'channels.remove', '⋯'], 'the pins and the "⋯" last')
    await page.screenshot({ path: join(SHOTS, 'barra.png') })
    await picker.locator('button.pk-tag[data-tag="pack:members"]').click()
    await rowOf(c).waitFor()
    assert.deepEqual(await barOf(c), [], 'an agent outside the channel has no bar')

    // ---- 2. the "⋯" without the strip, the right button with it ----
    console.log('step 2')
    await rowOf(a).locator('.pk-more').click()
    await menu.waitFor()
    assert.equal(await menu.locator('.ctx-strip').count(), 0, 'the bar is the strip')
    assert.equal(await rowOf(a).locator('.pk-more').getAttribute('aria-expanded'), 'true')
    await closeMenu()
    await rowOf(a).locator('.pk-label').click({ button: 'right' })
    await menu.waitFor()
    assert.equal(await menu.locator('.ctx-strip').count(), 1, 'the whole menu has the strip')
    await page.screenshot({ path: join(SHOTS, 'botao-direito.png') })
    await closeMenu()

    // ---- 3. a pin reaches every row, and leaves every row ----
    console.log('step 3')
    await togglePin(a, 'channels.deafen')
    for (const agent of [a, b]) await rowOf(agent).locator('.pk-bar button[data-id="channels.deafen"]').waitFor()
    await page.screenshot({ path: join(SHOTS, 'ensurdecer-fixado.png') })
    await togglePin(b, 'channels.deafen')
    await bars(['channels.mute', 'channels.remove', '⋯'], 'unpinned')

    // ---- 4. Calar with the box open ----
    console.log('step 4')
    const marked = await picker.locator('li.pk-item.marked').count()
    await rowOf(a).locator('.pk-bar button[data-id="channels.mute"]').click()
    await waitUntil(() => ch.store.get(id)!.members[a]!.muted !== undefined, 15_000, 'a muted')
    await rowOf(a).locator('.pk-bar button[data-label^="Devolver a voz"]').waitFor()
    assert.equal(ch.store.get(id)!.members[b]!.muted, undefined, 'only that member')
    assert.equal(await picker.count(), 1, 'the box is still open')
    assert.equal(await picker.locator('li.pk-item.marked').count(), marked, 'the button neither marks nor chooses')
    await rowOf(a).locator('.pk-bar button[data-id="channels.mute"]').click()
    await waitUntil(() => ch.store.get(id)!.members[a]!.muted === undefined, 15_000, 'a has the voice back')

    // ---- 5. a short row folds; Tirar closes the box ----
    console.log('step 5')
    for (const pin of ['channels.deafen', 'channels.talk', 'channels.go-tab', 'channels.peek-tab']) await togglePin(a, pin)
    const wide = (await barOf(a)).length
    await picker.evaluate(d => { (d as HTMLElement).style.width = '300px' })
    let short = wide
    for (let n = 0; n < 40 && short >= wide; n++) { await page.waitForTimeout(50); short = (await barOf(a)).length }
    assert.ok(short < wide, `the bar folded (${wide} to ${short})`)
    assert.equal((await barOf(a)).at(-1), '⋯', 'the "⋯" stays')
    assert.ok(await rowOf(a).evaluate(li => li.scrollWidth <= li.clientWidth), 'nothing runs past the row')
    // The name comes first: it shows whole in every row, a member's or not, and the detail left before any button did.
    for (const agent of [a, b, c]) {
      const name = await rowOf(agent).locator('.pk-label').evaluate(l => ({ text: l.textContent, shown: l.clientWidth, whole: l.scrollWidth }))
      assert.equal(name.text, ch.nameOf(agent))
      assert.ok(name.shown > 0 && name.whole <= name.shown, `the name shows whole: ${JSON.stringify(name)}`)
    }
    for (const agent of [a, b]) assert.equal(await rowOf(agent).locator('.pk-detail').evaluate(x => x.clientWidth), 0, 'the detail left')
    await page.screenshot({ path: join(SHOTS, 'linha-estreita.png') })
    await picker.evaluate(d => { (d as HTMLElement).style.width = '' })
    await rowOf(b).locator('.pk-bar button[data-id="channels.remove"]').waitFor()
    await rowOf(b).locator('.pk-bar button[data-id="channels.remove"]').click()
    await picker.waitFor({ state: 'detached' })
    await waitUntil(() => ch.store.get(id)!.members[b] === undefined, 15_000, 'b out')
    await page.getByText('Desfazer').first().waitFor()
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
