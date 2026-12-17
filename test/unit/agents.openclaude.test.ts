// OpenClaude (extensions/openclaude) on the claude engine's factory (src/agents/claude-like.ts, claude-like-agent.ts): its exact
// launch plan (config dir variable, the provider's CLAUDE_CODE_USE_* kept, the npm shim's script first), skills and the door's
// channel after that script, --bare reserved, the doctor and its place in the registries. And the factory used by claude:
// the same plan, settings and contribution as before the factory.
// The doctor first: it reaches the daemon index (and this extension) through the agent loader, as in every real host.
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import {
  activate, checkOpenclaudeConductor, checkOpenclaudeNode, ENV_OPENCLAUDE_CMD, OPENCLAUDE_INSTALL_HINT, OPENCLAUDE_SPEC,
  openclaudeAdapter, openclaudeAgent, openclaudeDoctor, openclaudeResolveSpec,
} from '../../extensions/openclaude/daemon.ts'
import { manifest } from '../../extensions/openclaude/manifest.ts'
import { openclaudeUi } from '../../extensions/openclaude/ui.ts'
import { claudeAgent } from '../../extensions/claude/daemon.ts'
import { claudeConductor, openclaudeConductor } from '../../extensions/conductor-claude/conductor.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import { CLAUDE, claudeAdapter, hookSettings } from '../../src/agents/claude.ts'
import { findTranscript } from '../../src/agents/claude-sync.ts'
import { statusLineArgs } from '../../src/agents/claude-like.ts'
import { resolveCliCommand } from '../../src/agents/cli-kit/index.ts'
import { CLAUDE_RESERVED_ARGS, DEV_CHANNELS_CONFIRM } from '../../src/agents/claude-like-agent.ts'
import { UNSAFE_ARG } from '../../src/core/profile.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT, type LaunchPlan } from '../../src/agents/types.ts'
import type { Binding, SlotMeta } from '../../src/core/event.ts'
import { canonicalDir } from '../../src/core/paths.ts'
import { createExecutor } from '../../src/exec/executor.ts'
// @ts-expect-error -- plain ESM script without types
import { agentOf, toEvent } from '../../src/report/claude-hook.mjs'
// @ts-expect-error -- plain ESM script without types
import { CLAUDE_DIRS, dirsOf } from '../../src/report/claude-statusline.mjs'

let dir: string
let home: string
let project: string
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'tether-openclaude-'))
  home = join(dir, 'th')
  project = join(dir, 'project')
  mkdirSync(project, { recursive: true })
})
after(() => { rmSync(dir, { recursive: true, force: true }) })

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const exec = createExecutor({ mode: 'inline' })
const slot = (agent: string, cwd: string): SlotMeta => ({ v: 1, slotId: 's1', agent, cwd, args: ['--model', 'x'], createdAt: '2026-12-13T00:00:00Z' })

/** Runs `fn` with process.env patched (undefined deletes), restoring it after. */
async function withEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(patch).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  try { return await fn() } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
}

const PROVIDER_ENV = {
  CLAUDE_CODE_USE_OPENAI: '1',
  CLAUDE_CODE_USE_GEMINI: '1',
  CLAUDE_CODE_DEFAULT_STARTUP_PROVIDER: 'ollama', // variable names: secret-guard:allow
  CLAUDE_CODE_PROVIDER_PROFILE_ENV_APPLIED: '1',
  CLAUDECODE: '1',
  CLAUDE_CODE_ENTRYPOINT: 'cli',
  CLAUDE_CONFIG_DIR: 'C:/claude-account',
  OPENAI_MODEL: 'qwen',
}

const planOf = (patch: Record<string, string | undefined>, extra: Partial<Parameters<typeof openclaudeAdapter.plan>[0]> = {}) =>
  withEnv(patch, () => Promise.resolve(openclaudeAdapter.plan({ slot: slot('openclaude', project), home, extraArgs: [], profile: { args: [], env: {} }, exec, ...extra })))

