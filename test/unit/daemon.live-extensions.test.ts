// Turning an extension on while tetherd runs (ExtensionManifest.live): what DaemonExtensionHost.activateLive activates and what
// it leaves for the next start, and `agents-reload` over an isolated daemon, a unique pipe and a home of its own: a hands pane
// is created with no restart. The hands of these tests is a node that waits; no real agent, no account.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { manifestProblems } from '../../app/shared/ext-manifest.ts'
import { chooseExtension, liveTurnOn, type ExtensionChoices } from '../../app/shared/ext-state.ts'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import type { ExtensionEntry, ExtensionManifest } from '../../extensions/types.ts'
import { DerivedAgentStore } from '../../src/agents/derived-store.ts'
import { handsAdapter } from '../../src/agents/hands.ts'
import { ledClaude } from '../../extensions/hands/daemon.ts'
import { AgentRegistry, agentRegistry } from '../../src/agents/registry.ts'
import { ProfileStore } from '../../src/core/profile.ts'
import { slotMetaPath } from '../../src/core/paths.ts'
import { UserSettings } from '../../src/core/user-settings.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { DaemonExtensionHost, type DaemonHostOptions } from '../../src/daemon/ext-host.ts'
import { agentsReloader } from '../../src/daemon/reload-agents.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { Recorder, removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

const NONE: ExtensionChoices = { enabled: [], disabled: [] }
const on = (...enabled: string[]): ExtensionChoices => ({ enabled, disabled: [] })

function hostOf(list: { id: string; live?: true; requires?: string[]; activate?: () => void; remote?: boolean }[], opts: Partial<DaemonHostOptions> = {}) {
  const calls: string[] = []
  const logs: string[] = []
  const extensions = list.map(({ id, live, requires, activate, remote }): ExtensionEntry<TetherDaemon> => ({
    manifest: { id, version: '0.0.1', displayName: id, hosts: ['daemon'], ...(live ? { live } : {}), ...(requires ? { requires } : {}), ...(remote ? { contributes: { remote: [{ id, use: 'direct' as const, title: id }] } } : {}) },
    activate: () => { calls.push(id); activate?.() },
  }))
  const host = new DaemonExtensionHost({ home: 'C:/unused', log: (m) => logs.push(m), agents: new AgentRegistry(), extensions, catalog: extensions.map((e) => e.manifest), product: { builtin: [], default: [], companions: {} }, ...opts })
  return { host, calls, logs }
}

describe('activateLive', () => {
  test('turns on what is marked and now on, in order; again does nothing; the rest waits for the next start', () => {
    const { host, calls } = hostOf([{ id: 'second', live: true, requires: ['first'] }, { id: 'first', live: true, remote: true }, { id: 'plain' }, { id: 'off', live: true }])
    host.activate()
    assert.deepEqual(calls, [])
    assert.deepEqual(host.activateLive(on('second', 'first', 'plain')), ['first', 'second'])
    assert.deepEqual(host.activateLive(on('second', 'first', 'plain')), [])
    assert.deepEqual(calls, ['first', 'second'])
    assert.deepEqual(host.activated, ['first', 'second'])
    assert.deepEqual(host.failed, [])
    assert.deepEqual(host.remoteCatalog.map((e) => e.id), ['first'], 'the remote app sees it too')
    assert.deepEqual(host.activateLive(NONE), [], 'turning off waits for the next start')
    assert.deepEqual(host.activated, ['first', 'second'])
  })

  test('a requirement that is off, or on only for the next start, leaves it out with no failure', () => {
    const { host, calls } = hostOf([{ id: 'base' }, { id: 'needs', live: true, requires: ['base'] }])
    host.activate()
    assert.deepEqual(host.activateLive(on('needs')), [])
    assert.deepEqual(host.activateLive(on('needs', 'base')), [], 'the base is not running here')
    assert.deepEqual([calls, host.failed], [[], []])
  })

  test('one that breaks is told, takes no other down, and is tried again', () => {
    let broken = true
    const { host } = hostOf([{ id: 'bad', live: true, activate: () => { if (broken) throw new Error('quebrou') } }, { id: 'good', live: true }])
    host.activate()
    assert.deepEqual(host.activateLive(on('bad', 'good')), ['good'])
    assert.deepEqual(host.failed, [{ id: 'bad', error: 'falhou ao ativar: quebrou' }])
    broken = false
    assert.deepEqual(host.activateLive(on('bad', 'good')), ['bad'])
    assert.deepEqual(host.failed, [])
  })

  test('one from outside never uses the mark: its manifest is refused, and the host ignores it anyway', () => {
    assert.ok(manifestProblems({ id: 'x-fora', live: true }).some((p) => p.field === 'live' && /próprio Tether/.test(p.cause)))
    const { host, calls } = hostOf([{ id: 'fora', live: true }], { external: new Set(['fora']) })
    host.activate()
    assert.deepEqual([host.activateLive(on('fora')), calls], [[], []])
  })
})

