// The Hermes agent (extensions/hermes, src/agents/hermes.ts), an engine on the agent CLI kit: the exact launch plan (always
// `--cli`, the classic REPL that needs no Node), the profiles, screen-read turns, no MCP and no skills (hermes takes both only
// from the config.yaml of its home, which the tether never writes), the doctor, and its place in the registries.
// The doctor first: it reaches the daemon index (and this extension) through the agent loader, as in every real host.
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { activate, hermesAgent } from '../../extensions/hermes/daemon.ts'
import { hermesUi } from '../../extensions/hermes/ui.ts'
import { manifest } from '../../extensions/hermes/manifest.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { resolveCliCommand } from '../../src/agents/cli-kit/index.ts'
import { ENV_HERMES_CMD, HERMES_UNSAFE_ARG, hermesAdapter, hermesResolveSpec } from '../../src/agents/hermes.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT } from '../../src/agents/types.ts'
import type { Binding, SlotMeta } from '../../src/core/event.ts'
import { canonicalDir } from '../../src/core/paths.ts'

let dir: string
before(() => { dir = mkdtempSync(join(tmpdir(), 'tether-hermes-')) })
after(() => { rmSync(dir, { recursive: true, force: true }) })

const slot = (cwd: string): SlotMeta => ({ v: 1, slotId: 's1', agent: 'hermes', cwd, args: ['--model', 'nous/hermes-4'], createdAt: '2026-12-12T00:00:00Z' })

/** Runs `fn` with process.env patched (undefined deletes), restoring it after. */
async function withEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(patch).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  try { return await fn() } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
}

describe('hermes launch plan', () => {
  test('new session, profile hermes: command, args (--cli first), cwd and TETHER_* env exactly; no CLAUDE* vars, no HERMES_HOME', async () => {
    const p = await withEnv({ [ENV_HERMES_CMD]: 'C:/Users/u/.local/bin/hermes.exe', CLAUDECODE_TEST_VAR: '1', HERMES_HOME: undefined }, () =>
      Promise.resolve(hermesAdapter.plan({ slot: slot(dir), home: 'C:/th', extraArgs: ['explique o repo'], profile: { args: [], env: {} } })))
    assert.equal(p.command, 'C:/Users/u/.local/bin/hermes.exe')
    assert.deepEqual(p.args, ['--cli', '--model', 'nous/hermes-4', 'explique o repo'])
    assert.equal(p.cwd, await canonicalDir(dir))
    assert.equal(p.env[ENV_SLOT], 's1')
    assert.equal(p.env[ENV_AGENT], 'hermes')
    assert.equal(p.env[ENV_HOME], 'C:/th')
    assert.equal(p.env.CLAUDECODE_TEST_VAR, undefined)
    assert.equal(p.env.HERMES_HOME, undefined)
    assert.equal(p.mcpServers, undefined)
  })

  test('profile hermes-dev: --yolo after --cli and before the slot args; profile env on top', async () => {
    const p = await withEnv({ [ENV_HERMES_CMD]: 'hermes' }, () =>
      Promise.resolve(hermesAdapter.plan({ slot: slot(dir), home: 'C:/th', extraArgs: [], profile: { args: [HERMES_UNSAFE_ARG], env: { HERMES_X: 'm' } } })))
    assert.equal(p.command, 'hermes')
    assert.deepEqual(p.args, ['--cli', '--yolo', '--model', 'nous/hermes-4'])
    assert.equal(p.env.HERMES_X, 'm')
  })

  test('a binding is resumed with --resume <id> in its folder (the slot never writes one by itself)', async () => {
    const other = join(dir, 'other')
    mkdirSync(other, { recursive: true })
    const binding = { sessionId: '20261212_abc', cwd: other, title: 'minha sessão' } as Binding
    const p = await withEnv({ [ENV_HERMES_CMD]: 'hermes' }, () =>
      Promise.resolve(hermesAdapter.plan({ slot: slot(dir), home: 'C:/th', resume: binding, extraArgs: [], profile: { args: [HERMES_UNSAFE_ARG], env: {} } })))
    assert.deepEqual(p.args, ['--cli', '--yolo', '--resume', '20261212_abc', '--model', 'nous/hermes-4'])
    assert.equal(p.cwd, await canonicalDir(other))
    assert.equal(hermesAdapter.resumes, false)
    assert.equal(await hermesAdapter.sessionExists(binding), 'unknown')
    assert.equal(await hermesAdapter.title(binding), 'minha sessão')
  })

  test('uv puts hermes.exe in ~/.local/bin: found there even when PATH lacks it', async () => {
    const exe = join(hermesResolveSpec.extraDirs![0]!, 'hermes.exe')
    const c = await resolveCliCommand(hermesResolveSpec, { PATH: 'C:\\Windows' }, { platform: 'win32', exists: async (p) => p === exe, readText: async () => undefined })
    assert.deepEqual(c, { command: exe, prefix: [], found: true, via: 'binary' })
  })
})

describe('hermes contribution', () => {
  test('profiles hermes and hermes-dev, screen-read turns, reserved resume flags, TETHER_HERMES_ARGS', () => {
    assert.equal(hermesAgent.name, 'hermes')
    assert.deepEqual(hermesAgent.defaultProfiles({}, 'win32'), [
      { id: 'hermes', name: 'Hermes', agent: 'hermes', args: [], default: true },
      { id: 'hermes-dev', name: 'Hermes modo dev', agent: 'hermes', args: ['--yolo'] },
    ])
    assert.deepEqual(hermesAgent.attention, { idle: true, bel: true })
    assert.deepEqual(hermesAgent.typing!.submit('oi').map((c) => c.data), ['oi', '\r'])
    assert.deepEqual(Object.keys(hermesAgent.reservedArgs).sort(), ['--continue', '--resume', '-c', '-r'])
    assert.equal(hermesAgent.envArgsVar, 'TETHER_HERMES_ARGS')
  })

  test('no MCP, no skills, no channel: hermes takes them only from its home config.yaml, which the tether leaves alone', () => {
    assert.equal(hermesAgent.mcp, undefined)
    assert.equal(hermesAgent.skills, undefined)
    assert.equal(hermesAgent.channel, undefined)
    assert.equal(hermesAgent.channelPlan, undefined)
  })

  test('activate registers the agent and the two cliDoctor checks', () => {
    const agents: string[] = []
    let checks = 0
    const api = { agents: { register: (a: { name: string }) => { agents.push(a.name); return { dispose() {} } } }, doctor: { register: () => { checks++; return { dispose() {} } } } }
    const out = activate(api as unknown as Parameters<typeof activate>[0])
    assert.deepEqual(agents, ['hermes'])
    assert.equal(checks, 2)
    assert.equal(out.length, 3)
  })

  test('registered in the daemon index after codewhale, in the catalog, with its AgentUi', () => {
    const ids = daemonIndex.map((e) => e.manifest.id)
    assert.equal(ids.indexOf('hermes'), ids.indexOf('codewhale') + 1)
    assert.ok(manifests.includes(manifest))
    assert.deepEqual(manifest.hosts, ['renderer', 'daemon'])
    assert.equal(hermesUi.name, 'hermes')
    assert.equal(hermesUi.label, 'Hermes')
  })
})
