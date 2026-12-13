// The Hermes agent (extensions/hermes, src/agents/hermes.ts), an engine on the agent CLI kit: the exact launch plan (always
// `--cli`, the classic REPL that needs no Node; lazy installs off), the profiles, screen-read turns, MCP through the slot's own
// HERMES_MANAGED_DIR layer (the user's home never written), no skills, the doctor, and its place in the registries.
// The doctor first: it reaches the daemon index (and this extension) through the agent loader, as in every real host.
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { activate, checkHermesMcp, hermesAgent, hermesMcp } from '../../extensions/hermes/daemon.ts'
import { hermesUi } from '../../extensions/hermes/ui.ts'
import { manifest } from '../../extensions/hermes/manifest.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { mcpSlotConfig, resolveCliCommand } from '../../src/agents/cli-kit/index.ts'
import {
  ENV_HERMES_CMD,
  ENV_HERMES_MANAGED_DIR,
  ENV_HERMES_NO_LAZY_INSTALLS,
  HERMES_SYSTEM_MANAGED_DIR,
  HERMES_UNSAFE_ARG,
  hermesAdapter,
  hermesInstallerBinDirs,
  hermesInstallHint,
  hermesMcpConfig,
  hermesResolveSpec,
} from '../../src/agents/hermes.ts'
import { McpNameCollisionError } from '../../src/agents/mcp.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT } from '../../src/agents/types.ts'
import type { Binding, SlotMeta } from '../../src/core/event.ts'
import { canonicalDir } from '../../src/core/paths.ts'
import { createExecutor } from '../../src/exec/executor.ts'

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
  test('new session, profile hermes: command, args (--cli first), cwd and TETHER_* env exactly; no CLAUDE* vars, no HERMES_HOME; lazy installs off', async () => {
    const p = await withEnv({ [ENV_HERMES_CMD]: 'C:/Users/u/.local/bin/hermes.exe', CLAUDECODE_TEST_VAR: '1', HERMES_HOME: undefined, [ENV_HERMES_NO_LAZY_INSTALLS]: undefined, [ENV_HERMES_MANAGED_DIR]: undefined }, () =>
      Promise.resolve(hermesAdapter.plan({ slot: slot(dir), home: 'C:/th', extraArgs: ['explique o repo'], profile: { args: [], env: {} } })))
    assert.equal(p.command, 'C:/Users/u/.local/bin/hermes.exe')
    assert.deepEqual(p.args, ['--cli', '--model', 'nous/hermes-4', 'explique o repo'])
    assert.equal(p.cwd, await canonicalDir(dir))
    assert.equal(p.env[ENV_SLOT], 's1')
    assert.equal(p.env[ENV_AGENT], 'hermes')
    assert.equal(p.env[ENV_HOME], 'C:/th')
    assert.equal(p.env.CLAUDECODE_TEST_VAR, undefined)
    assert.equal(p.env.HERMES_HOME, undefined)
    assert.equal(p.env[ENV_HERMES_NO_LAZY_INSTALLS], '1')
    assert.equal(p.env[ENV_HERMES_MANAGED_DIR], undefined)
    assert.equal(p.mcpServers, undefined)
  })

  test('lazy installs: an inherited HERMES_DISABLE_LAZY_INSTALLS is kept, and a profile env may turn them back on', async () => {
    const inherited = await withEnv({ [ENV_HERMES_CMD]: 'hermes', [ENV_HERMES_NO_LAZY_INSTALLS]: '0' }, () =>
      Promise.resolve(hermesAdapter.plan({ slot: slot(dir), home: 'C:/th', extraArgs: [], profile: { args: [], env: {} } })))
    assert.equal(inherited.env[ENV_HERMES_NO_LAZY_INSTALLS], '0')
    const byProfile = await withEnv({ [ENV_HERMES_CMD]: 'hermes', [ENV_HERMES_NO_LAZY_INSTALLS]: undefined }, () =>
      Promise.resolve(hermesAdapter.plan({ slot: slot(dir), home: 'C:/th', extraArgs: [], profile: { args: [], env: { [ENV_HERMES_NO_LAZY_INSTALLS]: '0' } } })))
    assert.equal(byProfile.env[ENV_HERMES_NO_LAZY_INSTALLS], '0')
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

  test('the official installer puts hermes.exe in <HERMES_HOME>\\bin (default %LOCALAPPDATA%\\hermes\\bin): searched too', async () => {
    assert.deepEqual(hermesInstallerBinDirs({ LOCALAPPDATA: 'C:\\L' }, 'C:\\U'), [join('C:\\L', 'hermes', 'bin')])
    assert.deepEqual(hermesInstallerBinDirs({ HERMES_HOME: 'D:\\hh' }, 'C:\\U'), [join('D:\\hh', 'bin'), join('C:\\U', 'AppData', 'Local', 'hermes', 'bin')])
    const installerBin = hermesInstallerBinDirs()[0]!
    assert.ok(hermesResolveSpec.extraDirs!.includes(installerBin))
    const exe = join(installerBin, 'hermes.exe')
    const c = await resolveCliCommand(hermesResolveSpec, { PATH: 'C:\\Windows' }, { platform: 'win32', exists: async (p) => p === exe, readText: async () => undefined })
    assert.deepEqual(c, { command: exe, prefix: [], found: true, via: 'binary' })
  })
})

