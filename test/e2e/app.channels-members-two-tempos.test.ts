// E2E of the members' box of a channel pane (#44, the two times): a tetherd in this process on a private home and pipe, with the
// channels extension's record and requests on its door and three fake `claude` agents (no LLM); the real app on the same pipe, hidden
// window. Nothing touches the person's tether.
//   1. wide pane: the box is fixed to the right of the conversation, with its height; one-line rows; the head has "Selecionar" (quiet)
//      and "Adicionar" (the accent); the pointer over an engine icon does not turn it into a checkbox;
//   2. a click on an engine icon turns the selection mode on: every row shows its checkbox and the clicked one comes marked; the head
//      says "1 marcado" with the batch icons; Esc leaves the mode; "Selecionar" turns it on with nothing marked; "Desmarcar" leaves it;
//   3. narrowed pane: the box that was open stays open, on top of the conversation, under its height limit; the mode there too;
//   4. a short row (a long name): the pinned actions fold into the "⋯" before the name is cut;
//   5. a batch gives one notice with "Desfazer": the box's own while it is seen, the corner one once the box is closed or the pane hidden.
// Run alone: node --test test/e2e/app.channels-members-two-tempos.test.ts   (one E2E at a time: the build is remade)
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
const SHOTS = process.env.SHOTS_DIR ?? 'C:/atrium/.tmp/tether-agents/membros-dois-tempos'

const PHOTOS = process.env.PHOTOS_DIR ?? 'C:/atrium/.tmp/i47-fotos'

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


