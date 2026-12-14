// The oh-my-pi agent (extensions/omp, src/agents/omp.ts): the exact launch plan, the per-slot extension package (index.js that
// reports the turn, package.json, .mcp.json) under <home>/mcp/omp/<slot>, MCP into that package, skills by `--skill`, the
// profiles, the doctor, and its place in the registries. Nothing in the project or the user's ~/.omp is written.
// The doctor first: it reaches the daemon index (and this extension) through the agent loader, as in every real host.
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { after, before, describe, test } from 'node:test'
import { activate, ompAgent, ompMcp } from '../../extensions/omp/daemon.ts'
import { ompUi } from '../../extensions/omp/ui.ts'
import { manifest } from '../../extensions/omp/manifest.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { checkCliInstall, checkCliTurnReport, cliDoctor } from '../../src/agents/cli-kit/doctor.ts'
import { ENV_OMP_CMD, ENV_OMP_EXTENSION, ENV_OMP_SKIP_SETUP, OMP_INSTALL_HINT, OMP_UNSAFE_ARG, ompAdapter, ompExtensionSource, ompResolveSpec } from '../../src/agents/omp.ts'
import { McpNameCollisionError } from '../../src/agents/mcp.ts'
import type { SkillBundle } from '../../src/agents/skills.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT, type LaunchPlan } from '../../src/agents/types.ts'
import type { Binding, SlotMeta } from '../../src/core/event.ts'
import { canonicalDir, slotAnswerPath, slotAttentionPath } from '../../src/core/paths.ts'
import { parseAttentionReport } from '../../src/daemon/attention.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { loadSkills, skillsVersion } from '../../src/exec/ops-agents.ts'

let dir: string
let home: string
let project: string
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'tether-omp-'))
  home = join(dir, 'th')
  project = join(dir, 'project')
  mkdirSync(project, { recursive: true })
})
after(() => { rmSync(dir, { recursive: true, force: true }) })

const exec = createExecutor({ mode: 'inline' })
const slot = (cwd: string): SlotMeta => ({ v: 1, slotId: 's1', agent: 'omp', cwd, args: ['--model', 'sonnet'], createdAt: '2026-12-13T00:00:00Z' })
const extDir = () => join(home, 'mcp', 'omp', 's1')

/** Runs `fn` with process.env patched (undefined deletes), restoring it after. */
async function withEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(patch).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  try { return await fn() } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
}

describe('omp launch plan', () => {
  test('profile omp: command, `-e <slot folder>` first, slot args; TETHER_* env, OMP_SKIP_SETUP=1, no CLAUDE* vars', async () => {
    const p = await withEnv({ [ENV_OMP_CMD]: 'C:/bin/omp.exe', [ENV_OMP_SKIP_SETUP]: undefined, CLAUDECODE_TEST_VAR: '1' }, () =>
      Promise.resolve(ompAdapter.plan({ slot: slot(project), home, extraArgs: ['explique o repo'], profile: { args: [], env: {} }, exec })))
    assert.equal(p.command, 'C:/bin/omp.exe')
    assert.deepEqual(p.args, ['-e', extDir(), '--model', 'sonnet', 'explique o repo'])
    assert.equal(p.cwd, await canonicalDir(project))
    assert.equal(p.env[ENV_SLOT], 's1')
    assert.equal(p.env[ENV_AGENT], 'omp')
    assert.equal(p.env[ENV_HOME], home)
    assert.equal(p.env[ENV_OMP_SKIP_SETUP], '1')
    assert.equal(p.env.CLAUDECODE_TEST_VAR, undefined)
    assert.equal(p.mcpServers, undefined)
    assert.ok(!p.args.includes('--profile') && !p.args.includes('--cwd'))
    assert.equal(p.env.PI_CODING_AGENT_DIR, undefined)
  })

  test('profile omp-dev: --auto-approve after the extension; profile env on top; an OMP_SKIP_SETUP of the user wins', async () => {
    const p = await withEnv({ [ENV_OMP_CMD]: 'bun C:/pkg/dist/cli.js', [ENV_OMP_SKIP_SETUP]: '0' }, () =>
      Promise.resolve(ompAdapter.plan({ slot: slot(project), home, extraArgs: [], profile: { args: [OMP_UNSAFE_ARG], env: { OMP_MODEL: 'm' } }, exec })))
    assert.equal(p.command, 'bun')
    assert.deepEqual(p.args, ['C:/pkg/dist/cli.js', '-e', extDir(), '--auto-approve', '--model', 'sonnet'])
    assert.equal(p.env.OMP_MODEL, 'm')
    assert.equal(p.env[ENV_OMP_SKIP_SETUP], '0')
  })

  test('a binding is resumed with --resume <id> in its folder (the slot never writes one by itself)', async () => {
    const other = join(dir, 'other')
    mkdirSync(other, { recursive: true })
    const binding = { sessionId: 'abc123', cwd: other, title: 'minha sessão' } as Binding
    const p = await withEnv({ [ENV_OMP_CMD]: 'omp' }, () =>
      Promise.resolve(ompAdapter.plan({ slot: slot(project), home, resume: binding, extraArgs: [], profile: { args: [], env: {} }, exec })))
    assert.deepEqual(p.args, ['-e', extDir(), '--resume', 'abc123', '--model', 'sonnet'])
    assert.equal(p.cwd, await canonicalDir(other))
    assert.equal(ompAdapter.resumes, false)
    assert.equal(await ompAdapter.sessionExists(binding), 'unknown')
    assert.equal(await ompAdapter.title(binding), 'minha sessão')
  })

  test('the slot folder holds the extension package: index.js, package.json (ESM) and an empty .mcp.json; the project is untouched', async () => {
    writeFileSync(join(extDir(), '.mcp.json'), JSON.stringify({ mcpServers: { stale: { command: 'x' } } }))
    await withEnv({ [ENV_OMP_CMD]: 'omp' }, () => Promise.resolve(ompAdapter.plan({ slot: slot(project), home, extraArgs: [], profile: { args: [], env: {} }, exec })))
    assert.deepEqual(readdirSync(extDir()).sort(), ['.mcp.json', 'index.js', 'package.json'])
    assert.equal(readFileSync(join(extDir(), 'index.js'), 'utf8'), ompExtensionSource())
    assert.deepEqual(JSON.parse(readFileSync(join(extDir(), 'package.json'), 'utf8')), { name: 'tether-omp-slot', private: true, type: 'module' })
    assert.deepEqual(JSON.parse(readFileSync(join(extDir(), '.mcp.json'), 'utf8')), { mcpServers: {} }, 'a relaunch drops the previous servers')
    assert.deepEqual(readdirSync(project), [], 'no .omp/mcp.json nor anything else in the project')
  })
})

