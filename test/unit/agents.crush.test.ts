// The Crush agent (extensions/crush, src/agents/crush.ts): the exact launch plan, the per-slot config folder (crush.json with hooks,
// mcp and skills_paths ONLY, hook.mjs) handed over by CRUSH_GLOBAL_CONFIG, the person's own layer kept (env var or a file of their
// global folder: existence only), the hook command through a POSIX shell with awkward paths, the hook program, MCP values that
// Crush's expansion cannot run, skills, the doctor and the place in the registries. crush itself is never run.
// The doctor first: it reaches the daemon index (and this extension) through the agent loader, as in every real host.
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { activate, checkCrushLayer, crushAgent, crushDoctor, crushMcp } from '../../extensions/crush/daemon.ts'
import { crushUi } from '../../extensions/crush/ui.ts'
import { manifest } from '../../extensions/crush/manifest.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import { ENV_CRUSH_CMD, crushAdapter, crushConfig, crushHookCommand, crushHookSource, crushLayerKept, crushLiteral, crushMcpServer, isTetherSlotConfig } from '../../src/agents/crush.ts'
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
let userHome: string
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'tether-crush-'))
  home = join(dir, 'th')
  project = join(dir, 'project')
  userHome = join(dir, 'user')
  mkdirSync(project, { recursive: true })
  mkdirSync(userHome, { recursive: true })
})
after(() => { rmSync(dir, { recursive: true, force: true }) })

const exec = createExecutor({ mode: 'inline' })
const slot = (cwd: string): SlotMeta => ({ v: 1, slotId: 's1', agent: 'crush', cwd, args: ['--debug-off'], createdAt: '2026-12-18T00:00:00Z' })
const slotDir = () => join(home, 'mcp', 'crush', 's1')
type Hook = { name: string; command: string; timeout: number }
type Config = { hooks: Record<string, Hook[]>; mcp: Record<string, unknown>; options?: { skills_paths: string[] } }
const configOf = () => JSON.parse(readFileSync(join(slotDir(), 'crush.json'), 'utf8')) as Config

/** Runs `fn` with process.env patched (undefined deletes), restoring it after. Home points at an empty folder of ours. */
async function withEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const all = { USERPROFILE: userHome, HOME: userHome, XDG_CONFIG_HOME: undefined, CRUSH_GLOBAL_CONFIG: undefined, CRUSH_CLIENT_SERVER: undefined, ...patch }
  const saved = Object.fromEntries(Object.keys(all).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(all)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  try { return await fn() } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
}
const planOf = (patch: Record<string, string | undefined>, extra: Partial<Parameters<typeof crushAdapter.plan>[0]> = {}) =>
  withEnv({ [ENV_CRUSH_CMD]: 'crush', ...patch }, () => Promise.resolve(crushAdapter.plan({ slot: slot(project), home, extraArgs: [], profile: { args: [], env: {} }, exec, ...extra })))

