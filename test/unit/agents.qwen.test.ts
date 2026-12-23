// The Qwen Code agent (extensions/qwen, src/agents/qwen.ts): the exact launch plan, the per-slot settings layer (hooks and
// mcpServers only, handed over by QWEN_CODE_SYSTEM_SETTINGS_PATH), the hook program that reports the turn, MCP into the same
// file without erasing the hooks, the person's own layer kept, skills as prompt text, the doctor and its place in the registries.
// Nothing in the project or in the user's ~/.qwen is written; qwen itself is never run.
// The doctor first: it reaches the daemon index (and this extension) through the agent loader, as in every real host.
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { activate, checkQwenLayer, qwenAgent, qwenDoctor, qwenMcp, qwenVersion } from '../../extensions/qwen/daemon.ts'
import { qwenUi } from '../../extensions/qwen/ui.ts'
import { manifest } from '../../extensions/qwen/manifest.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import { ENV_QWEN_CMD, ENV_QWEN_SYSTEM_SETTINGS, isTetherSlotSettings, qwenAdapter, qwenHookSource, qwenLayerKept, qwenMachineFiles, qwenMcpServer, qwenSettings } from '../../src/agents/qwen.ts'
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
  dir = mkdtempSync(join(tmpdir(), 'tether-qwen-'))
  home = join(dir, 'th')
  project = join(dir, 'project')
  mkdirSync(project, { recursive: true })
})
after(() => { rmSync(dir, { recursive: true, force: true }) })

const exec = createExecutor({ mode: 'inline' })
const slot = (cwd: string): SlotMeta => ({ v: 1, slotId: 's1', agent: 'qwen', cwd, args: ['--model', 'qwen3-coder'], createdAt: '2026-12-17T00:00:00Z' })
const slotDir = () => join(home, 'mcp', 'qwen', 's1')
const settingsFile = () => join(slotDir(), 'settings.json')
const settingsOf = () => JSON.parse(readFileSync(settingsFile(), 'utf8')) as { hooks: Record<string, { matcher?: string; hooks: { command: string; args: string[] }[] }[]>; mcpServers: Record<string, unknown> }

/** Runs `fn` with process.env patched (undefined deletes), restoring it after. */
async function withEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(patch).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  try { return await fn() } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
}
const planOf = (patch: Record<string, string | undefined>, extra: Partial<Parameters<typeof qwenAdapter.plan>[0]> = {}) =>
  withEnv({ [ENV_QWEN_SYSTEM_SETTINGS]: undefined, ...patch }, () => Promise.resolve(qwenAdapter.plan({ slot: slot(project), home, extraArgs: [], profile: { args: [], env: {} }, exec, ...extra })))