describe('openclaude launch plan', () => {
  test('profile openclaude: --settings of its own, a new session id, the slot args; TETHER_* env; the provider variables kept, the rest of CLAUDE* stripped', async () => {
    const p = await planOf({ [ENV_OPENCLAUDE_CMD]: 'C:/bin/openclaude.exe', ...PROVIDER_ENV }, { extraArgs: ['--effort', 'high'] })
    assert.equal(p.command, 'C:/bin/openclaude.exe')
    assert.equal(p.args.length, 8)
    assert.deepEqual([p.args[0], p.args[1], p.args[2]], ['--settings', join(home, 'openclaude-settings.json'), '--session-id'])
    assert.match(p.args[3]!, UUID)
    assert.deepEqual(p.args.slice(4), ['--model', 'x', '--effort', 'high'])
    assert.equal(p.cwd, await canonicalDir(project))
    assert.equal(p.env[ENV_SLOT], 's1')
    assert.equal(p.env[ENV_AGENT], 'openclaude')
    assert.equal(p.env[ENV_HOME], home)
    assert.equal(p.env.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR, '1') // secret-guard:allow
    for (const k of ['CLAUDE_CODE_USE_OPENAI', 'CLAUDE_CODE_USE_GEMINI', 'CLAUDE_CODE_DEFAULT_STARTUP_PROVIDER', 'CLAUDE_CODE_PROVIDER_PROFILE_ENV_APPLIED', 'OPENAI_MODEL']) { // secret-guard:allow
      assert.equal(p.env[k], PROVIDER_ENV[k as keyof typeof PROVIDER_ENV], k)
    }
    for (const k of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CONFIG_DIR']) assert.equal(p.env[k], undefined, k)
  })

  test('profile openclaude-dev: the skip-permissions flag first; the profile env (OPENCLAUDE_CONFIG_DIR, a provider) on top', async () => {
    const p = await planOf({ [ENV_OPENCLAUDE_CMD]: 'C:/bin/openclaude.exe', CLAUDE_CODE_USE_OPENAI: undefined },
      { profile: { args: [UNSAFE_ARG], env: { OPENCLAUDE_CONFIG_DIR: 'C:/oc', CLAUDE_CODE_USE_OPENAI: '1' } } })
    assert.deepEqual(p.args.slice(4), [UNSAFE_ARG, '--model', 'x'])
    assert.equal(p.env.OPENCLAUDE_CONFIG_DIR, 'C:/oc')
    assert.equal(p.env.CLAUDE_CODE_USE_OPENAI, '1')
  })

  test('the npm shim: `node <script>` with the script first, and everything the tether adds after it', async () => {
    const p = await planOf({ [ENV_OPENCLAUDE_CMD]: 'node C:/npm/node_modules/@twigpine/openclaude/bin/openclaude' })
    assert.equal(p.command, 'node')
    assert.deepEqual(p.args.slice(0, 3), ['C:/npm/node_modules/@twigpine/openclaude/bin/openclaude', '--settings', join(home, 'openclaude-settings.json')])
  })

  test('Windows: the npm shim (its script has no .js) runs as the node beside it with bin/openclaude, never through the .cmd', async () => {
    const npm = 'C:\\Users\\u\\.local\\node'
    const files: Record<string, string> = {
      [`${npm}\\openclaude.cmd`]: '"%_prog%"  "%dp0%\\node_modules\\@twigpine\\openclaude\\bin\\openclaude" %*',
      [`${npm}\\node_modules\\@twigpine\\openclaude\\bin\\openclaude`]: '',
      [`${npm}\\node.exe`]: '',
    }
    const c = await resolveCliCommand(openclaudeResolveSpec, { PATH: npm }, { platform: 'win32', home: 'C:\\Users\\u', exists: async (p) => p in files, readText: async (p) => files[p] })
    assert.deepEqual(c, { command: `${npm}\\node.exe`, prefix: [`${npm}\\node_modules\\@twigpine\\openclaude\\bin\\openclaude`], found: true, via: 'npm-shim' })
  })

  test('a binding resumes with --resume <id> in its folder, without the slot\'s own session choice', async () => {
    const other = join(dir, 'other')
    mkdirSync(other, { recursive: true })
    const binding = { slotId: 's1', agent: 'openclaude', sessionId: 'abc-1', cwd: other, since: '', confirmed: true } as Binding
    const p = await planOf({ [ENV_OPENCLAUDE_CMD]: 'openclaude' }, { resume: binding, slot: { ...slot('openclaude', project), args: ['--resume', 'base', '--fork-session', '--model', 'x'] } })
    assert.deepEqual(p.args.slice(2), ['--resume', 'abc-1', '--model', 'x'])
    assert.equal(p.cwd, await canonicalDir(other))
  })

  test('the settings file: Claude Code\'s hooks, the status line told OpenClaude\'s folders', async () => {
    await planOf({ [ENV_OPENCLAUDE_CMD]: 'openclaude' })
    const mine = JSON.parse(readFileSync(join(home, 'openclaude-settings.json'), 'utf8')) as { hooks: unknown; statusLine: { command: string } }
    const claude = hookSettings() as { hooks: unknown; statusLine: { command: string } }
    assert.deepEqual(mine.hooks, claude.hooks)
    assert.equal(mine.statusLine.command, `${claude.statusLine.command} OPENCLAUDE_CONFIG_DIR .openclaude .openclaude`)
    assert.deepEqual(statusLineArgs(CLAUDE), [])
    assert.deepEqual(dirsOf(['OPENCLAUDE_CONFIG_DIR', '.openclaude', '.openclaude']), { env: 'OPENCLAUDE_CONFIG_DIR', dir: '.openclaude', project: '.openclaude' })
    assert.deepEqual(dirsOf([]), CLAUDE_DIRS)
  })
})

describe('openclaude sessions on disk', () => {
  test('sessionExists and title read OPENCLAUDE_CONFIG_DIR (the slot\'s profile env), never CLAUDE_CONFIG_DIR', async () => {
    const config = join(dir, 'oc-config')
    const cwd = 'C:\\work\\p'
    const id = '0b6f1111-2222-4333-8444-555555555555'
    const folder = join(config, 'projects', 'C--work-p')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, `${id}.jsonl`), '{"type":"user"}\n{"type":"custom-title","customTitle":"meu título"}\n')
    const binding = { slotId: 's1', agent: 'openclaude', sessionId: id, cwd, since: '', confirmed: true } as Binding
    const opts = { env: { OPENCLAUDE_CONFIG_DIR: config } }
    await withEnv({ CLAUDE_CONFIG_DIR: config, OPENCLAUDE_CONFIG_DIR: undefined }, async () => {
      assert.equal(await openclaudeAdapter.sessionExists(binding, opts), true)
      assert.equal(await openclaudeAdapter.title(binding, opts), 'meu título')
      assert.equal(await openclaudeAdapter.sessionExists(binding), false, 'the default is ~/.openclaude, not CLAUDE_CONFIG_DIR')
      assert.equal(findTranscript(binding, undefined, config), join(folder, `${id}.jsonl`))
    })
    assert.equal(openclaudeAdapter.resumes, true)
  })

  test('the hook names the agent from TETHER_AGENT (claude without it)', () => {
    assert.equal(agentOf({ TETHER_AGENT: 'openclaude' }), 'openclaude')
    assert.equal(agentOf({}), 'claude')
    assert.equal(agentOf({ TETHER_AGENT: '../x' }), 'claude')
    const ev = toEvent('SessionStart', { session_id: 'abc', cwd: 'C:/p', source: 'startup' }, 's1', 't', 'openclaude')
    assert.equal(ev.agent, 'openclaude')
    assert.equal(toEvent('SessionStart', { session_id: 'abc' }, 's1', 't').agent, 'claude')
  })
})