describe('crush launch plan', () => {
  test('profile crush: the slot args only; the config folder and CRUSH_CLIENT_SERVER=0 in the env; nothing else of Crush set', async () => {
    const p = await planOf({ [ENV_CRUSH_CMD]: 'C:/bin/crush.exe', CLAUDECODE_TEST_VAR: '1' }, { extraArgs: ['--x'] })
    assert.equal(p.command, 'C:/bin/crush.exe')
    assert.deepEqual(p.args, ['--debug-off', '--x'])
    assert.equal(p.cwd, await canonicalDir(project))
    assert.equal(p.env[ENV_SLOT], 's1')
    assert.equal(p.env[ENV_AGENT], 'crush')
    assert.equal(p.env[ENV_HOME], home)
    assert.equal(p.env.CRUSH_GLOBAL_CONFIG, slotDir())
    assert.equal(p.env.CRUSH_CLIENT_SERVER, '0')
    assert.equal(p.env.CLAUDECODE_TEST_VAR, undefined)
    assert.equal(p.env.HOME, userHome) // the person's, not rewritten
    for (const k of ['CRUSH_GLOBAL_DATA', 'CRUSH_DATA_DIR', 'CRUSH_SKILLS_DIR', 'CRUSH_DISABLE_METRICS',
      'CRUSH_DISABLE_PROVIDER_AUTO_UPDATE', 'LOCALAPPDATA']) assert.equal(p.env[k] === process.env[k], true, `${k} is the person's, never ours`) // secret-guard:allow (an env var name)
    for (const f of ['crush.json', 'hook.mjs']) assert.ok(existsSync(join(slotDir(), f)), f)
    assert.ok(!existsSync(join(project, '.crush')) && !existsSync(join(project, 'crush.json')))
  })

  test('profile crush-dev: --yolo before the slot args; a binding resumes with --session <id> in its folder', async () => {
    const dev = await planOf({}, { profile: { args: ['--yolo'], env: { FOO: '1' } } })
    assert.deepEqual(dev.args, ['--yolo', '--debug-off'])
    assert.equal(dev.env.FOO, '1')
    const other = join(dir, 'other')
    mkdirSync(other, { recursive: true })
    const r = await planOf({}, { resume: { sessionId: 'abc', cwd: other } as never })
    assert.deepEqual(r.args, ['--session', 'abc', '--debug-off'])
    assert.equal(r.cwd, await canonicalDir(other))
  })

  test('crush.json holds hooks and an empty mcp only: six events, TurnStart start, PermissionRequest waiting, PermissionResult resume, the three ends done', async () => {
    await planOf({})
    const c = configOf()
    assert.deepEqual(Object.keys(c).sort(), ['hooks', 'mcp'])
    assert.deepEqual(c.mcp, {})
    assert.deepEqual(Object.keys(c.hooks), ['TurnStart', 'PermissionRequest', 'PermissionResult', 'TurnEnd', 'StopFailure', 'Interrupt'])
    const kinds = Object.fromEntries(Object.entries(c.hooks).map(([ev, hs]) => [ev, hs[0]!.command.split(' ').at(-1)]))
    assert.deepEqual(kinds, { TurnStart: 'start', PermissionRequest: 'waiting', PermissionResult: 'resume', TurnEnd: 'done', StopFailure: 'done', Interrupt: 'done' })
    for (const hs of Object.values(c.hooks)) assert.equal(hs.length === 1 && hs[0]!.timeout, 10)
    assert.doesNotMatch(readFileSync(join(slotDir(), 'crush.json'), 'utf8'), /MCP_KEY|Bearer/)
  })
})

describe('the person\'s own layer', () => {
  const none = async () => false
  const only = (...files: string[]) => async (p: string) => files.includes(p)

  test('free: the variable is unset or names a slot folder of a tether (any tether, any separator)', async () => {
    assert.equal(await crushLayerKept({}, none, userHome, 'win32'), undefined)
    assert.equal(await crushLayerKept({ CRUSH_GLOBAL_CONFIG: 'C:\\Users\\x\\.tether\\mcp\\crush\\s9' }, none, userHome, 'win32'), undefined)
    assert.equal(await crushLayerKept({ CRUSH_GLOBAL_CONFIG: '/h/mcp/crush/s9/' }, none, userHome, 'linux'), undefined)
    assert.ok(isTetherSlotConfig('/h/mcp/crush/abc'))
    assert.ok(!isTetherSlotConfig('/h/mcp/crush') && !isTetherSlotConfig('/h/mine'))
  })

  test('kept: their variable, or any of the six entries of their global folder (XDG_CONFIG_HOME honoured)', async () => {
    assert.deepEqual(await crushLayerKept({ CRUSH_GLOBAL_CONFIG: '/mine' }, none, '/u', 'linux'), { by: 'env', what: 'CRUSH_GLOBAL_CONFIG' })
    for (const e of ['crush.json', 'crushrc', 'plugins', 'themes', 'CRUSH.md']) assert.equal((await crushLayerKept({}, only(`/u/.config/crush/${e}`), '/u', 'linux'))?.by, 'folder', e)
    assert.equal((await crushLayerKept({}, only('/u/.config/AGENTS.md'), '/u', 'linux'))?.what, '/u/.config/AGENTS.md')
    assert.equal((await crushLayerKept({ XDG_CONFIG_HOME: '/x' }, only('/x/crush/crushrc'), '/u', 'linux'))?.what, '/x/crush/crushrc')
    assert.equal(await crushLayerKept({ XDG_CONFIG_HOME: '/x' }, only('/u/.config/crush/crush.json'), '/u', 'linux'), undefined)
  })

  test('a slot folder of another tether in the env, kept for an entry of their folder: the inherited value and its CLIENT_SERVER=0 are removed; a real value stays', async () => {
    mkdirSync(join(userHome, '.config', 'crush', 'themes'), { recursive: true })
    const p = await planOf({ CRUSH_GLOBAL_CONFIG: join(dir, 'other-home', 'mcp', 'crush', 'ab12cd34'), CRUSH_CLIENT_SERVER: '0' })
    assert.equal(p.env.CRUSH_GLOBAL_CONFIG, undefined)
    assert.equal(p.env.CRUSH_CLIENT_SERVER, undefined)
    const q = await planOf({ CRUSH_GLOBAL_CONFIG: join(dir, 'mine') })
    assert.equal(q.env.CRUSH_GLOBAL_CONFIG, join(dir, 'mine'))
    rmSync(join(userHome, '.config'), { recursive: true, force: true })
  })

  test('the plan goes without our layer: no folder, no variable, no CRUSH_CLIENT_SERVER; MCP and skills write nothing', async () => {
    const p = await planOf({ CRUSH_GLOBAL_CONFIG: join(dir, 'mine') })
    assert.equal(p.env.CRUSH_GLOBAL_CONFIG, join(dir, 'mine'))
    assert.equal(p.env.CRUSH_CLIENT_SERVER, undefined)
    mkdirSync(join(userHome, '.config', 'crush', 'themes'), { recursive: true })
    const q = await planOf({})
    assert.equal(q.env.CRUSH_GLOBAL_CONFIG, undefined)
    const m = crushMcp({ read: async () => JSON.stringify({ mcpServers: { tether: { type: 'http', url: 'http://localhost:1/mcp' } } }), write: async () => assert.fail('nothing is written') })
    assert.deepEqual((await m.inject(q, 'C:/h/a.json', ['tether'])).env, q.env)
    rmSync(join(userHome, '.config'), { recursive: true, force: true })
  })

  test('the doctor says so, naming what was found; free it says OK', async () => {
    assert.equal((await checkCrushLayer({}, none)).level, 'OK')
    const env = await checkCrushLayer({ CRUSH_GLOBAL_CONFIG: '/mine' }, none)
    assert.equal(env.level, 'AVISO')
    assert.match(env.detail, /CRUSH_GLOBAL_CONFIG/)
    assert.match(env.detail, /sem MCP do tether, sem skills do tether e sem reporte de turno/)
  })
})