describe('the mark in the product', () => {
  test('only the hands and its conductor carry it; no main half, nothing declared that the window reads at its start', () => {
    const live: ExtensionManifest[] = manifests.filter((m) => m.live)
    assert.deepEqual(live.map((m) => m.id).sort(), ['conductor-hands', 'hands'])
    for (const m of live) {
      assert.ok(!m.hosts.includes('main'), m.id)
      assert.deepEqual(Object.keys(m.contributes ?? {}).filter((k) => k !== 'remote'), [], m.id)
    }
  })

  test('liveTurnOn: what the hands brings; empty when on; undefined for one that has to wait', () => {
    const turn = (choices: ExtensionChoices, id: string): string[] | undefined => liveTurnOn(manifests, choices, PRODUCT_EXTENSIONS, id)?.sort()
    assert.deepEqual(turn(NONE, 'hands'), ['conductor-hands', 'hands'])
    assert.deepEqual(turn({ enabled: [], disabled: ['hands'] }, 'hands'), ['conductor-hands', 'hands'], 'off on purpose')
    assert.deepEqual(turn({ enabled: [], disabled: ['for-agents'] }, 'hands'), ['hands'], 'the conductor stays blocked')
    assert.deepEqual(turn(chooseExtension(manifests, NONE, PRODUCT_EXTENSIONS, 'hands', true), 'hands'), [])
    assert.equal(turn(NONE, 'soul'), undefined)
    const wants = [...manifests, { id: 'fora', requires: ['hands'] }]
    assert.equal(liveTurnOn(wants, on('fora'), PRODUCT_EXTENSIONS, 'hands'), undefined, 'it would wake one that has to wait')
  })
})

