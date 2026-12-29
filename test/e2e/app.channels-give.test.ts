// E2E: "Dar canal…" in the tab menu of a channel of the person's and by the palette: the owner shown in the header changes. In a channel
// of another that gesture is not there, and every other is (the checkbox on hover, silence, take out, rename, close); "Tornar-me dono deste canal" (her row of the members, the menu) takes it back, once confirmed.
// Run alone: node --test test/e2e/app.channels-give.test.ts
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
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { revealCtxItem } from './ctx-menu-helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  activate(slotId: string): void
  activeDesk(): string
  switchDesk(id: string): void
  ext: { channels: { run(id: string, arg?: unknown): void } }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = 'C:/atrium/.tmp/tether-agents/onda-3/u2'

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

test('give by the tab menu and the palette changes the owner', { timeout: 420_000 }, async () => {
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
      const id = (await doorApi.slots.create({ kind: 'claude', cwd: home, name, desk: 'desk-1' })).slotId
      await waitUntil(() => doorApi.slots.get(id)?.status === 'running' && doorApi.slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
      await waitUntil(() => doorApi.delivery.pathOf(id) === 'inside', 30_000, `${name} opened its stream`)
      return id
    }
    const a = await running('conferente')
    const b = await running('bancada')
    const c = await running('forasteiro')
    
    const nameA = ch.nameOf(a), nameB = ch.nameOf(b), nameC = ch.nameOf(c)

    const made = await ch.create(USER, { name: 'conferencia', title: 'Conferência' })
    assert.ok(made.ok)
    const conf = made.channel.id
    assert.ok((await ch.join(USER, conf, a)).ok)
    assert.ok((await ch.join(USER, conf, b)).ok)
    const desk = await ch.desk.open('desk-1', { name: 'obra', title: 'Obra', owner: a, panes: [a, b] })
    assert.ok(desk.ok)
    const ownerNow = (): string | undefined => { const o = ch.store.get(conf)!.owner; return o.kind === 'agent' ? o.id : undefined }

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function')
    for (const id of [a, b, c]) await page.waitForFunction(p => window.__tether.panelIds().includes(p), id)
    await page.evaluate(p => window.__tether.activate(p), a)
    const picker = page.locator('dialog.picker[open]')
    const chat = page.locator(`.ch-pane[data-channel="${conf}"]`)
    const openTabMenu = async (): Promise<void> => {
      await page.locator('.tether-tab[data-pane-type="channel"]', { hasText: '#conferencia' }).first().click({ button: 'right' })
      await page.waitForSelector('#ctx-menu li')
    }
    /** The confirmation of taking the channel: it says who stays as a member, and nothing changes before the answer. */
    const confirmTake = async (owner: string, ownerName: string): Promise<void> => {
      const dlg = page.locator('dialog.ask[data-dialog="channels.take"][open]')
      await dlg.waitFor()
      assert.equal(await dlg.locator('.message').innerText(), `O canal passa a ser seu. ${ownerName} deixa de ser dono e continua como membro.`)
      assert.equal(ownerNow(), owner, 'nothing changed before the answer')
      await dlg.locator('[data-choice="take"]').click()
      await waitUntil(() => ch.store.get(conf)!.owner.kind === 'user', 10_000, 'the person took it back')
      assert.ok(owner in ch.store.get(conf)!.members, 'who owned it stays as a member')
      await chat.locator('.ch-take').waitFor({ state: 'detached' })
    }
    const labels = async () => (await page.locator('dialog.picker li.pk-item .pk-label').allInnerTexts()).map(t => t.trim())

    // The tab menu of the channel: "Dar canal…" asks only to whom; the header's owner follows.
    await page.evaluate(i => window.__tether.ext.channels.run('channels.open', { channel: i }), conf)
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), `channel:${conf}`)
    await openTabMenu()
    await (await revealCtxItem(page, 'Dar canal…')).click()
    await picker.waitFor()
    assert.equal(await page.locator('dialog.picker .pk-title').innerText(), 'Dar #conferencia a quem?')
    await page.locator('dialog.picker li.pk-item').first().waitFor()
    const shown = await labels()
    assert.ok([nameA, nameB].every(n => shown.some(t => t.startsWith(n))), `the members: ${JSON.stringify(shown)}`)
    assert.ok(!shown.includes('Você'), 'the owner, the person, is not offered')
    // The members lead in "No canal"; the others wait folded in "Outros agentes" (the outsider is not on the list yet).
    assert.deepEqual(await page.locator('dialog.picker li[data-group] .pk-group-label').allTextContents(), ['No canal', 'Outros agentes'])
    assert.equal(await page.locator('dialog.picker li[data-group="Outros agentes"]').getAttribute('aria-expanded'), 'false')
    assert.ok(!shown.some(t => t.startsWith(nameC)), `the outsider is folded: ${JSON.stringify(shown)}`)
    await page.locator('dialog.picker li[data-group="Outros agentes"]').click()
    await page.waitForFunction(n => [...document.querySelectorAll('dialog.picker li.pk-item .pk-label')].some(e => e.textContent?.trim().startsWith(n)), nameC)
    await page.locator('dialog.picker li[data-group="Outros agentes"]').click()
    await page.waitForFunction(n => ![...document.querySelectorAll('dialog.picker li.pk-item .pk-label')].some(e => e.textContent?.trim().startsWith(n)), nameC)
    // Typing searches everyone, folded ones included.
    await page.keyboard.type(nameC)
    await page.waitForFunction(n => [...document.querySelectorAll('dialog.picker li.pk-item .pk-label')].some(e => e.textContent?.trim().startsWith(n)), nameC)
    await page.keyboard.press('Control+A')
    await page.keyboard.press('Backspace')
    await page.locator('dialog.picker li.pk-item', { hasText: nameB }).first().click()
    await waitUntil(() => ownerNow() === b, 10_000, 'given to the second agent')
    await page.waitForFunction(n => document.querySelector('.ch-oname')?.textContent?.includes(n), nameB)

    // Now of another: her row of the members takes it back.
    if (!(await chat.locator('.ch-members').isVisible())) await chat.locator('.ch-bar [data-id="channels.members"]').click()
    // She commands it all the same: the checkbox shows under the mouse, before the identity, and her own row has none.
    const mate = chat.locator(`.ch-mrow[data-member="${a}"]`)
    await mate.hover()
    assert.equal(await mate.locator('.ch-cli .ch-ck').evaluate(e => getComputedStyle(e).visibility), 'visible')
    assert.ok(await mate.evaluate(e => e.querySelector('.ch-cli')!.getBoundingClientRect().right <= e.querySelector('.ch-ident')!.getBoundingClientRect().left), 'the checkbox stands before the identity')
    assert.equal(await chat.locator('.ch-mrow.ch-me .ch-cli').count(), 0)
    assert.equal(await chat.locator('.ch-mpick-btn').count(), 1)
    await chat.locator('.ch-mrow.ch-me .ch-take', { hasText: 'Tornar-me dono deste canal' }).click()
    await confirmTake(b, nameB)

    // By the palette, from inside the pane: the list opens with the channel featured.
    await page.keyboard.press('Control+Shift+P')
    await page.locator('#palette-input').waitFor({ state: 'visible' })
    await page.keyboard.type('Dar canal')
    await page.locator('#palette-list .pal-item[data-command="channels.give"]').waitFor()
    await page.keyboard.press('Enter')
    await picker.waitFor()
    assert.equal(await page.locator('dialog.picker .pk-title').innerText(), 'Dar que canal?')
    await page.locator('dialog.picker li.pk-item.featured').waitFor()
    assert.equal(await page.locator('dialog.picker li.pk-item.featured .pk-label').innerText(), '#conferencia')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.querySelector('dialog.picker .pk-title')?.textContent === 'Dar #conferencia a quem?')
    await page.locator('dialog.picker li.pk-item', { hasText: nameA }).first().click()
    await waitUntil(() => ownerNow() === a, 10_000, 'given to the first agent')

    // The tab menu of a channel of another: no "Dar canal…", and the way to take it.
    await chat.locator('.ch-take').waitFor()
    await openTabMenu()
    assert.equal(await page.locator('#ctx-menu li[data-row-id="channels.give"]').count(), 0)
    for (const id of ['join', 'mute', 'remove', 'rename', 'close']) assert.ok(await page.locator(`#ctx-menu li[data-row-id="channels.${id}"]`).count() > 0, id)
    await (await revealCtxItem(page, 'Tornar-me dono deste canal')).click()
    await confirmTake(a, nameA)

    // A desk channel has no such row.
    await page.evaluate(i => window.__tether.ext.channels.run('channels.open', { channel: i }), 'desk_desk-1')
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), 'channel:desk_desk-1')
    await page.locator('.tether-tab[data-pane-type="channel"]', { hasText: '#obra' }).first().click({ button: 'right' })
    await page.waitForSelector('#ctx-menu li')
    assert.equal(await page.locator('#ctx-menu li[data-row-id="channels.give"]').count(), 0)
    await page.keyboard.press('Escape')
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
