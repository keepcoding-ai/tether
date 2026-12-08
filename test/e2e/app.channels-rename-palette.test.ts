// E2E: "Renomear canal" opened BY THE PALETTE (no argument): the picker lists the open channels, then asks the new name.
// Run alone: node --test test/e2e/app.channels-rename-palette.test.ts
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

test('rename by the palette lists the channels', { timeout: 420_000 }, async () => {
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
    
    const nameA = ch.nameOf(a), nameB = ch.nameOf(b)

    const desk = await ch.desk.open('desk-1', { name: 'obra', title: 'Obra', owner: a, panes: [a, b] })
    assert.ok(desk.ok)
    const made = await ch.create(USER, { name: 'conferencia', title: 'Conferência' })
    assert.ok(made.ok)
    const conf = made.channel.id
    const old = await ch.create(USER, { name: 'revisao' })
    assert.ok(old.ok)
    assert.ok((await ch.close(USER, old.channel.id)).ok)

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function')
    for (const id of [a, b]) await page.waitForFunction(p => window.__tether.panelIds().includes(p), id)
    await page.evaluate(p => window.__tether.activate(p), a)
    const picker = page.locator('dialog.picker[open]')
    const labels = async () => (await page.locator('dialog.picker li.pk-item .pk-label').allInnerTexts()).map(t => t.trim())

    await page.keyboard.press('Control+Shift+P')
    await page.locator('#palette-input').waitFor({ state: 'visible' })
    await page.keyboard.type('Renomear canal')
    await page.locator('#palette-list .pal-item[data-command="channels.rename"]').waitFor()
    await page.keyboard.press('Enter')
    await picker.waitFor()
    assert.equal(await page.locator('dialog.picker .pk-title').innerText(), 'Renomear que canal?')
    await page.locator('dialog.picker li.pk-item').first().waitFor()
    const shown = await labels()
    assert.ok(shown.includes('#conferencia') && shown.includes('#obra'), `the open channels are listed: ${JSON.stringify(shown)}`)
    assert.ok(!shown.includes('#revisao'), 'a closed channel is not')
    await page.locator('dialog.picker li.pk-item', { hasText: '#conferencia' }).click()
    await page.waitForFunction(() => document.querySelector('dialog.picker .pk-title')?.textContent === 'Novo nome de #conferencia')
    await page.keyboard.type('sala-paleta')
    await page.keyboard.press('Enter')
    await waitUntil(() => ch.store.get(conf)!.name === 'sala-paleta', 10_000, 'renamed by the palette')

    // The channel's own menu (tab, right click) has "Renomear canal…": it asks only the name, for this channel (a desk's too).
    await page.evaluate(i => window.__tether.ext.channels.run('channels.open', { channel: i }), conf)
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), `channel:${conf}`)
    await page.locator('.tether-tab[data-pane-type="channel"]', { hasText: '#sala-paleta' }).first().click({ button: 'right' })
    await page.waitForSelector('#ctx-menu li')
    await page.locator('#ctx-menu li', { hasText: 'Renomear canal…' }).click()
    await picker.waitFor()
    assert.equal(await page.locator('dialog.picker .pk-title').innerText(), 'Novo nome de #sala-paleta')
    await page.keyboard.type('sala-menu')
    await page.keyboard.press('Enter')
    await waitUntil(() => ch.store.get(conf)!.name === 'sala-menu', 10_000, 'renamed by the tab menu')

    // The palette from inside a channel's pane: the list still opens, with the active channel featured (selected); Enter goes to the name.
    await page.evaluate(i => window.__tether.ext.channels.run('channels.open', { channel: i }), conf)
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), `channel:${conf}`)
    await page.keyboard.press('Control+Shift+P')
    await page.locator('#palette-input').waitFor({ state: 'visible' })
    await page.keyboard.type('Renomear canal')
    await page.locator('#palette-list .pal-item[data-command="channels.rename"]').waitFor()
    await page.keyboard.press('Enter')
    await picker.waitFor()
    assert.equal(await page.locator('dialog.picker .pk-title').innerText(), 'Renomear que canal?')
    await page.locator('dialog.picker li.pk-item').first().waitFor()
    const inside = await labels()
    assert.ok(inside.includes('#sala-menu') && inside.includes('#obra'), `the channels are listed: ${JSON.stringify(inside)}`)
    assert.equal(await page.locator('dialog.picker li.pk-item.featured .pk-label').innerText(), '#sala-menu', 'the active channel is featured')
    assert.equal(await page.locator('dialog.picker li.pk-item[aria-selected="true"] .pk-label').innerText(), '#sala-menu', 'and selected')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.querySelector('dialog.picker .pk-title')?.textContent === 'Novo nome de #sala-menu')
    await page.keyboard.type('sala-final')
    await page.keyboard.press('Enter')
    await waitUntil(() => ch.store.get(conf)!.name === 'sala-final', 10_000, 'renamed from inside the pane')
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