test('agents-reload: tetherd learns the hands from settings.json and creates its pane, with no restart', async () => {
  const home = tempHome()
  const settingsFile = join(home, 'settings.json')
  const script = join(home, 'fake-hands.mjs')
  writeFileSync(script, 'setInterval(() => {}, 1000)\n')
  writeFileSync(settingsFile, '{ "extensions": { "enabled": [], "disabled": ["hands"] } }\n')
  const cmd = process.env.TETHER_HANDS_CMD
  process.env.TETHER_HANDS_CMD = `"${process.execPath}" "${script}"`
  const executor = createExecutor({ mode: 'inline' })
  const log = (): void => {}
  const settings = new UserSettings(home, executor, { TETHER_HOME: join(home, 'elsewhere') })
  const profiles = new ProfileStore(home, executor, log)
  const derived = new DerivedAgentStore(home, executor, agentRegistry, log)
  agentRegistry.markLoaded()
  // The two real ones; the other extensions of the index have servers and files of their own, and are not what is tested.
  const entries = daemonIndex.flatMap((e) => (['hands', 'conductor-hands'].includes(e.manifest.id) ? [e] : e.manifest.id === 'for-agents' ? [{ manifest: e.manifest, activate: () => {} }] : []))
  const extensions = new DaemonExtensionHost({ home, log, executor, extensions: entries, enabled: [], disabled: ['hands'], profileStore: profiles, settings })
  extensions.activate()
  await profiles.fresh()
  const daemon = await startDaemon({ home, pipe: uniquePipe(home), executor, profileStore: profiles, readyFallbackMs: 60_000, minAgentAgeMs: 0, reloadAgents: agentsReloader({ settings, extensions, profiles, derived }) })
  const c = await Recorder.connect(daemon.pipe)
  const args = ['-H', 'https://agentes.exemplo.com', '-a', 'sara']
  const create = () => c.client.request({ t: 'create', kind: 'hands', cwd: home, args, name: 'Sara', start: true })
  try {
    await assert.rejects(create(), /tipo inválido: hands/)
    assert.ok(!(await c.client.request({ t: 'profiles-list' })).profiles!.some((p) => p.agent === 'hands'))
    assert.ok(!(await c.client.request({ t: 'agents-reload' })).extActive!.includes('hands'), 'still off')

    writeFileSync(settingsFile, '{ "extensions": { "enabled": ["hands"], "disabled": [] } }\n')
    const active = (await c.client.request({ t: 'agents-reload' })).extActive!
    assert.ok(active.includes('hands') && active.includes('conductor-hands'))
    assert.ok((await c.client.request({ t: 'profiles-list' })).profiles!.some((p) => p.id === 'hands' && p.agent === 'hands'), 'its default profile')
    await assert.rejects(c.client.request({ t: 'create', kind: 'nada', cwd: home }), /hands/, 'the refusal names it among the choices')

    const { slot } = await create()
    assert.equal(slot!.kind, 'hands')
    assert.equal(slot!.name, 'Sara')
    assert.equal(slot!.status, 'starting')
    const meta = JSON.parse(readFileSync(slotMetaPath(home, slot!.slotId), 'utf8'))
    assert.deepEqual(meta.args, args, 'what the next starts and the resume use')

    // Resumed later: the recipe the hands reported finds the session, the pane's own args go after it.
    const plan = await handsAdapter.plan({
      slot: meta, home, extraArgs: [],
      resume: { v: 1, slotId: meta.slotId, agent: 'hands', sessionId: 's1', cwd: home, resume: { args: ['-H', args[1]!, '-a', 'sara', '-r', 's1'], cwd: home } } as never,
    })
    assert.deepEqual(plan.args.slice(-9), ['-H', args[1], '-a', 'sara', '-r', 's1', ...args].slice(-9))
    await c.client.request({ t: 'stop', slotId: slot!.slotId })

    // Claude Code conducted by the same agent (led-claude) came with the hands: no profile, who conducts in the pane's own args.
    const led = (await c.client.request({ t: 'create', kind: 'led-claude', cwd: home, args, name: 'Sara', start: true })).slot!
    assert.equal(led.kind, 'led-claude')
    assert.ok(!(await c.client.request({ t: 'profiles-list' })).profiles!.some((p) => p.agent === 'led-claude'))
    const ledMeta = JSON.parse(readFileSync(slotMetaPath(home, led.slotId), 'utf8'))
    assert.deepEqual(ledMeta.args, args)
    // What a restarted tetherd has is this file and the binding: the line still names the agent.
    const back = await ledClaude.adapter.plan({ slot: ledMeta, home, extraArgs: [], resume: { slotId: led.slotId, agent: 'led-claude', sessionId: 's2', cwd: home } as never })
    const at = back.args.indexOf('-H')
    assert.deepEqual(back.args.slice(at, at + 7), [...args, 'launch', 'claude', '--'])
    assert.deepEqual(back.args.slice(-2), ['--resume', 's2'])
    await c.client.request({ t: 'stop', slotId: led.slotId })
  } finally {
    c.close()
    await daemon.close()
    extensions.dispose()
    derived.stop()
    await executor.close()
    if (cmd === undefined) delete process.env.TETHER_HANDS_CMD; else process.env.TETHER_HANDS_CMD = cmd
    await removeHome(home)
  }
})