describe('hermes MCP: the slot\'s own HERMES_MANAGED_DIR layer over the user\'s config', () => {
  const tether = { type: 'http', url: 'http://localhost:4100/mcp/tether', headers: { Authorization: 'Bearer ${TETHER_MCP_TOKEN}' } }
  const bridge = { command: 'node', args: ['bridge.js'], env: { K: 'v' }, cwd: 'C:/x' }

  test('config.yaml (JSON, valid YAML) under mcp_servers: url+headers for HTTP, command/args/env for stdio, no type nor cwd', () => {
    assert.deepEqual(JSON.parse(hermesMcpConfig({ tether, bridge })), {
      mcp_servers: {
        tether: { url: 'http://localhost:4100/mcp/tether', headers: { Authorization: 'Bearer ${TETHER_MCP_TOKEN}' } },
        bridge: { command: 'node', args: ['bridge.js'], env: { K: 'v' } },
      },
    })
  })

  test('injection writes <TETHER_HOME>/mcp/hermes/<slot>/config.yaml, names the folder in HERMES_MANAGED_DIR, keeps HERMES_HOME, and leaves the user\'s home untouched', async () => {
    const th = join(dir, 'th')
    const userHome = join(dir, 'user-hermes')
    mkdirSync(userHome, { recursive: true })
    const userConfig = join(userHome, 'config.yaml')
    const userEnv = join(userHome, '.env')
    writeFileSync(userConfig, 'mcp_servers:\n  mine:\n    command: mine\n')
    writeFileSync(userEnv, 'FAKE_KEY=not-a-secret\n')
    const before = [userConfig, userEnv].map((f) => ({ text: readFileSync(f, 'utf8'), mtime: statSync(f).mtimeMs }))
    const A = join(dir, 'a.json')
    const B = join(dir, 'b.json')
    writeFileSync(A, JSON.stringify({ mcpServers: { tether } }))
    writeFileSync(B, JSON.stringify({ mcpServers: { bridge } }))

    const exec = createExecutor({ mode: 'inline' })
    const m = hermesMcp(mcpSlotConfig({ agent: 'hermes', deliver: { envDir: ENV_HERMES_MANAGED_DIR, file: 'config.yaml' }, render: hermesMcpConfig, http: true, exec }), async () => false)
    const plan = await withEnv({ [ENV_HERMES_CMD]: 'hermes', HERMES_HOME: userHome, [ENV_HERMES_MANAGED_DIR]: undefined }, () =>
      Promise.resolve(hermesAdapter.plan({ slot: slot(dir), home: th, extraArgs: [], profile: { args: [], env: {} } })))
    const two = await m.inject(await m.inject(plan, A, ['tether']), B, ['bridge'])

    const own = join(th, 'mcp', 'hermes', 's1')
    assert.equal(two.env[ENV_HERMES_MANAGED_DIR], own)
    assert.equal(two.env.HERMES_HOME, userHome)
    assert.deepEqual(two.args, plan.args)
    assert.deepEqual(two.mcpServers, { tether: A, bridge: B })
    assert.deepEqual(readdirSync(own), ['config.yaml'])
    assert.deepEqual(JSON.parse(readFileSync(join(own, 'config.yaml'), 'utf8')), JSON.parse(hermesMcpConfig({ tether, bridge })))
    assert.deepEqual([userConfig, userEnv].map((f) => ({ text: readFileSync(f, 'utf8'), mtime: statSync(f).mtimeMs })), before)
    assert.deepEqual(readdirSync(userHome).sort(), ['.env', 'config.yaml'])
    await assert.rejects(Promise.resolve(m.inject(two, join(dir, 'c.json'), ['bridge'])), McpNameCollisionError)
  })

  test('a managed scope the user already has (inherited HERMES_MANAGED_DIR, or /etc/hermes) is never hidden: the plan stays as it is', async () => {
    let wrote = 0
    const base = mcpSlotConfig({ agent: 'hermes', deliver: { envDir: ENV_HERMES_MANAGED_DIR, file: 'config.yaml' }, render: hermesMcpConfig, read: async () => JSON.stringify({ mcpServers: { tether } }), write: async () => { wrote++ } })
    const plan = { command: 'hermes', args: ['--cli'], cwd: dir, env: { TETHER_HOME: 'C:/th', TETHER_SLOT_ID: 's1', [ENV_HERMES_MANAGED_DIR]: 'C:/corp/hermes' } }
    assert.equal(await hermesMcp(base, async () => false).inject(plan, 'C:/a.json', ['tether']), plan)
    const noVar = { ...plan, env: { TETHER_HOME: 'C:/th', TETHER_SLOT_ID: 's1' } }
    const seen: string[] = []
    assert.equal(await hermesMcp(base, async (p) => { seen.push(p); return p === HERMES_SYSTEM_MANAGED_DIR }).inject(noVar, 'C:/a.json', ['tether']), noVar)
    assert.deepEqual(seen, [HERMES_SYSTEM_MANAGED_DIR])
    assert.equal(wrote, 0)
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

  test('MCP over HTTP through the managed layer; no skills (a list there would replace the user\'s), no channel', () => {
    assert.equal(hermesAgent.mcp!.http, true)
    assert.equal(hermesAgent.skills, undefined)
    assert.equal(hermesAgent.channel, undefined)
    assert.equal(hermesAgent.channelPlan, undefined)
  })

  test('doctor: the official installer as the install hint; the MCP check says per pane, or why not', () => {
    assert.equal(hermesInstallHint('win32'), 'no PowerShell: iex (irm https://hermes-agent.nousresearch.com/install.ps1)')
    assert.equal(hermesInstallHint('linux'), 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash')
    assert.equal(checkHermesMcp(undefined).level, 'OK')
    const off = checkHermesMcp('/etc/hermes')
    assert.equal(off.level, 'AVISO')
    assert.match(off.detail, /\/etc\/hermes/)
  })

  test('activate registers the agent, the two cliDoctor checks and the MCP check', () => {
    const agents: string[] = []
    let checks = 0
    const api = { agents: { register: (a: { name: string }) => { agents.push(a.name); return { dispose() {} } } }, doctor: { register: () => { checks++; return { dispose() {} } } } }
    const out = activate(api as unknown as Parameters<typeof activate>[0])
    assert.deepEqual(agents, ['hermes'])
    assert.equal(checks, 3)
    assert.equal(out.length, 4)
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
