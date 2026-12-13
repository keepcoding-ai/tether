// The CodeWhale agent (extensions/codewhale, src/agents/codewhale.ts), the first engine on the agent CLI kit: the exact launch
// plan, the profiles, screen-read turns, MCP through one slot file named by env vars (never `--config`, which replaces the
// user's config.toml), skills through `skills_dir`'s env vars, the doctor, and its place in the registries.
// The doctor first: it reaches the daemon index (and this extension) through the agent loader, as in every real host.
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { codewhaleAgent, codewhaleMcp, activate } from '../../extensions/codewhale/daemon.ts'
import { codewhaleUi } from '../../extensions/codewhale/ui.ts'
import { manifest } from '../../extensions/codewhale/manifest.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { npmShimScript, resolveCliCommand } from '../../src/agents/cli-kit/index.ts'
import { CODEWHALE_UNSAFE_ARG, codewhaleAdapter, codewhaleResolveSpec, ENV_CODEWHALE_CMD } from '../../src/agents/codewhale.ts'
import { mcpSlotConfig } from '../../src/agents/cli-kit/mcp.ts'
import { McpNameCollisionError } from '../../src/agents/mcp.ts'
import type { SkillBundle } from '../../src/agents/skills.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT, type LaunchPlan } from '../../src/agents/types.ts'
import type { Binding, SlotMeta } from '../../src/core/event.ts'
import { canonicalDir } from '../../src/core/paths.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { loadSkills, skillsVersion } from '../../src/exec/ops-agents.ts'

let dir: string
before(() => { dir = mkdtempSync(join(tmpdir(), 'tether-codewhale-')) })
after(() => { rmSync(dir, { recursive: true, force: true }) })

const slot = (cwd: string): SlotMeta => ({ v: 1, slotId: 's1', agent: 'codewhale', cwd, args: ['--model', 'deepseek-chat'], createdAt: '2026-12-12T00:00:00Z' })

/** Runs `fn` with process.env patched (undefined deletes), restoring it after. */
async function withEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(patch).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  try { return await fn() } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
}

describe('codewhale launch plan', () => {
  test('new session, profile codewhale: command, args, cwd and TETHER_* env exactly; no CLAUDE* vars', async () => {
    const p = await withEnv({ [ENV_CODEWHALE_CMD]: 'node C:/pkg/codewhale/bin/codewhale.js', CLAUDECODE_TEST_VAR: '1' }, () =>
      Promise.resolve(codewhaleAdapter.plan({ slot: slot(dir), home: 'C:/th', extraArgs: ['explique o repo'], profile: { args: [], env: {} } })))
    assert.equal(p.command, 'node')
    assert.deepEqual(p.args, ['C:/pkg/codewhale/bin/codewhale.js', '--model', 'deepseek-chat', 'explique o repo'])
    assert.equal(p.cwd, await canonicalDir(dir))
    assert.equal(p.env[ENV_SLOT], 's1')
    assert.equal(p.env[ENV_AGENT], 'codewhale')
    assert.equal(p.env[ENV_HOME], 'C:/th')
    assert.equal(p.env.CLAUDECODE_TEST_VAR, undefined)
    assert.equal(p.mcpServers, undefined)
  })

  test('profile codewhale-dev: --full-access before the slot args; profile env on top', async () => {
    const p = await withEnv({ [ENV_CODEWHALE_CMD]: 'C:/bin/codewhale.exe' }, () =>
      Promise.resolve(codewhaleAdapter.plan({ slot: slot(dir), home: 'C:/th', extraArgs: [], profile: { args: [CODEWHALE_UNSAFE_ARG], env: { DEEPSEEK_MODEL: 'm' } } })))
    assert.equal(p.command, 'C:/bin/codewhale.exe')
    assert.deepEqual(p.args, ['--full-access', '--model', 'deepseek-chat'])
    assert.equal(p.env.DEEPSEEK_MODEL, 'm')
  })

  test('a binding is resumed with --resume <id> in its folder (the slot never writes one by itself)', async () => {
    const other = join(dir, 'other')
    mkdirSync(other, { recursive: true })
    const binding = { sessionId: 'abc123', cwd: other, title: 'minha sessão' } as Binding
    const p = await withEnv({ [ENV_CODEWHALE_CMD]: 'cw' }, () =>
      Promise.resolve(codewhaleAdapter.plan({ slot: slot(dir), home: 'C:/th', resume: binding, extraArgs: [], profile: { args: [CODEWHALE_UNSAFE_ARG], env: {} } })))
    assert.deepEqual(p.args, ['--full-access', '--resume', 'abc123', '--model', 'deepseek-chat'])
    assert.equal(p.cwd, await canonicalDir(other))
    assert.equal(codewhaleAdapter.resumes, false)
    assert.equal(await codewhaleAdapter.sessionExists(binding), 'unknown')
    assert.equal(await codewhaleAdapter.title(binding), 'minha sessão')
  })

  test('the npm shim npm writes for codewhale resolves to node + its bin script', async () => {
    const shim = '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\codewhale\\bin\\codewhale.js" %*\r\n'
    assert.equal(npmShimScript(shim), 'node_modules/codewhale/bin/codewhale.js')
    const files: Record<string, string> = {
      'C:\\npm\\codewhale.cmd': shim,
      'C:\\npm\\node_modules\\codewhale\\bin\\codewhale.js': '',
    }
    const c = await resolveCliCommand(codewhaleResolveSpec, { PATH: 'C:\\npm' }, { platform: 'win32', home: 'C:\\Users\\u', exists: async (p) => p in files, readText: async (p) => files[p] })
    assert.deepEqual(c, { command: 'node', prefix: ['C:\\npm\\node_modules\\codewhale\\bin\\codewhale.js'], found: true, via: 'npm-shim' })
  })
})