describe('the hook command (Crush\'s POSIX shell)', () => {
  test('quotes: paths with spaces, $, backticks and a single quote stay one word each; Windows backslashes become slashes', () => {
    assert.equal(crushHookCommand('C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\a b\\$HOME\\h.mjs', 'start', 'win32'), `'C:/Program Files/nodejs/node.exe' 'C:/Users/a b/$HOME/h.mjs' start`)
    assert.equal(crushHookCommand('node', "/h/it's/`x`/h.mjs", 'done', 'linux'), `'node' '/h/it'\\''s/\`x\`/h.mjs' done`)
  })

  test('a real shell runs it: the script gets the kind and the payload, in a folder named with spaces, a dollar sign and a quote', () => {
    const sh = spawnSync('sh', ['-c', 'exit 0'])
    if (sh.error) return // no POSIX shell on this machine
    const odd = join(dir, "a b $HOME it's")
    mkdirSync(odd, { recursive: true })
    const script = join(odd, 'hook.mjs')
    writeFileSync(script, crushHookSource())
    const r = spawnSync('sh', ['-c', crushHookCommand(process.execPath, script, 'done')], { input: JSON.stringify({ session_id: 'c1', last_assistant_message: 'feito' }), encoding: 'utf8', env: { ...process.env, TETHER_HOME: home, TETHER_SLOT_ID: 'sh' } })
    assert.equal(r.status, 0)
    assert.equal(r.stdout, '')
    assert.equal(parseAttentionReport(readFileSync(slotAttentionPath(home, 'sh'), 'utf8'))?.kind, 'done')
    assert.equal((JSON.parse(readFileSync(slotAnswerPath(home, 'sh'), 'utf8')) as { text: string }).text, 'feito')
  })
})