test('channel pane: the members box at the right with room, on top without; the selection mode by the engine icon', { timeout: 420_000 }, async () => {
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
    const c = await running('vigia-da-bancada-de-testes-do-turno')

    const made = await ch.create(USER, { name: 'obra', title: 'Obra' })
    assert.ok(made.ok)
    const id = made.channel.id
    for (const s of [a, b, c]) assert.ok((await ch.join(USER, id, s)).ok)
    for (let i = 1; i <= 12; i++) await ch.store.append(id, { kind: 'message', from: { seat: a, id: a, name: ch.nameOf(a), role: 'member' }, body: `fala ${i}` })

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
    for (const s of [a, b, c]) await page.evaluate(x => window.__tether.openSlot(x), s)
    const pane = page.locator(`.ch-pane[data-channel="${id}"]`)
    const box = pane.locator('.ch-members')
    const head = box.locator('.ch-mhead')
    const row = (s: string) => box.locator(`.ch-mrow[data-member="${s}"]`)
    const boxes = box.locator('.ch-mrow[data-member] .ch-ck:visible')
    const shot = (name: string) => pane.screenshot({ path: join(SHOTS, `${name}.png`) })

    // ---- 1. wide: the box at the right of the conversation, with its height ----
    console.log('step 1')
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1240, 820) })
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id, 'obra'] as const)
    await pane.locator('.ch-msgs .ch-msg').first().waitFor()
    await page.waitForFunction(i => { const p = document.querySelector(`.ch-pane[data-channel="${i}"]`); return p !== null && p.clientWidth >= 720 && !p.classList.contains('ch-mtop') }, id)
    await box.waitFor()
    // The layout settles a frame after the pane opens: the box at the right of the conversation, before measuring.
    await page.waitForFunction(i => {
      const p = document.querySelector(`.ch-pane[data-channel="${i}"]`)
      const m = p?.querySelector('.ch-members')?.getBoundingClientRect(), c = p?.querySelector('.ch-conv')?.getBoundingClientRect()
      return m !== undefined && c !== undefined && m.width > 0 && m.left >= c.right - 1
    }, id)
    const conv = (await pane.locator('.ch-conv').boundingBox())!
    const side = (await box.boundingBox())!
    assert.ok(side.x >= conv.x + conv.width - 1, `the box is at the right of the conversation: ${JSON.stringify({ conv, side })}`)
    assert.ok(Math.abs(side.height - (await pane.locator('.ch-body').boundingBox())!.height) <= 2, 'with the conversation\'s height')
    assert.match((await head.locator('h2').innerText()).replace(/\s+/g, ' '), /^Membros ?3$/)
    assert.equal(await head.locator('.ch-madd').innerText(), 'Adicionar')
    assert.equal(await head.locator('.ch-mpick-btn').getAttribute('aria-label'), 'Selecionar: marcar membros para agir sobre vários')
    assert.equal(await box.locator('.ch-l2:visible').count(), 0, 'one-line rows')
    for (const s of [a, b, c]) { const h = (await row(s).boundingBox())!.height; assert.ok(h <= 40, `each row is one line: ${h}px`) }
    await page.mouse.move(2, 2)
    assert.equal(await boxes.count(), 0, 'no checkbox without the pointer or the focus on a row')
    await row(a).locator('.ch-cli').hover()
    assert.equal(await boxes.count(), 1, 'the pointer on a row shows its checkbox')
    await shot('app-largo')

    // ---- 2. the selection mode ----
    console.log('step 2')
    await row(b).locator('.ch-cli').click()
    await page.waitForFunction(() => document.querySelector('.ch-members.ch-selmode') !== null)
    assert.equal(await boxes.count(), 3, 'every row shows its checkbox')
    assert.equal(await box.locator('.ch-mrow.sel').count(), 1, 'the clicked one comes marked')
    assert.equal(await head.locator('.ch-mhead-t').innerText(), '1 marcado')
    await row(c).locator('.ch-ident').click()
    assert.equal(await box.locator('.ch-mrow.sel').count(), 2, 'in the mode the whole row ticks (the name does not open)')
    assert.ok(await head.locator('[data-batch="mute"]').isVisible(), 'the batch icons are in the head')
    await row(a).hover()
    await shot('app-largo-selecao')
    await box.locator('.ch-mrow.sel').first().focus()
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.querySelector('.ch-members.ch-selmode') === null)
    // The pointer and the keyboard's focus still show a row's checkbox: both leave the rows before counting.
    await page.mouse.move(2, 2)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    assert.equal(await boxes.count(), 0, 'Esc leaves the mode: the checkboxes are hidden again')
    await head.locator('.ch-mpick-btn').click()
    assert.equal(await boxes.count(), 3, '"Selecionar" turns the mode on')
    assert.equal(await box.locator('.ch-mrow.sel').count(), 0, 'with nothing marked')
    assert.equal(await head.locator('[data-batch="remove"]').getAttribute('aria-disabled'), 'true', 'the batch waits for a mark')
    await head.getByText('Desmarcar').click()
    assert.equal(await boxes.count(), 0, '"Desmarcar" leaves the mode')

    // ---- 3. narrow: the same box on top, under its height limit ----
    console.log('step 3')
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(560, 820) })
    await page.waitForFunction(i => document.querySelector(`.ch-pane[data-channel="${i}"]`)?.classList.contains('ch-mtop') === true, id)
    // The box that was open stays open: narrowing only moves it on top (no click on "Membros").
    await page.waitForTimeout(300)
    assert.ok(await box.isVisible(), 'narrowing keeps the open box open')
    const top = (await box.boundingBox())!
    const below = (await pane.locator('.ch-conv').boundingBox())!
    const body = (await pane.locator('.ch-body').boundingBox())!
    assert.ok(top.y + top.height <= below.y + 1, 'the box is on top of the conversation')
    assert.ok(top.height <= body.height * 0.42 + 2, 'under its height limit')
    assert.ok(await head.locator('.ch-madd').isVisible(), 'the same head')
    await shot('app-estreito')
    await row(a).locator('.ch-cli').click()
    await row(c).locator('.ch-cli').click()
    assert.equal(await box.locator('.ch-mrow.sel').count(), 2)
    await shot('app-estreito-selecao')
    await page.keyboard.press('Escape')

    // ---- 4. a short row: the pins fold into the "⋯" before the name is cut ----
    console.log('step 4')
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1240, 820) })
    await page.waitForFunction(i => document.querySelector(`.ch-pane[data-channel="${i}"]`)?.classList.contains('ch-mtop') === false, id)
    await page.waitForTimeout(500)
    const measure = (s: string) => row(s).evaluate(li => {
      const n = li.querySelector<HTMLElement>('.ch-ident .ch-oname')!
      const bs = [...li.querySelectorAll<HTMLElement>('.ch-mbar button')].filter(x => x.getClientRects().length > 0)
      return { row: li.clientWidth, over: li.scrollWidth - li.clientWidth, cut: n.scrollWidth - n.clientWidth, name: n.textContent, bar: bs.map(x => x.dataset.id ?? '⋯') }
    })
    const short = await measure(a)
    const long = await measure(c)
    console.log(JSON.stringify({ short, long }))
    await shot('app-linha-curta')
    assert.ok(long.bar.length < short.bar.length, 'the long name\'s row folded pins')
    assert.equal(long.bar.at(-1), '⋯', 'the "⋯" stays')
    assert.ok(long.cut <= 0, `the name is whole: ${long.cut}px cut`)
    assert.ok(long.over <= 0, 'nothing runs past the row')

    // ---- 5. one "Desfazer" after a batch ----
    console.log('step 5')
    const undo = page.getByText('Desfazer', { exact: true })
    const inBox = box.locator('.ch-batch-note-act')
    const muteTwo = async (): Promise<void> => {
      await row(a).locator('.ch-cli').click()
      await row(b).locator('.ch-cli').click()
      await head.locator('[data-batch="mute"]').click()
    }
    const voices = (): boolean => [a, b].every(x => ch.store.get(id)!.members[x]!.muted === undefined)
    await muteTwo()
    await inBox.waitFor()
    await page.waitForTimeout(300)
    assert.equal(await undo.count(), 1, 'one "Desfazer": the box\'s own')
    mkdirSync(PHOTOS, { recursive: true })
    await page.screenshot({ path: join(PHOTOS, '13-um-desfazer-so.png') })
    // The pane hidden (another tab) while the notice is up: it moves to the corner.
    await page.evaluate(x => window.__tether.activate(x), a)
    await pane.waitFor({ state: 'hidden' })
    await undo.waitFor()
    await page.waitForTimeout(300)
    assert.equal(await undo.count(), 1, 'pane hidden: one "Desfazer", in the corner')
    assert.equal(await inBox.count(), 0)
    await undo.click()
    await waitUntil(voices, 10_000, 'the voices are back')
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id, 'obra'] as const)
    await box.waitFor()
    await waitUntil(async () => await box.locator('.ch-muted-chip').count() === 0, 10_000, 'the box says so')
    assert.equal(await undo.count(), 0, 'no notice is left')
    // The box closed while the notice is up.
    await muteTwo()
    await inBox.waitFor()
    await head.locator('.ch-mclose').click()
    await box.waitFor({ state: 'hidden' })
    await undo.waitFor()
    assert.equal(await undo.count(), 1, 'box closed: one "Desfazer", in the corner')
    assert.equal(await inBox.count(), 0)
    await undo.click()
    await waitUntil(voices, 10_000, 'the voices are back')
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