describe('qwen launch plan', () => {
  test('profile qwen: command, slot args; TETHER_* env and the slot settings file in QWEN_CODE_SYSTEM_SETTINGS_PATH; no HOME, no scalar settings', async () => {
    const p = await planOf({ [ENV_QWEN_CMD]: 'C:/bin/qwen.exe', CLAUDECODE_TEST_VAR: '1' }, { extraArgs: ['--debug-off'] })
    assert.equal(p.command, 'C:/bin/qwen.exe')
    assert.deepEqual(p.args, ['--model', 'qwen3-coder', '--debug-off'])
    assert.equal(p.cwd, await canonicalDir(project))
    assert.equal(p.env[ENV_SLOT], 's1')
    assert.equal(p.env[ENV_AGENT], 'qwen')
    assert.equal(p.env[ENV_HOME], home)
    assert.equal(p.env[ENV_QWEN_SYSTEM_SETTINGS], settingsFile())
    assert.equal(p.env.CLAUDECODE_TEST_VAR, undefined)
    assert.equal(p.env.QWEN_HOME, undefined)
    const s = settingsOf()
    assert.deepEqual(Object.keys(s).sort(), ['hooks', 'mcpServers'])
    assert.deepEqual(s.mcpServers, {})
    assert.ok(existsSync(join(slotDir(), 'hook.mjs')))
    assert.ok(!existsSync(join(project, '.qwen')))
  })

  test('profile qwen-dev: --yolo before the slot args; a binding resumes with --resume <id> in its folder', async () => {
    const dev = await planOf({ [ENV_QWEN_CMD]: 'qwen' }, { profile: { args: ['--yolo'], env: { FOO: '1' } } })
    assert.deepEqual(dev.args, ['--yolo', '--model', 'qwen3-coder'])
    assert.equal(dev.env.FOO, '1')
    const other = join(dir, 'other')
    mkdirSync(other, { recursive: true })
    const r = await planOf({ [ENV_QWEN_CMD]: 'qwen' }, { resume: { sessionId: 'abc', cwd: other } as never })
    assert.deepEqual(r.args, ['--resume', 'abc', '--model', 'qwen3-coder'])
    assert.equal(r.cwd, await canonicalDir(other))
  })

  test('an npm shim runs as node + cli-entry.js; the hooks run with that node, as an executable with args (no shell, no quoting)', async () => {
    const bin = join(dir, 'bin dir')
    mkdirSync(join(bin, 'node_modules', '@qwen-code', 'qwen-code'), { recursive: true })
    writeFileSync(join(bin, 'qwen.cmd'), '@ECHO off\r\n"%~dp0\\node.exe" "%dp0%\\node_modules\\@qwen-code\\qwen-code\\cli-entry.js" %*\r\n')
    writeFileSync(join(bin, 'node_modules', '@qwen-code', 'qwen-code', 'cli-entry.js'), '')
    writeFileSync(join(bin, 'node.exe'), '')
    if (process.platform !== 'win32') return
    const p = await planOf({ [ENV_QWEN_CMD]: undefined, PATH: bin })
    assert.equal(p.command, join(bin, 'node.exe'))
    assert.match(p.args[0]!, /cli-entry\.js$/)
    const h = settingsOf().hooks.Stop![0]!.hooks[0]!
    assert.equal(h.command, join(bin, 'node.exe'))
    assert.deepEqual(h.args, [join(slotDir(), 'hook.mjs'), 'done'])
  })

  test('the settings hold hooks and mcpServers only: UserPromptSubmit start, Notification permission_prompt waiting, Stop and StopFailure done; no PermissionRequest', () => {
    const s = qwenSettings('node', '/x/hook.mjs') as { hooks: Record<string, { matcher?: string; hooks: { args: string[] }[] }[]> }
    assert.deepEqual(Object.keys(s), ['hooks', 'mcpServers'])
    assert.deepEqual(Object.keys(s.hooks), ['UserPromptSubmit', 'Notification', 'Stop', 'StopFailure'])
    assert.deepEqual(s.hooks.UserPromptSubmit![0]!.hooks[0]!.args, ['/x/hook.mjs', 'start'])
    assert.equal(s.hooks.Notification![0]!.matcher, 'permission_prompt')
    assert.deepEqual(s.hooks.Notification![0]!.hooks[0]!.args, ['/x/hook.mjs', 'waiting'])
    assert.deepEqual(s.hooks.StopFailure![0]!.hooks[0]!.args, ['/x/hook.mjs', 'done'])
  })
})