describe('the hook program', () => {
  const run = (kind: string, payload: unknown, env: Record<string, string> = {}) => {
    const script = join(dir, 'hookrun', 'hook.mjs')
    mkdirSync(join(dir, 'hookrun'), { recursive: true })
    writeFileSync(script, crushHookSource())
    const r = spawnSync(process.execPath, [script, kind], { input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8', env: { PATH: process.env.PATH ?? '', TETHER_HOME: home, TETHER_SLOT_ID: 'hk', ...env } })
    assert.equal(r.status, 0)
    assert.equal(r.stdout, '')
  }
  const attention = () => parseAttentionReport(readFileSync(slotAttentionPath(home, 'hk'), 'utf8'))
  const answer = () => JSON.parse(readFileSync(slotAnswerPath(home, 'hk'), 'utf8')) as { text: string; sessionId: string; from: string }

  test('start, waiting, resume (granted or denied: busy again), done with the answer', () => {
    run('start', { hook_event_name: 'TurnStart', session_id: 'c1' })
    assert.equal(attention()?.kind, 'start')
    run('waiting', { hook_event_name: 'PermissionRequest', session_id: 'c1', tool_name: 'bash' })
    assert.equal(attention()?.kind, 'waiting')
    run('resume', { hook_event_name: 'PermissionResult', session_id: 'c1', decision: 'granted' })
    assert.equal(attention()?.kind, 'start')
    run('waiting', {})
    run('resume', { decision: 'denied' })
    assert.equal(attention()?.kind, 'start')
    run('done', { hook_event_name: 'TurnEnd', session_id: 'c1', last_assistant_message: 'pronto' })
    assert.equal(attention()?.kind, 'done')
    assert.deepEqual([answer().text, answer().sessionId, answer().from], ['pronto', 'c1', 'crush-turn-end'])
  })

  test('a cancelled permission outcome does not undo the end; an interrupt and a failure are done and keep the last answer', () => {
    run('done', { session_id: 'c1', last_assistant_message: 'pronto' })
    run('resume', { decision: 'cancelled' })
    assert.equal(attention()?.kind, 'done')
    run('start', {})
    run('done', { hook_event_name: 'Interrupt', session_id: 'c1' })
    assert.equal(attention()?.kind, 'done')
    run('start', {})
    run('done', { hook_event_name: 'StopFailure', error: 'boom' })
    assert.equal(attention()?.kind, 'done')
    assert.equal(answer().text, 'pronto')
  })

  test('garbage on stdin, a missing env and an unknown kind never fail or print', () => {
    run('done', 'not json')
    run('start', {}, { TETHER_HOME: '' })
    run('other', {})
    assert.equal(attention()?.kind, 'done')
  })

  test('no secrets: the program reads only TETHER_HOME and TETHER_SLOT_ID from the env and holds no path or token', () => {
    const src = crushHookSource()
    assert.deepEqual([...src.matchAll(/process\.env\.(\w+)/g)].map((m) => m[1]).sort(), ['TETHER_HOME', 'TETHER_SLOT_ID'])
    assert.doesNotMatch(src, /MCP_KEY|Bearer|[A-Za-z]:[\\/]/)
  })
})

describe('crush contribution', () => {
  test('profiles crush and crush-dev, reported turns, reserved session flags, TETHER_CRUSH_ARGS', () => {
    assert.equal(crushAgent.name, 'crush')
    assert.deepEqual(crushAgent.defaultProfiles({}, 'win32'), [
      { id: 'crush', name: 'Crush', agent: 'crush', args: [], default: true },
      { id: 'crush-dev', name: 'Crush modo dev', agent: 'crush', args: ['--yolo'] },
    ])
    assert.deepEqual(crushAgent.attention, { idle: false, bel: false })
    assert.deepEqual(Object.keys(crushAgent.reservedArgs).sort(), ['--continue', '--session', '-C', '-s'])
    assert.equal(crushAgent.envArgsVar, 'TETHER_CRUSH_ARGS')
    assert.equal(crushAgent.mcp!.http, true)
  })

  test('crushLiteral: backslash, dollar and backtick are escaped; only ${TETHER_MCP_KEY} stays live', () => {
    assert.equal(crushLiteral('Bearer ${TETHER_MCP_KEY}'), 'Bearer ${TETHER_MCP_KEY}')
    assert.equal(crushLiteral('$(rm -rf x) `id` $HOME ${OTHER} C:\\a\\b'), '\\$(rm -rf x) \\`id\\` \\$HOME \\${OTHER} C:\\\\a\\\\b')
    assert.equal(crushLiteral('a ${TETHER_MCP_KEY} $X ${TETHER_MCP_KEY}'), 'a ${TETHER_MCP_KEY} \\$X ${TETHER_MCP_KEY}')
    assert.deepEqual(crushMcpServer({ url: 'u' }), { type: 'http', url: 'u' })
    assert.deepEqual(crushMcpServer({ command: 'node', args: ['$A'], env: { K: '`v`' }, cwd: '/x' }), { type: 'stdio', command: 'node', args: ['\\$A'], env: { K: '\\`v\\`' } })
  })

  test('MCP: HTTP as type http with the key left as ${TETHER_MCP_KEY}, stdio as command with every other value escaped; the hooks stay; a relaunch starts empty; collisions refused', async () => {
    const p = await planOf({})
    const A = 'C:/h/a.json'
    const B = 'C:/h/b.json'
    const files: Record<string, unknown> = {
      [A]: { mcpServers: { tether: { type: 'http', url: 'http://localhost:1/mcp', headers: { Authorization: 'Bearer ${TETHER_MCP_KEY}' } } } },
      [B]: { mcpServers: { bridge: { command: 'node', args: ['bridge.js', '$(x)'], env: { K: 'v$' } } } },
    }
    const m = crushMcp({ read: async (f) => (f === join(slotDir(), 'crush.json') ? readFileSync(f, 'utf8') : JSON.stringify(files[f])) })
    const two = await m.inject(await m.inject(p, A, ['tether']), B, ['bridge'])
    assert.deepEqual(configOf().mcp, {
      tether: { type: 'http', url: 'http://localhost:1/mcp', headers: { Authorization: 'Bearer ${TETHER_MCP_KEY}' } },
      bridge: { type: 'stdio', command: 'node', args: ['bridge.js', '\\$(x)'], env: { K: 'v\\$' } },
    })
    assert.deepEqual(Object.keys(configOf().hooks).length, 6)
    assert.deepEqual(two.args, p.args)
    assert.deepEqual(two.mcpServers, { tether: A, bridge: B })
    await assert.rejects(Promise.resolve(m.inject(two, 'C:/h/c.json', ['bridge'])), McpNameCollisionError)
    await planOf({})
    assert.deepEqual(configOf().mcp, {})
    assert.deepEqual(Object.keys(crushConfig('node', '/s', { a: { url: 'u' } }, 'linux').mcp as object), ['a'])
  })

  test('skills: the ones meant for crush in options.skills_paths of the slot file (added once); the args are not touched', async () => {
    const lib = join(dir, 'lib')
    for (const [name, extra] of [['todo', ''], ['only-claude', 'agents: claude\n']] as const) {
      mkdirSync(join(lib, name), { recursive: true })
      writeFileSync(join(lib, name, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n${extra}---\n\nbody\n`)
    }
    const skills = loadSkills(lib)
    const bundle: SkillBundle = { skills, home: join(dir, 'home'), version: skillsVersion(skills), exec }
    const base = await planOf({})
    const out = await crushAgent.skills!.inject(base, bundle)
    await crushAgent.skills!.inject(out, bundle)
    assert.deepEqual(out.args, base.args)
    const paths = configOf().options!.skills_paths
    assert.equal(paths.length, 1)
    assert.ok(existsSync(join(paths[0]!, 'todo', 'SKILL.md')))
    assert.ok(!existsSync(join(paths[0]!, 'only-claude')))
    assert.equal(Object.keys(configOf().hooks).length, 6)
    // the person's layer kept: nothing written
    const kept: LaunchPlan = { ...base, env: { ...base.env, CRUSH_GLOBAL_CONFIG: join(dir, 'mine') } }
    assert.equal(await crushAgent.skills!.inject(kept, bundle), kept)
  })

  test('doctor: install hint, version parsed from "crush version v1.0.0", hooks as the turn report, the layer check', async () => {
    const checks = crushDoctor({ resolve: async () => ({ command: 'crush.exe', prefix: [], found: true, via: 'binary' }), run: () => 'crush version v1.0.0', exists: async () => false, env: {} })
    assert.equal(checks.length, 3)
    const [install, turn, layer] = await Promise.all(checks.map((c) => c()))
    assert.deepEqual([install!.level, turn!.level, layer!.level], ['OK', 'OK', 'OK'])
    assert.match(install!.hint ?? install!.detail, /1\.0\.0/)
  })

  test('activate registers the agent and the three doctor checks', () => {
    const agents: string[] = []
    let checks = 0
    const api = { agents: { register: (a: { name: string }) => { agents.push(a.name); return { dispose() {} } } }, doctor: { register: () => { checks++; return { dispose() {} } } } }
    const out = activate(api as unknown as Parameters<typeof activate>[0])
    assert.deepEqual(agents, ['crush'])
    assert.equal(checks, 3)
    assert.equal(out.length, 4)
  })

  test('registered in the daemon index right after grok, in the catalog, with its AgentUi; off by default (no level, no companion)', () => {
    const ids = daemonIndex.map((e) => e.manifest.id)
    assert.equal(ids.indexOf('crush'), ids.indexOf('grok') + 1)
    assert.ok(manifests.includes(manifest))
    assert.deepEqual(manifest.hosts, ['renderer', 'daemon'])
    assert.equal(crushUi.name, 'crush')
    assert.equal(crushUi.label, 'Crush')
    const { builtin, default: byDefault, companions } = PRODUCT_EXTENSIONS
    assert.ok(![...builtin, ...byDefault, ...Object.keys(companions)].includes('crush'))
  })

  test('the adapter does not know the session of a binding', async () => {
    assert.equal(await crushAdapter.sessionExists({} as Binding), 'unknown')
  })
})