describe('openclaude contribution', () => {
  test('profiles openclaude and openclaude-dev, TETHER_OPENCLAUDE_ARGS, claude\'s reserved args and --bare, hooks for the turn', () => {
    assert.equal(openclaudeAgent.name, 'openclaude')
    assert.deepEqual(openclaudeAgent.defaultProfiles(process.env, process.platform), [
      { id: 'openclaude', name: 'OpenClaude', agent: 'openclaude', args: [], default: true },
      { id: 'openclaude-dev', name: 'OpenClaude modo dev', agent: 'openclaude', args: [UNSAFE_ARG] },
    ])
    assert.equal(openclaudeAgent.envArgsVar, 'TETHER_OPENCLAUDE_ARGS')
    assert.deepEqual(Object.keys(openclaudeAgent.reservedArgs), [...Object.keys(CLAUDE_RESERVED_ARGS), '--bare'])
    assert.match(openclaudeAgent.reservedArgs['--bare']!, /hooks/)
    assert.deepEqual(openclaudeAgent.attention, { idle: false, bel: false })
    assert.equal(openclaudeAgent.mcp?.http, true)
    assert.deepEqual(openclaudeAgent.channelConfirm, DEV_CHANNELS_CONFIRM)
  })

  test('no ronda (its args go first, where node would take them); the door\'s channel and the skills land after the npm shim\'s script', async () => {
    assert.equal(openclaudeAgent.channel, undefined)
    const plan: LaunchPlan = { command: 'node', args: ['C:/s/openclaude', '--settings', 'f', '--model', 'x'], cwd: 'C:/p', env: {} }
    assert.deepEqual(openclaudeAgent.channelPlan!(plan, ['tether'])!.args,
      ['C:/s/openclaude', '--dangerously-load-development-channels', 'server:tether', '--settings', 'f', '--model', 'x'])
    const lib = join(dir, 'lib', 'demo')
    mkdirSync(lib, { recursive: true })
    writeFileSync(join(lib, 'SKILL.md'), '---\nname: demo\ndescription: d\n---\n')
    const skillHome = join(dir, 'skills-home')
    const out = await openclaudeAgent.skills!.inject(plan, { skills: [{ name: 'demo', description: 'd', dir: lib, text: '' }], home: skillHome, version: 'v1', exec })
    assert.deepEqual([out.args[0], out.args[1]], ['C:/s/openclaude', '--plugin-dir'])
    assert.equal(out.args[2], join(skillHome, 'skills', 'openclaude', 'tether'))
    assert.deepEqual(out.args.slice(3), ['--settings', 'f', '--model', 'x'])
    const bare: LaunchPlan = { ...plan, args: plan.args.slice(1) }
    assert.deepEqual((await openclaudeAgent.skills!.inject(bare, { skills: [{ name: 'demo', description: 'd', dir: lib, text: '' }], home: skillHome, version: 'v1', exec })).args.slice(0, 1), ['--plugin-dir'])
  })

  test('the conductor: Claude Code\'s, matched on openclaude panes only', () => {
    assert.equal(openclaudeConductor.id, 'openclaude')
    assert.equal(openclaudeConductor.match({ type: 'terminal', slot: { kind: 'openclaude' } } as never), 10)
    assert.equal(openclaudeConductor.match({ type: 'terminal', slot: { kind: 'claude' } } as never), undefined)
    assert.equal(claudeConductor.match({ type: 'terminal', slot: { kind: 'openclaude' } } as never), undefined)
    assert.equal(openclaudeConductor.send, claudeConductor.send)
  })
})