describe('the person\'s own layer is kept', () => {
  test('a QWEN_CODE_SYSTEM_SETTINGS_PATH in the env: no file of ours, no variable change, args as usual', async () => {
    const other = join(dir, 'kept-home')
    const p = await withEnv({ [ENV_QWEN_CMD]: 'qwen', [ENV_QWEN_SYSTEM_SETTINGS]: 'D:/mine/settings.json' }, () =>
      Promise.resolve(qwenAdapter.plan({ slot: slot(project), home: other, extraArgs: [], profile: { args: [], env: {} }, exec })))
    assert.equal(p.env[ENV_QWEN_SYSTEM_SETTINGS], 'D:/mine/settings.json')
    assert.ok(!existsSync(join(other, 'mcp')))
    // the MCP injection leaves a plan that does not carry our file alone
    const m = qwenMcp({ read: async () => JSON.stringify({ mcpServers: { tether: { command: 'x' } } }), write: async () => { throw new Error('must not write') } })
    const out = await m.inject(p, 'C:/h/a.json', ['tether'])
    assert.deepEqual(out.env, p.env)
    assert.deepEqual(out.mcpServers, { tether: 'C:/h/a.json' })
  })

  test('a variable that is a slot file of a tether (a tether opened inside a Qwen pane) is not the person\'s: overwritten with this slot\'s file', async () => {
    const inherited = join(dir, 'other-home', 'mcp', 'qwen', 'ab12cd34', 'settings.json')
    const p = await withEnv({ [ENV_QWEN_CMD]: 'qwen', [ENV_QWEN_SYSTEM_SETTINGS]: inherited }, () =>
      Promise.resolve(qwenAdapter.plan({ slot: slot(project), home, extraArgs: [], profile: { args: [], env: {} }, exec })))
    assert.equal(p.env[ENV_QWEN_SYSTEM_SETTINGS], settingsFile())
    assert.deepEqual(Object.keys(settingsOf()).sort(), ['hooks', 'mcpServers'])
    assert.ok(!existsSync(inherited))
  })

  test('a slot file of another tether in the env, kept for a machine-wide file: the inherited value is removed; a real value stays', async () => {
    const other = join(dir, 'kept-home2')
    const machine = qwenMachineFiles()[0]!
    const withMachine = { ...exec, run: (op: string, args: unknown[]) => (op === 'exists' && args[0] === machine ? Promise.resolve(true) : exec.run(op as never, args as never)) } as typeof exec
    const run = (value: string) => withEnv({ [ENV_QWEN_CMD]: 'qwen', [ENV_QWEN_SYSTEM_SETTINGS]: value }, () =>
      Promise.resolve(qwenAdapter.plan({ slot: slot(project), home: other, extraArgs: [], profile: { args: [], env: {} }, exec: withMachine })))
    const p = await run(join(dir, 'other-home', 'mcp', 'qwen', 'ab12cd34', 'settings.json'))
    assert.equal(p.env[ENV_QWEN_SYSTEM_SETTINGS], undefined)
    assert.ok(!existsSync(join(other, 'mcp')), 'no file of ours')
    assert.equal((await run('D:/mine/settings.json')).env[ENV_QWEN_SYSTEM_SETTINGS], 'D:/mine/settings.json')
  })

  test('isTetherSlotSettings: the slot file shape on any platform; a real value of the person is not one', () => {
    assert.ok(isTetherSlotSettings('C:\\Users\\a b\\.tether\\mcp\\qwen\\s1\\settings.json'))
    assert.ok(isTetherSlotSettings('/home/a/.tether/mcp/qwen/s1/settings.json'))
    for (const mine of ['D:/mine/settings.json', '/etc/qwen-code/settings.json', '/home/a/mcp/qwen/settings.json', '/home/a/mcp/omp/s1/settings.json', '/home/a/mcp/qwen/s1/other.json']) assert.ok(!isTetherSlotSettings(mine), mine)
  })

  test('qwenLayerKept: the variable, or a machine-wide settings or defaults file (existence only)', async () => {
    const none = async () => false
    assert.equal(await qwenLayerKept({}, none, 'win32'), undefined)
    assert.deepEqual(await qwenLayerKept({ [ENV_QWEN_SYSTEM_SETTINGS]: 'x' }, none, 'win32'), { by: 'env', what: ENV_QWEN_SYSTEM_SETTINGS })
    assert.equal(await qwenLayerKept({ [ENV_QWEN_SYSTEM_SETTINGS]: '  ' }, none, 'linux'), undefined)
    assert.equal(await qwenLayerKept({ [ENV_QWEN_SYSTEM_SETTINGS]: '/h/mcp/qwen/s9/settings.json' }, none, 'linux'), undefined, 'a slot file of a tether is not the person\'s')
    assert.deepEqual(await qwenLayerKept({ [ENV_QWEN_SYSTEM_SETTINGS]: '/h/mcp/qwen/s9/settings.json' }, async (p) => p === '/etc/qwen-code/settings.json', 'linux'), { by: 'machine', what: '/etc/qwen-code/settings.json' }, 'the machine-wide file still counts')
    const seen: string[] = []
    const only = (f: string) => async (p: string) => { seen.push(p); return p === f }
    assert.deepEqual(await qwenLayerKept({}, only('C:\\ProgramData\\qwen-code\\system-defaults.json'), 'win32'), { by: 'machine', what: 'C:\\ProgramData\\qwen-code\\system-defaults.json' })
    assert.deepEqual(await qwenLayerKept({}, only('/etc/qwen-code/settings.json'), 'linux'), { by: 'machine', what: '/etc/qwen-code/settings.json' })
    assert.deepEqual(await qwenLayerKept({}, only('/Library/Application Support/QwenCode/settings.json'), 'darwin'), { by: 'machine', what: '/Library/Application Support/QwenCode/settings.json' })
  })

  test('doctor: says what was kept and what is lost', async () => {
    assert.equal((await checkQwenLayer({}, async () => false)).level, 'OK')
    assert.equal((await checkQwenLayer({ [ENV_QWEN_SYSTEM_SETTINGS]: 'C:\\h\\mcp\\qwen\\s1\\settings.json' }, async () => false)).level, 'OK', 'inherited from a tether pane')
    const env = await checkQwenLayer({ [ENV_QWEN_SYSTEM_SETTINGS]: 'x' }, async () => false)
    assert.equal(env.level, 'AVISO')
    assert.match(env.detail, /sem MCP do tether e sem reporte de turno/)
    const machine = await checkQwenLayer({}, async (p) => p.endsWith('settings.json'))
    assert.equal(machine.level, 'AVISO')
    assert.match(machine.detail, /toda a máquina/)
  })
})