describe('omp extension module (index.js)', () => {
  /** Imports the written index.js and binds it to a fake `pi`, returning its handlers. */
  async function bind(): Promise<Record<string, (event: unknown) => unknown>> {
    const file = join(dir, 'ext', `index-${Math.random().toString(36).slice(2)}.js`)
    mkdirSync(join(dir, 'ext'), { recursive: true })
    writeFileSync(join(dir, 'ext', 'package.json'), '{"type":"module"}')
    writeFileSync(file, ompExtensionSource())
    const handlers: Record<string, (event: unknown) => unknown> = {}
    const mod = await withEnv({ TETHER_HOME: home, TETHER_SLOT_ID: 'ext1' }, () => import(pathToFileURL(file).href)) as { default: (pi: unknown) => void }
    mod.default({ on: (name: string, h: (event: unknown) => unknown) => { handlers[name] = h } })
    return handlers
  }

  test('listens to input, tool_approval_requested and session_stop, never agent_end/turn_end (subagents fire those)', async () => {
    const h = await bind()
    assert.deepEqual(Object.keys(h).sort(), ['input', 'session_stop', 'tool_approval_requested'])
  })

  test('input → start; approval → waiting (pending); session_stop → answer then done, in the files the daemon reads', async () => {
    const h = await bind()
    const attention = () => parseAttentionReport(readFileSync(slotAttentionPath(home, 'ext1'), 'utf8'))
    h.input!({ type: 'input', text: 'oi', source: 'interactive' })
    assert.equal(attention()?.kind, 'start')
    h.tool_approval_requested!({ type: 'tool_approval_requested', sessionId: 'sess', toolName: 'bash' })
    assert.deepEqual({ ...attention(), ts: '' }, { ts: '', kind: 'waiting', sessionId: 'sess', reason: 'permission_prompt' })
    const out = h.session_stop!({
      type: 'session_stop', session_id: 'sess', turn_id: 1, stop_hook_active: false, messages: [],
      last_assistant_message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'pronto' }, { type: 'text', text: 'fim' }] },
    })
    assert.equal(out, undefined, 'never asks omp to continue')
    assert.deepEqual({ ...attention(), ts: '' }, { ts: '', kind: 'done', sessionId: 'sess' })
    const answer = JSON.parse(readFileSync(slotAnswerPath(home, 'ext1'), 'utf8'))
    assert.deepEqual({ ...answer, ts: '' }, { ts: '', sessionId: 'sess', text: 'pronto\nfim', from: 'omp-stop' })
  })

  test('an input from another extension is not a turn start', async () => {
    const h = await bind()
    rmSync(slotAttentionPath(home, 'ext1'), { force: true })
    h.input!({ type: 'input', text: 'x', source: 'extension' })
    assert.ok(!existsSync(slotAttentionPath(home, 'ext1')))
  })

  test('no secrets: the module reads only TETHER_HOME and TETHER_SLOT_ID from the env and holds no path or token', () => {
    const src = ompExtensionSource()
    assert.deepEqual([...src.matchAll(/process\.env\.(\w+)/g)].map((m) => m[1]).sort(), ['TETHER_HOME', 'TETHER_SLOT_ID'])
    assert.doesNotMatch(src, /token|bearer|authorization|api[_-]?key|secret|password/i)
    assert.doesNotMatch(src, /[A-Za-z]:[\\/]|\/home\/|\/Users\//)
  })
})

