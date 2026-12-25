// E2E of the window closed to the tray: a tetherd in this process on a private home and pipe (for-agents and channels daemon
// sides, fake agents, no LLM) and the real app, hidden window. With the window closed, "agents give-desk" asks the app for a
// desk (`create-agent-desk`): the renderer, which is only hidden, makes it and answers; the window opened again shows it.
// Run alone (the build is remade).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { writeFileSync } from 'node:fs'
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

type Hooks = {
  activeDesk(): string
  layout(): { desks: { id: string; name?: string }[] }
  deskOf(id: string): string | undefined
}
declare const window: { __tether: Hooks; __samePage?: boolean }
type G = { __tetherTray: { windowOpen(): boolean; hasTray(): boolean; open(): Promise<void> } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  Object.assign(env, { TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_E2E_HIDDEN: '1', TETHER_TRAY: '1' })
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('closing to the tray: the daemon still gets a desk from the app, and it is there when the window opens', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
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
    home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, panelHost: false, adapters: { claude: fake }, channelOf: () => undefined, door,
    transformPlan: host.transformPlan, onSlot: host.emitSlot, log: m => logs.push(m),
  })
  await door.releaseInactive(host.activated)
  host.emitStarted()
  const api = door.apiFor(FOR_AGENTS_ID, own)

  let app: ElectronApplication | undefined
  try {
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ trayNoticeShown: true })) // no first-close notice in the way
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    const A = await page.evaluate(() => window.__tether.activeDesk())
    await waitUntil(() => api.desks.map()?.desks.some(d => d.id === A) === true, 20_000, 'the desk in the map')
    const create = async (name: string): Promise<string> => {
      const id = (await api.slots.create({ kind: 'claude', cwd: home, name, desk: A })).slotId
      await waitUntil(() => api.slots.get(id)?.status === 'running', 30_000, `${name} running`)
      await page.waitForFunction(([id, d]) => window.__tether.deskOf(id) === d, [id, A] as const)
      return id
    }
    const owner = await create('dona')
    const worker = await create('obreira')
    await api.objects.set('desk', A, 'owner', { owner, since: new Date().toISOString(), givenBy: 'user' })
    await waitUntil(() => api.desks.deskOf(worker)?.id === A, 20_000, 'the pane in the map')

    // ---- close to the tray ----
    await page.evaluate(() => { window.__samePage = true })
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.close() })
    const open = (): Promise<boolean> => app!.evaluate(() => (globalThis as unknown as G).__tetherTray.windowOpen())
    for (let i = 0; i < 100 && await open(); i++) await new Promise(next => setTimeout(next, 50))
    assert.equal(await open(), false, 'the window is closed to the tray')
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, 'hidden, not destroyed')

    // ---- the daemon asks the app for a desk, window closed ----
    const before = api.desks.map()!.desks.length
    const r = await door.verbs.run(door.verbs.find('agents', 'give-desk')!, { slotId: owner, state: api.slots.get(owner)!, via: 'mcp', proven: true }, { to: worker })
    const desk = (r.data as { desk?: { id: string; name: string } }).desk
    assert.ok(desk, r.text)
    assert.equal(api.desks.map()!.desks.length, before + 1)
    assert.equal(api.objects.get<{ owner: string }>('desk', desk.id, 'owner')?.owner, worker)
    assert.equal(await open(), false, 'the window stayed closed')

    // ---- open again: the same page, with the desk ----
    await app.evaluate(() => (globalThis as unknown as G).__tetherTray.open())
    assert.equal(await open(), true)
    assert.equal(await page.evaluate(() => window.__samePage), true, 'the renderer was never destroyed')
    assert.equal(await page.evaluate(id => window.__tether.layout().desks.find(d => d.id === id)?.name, desk.id), desk.name)
  } finally {
    contribution.channels = savedChannels
    if (app) await killElectron(app, root).catch(() => {})
    own.dispose()
    host.dispose?.()
    await door.delivery.flush().catch(() => {})
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    await removeHome(home)
  }
})
