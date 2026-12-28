// Walkthrough of #47 on screen: the channel pane members box, photographed step by step. Isolated tetherd, three members, two agents outside.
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


test('#47 walkthrough on screen', { timeout: 420_000 }, async () => {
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
    const d = await running('revisora')
    const e = await running('plantonista')

    const made = await ch.create(USER, { name: 'obra', title: 'Obra' })
    assert.ok(made.ok)
    const id = made.channel.id
    for (const s of [a, b, c]) assert.ok((await ch.join(USER, id, s)).ok)
    for (let i = 1; i <= 12; i++) await ch.store.append(id, { kind: 'message', from: { id: a, name: ch.nameOf(a), role: 'member' }, body: `fala ${i}` })

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
    for (const s of [a, b, c, d, e]) await page.evaluate(x => window.__tether.openSlot(x), s)
    const pane = page.locator(`.ch-pane[data-channel="${id}"]`)
    const box = pane.locator('.ch-members')
    const head = box.locator('.ch-mhead')
    const row = (s: string) => box.locator(`.ch-mrow[data-member="${s}"]`)
    const sub = pane.locator('.ch-sub')
    const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) })
    const size = (w: number) => app!.evaluate(({ BrowserWindow }, x) => { BrowserWindow.getAllWindows()[0]!.setSize(x, 820) }, w)
    const top = (on: boolean) => page.waitForFunction(([i, o]) => document.querySelector(`.ch-pane[data-channel="${i}"]`)?.classList.contains('ch-mtop') === o, [id, on] as const)
    const bar = (s: string) => row(s).locator('.ch-mbar button:visible').evaluateAll(bs => bs.map(x => (x as HTMLElement).dataset.id ?? '⋯'))
    const muted = (s: string) => ch.store.get(id)!.members[s]!.muted !== undefined
    const note = (k: string, v: unknown) => console.log(`NOTE ${k}: ${JSON.stringify(v)}`)
    const members = [a, b, c]

    await size(1240)
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id, 'obra'] as const)
    await pane.locator('.ch-msgs .ch-msg').first().waitFor()
    await top(false)
    await box.waitFor()

    // close, click "3 membros", see what it does; reopen
    await head.locator('.ch-mclose').click()
    await box.waitFor({ state: 'hidden' })
    note('sub', await sub.innerText())
    note('count is a button', await pane.locator('.ch-count').count())
    await sub.click({ position: { x: 20, y: 6 } })
    await page.waitForTimeout(500)
    note('box open after clicking the count', await box.isVisible())
    note('dialog after clicking the count', await page.locator('dialog.picker[open]').count())
    await shot('01-clique-em-3-membros')
    if (!(await box.isVisible())) {
      const btn = page.getByRole('button', { name: 'Membros', exact: true }).first()
      await btn.hover()
      await page.waitForTimeout(600)
      await shot('02-botao-membros-da-barra')
      await btn.click()
    }
    await box.waitFor()
    await page.waitForTimeout(500)
    await shot('03-caixa-aberta-a-direita')

    // mute one
    await row(a).locator('.ch-mbar button[data-id="channels.mute"]').click()
    await waitUntil(() => muted(a), 15_000, 'a muted')
    await row(a).locator('.ch-muted-chip').first().waitFor()
    await page.waitForTimeout(500)
    note('box open after mute', await box.isVisible())
    assert.ok(await box.isVisible())
    assert.ok(!muted(b) && !muted(c))
    await shot('04-calado-caixa-aberta')

    // the "⋯" and the pin
    for (const s of members) note('bar before pin', await bar(s))
    await row(b).locator('.ch-mbar button:visible').last().click()
    const menu = page.locator('#ctx-menu')
    await menu.waitFor()
    await shot('05-menu-do-membro')
    const r = menu.locator(':scope > li[data-row-id="channels.deafen"]')
    await r.hover()
    await r.locator('.ctx-mark[data-mark="pin"]').click()
    await page.waitForTimeout(300)
    await shot('06-fixando-no-menu')
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    await page.waitForTimeout(500)
    note('box open after pin', await box.isVisible())
    assert.ok(await box.isVisible())
    await shot('07-fixado-em-todas-as-linhas')
    for (const s of members) note('bar after pin', await bar(s))

    // batch
    await row(b).locator('.ch-cli').click()
    await row(c).locator('.ch-cli').click()
    assert.equal(await box.locator('.ch-mrow.sel').count(), 2)
    await shot('08-dois-marcados')
    await head.locator('[data-batch="mute"]').click()
    await waitUntil(() => muted(b) && muted(c), 15_000, 'b and c muted')
    await page.waitForTimeout(700)
    note('box open after batch', await box.isVisible())
    await shot('09-lote-calar-nos-dois')

    // Adicionar
    if (await head.getByText('Desmarcar').count()) await head.getByText('Desmarcar').click()
    await head.locator('.ch-madd').click()
    const picker = page.locator('dialog.picker[open]')
    await picker.waitFor()
    await picker.locator('li.pk-item').first().waitFor()
    await page.waitForTimeout(600)
    const offered = await picker.locator('li.pk-item .pk-label').allInnerTexts()
    note('offered', offered)
    note('members', members.map(s => ch.nameOf(s)))
    await shot('10-adicionar-so-os-de-fora')
    assert.deepEqual(offered.map(x => x.split(' · ')[0]!).sort(), [ch.nameOf(d), ch.nameOf(e)].sort())
    await page.keyboard.press('Escape')
    await picker.waitFor({ state: 'detached' })

    // narrow
    await size(560)
    await top(true)
    await page.waitForTimeout(700)
    note('box open after narrowing', await box.isVisible())
    assert.ok(await box.isVisible())
    const m = (await box.boundingBox())!, v = (await pane.locator('.ch-conv').boundingBox())!
    assert.ok(m.y + m.height <= v.y + 1)
    await shot('11-estreito-caixa-em-cima')

    // short row
    await size(1240)
    await top(false)
    await page.waitForTimeout(700)
    const measure = (s: string) => row(s).evaluate(li => {
      const n = li.querySelector<HTMLElement>('.ch-ident .ch-oname')!
      return { over: li.scrollWidth - li.clientWidth, cut: n.scrollWidth - n.clientWidth }
    })
    for (const s of members) note('row', { name: ch.nameOf(s), ...(await measure(s)), bar: await bar(s) })
    await box.screenshot({ path: join(SHOTS, '12-linha-curta-acoes-dobram.png') })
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
