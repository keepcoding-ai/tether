// E2E of "agents close" on panes with no process: a tetherd in this process on a private home and pipe (for-agents and
// channels daemon sides, fake agents, no LLM) and the real app, hidden window. The desk's owner closes the desk channel's tab
// and a note while another desk is in view: the tabs go, the view does not change, the note's text is on disk and the note can
// be reopened, the channel stays open with its members. A speech being written is the channel's draft: it survives the
// closed tab and comes back in the reopened one.
// Run alone (the build is remade). TETHER_E2E_KEEP_HOME=1 keeps the temp home.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { manifest as forAgents, EXT_ID as FOR_AGENTS_ID } from '../../extensions/for-agents/manifest.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import * as channels from '../../extensions/channels/daemon.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import type { Profile } from '../../src/core/profile.ts'
import { writeProfiles } from '../../src/core/profile-sync.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

interface Snap { loaded: boolean; closed: boolean; title: string; members: { name: string; role: string }[]; hasComposerSlot: boolean; composer?: unknown }
type Hooks = {
  panelIds(): string[]
  activeDesk(): string
  switchDesk(id: string): void
  deskOf(id: string): string | undefined
  openNote(path: string): Promise<void>
  notes(): { id: string; path: string; text: string }[]
  activeId(): string | undefined
  ext: { channels: { run(id: string, arg?: unknown): void; view(channelId: string): Snap | undefined } }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_TEST_EXTENSIONS = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer ${m.type()}: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('agents close: the owner closes a note and a channel tab; the file and the channel stay', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()

  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^CLAUDE/i.test(k)) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = join(home, `echo-${input.slot.slotId}.log`)
      env.CHAN_LOG = join(home, `chan-${input.slot.slotId}.log`)
      return { command: process.execPath, args: [AGENT], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async b => b.title,
  }
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  contribution.channels = () => []

  const profiles: Profile[] = [{ id: 'claude', name: 'claude', agent: 'claude', args: [], default: true }]
  writeProfiles(home, profiles)
  const entries: ExtensionEntry<TetherDaemon>[] = [
    { manifest: forAgents, activate: api => wire(api).disposables },
    { manifest: channels.manifest, activate: api => channels.activate(api) },
  ]
  const host = new DaemonExtensionHost({ home, log: m => logs.push(m), door, extensions: entries, profileStore: { profiles: () => profiles } })
  host.activate()
  const daemon = await startDaemon({
    home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door,
    transformPlan: host.transformPlan, onSlot: host.emitSlot, log: m => logs.push(m),
  })
  await door.releaseInactive(host.activated)
  host.emitStarted()
  const api = door.apiFor(FOR_AGENTS_ID, own)

  let app: ElectronApplication | undefined
  try {
    const agent = async (name: string): Promise<string> => {
      const id = (await api.slots.create({ kind: 'claude', cwd: home, name, desk: 'desk-1' })).slotId
      await waitUntil(() => api.slots.get(id)?.status === 'running' && api.slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
      return id
    }
    const owner = await agent('dona')
    const b = await agent('conferente')

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function')
    for (const id of [owner, b]) await page.waitForFunction(p => window.__tether.panelIds().includes(p), id)
    await waitUntil(() => (api.desks.map()?.desks.length ?? 0) >= 1, 20_000, 'desk map')
    const panes = (): Promise<string[]> => page.evaluate(() => window.__tether.panelIds())
    const inMap = (id: string): boolean => api.desks.map()?.desks.some(d => d.id === 'desk-1' && d.panes.some(p => p.id === id)) ?? false
    const close = async (guia: string) => {
      const e = door.verbs.find('agents', 'close')
      assert.ok(e)
      return door.verbs.run(e, { slotId: owner, state: api.slots.get(owner)!, via: 'mcp', proven: true }, { guia })
    }

    // The gift, by the real gesture, and the desk's channel.
    await page.click('#desk-switch .seg[data-desk="desk-1"]', { button: 'right' })
    await page.locator('#ctx-menu > li', { hasText: /^\s*Dar a mesa a um agente…\s*$/ }).click()
    await page.locator('dialog.picker li.pk-item').filter({ has: page.locator('.pk-label', { hasText: /^dona$/ }) }).click()
    await page.locator('dialog.ask[data-dialog="for-agents.give-desk"] button.choice[data-choice="give"]').click()
    await waitUntil(() => api.objects.get('desk', 'desk-1', 'owner') !== undefined, 20_000, 'the desk owner written')
    const openChannel = async (): Promise<string> => {
      for (let i = 0; ; i++) {
        await page.click('#desk-switch .seg[data-desk="desk-1"]', { button: 'right' })
        await page.waitForSelector('#ctx-menu li')
        const row = page.locator('#ctx-menu li', { hasText: 'Abrir o canal da mesa' })
        if (await row.count()) { await row.click(); break }
        assert.ok(i < 40, 'the desk channel is offered')
        await page.keyboard.press('Escape')
        await page.waitForTimeout(250)
      }
      await page.waitForFunction(() => window.__tether.panelIds().some(p => p.startsWith('channel:')))
      return (await panes()).find(p => p.startsWith('channel:'))!
    }
    const channel = await openChannel()
    const chId = channel.slice('channel:'.length)
    await page.waitForFunction(id => (window.__tether.ext.channels.view(id)?.members.length ?? 0) === 2, chId)
    const members = (): Promise<string[]> => page.evaluate(id => window.__tether.ext.channels.view(id)!.members.map(m => m.name).sort(), chId)
    const before = await members()

    // ---- 1. a speech being written is the channel's draft: the tab closes and the reopened one has it ----
    const field = page.locator(`.ch-pane[data-channel="${chId}"] .ch-composer-slot textarea`).first()
    await field.fill('rascunho da pessoa')
    await waitUntil(() => inMap(channel), 20_000, 'the channel in the desk map')
    const kept = await close(channel)
    assert.deepEqual(kept.data, { state: 'forgotten' }, kept.text)
    assert.ok(!(await panes()).includes(channel))
    assert.equal(await openChannel(), channel)
    assert.equal(await field.inputValue(), 'rascunho da pessoa', 'the draft came back with the tab')
    await field.fill('')

    // ---- 2. the channel's tab, then a note with fresh text, each closed while another desk is in view ----
    const path = join(home, 'nota.md')
    writeFileSync(path, 'inicio\n')
    await page.evaluate(p => window.__tether.openNote(p), path)
    await page.waitForFunction(() => window.__tether.notes()[0]?.text.startsWith('inicio'))
    const note = await page.evaluate(() => window.__tether.notes()[0]!.id)
    await waitUntil(() => inMap(note), 20_000, 'the note in the desk map')
    await page.keyboard.press('Control+Shift+N')
    await page.waitForFunction(() => window.__tether.activeDesk() !== 'desk-1')
    const view = () => page.evaluate(() => [window.__tether.activeDesk(), window.__tether.activeId()])
    const seen = await view()
    const gone = await close(channel)
    assert.deepEqual(gone.data, { state: 'forgotten' }, gone.text)
    assert.deepEqual(await view(), seen, 'closing the channel moved nothing')
    assert.ok(!(await panes()).includes(channel))

    await page.evaluate(() => window.__tether.switchDesk('desk-1'))
    await page.locator(`[data-note-id="${note}"] .cm-content`).first().click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type('texto novo')
    await page.evaluate(d => window.__tether.switchDesk(d), seen[0]!)
    const now = await view()
    const closed = await close(note)
    assert.deepEqual(closed.data, { state: 'forgotten' }, closed.text)
    assert.equal(readFileSync(path, 'utf8').replaceAll('\r\n', '\n').trimEnd(), 'inicio\ntexto novo', 'on disk when the verb answers')
    assert.deepEqual(await view(), now, 'closing the note moved nothing')
    assert.ok(!(await panes()).includes(note))
    assert.equal(await page.locator('dialog[open]').count(), 0, 'no dialog')

    // ---- 3. the note comes back from the history; the channel is open with the same members ----
    await page.keyboard.press('Control+Shift+T')
    await page.waitForFunction(() => window.__tether.notes()[0]?.text.includes('texto novo'))
    assert.equal(await openChannel(), channel)
    await page.waitForFunction(id => window.__tether.ext.channels.view(id)?.loaded === true, chId)
    assert.equal(await page.evaluate(id => window.__tether.ext.channels.view(id)!.closed, chId), false)
    assert.deepEqual(await members(), before)
  } finally {
    contribution.channels = savedChannels
    if (app) await killElectron(app, root).catch(() => {})
    own.dispose()
    host.dispose?.()
    await door.delivery.flush().catch(() => {})
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    if (!process.env.TETHER_E2E_KEEP_HOME) await removeHome(home)
  }
})