describe('omp contribution', () => {
  test('profiles omp and omp-dev, reported turns, reserved resume flags, TETHER_OMP_ARGS', () => {
    assert.equal(ompAgent.name, 'omp')
    assert.deepEqual(ompAgent.defaultProfiles({}, 'win32'), [
      { id: 'omp', name: 'oh-my-pi', agent: 'omp', args: [], default: true },
      { id: 'omp-dev', name: 'oh-my-pi modo dev', agent: 'omp', args: ['--auto-approve'] },
    ])
    assert.deepEqual(ompAgent.attention, { idle: false, bel: false })
    assert.deepEqual(Object.keys(ompAgent.reservedArgs).sort(), ['--continue', '--resume', '--session-id', '-c', '-r'])
    assert.equal(ompAgent.envArgsVar, 'TETHER_OMP_ARGS')
    assert.equal(ompAgent.mcp!.http, undefined)
    assert.equal(ompAgent.channel, undefined)
  })

  test('MCP: every server in the .mcp.json of the slot extension package; args unchanged; collisions refused', async () => {
    const A = 'C:/h/a.json'
    const B = 'C:/h/b.json'
    const files: Record<string, unknown> = {
      [A]: { mcpServers: { tether: { command: 'node', args: ['door.js'], env: { TETHER_SLOT_ID: 's1' } } } },
      [B]: { mcpServers: { bridge: { command: 'node', args: ['bridge.js'] } } },
    }
    const writes: Record<string, string> = {}
    const m = ompMcp({ read: async (f) => JSON.stringify(files[f]), write: async (f, t) => { writes[f.replace(/\\/g, '/')] = t } })
    const base: LaunchPlan = { command: 'omp', args: ['-e', 'C:/th/mcp/omp/s1', '--model', 'x'], cwd: '.', env: { [ENV_HOME]: 'C:/th', [ENV_SLOT]: 's1' } }
    const two = await m.inject(await m.inject(base, A, ['tether']), B, ['bridge'])
    const file = 'C:/th/mcp/omp/s1/.mcp.json'
    assert.deepEqual(two.args, base.args)
    assert.equal(two.env[ENV_OMP_EXTENSION]!.replace(/\\/g, '/'), 'C:/th/mcp/omp/s1')
    assert.deepEqual(Object.keys(writes), [file])
    assert.deepEqual(JSON.parse(writes[file]!), { mcpServers: { tether: { command: 'node', args: ['door.js'], env: { TETHER_SLOT_ID: 's1' } }, bridge: { command: 'node', args: ['bridge.js'] } } })
    assert.deepEqual(two.mcpServers, { tether: A, bridge: B })
    await assert.rejects(Promise.resolve(m.inject(two, 'C:/h/c.json', ['bridge'])), McpNameCollisionError)
  })

  test('skills: the SKILL.md folders under <home>/skills/omp/skills, by `--skill <dir>` at the end', async () => {
    const lib = join(dir, 'lib')
    for (const [name, extra] of [['todo', ''], ['only-claude', 'agents: claude\n']] as const) {
      mkdirSync(join(lib, name), { recursive: true })
      writeFileSync(join(lib, name, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n${extra}---\n\nbody\n`)
    }
    const skills = loadSkills(lib)
    const bundle: SkillBundle = { skills, home: join(dir, 'home'), version: skillsVersion(skills), exec }
    const base: LaunchPlan = { command: 'bun', args: ['cli.js', '-e', 'x'], cwd: '.', env: {} }
    const out = await ompAgent.skills!.inject(base, bundle)
    const skillsDir = join(bundle.home, 'skills', 'omp', 'skills')
    assert.deepEqual(out.args, ['cli.js', '-e', 'x', '--skill', skillsDir])
    assert.ok(existsSync(join(skillsDir, 'todo', 'SKILL.md')))
    assert.ok(!existsSync(join(skillsDir, 'only-claude')))
  })

  test('skills with agents: agents/<name>.md in the root, which goes with -e after --skill; no agent, no -e', async () => {
    const lib = join(dir, 'lib-ag')
    mkdirSync(join(lib, 'dev', 'agents'), { recursive: true })
    writeFileSync(join(lib, 'dev', 'SKILL.md'), '---\nname: dev\ndescription: d\n---\nbody\n')
    writeFileSync(join(lib, 'dev', 'agents', 'knot.md'), '---\nname: knot\ndescription: the "engineer"\n---\n\nYou are Knot.\n')
    mkdirSync(join(lib, 'gated'), { recursive: true })
    writeFileSync(join(lib, 'gated', 'SKILL.md'), '---\nname: gated\ndescription: d\nagents: claude\n---\nbody\n')
    mkdirSync(join(lib, 'gated', 'agents'))
    writeFileSync(join(lib, 'gated', 'agents', 'hidden.md'), '---\nname: hidden\ndescription: h\n---\nx\n')
    mkdirSync(join(lib, 'plain'), { recursive: true })
    writeFileSync(join(lib, 'plain', 'SKILL.md'), '---\nname: plain\ndescription: d\n---\nbody\n')
    const skills = loadSkills(lib)
    const bundle: SkillBundle = { skills, home: join(dir, 'home-ag'), version: skillsVersion(skills), exec }
    const base: LaunchPlan = { command: 'bun', args: ['cli.js', '-e', 'x'], cwd: '.', env: {} }
    const out = await ompAgent.skills!.inject(base, bundle)
    const root = join(bundle.home, 'skills', 'omp')
    assert.deepEqual(out.args, ['cli.js', '-e', 'x', '--skill', join(root, 'skills'), '-e', root])
    assert.match(readFileSync(join(root, 'agents', 'knot.md'), 'utf8'), /^---\nname: knot/)
    assert.ok(!existsSync(join(root, 'agents', 'hidden.md')), 'a skill for another engine brings no agent')
    const plain = await ompAgent.skills!.inject(base, { ...bundle, home: join(dir, 'home-plain'), skills: skills.filter((s) => s.name !== 'dev') })
    assert.equal(plain.args.length, 5)
  })

  test('doctor: install hint by bun, omp/<version> parsed, turn reported by the slot extension', async () => {
    const spec = { ...ompResolveSpec, label: 'oh-my-pi', install: OMP_INSTALL_HINT, turnReport: { via: 'plugin' as const, detail: 'x' } }
    assert.equal(OMP_INSTALL_HINT, 'bun install -g @oh-my-pi/pi-coding-agent')
    const missing = checkCliInstall(spec, { command: 'omp', prefix: [], found: false, via: 'none' }, undefined)
    assert.equal(missing.level, 'AVISO')
    assert.match(missing.hint!, /bun install -g @oh-my-pi\/pi-coding-agent/)
    assert.deepEqual(checkCliInstall(spec, { command: 'C:/u/.bun/bin/omp.exe', prefix: [], found: true, via: 'binary' }, 'omp/19.6.0\n'), { level: 'OK', name: 'oh-my-pi', detail: '19.6.0 (C:/u/.bun/bin/omp.exe)' })
    assert.equal(checkCliTurnReport(spec).level, 'OK')
    const checks = cliDoctor(spec, { resolve: async () => ({ command: 'omp.exe', prefix: [], found: true, via: 'binary' }), run: () => 'omp/19.6.0' })
    assert.equal((await checks[0]!()).level, 'OK')
    assert.ok(ompResolveSpec.extraDirs!.some((d) => /[\\/]\.bun[\\/]bin$/.test(d)))
  })

  test('activate registers the agent and the two cliDoctor checks', () => {
    const agents: string[] = []
    let checks = 0
    const api = { agents: { register: (a: { name: string }) => { agents.push(a.name); return { dispose() {} } } }, doctor: { register: () => { checks++; return { dispose() {} } } } }
    const out = activate(api as unknown as Parameters<typeof activate>[0])
    assert.deepEqual(agents, ['omp'])
    assert.equal(checks, 2)
    assert.equal(out.length, 3)
  })

  test('registered in the daemon index after hermes, in the catalog, with its AgentUi', () => {
    const ids = daemonIndex.map((e) => e.manifest.id)
    assert.equal(ids.indexOf('omp'), ids.indexOf('hermes') + 1)
    assert.ok(manifests.includes(manifest))
    assert.deepEqual(manifest.hosts, ['renderer', 'daemon'])
    assert.equal(ompUi.name, 'omp')
    assert.equal(ompUi.label, 'oh-my-pi')
  })
})