describe('the hook program', () => {
  const run = (kind: string, payload: unknown, env: Record<string, string> = {}) => {
    const h = join(dir, 'hookrun')
    mkdirSync(h, { recursive: true })
    const script = join(h, 'hook.mjs')
    writeFileSync(script, qwenHookSource())
    const r = spawnSync(process.execPath, [script, kind], { input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8', env: { PATH: process.env.PATH ?? '', TETHER_HOME: home, TETHER_SLOT_ID: 'hk', ...env } })
    assert.equal(r.status, 0)
    assert.equal(r.stdout, '')
    return r
  }
  const attention = () => parseAttentionReport(readFileSync(slotAttentionPath(home, 'hk'), 'utf8'))

  test('start, waiting, done: the files the daemon reads; done writes the answer first', () => {
    run('start', { session_id: 'q1', prompt: 'oi' })
    assert.equal(attention()?.kind, 'start')
    run('waiting', { session_id: 'q1' })
    assert.equal(attention()?.kind, 'waiting')
    run('done', { session_id: 'q1', last_assistant_message: 'pronto' })
    assert.equal(attention()?.kind, 'done')
    const answer = JSON.parse(readFileSync(slotAnswerPath(home, 'hk'), 'utf8')) as { text: string; sessionId: string; from: string }
    assert.deepEqual([answer.text, answer.sessionId, answer.from], ['pronto', 'q1', 'qwen-stop'])
  })

  test('a subagent\'s start and done (payload with agent_id) report nothing; its permission prompt still waits for the person', () => {
    run('done', { session_id: 'q1', last_assistant_message: 'x' })
    run('start', { session_id: 'q1' })
    assert.equal(attention()?.kind, 'start')
    run('done', { session_id: 'q1', agent_id: 'sub', last_assistant_message: 'sub answer' })
    assert.equal(attention()?.kind, 'start')
    assert.equal(JSON.parse(readFileSync(slotAnswerPath(home, 'hk'), 'utf8')).text, 'x')
    run('waiting', { session_id: 'q1', agent_id: 'sub' })
    assert.equal(attention()?.kind, 'waiting')
  })

  test('garbage on stdin, a "[no response text]" stand-in and a missing env never fail or print', () => {
    run('done', 'not json')
    assert.equal(attention()?.kind, 'done')
    run('done', { last_assistant_message: '[no response text]' })
    assert.equal(JSON.parse(readFileSync(slotAnswerPath(home, 'hk'), 'utf8')).text, 'x')
    run('start', {}, { TETHER_HOME: '' })
  })

  test('no secrets: the program reads only TETHER_HOME and TETHER_SLOT_ID from the env and holds no path or token', () => {
    const src = qwenHookSource()
    assert.deepEqual([...src.matchAll(/process\.env\.(\w+)/g)].map((m) => m[1]).sort(), ['TETHER_HOME', 'TETHER_SLOT_ID'])
    assert.doesNotMatch(src, /MCP_KEY|Bearer|[A-Za-z]:[\\/]/)
  })
})

describe('qwen contribution', () => {
  test('profiles qwen and qwen-dev, reported turns, reserved resume flags, TETHER_QWEN_ARGS', () => {
    assert.equal(qwenAgent.name, 'qwen')
    assert.deepEqual(qwenAgent.defaultProfiles({}, 'win32'), [
      { id: 'qwen', name: 'Qwen Code', agent: 'qwen', args: [], default: true },
      { id: 'qwen-dev', name: 'Qwen Code modo dev', agent: 'qwen', args: ['--yolo'] },
    ])
    assert.deepEqual(qwenAgent.attention, { idle: false, bel: false })
    assert.deepEqual(Object.keys(qwenAgent.reservedArgs).sort(), ['--continue', '--resume', '--session-id', '-c', '-r'])
    assert.equal(qwenAgent.envArgsVar, 'TETHER_QWEN_ARGS')
    assert.equal(qwenAgent.mcp!.http, true)
  })

  test('MCP: HTTP as httpUrl with the key left as ${TETHER_MCP_KEY}, stdio as command; the hooks stay; a relaunch starts empty; collisions refused', async () => {
    const p = await planOf({ [ENV_QWEN_CMD]: 'qwen' })
    const A = 'C:/h/a.json'
    const B = 'C:/h/b.json'
    const files: Record<string, unknown> = {
      [A]: { mcpServers: { tether: { type: 'http', url: 'http://localhost:1/mcp', headers: { Authorization: 'Bearer ${TETHER_MCP_KEY}' } } } },
      [B]: { mcpServers: { bridge: { command: 'node', args: ['bridge.js'], env: { K: 'v' } } } },
    }
    const m = qwenMcp({ read: async (f) => (f === settingsFile() ? readFileSync(f, 'utf8') : JSON.stringify(files[f])) })
    const two = await m.inject(await m.inject(p, A, ['tether']), B, ['bridge'])
    const s = settingsOf()
    assert.deepEqual(s.mcpServers, {
      tether: { httpUrl: 'http://localhost:1/mcp', headers: { Authorization: 'Bearer ${TETHER_MCP_KEY}' } },
      bridge: { command: 'node', args: ['bridge.js'], env: { K: 'v' } },
    })
    assert.deepEqual(Object.keys(s.hooks), ['UserPromptSubmit', 'Notification', 'Stop', 'StopFailure'])
    assert.doesNotMatch(readFileSync(settingsFile(), 'utf8'), /Bearer [^$]/)
    assert.deepEqual(two.args, p.args)
    assert.deepEqual(two.mcpServers, { tether: A, bridge: B })
    await assert.rejects(Promise.resolve(m.inject(two, 'C:/h/c.json', ['bridge'])), McpNameCollisionError)
    await planOf({ [ENV_QWEN_CMD]: 'qwen' })
    assert.deepEqual(settingsOf().mcpServers, {})
    assert.deepEqual(qwenMcpServer({ url: 'u' }), { httpUrl: 'u' })
  })

  test('skills: the ones meant for qwen as text after --append-system-prompt at the end', async () => {
    const lib = join(dir, 'lib')
    for (const [name, extra] of [['todo', ''], ['only-claude', 'agents: claude\n']] as const) {
      mkdirSync(join(lib, name), { recursive: true })
      writeFileSync(join(lib, name, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n${extra}---\n\nbody\n`)
    }
    const skills = loadSkills(lib)
    const bundle: SkillBundle = { skills, home: join(dir, 'home'), version: skillsVersion(skills), exec }
    const base: LaunchPlan = { command: 'qwen', args: ['--model', 'x'], cwd: '.', env: {} }
    const out = await qwenAgent.skills!.inject(base, bundle)
    assert.deepEqual(out.args.slice(0, 3), ['--model', 'x', '--append-system-prompt'])
    assert.match(out.args[3]!, /todo/)
    assert.doesNotMatch(out.args[3]!, /only-claude/)
  })

  test('doctor: npm hint, version parsed past a Node warning line, hooks as the turn report, the layer check', async () => {
    assert.equal(qwenVersion('(node:1) Warning: Node 24.1.0 x\n0.30.0\n'), '0.30.0')
    assert.equal(qwenVersion('0.30.0'), '0.30.0')
    const checks = qwenDoctor({ resolve: async () => ({ command: 'qwen.cmd', prefix: [], found: true, via: 'cmd' }), run: () => '0.30.0', env: {}, exists: async () => false })
    assert.equal(checks.length, 3)
    const [install, turn, layer] = await Promise.all(checks.map((c) => c()))
    assert.deepEqual([install!.level, turn!.level, layer!.level], ['OK', 'OK', 'OK'])
    assert.match(install!.hint ?? install!.detail, /0\.30\.0/)
  })

  test('activate registers the agent and the three doctor checks', () => {
    const agents: string[] = []
    let checks = 0
    const api = { agents: { register: (a: { name: string }) => { agents.push(a.name); return { dispose() {} } } }, doctor: { register: () => { checks++; return { dispose() {} } } } }
    const out = activate(api as unknown as Parameters<typeof activate>[0])
    assert.deepEqual(agents, ['qwen'])
    assert.equal(checks, 3)
    assert.equal(out.length, 4)
  })

  test('registered in the daemon index after openclaude, in the catalog, with its AgentUi; off by default (no level, no companion)', () => {
    const ids = daemonIndex.map((e) => e.manifest.id)
    assert.equal(ids.indexOf('qwen'), ids.indexOf('openclaude') + 1)
    assert.ok(manifests.includes(manifest))
    assert.deepEqual(manifest.hosts, ['renderer', 'daemon'])
    assert.equal(qwenUi.name, 'qwen')
    assert.equal(qwenUi.label, 'Qwen Code')
    const { builtin, default: byDefault, companions } = PRODUCT_EXTENSIONS
    assert.ok(![...builtin, ...byDefault, ...Object.keys(companions)].includes('qwen'))
  })

  test('the adapter does not know the session of a binding', async () => {
    assert.equal(await qwenAdapter.sessionExists({} as Binding), 'unknown')
  })
})