describe('openclaude doctor', () => {
  const found = { command: 'node', prefix: ['C:/npm/openclaude'], found: true, via: 'npm-shim' as const }
  const run = (versions: Record<string, string>) => (command: string, args: string[]) => versions[args[0] === '--version' ? command : args[0]!]

  test('install and version ("0.37.0 (OpenClaude)"), the hooks report, node ≥ 24.22.1, the conductor\'s calibration note', async () => {
    const checks = openclaudeDoctor({
      resolve: async (spec) => (spec.name === 'node' ? { command: 'node', prefix: [], found: true, via: 'binary' } : found),
      run: run({ 'C:/npm/openclaude': '0.37.0 (OpenClaude)\n', node: 'v24.22.1\n' }),
    })
    const out = await Promise.all(checks.map((c) => c()))
    assert.deepEqual(out.map((c) => [c.level, c.name]), [['OK', 'OpenClaude'], ['OK', 'reporte de turno do OpenClaude'], ['OK', 'node do OpenClaude'], ['AVISO', 'condutor do OpenClaude']])
    assert.match(out[0]!.detail, /^0\.37\.0 /)
  })

  test('missing: AVISO with the npm hint; Claude Code\'s version line is not OpenClaude\'s; an old node is an ERRO', async () => {
    const missing = await openclaudeDoctor({ resolve: async (spec) => ({ command: spec.name, prefix: [], found: false, via: 'none' }) })[0]!()
    assert.equal(missing.level, 'AVISO')
    assert.match(missing.hint!, new RegExp(OPENCLAUDE_INSTALL_HINT.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')))
    const wrong = await openclaudeDoctor({ resolve: async () => found, run: run({ 'C:/npm/openclaude': '2.1.337 (Claude Code)' }) })[0]!()
    assert.equal(wrong.level, 'ERRO')
    assert.equal(checkOpenclaudeNode({ level: 'OK', name: 'node do OpenClaude', detail: '22.11.0 (node)' }).level, 'ERRO')
    assert.equal(checkOpenclaudeNode({ level: 'OK', name: 'node do OpenClaude', detail: '24.22.1 (node)' }).level, 'OK')
    assert.equal(checkOpenclaudeNode({ level: 'OK', name: 'node do OpenClaude', detail: '25.0.0 (node)' }).level, 'OK')
    assert.equal(checkOpenclaudeConductor().level, 'AVISO')
  })
})

describe('openclaude registration', () => {
  test('a built-in extension on by default, in every index, next to opencode', () => {
    assert.equal(manifest.id, 'openclaude')
    assert.deepEqual(manifest.hosts, ['renderer', 'daemon'])
    assert.ok(manifests.some((m) => m.id === 'openclaude'))
    assert.ok(daemonIndex.some((e) => e.manifest.id === 'openclaude' && e.activate === activate))
    // The renderer index pulls the editor's CSS: read as text.
    assert.match(readFileSync(join(import.meta.dirname, '../../extensions/index.renderer.ts'), 'utf8'), /\{ manifest: openclaude\.manifest, activate: openclaude\.activate \}/)
    assert.ok(!PRODUCT_EXTENSIONS.default.includes('openclaude'))
    assert.equal(openclaudeUi.name, 'openclaude')
    assert.equal(openclaudeUi.label, 'OpenClaude')
    assert.equal(OPENCLAUDE_SPEC.configDir.env, 'OPENCLAUDE_CONFIG_DIR')
  })
})

describe('claude on the factory: the same as before it', () => {
  test('the plan: --settings <home>/claude-settings.json, the session id, the profile and slot args; every CLAUDE* stripped', async () => {
    const fake = { ...exec, run: ((op: string, args: never) => (op === 'resolveClaude' ? Promise.resolve('C:/bin/claude.exe') : exec.run(op as never, args))) as typeof exec.run }
    const p = await withEnv(PROVIDER_ENV, () => Promise.resolve(claudeAdapter.plan({ slot: slot('claude', project), home, extraArgs: ['-c'], profile: { args: [], env: {} }, exec: fake as typeof exec })))
    assert.equal(p.command, 'C:/bin/claude.exe')
    assert.deepEqual(p.args, ['--settings', join(home, 'claude-settings.json'), '--model', 'x', '-c'])
    assert.equal(p.env[ENV_AGENT], 'claude')
    assert.equal(p.env.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR, '1') // secret-guard:allow
    for (const k of Object.keys(PROVIDER_ENV).filter((k) => /^claude/i.test(k))) assert.equal(p.env[k], undefined, k)
    const settings = JSON.parse(readFileSync(join(home, 'claude-settings.json'), 'utf8')) as { statusLine: { command: string } }
    assert.match(settings.statusLine.command, /^node "[^"]+claude-statusline\.mjs"$/)
  })

  test('the contribution: what extensions/claude declared by hand', () => {
    assert.equal(claudeAgent.name, 'claude')
    assert.equal(claudeAgent.adapter, claudeAdapter)
    assert.deepEqual(claudeAgent.attention, { idle: false, bel: false })
    assert.deepEqual(claudeAgent.defaultProfiles(process.env, process.platform), [
      { id: 'claude', name: 'Claude', agent: 'claude', args: [], default: true },
      { id: 'claude-dev', name: 'Claude modo dev', agent: 'claude', args: [UNSAFE_ARG] },
    ])
    assert.deepEqual(claudeAgent.reservedArgs, {
      '--resume': 'o tether escolhe a sessão que o slot retoma',
      '-r': 'o tether escolhe a sessão que o slot retoma',
      '--continue': 'o tether escolhe a sessão que o slot retoma',
      '-c': 'o tether escolhe a sessão que o slot retoma',
      '--session-id': 'o tether gera o id de cada sessão nova',
      '--settings': 'o tether injeta as configurações com os hooks que registram a sessão',
      '--fork-session': 'bifurcar é uma ação por retomada, não uma propriedade do perfil (o slot perderia a sessão a cada reinício)',
    })
    assert.equal(claudeAgent.envArgsVar, 'TETHER_CLAUDE_ARGS')
    assert.equal(claudeAgent.mcp?.http, true)
    assert.deepEqual(claudeAgent.channel!('ronda'), ['--dangerously-load-development-channels', 'server:ronda'])
    assert.equal(claudeAgent.channelPlan, undefined)
    assert.deepEqual(claudeAgent.channelConfirm, {
      screen: [
        'WARNING: Loading development channels',
        '--dangerously-load-development-channels is for local channel development only.',
        '❯ 1. I am using this for local development',
        '2. Exit',
        'Enter to confirm',
      ],
      keys: '\r',
    })
  })
})