describe('codewhale contribution', () => {
  test('profiles codewhale and codewhale-dev, screen-read turns, reserved resume flags, TETHER_CODEWHALE_ARGS', () => {
    assert.equal(codewhaleAgent.name, 'codewhale')
    assert.deepEqual(codewhaleAgent.defaultProfiles({}, 'win32'), [
      { id: 'codewhale', name: 'CodeWhale', agent: 'codewhale', args: [], default: true },
      { id: 'codewhale-dev', name: 'CodeWhale modo dev', agent: 'codewhale', args: ['--full-access'] },
    ])
    assert.deepEqual(codewhaleAgent.attention, { idle: true, bel: true })
    assert.deepEqual(codewhaleAgent.typing!.submit('oi').map((c) => c.waitMs), [undefined, 300])
    assert.deepEqual(codewhaleAgent.typing!.submit('a\nb').map((c) => c.waitMs), [undefined, 400])
    assert.deepEqual(Object.keys(codewhaleAgent.reservedArgs).sort(), ['--resume', '--session-id', '-r'])
    assert.equal(codewhaleAgent.envArgsVar, 'TETHER_CODEWHALE_ARGS')
    assert.equal(codewhaleAgent.mcp!.http, undefined)
    assert.equal(codewhaleAgent.channel, undefined)
  })

  test('MCP: one slot file named by CODEWHALE_MCP_CONFIG and DEEPSEEK_MCP_CONFIG; no --config; collisions refused', async () => {
    const A = 'C:/h/a.json'
    const B = 'C:/h/b.json'
    const files: Record<string, unknown> = {
      [A]: { mcpServers: { tether: { command: 'node', args: ['door.js'], env: { K: 'v' } } } },
      [B]: { mcpServers: { bridge: { command: 'node', args: ['bridge.js'] } } },
    }
    const writes: Record<string, string> = {}
    const m = codewhaleMcp(mcpSlotConfig({ agent: 'codewhale', deliver: { env: 'CODEWHALE_MCP_CONFIG' }, read: async (f) => JSON.stringify(files[f]), write: async (f, t) => { writes[f.replace(/\\/g, '/')] = t } }))
    const base: LaunchPlan = { command: 'node', args: ['cw.js', '--model', 'x'], cwd: '.', env: { [ENV_HOME]: 'C:/th', [ENV_SLOT]: 's1' } }
    const two = await m.inject(await m.inject(base, A, ['tether']), B, ['bridge'])
    const file = 'C:/th/mcp/codewhale/s1.json'
    assert.deepEqual(two.args, base.args)
    assert.equal(two.env.CODEWHALE_MCP_CONFIG!.replace(/\\/g, '/'), file)
    assert.equal(two.env.DEEPSEEK_MCP_CONFIG, two.env.CODEWHALE_MCP_CONFIG)
    assert.deepEqual(JSON.parse(writes[file]!), { mcpServers: { tether: { command: 'node', args: ['door.js'], env: { K: 'v' } }, bridge: { command: 'node', args: ['bridge.js'] } } })
    assert.deepEqual(two.mcpServers, { tether: A, bridge: B })
    await assert.rejects(Promise.resolve(m.inject(two, 'C:/h/c.json', ['bridge'])), McpNameCollisionError)
  })

  test('skills: the SKILL.md folders under <home>/skills/codewhale/skills, named by both skills_dir env vars', async () => {
    const lib = join(dir, 'lib')
    for (const [name, extra] of [['todo', ''], ['only-claude', 'agents: claude\n']] as const) {
      mkdirSync(join(lib, name), { recursive: true })
      writeFileSync(join(lib, name, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n${extra}---\n\nbody\n`)
    }
    const skills = loadSkills(lib)
    const bundle: SkillBundle = { skills, home: join(dir, 'home'), version: skillsVersion(skills), exec: createExecutor({ mode: 'inline' }) }
    const base: LaunchPlan = { command: 'node', args: ['cw.js'], cwd: '.', env: {} }
    const out = await codewhaleAgent.skills!.inject(base, bundle)
    const skillsDir = join(bundle.home, 'skills', 'codewhale', 'skills')
    assert.equal(out.env.CODEWHALE_SKILLS_DIR, skillsDir)
    assert.equal(out.env.DEEPSEEK_SKILLS_DIR, skillsDir)
    assert.deepEqual(out.args, base.args)
    assert.ok(existsSync(join(skillsDir, 'todo', 'SKILL.md')))
    assert.ok(!existsSync(join(skillsDir, 'only-claude')))
    assert.match(readFileSync(join(skillsDir, 'todo', 'SKILL.md'), 'utf8'), /name: todo/)
  })

  test('activate registers the agent and the two cliDoctor checks', () => {
    const agents: string[] = []
    let checks = 0
    const api = { agents: { register: (a: { name: string }) => { agents.push(a.name); return { dispose() {} } } }, doctor: { register: () => { checks++; return { dispose() {} } } } }
    const out = activate(api as unknown as Parameters<typeof activate>[0])
    assert.deepEqual(agents, ['codewhale'])
    assert.equal(checks, 2)
    assert.equal(out.length, 3)
  })

  test('registered in the daemon index after codex, in the catalog, with its AgentUi', () => {
    const ids = daemonIndex.map((e) => e.manifest.id)
    assert.equal(ids.indexOf('codewhale'), ids.indexOf('codex') + 1)
    assert.ok(manifests.includes(manifest))
    assert.deepEqual(manifest.hosts, ['renderer', 'daemon'])
    assert.equal(codewhaleUi.name, 'codewhale')
    assert.equal(codewhaleUi.label, 'CodeWhale')
  })
})
