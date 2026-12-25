// E2E of the default desk with a target that has NO quick view (an issue link): a tetherd in this process on a private home and
// pipe with the real channels and issues daemon sides, the real app on the same pipe, hidden window. Nothing touches the person's
// tether, no LLM. With another desk on the screen, a plain click on the link opens no card: the issue's tab is born straight in
// the default desk, in front there, and the person stays where she is.
// Run alone: node --test test/e2e/app.link-default-desk.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { manifest as forAgents, EXT_ID as FOR_AGENTS_ID } from '../../extensions/for-agents/manifest.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import * as channels from '../../extensions/channels/daemon.ts'
import * as issues from '../../extensions/issues/daemon.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import '../../src/agents/load.ts'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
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
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  switchDesk(id: string): void
  deskOf(id: string): string | undefined
  panelIds(): string[]
  ext: { channels: { run(id: string, arg?: unknown): void } }
}
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const SHOTS = process.env.LINK_PREVIEW_SHOTS_DIR
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))

test('default desk: a link with no quick view is born straight there', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  // One stand-in agent (no LLM) in a pane, as the other issue tests have: the daemon sides start with a live slot.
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
  const own = new DisposableStore()
  const entries: ExtensionEntry<TetherDaemon>[] = [
    { manifest: forAgents, activate: api => wire(api).disposables },
    { manifest: channels.manifest, activate: api => channels.activate(api) },
    { manifest: issues.manifest, activate: api => issues.activate(api) },
  ]
  const host = new DaemonExtensionHost({ home, enabled: ['issues'], log: m => logs.push(m), door, extensions: entries, profileStore: { profiles: () => profiles } })
  host.activate()
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door, transformPlan: host.transformPlan, onSlot: host.emitSlot, log: m => logs.push(m) })
  await door.releaseInactive(host.activated)
  host.emitStarted()
  const api = door.apiFor(FOR_AGENTS_ID, own)

  let app: ElectronApplication | undefined
  try {
    const dona = (await api.slots.create({ kind: 'claude', cwd: home, name: 'dona', desk: 'desk-1' })).slotId
    await waitUntil(() => api.slots.get(dona)?.status === 'running' && api.slots.readScreen(dona).data.includes('READY'), 30_000, 'dona running')
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
    env.TETHER_PIPE = pipe
    env.TETHER_HOME = home
    env.TETHER_E2E_HIDDEN = '1'
    delete env.NODE_TEST_CONTEXT
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page: Page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => console.error(`renderer error: ${e.stack ?? e.message}`))
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1366, 768))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function')
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), dona)

    const req = async <T = any>(ext: string, name: string, args: unknown): Promise<T> => {
      const r = await page.evaluate(([e, n, a]) => window.tether.request({ t: 'ext-request', ext: e, name: n, args: a }), [ext, name, args] as const)
      if (r?.result === undefined) throw new Error(`request ${ext}.${name} answered no result: ${JSON.stringify(r).slice(0, 400)}`)
      return r.result as T
    }
    const issue = (await req<{ summary: { id: string; number: number } }>('issues', 'create', { title: 'Sem visão rápida' })).summary
    const channel = (await req<{ channel: { id: string } }>('channels', 'create', { name: 'links' })).channel.id
    const address = `tether://issue/${issue.id}`
    const seq = (await req<{ line: { seq: number } }>('channels', 'say', { channel, text: `veja ${address} agora` })).line.seq

    const desk = await page.evaluate(() => window.__tether.activeDesk())
    await page.evaluate(i => window.__tether.ext.channels.run('channels.open', { channel: i }), channel)
    const pane = page.locator(`.ch-pane[data-channel="${channel}"]`)
    await pane.waitFor({ state: 'visible' })
    const chosen = await page.evaluate(d => window.__tether.createDesk('after', d), desk)
    await page.evaluate(d => window.__tether.switchDesk(d), desk)
    await page.locator(`.seg[data-desk="${chosen}"]:visible`).click({ button: 'right' })
    await page.locator('#ctx-menu li', { hasText: 'Mesa padrão' }).click()
    await page.waitForFunction(() => document.getElementById('ctx-menu') === null)
    await pane.waitFor({ state: 'visible' })

    const link = pane.locator(`.ch-msg[data-seq="${seq}"] .is-quote button.is-cite`)
    await link.waitFor()
    assert.equal(await page.evaluate(() => window.__tether.panelIds().some(p => p.startsWith('issue'))), false, 'no issue tab yet')
    await link.click()
    await page.waitForFunction(d => window.__tether.panelIds().some(p => p.startsWith('issue') && window.__tether.deskOf(p) === d), chosen)
    assert.notEqual(await page.evaluate(() => document.getElementById('peek')?.dataset.open), 'true', 'no card')
    assert.equal(await page.evaluate(() => window.__tether.activeDesk()), desk, 'the person stays where she is')
    if (SHOTS) {
      await page.mouse.move(5, 5)
      await page.screenshot({ path: join(SHOTS, 'sem-visao-rapida-onde-ela-esta.png') })
      await page.evaluate(d => window.__tether.switchDesk(d), chosen)
      await page.locator('.is-pane:visible').first().waitFor()
      await page.screenshot({ path: join(SHOTS, 'sem-visao-rapida-na-mesa-padrao.png') })
    }
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    contribution.channels = savedChannels
    own.dispose()
    host.dispose?.()
    await door.delivery.flush().catch(() => {})
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    await removeHome(home)
  }
})
