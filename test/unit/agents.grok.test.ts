// The Grok Build agent (extensions/grok, src/agents/grok.ts): the exact launch plan, the per-slot plugin folder (plugin.json, hooks,
// .mcp.json) handed over by --plugin-dir and --no-leader, the hook program that reports the turn (an interrupted turn included, a
// late StopCancelled never ending the new turn), MCP into the same folder, skills as a plugin of the kit, the doctor and the place
// in the registries. Nothing in the project or in the person's ~/.grok is written; grok itself is never run.
// The doctor first: it reaches the daemon index (and this extension) through the agent loader, as in every real host.
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { activate, grokAgent, grokDoctor, grokMcp } from '../../extensions/grok/daemon.ts'
import { grokUi } from '../../extensions/grok/ui.ts'
import { manifest } from '../../extensions/grok/manifest.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import { ENV_GROK_CMD, grokAdapter, grokHookSource, grokMcpServer } from '../../src/agents/grok.ts'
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
  dir = mkdtempSync(join(tmpdir(), 'tether-grok-'))
  home = join(dir, 'th')
  project = join(dir, 'project')
  mkdirSync(project, { recursive: true })
})
after(() => { rmSync(dir, { recursive: true, force: true }) })

const exec = createExecutor({ mode: 'inline' })
const slot = (cwd: string): SlotMeta => ({ v: 1, slotId: 's1', agent: 'grok', cwd, args: ['--model', 'grok-build'], createdAt: '2026-12-17T00:00:00Z' })
const slotDir = () => join(home, 'mcp', 'grok', 's1')
type Hooks = Record<string, { matcher?: string; hooks: { type: string; command: string; args: string[]; env: Record<string, string> }[] }[]>
const hooksOf = () => (JSON.parse(readFileSync(join(slotDir(), 'hooks', 'hooks.json'), 'utf8')) as { hooks: Hooks }).hooks
const mcpOf = () => (JSON.parse(readFileSync(join(slotDir(), '.mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> }).mcpServers

/** Runs `fn` with process.env patched (undefined deletes), restoring it after. */
async function withEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(patch).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  try { return await fn() } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
}
const planOf = (patch: Record<string, string | undefined>, extra: Partial<Parameters<typeof grokAdapter.plan>[0]> = {}) =>
  withEnv({ [ENV_GROK_CMD]: 'grok', ...patch }, () => Promise.resolve(grokAdapter.plan({ slot: slot(project), home, extraArgs: [], profile: { args: [], env: {} }, exec, ...extra })))

describe('grok launch plan', () => {
  test('profile grok: --no-leader and the slot plugin first, then the slot args; TETHER_* env only; no GROK_*, XAI or HOME set', async () => {
    const p = await planOf({ [ENV_GROK_CMD]: 'C:/bin/grok.exe', CLAUDECODE_TEST_VAR: '1' }, { extraArgs: ['--debug-off'] })
    assert.equal(p.command, 'C:/bin/grok.exe')
    assert.deepEqual(p.args, ['--no-leader', '--plugin-dir', slotDir(), '--model', 'grok-build', '--debug-off'])
    assert.equal(p.cwd, await canonicalDir(project))
    assert.equal(p.env[ENV_SLOT], 's1')
    assert.equal(p.env[ENV_AGENT], 'grok')
    assert.equal(p.env[ENV_HOME], home)
    assert.equal(p.env.CLAUDECODE_TEST_VAR, undefined)
    for (const k of ['GROK_HOME', 'GROK_CONFIG', 'GROK_CONFIG_PATH', 'GROK_DISABLE_AUTOUPDATER', 'XAI_API_KEY']) assert.equal(p.env[k] === process.env[k], true, `${k} is the person's, never ours`)
    assert.deepEqual(mcpOf(), {})
    for (const f of ['plugin.json', join('hooks', 'hooks.json'), join('hooks', 'report.mjs'), '.mcp.json']) assert.ok(existsSync(join(slotDir(), f)), f)
    assert.equal(JSON.parse(readFileSync(join(slotDir(), 'plugin.json'), 'utf8')).name, 'tether-slot')
    assert.ok(!existsSync(join(project, '.grok')) && !existsSync(join(project, '.mcp.json')))
  })

  test('profile grok-dev: --always-approve before the slot args; a binding resumes with --resume <id> in its folder', async () => {
    const dev = await planOf({}, { profile: { args: ['--always-approve'], env: { FOO: '1' } } })
    assert.deepEqual(dev.args, ['--no-leader', '--plugin-dir', slotDir(), '--always-approve', '--model', 'grok-build'])
    assert.equal(dev.env.FOO, '1')
    const other = join(dir, 'other')
    mkdirSync(other, { recursive: true })
    const r = await planOf({}, { resume: { sessionId: 'abc', cwd: other } as never })
    assert.deepEqual(r.args, ['--no-leader', '--plugin-dir', slotDir(), '--resume', 'abc', '--model', 'grok-build'])
    assert.equal(r.cwd, await canonicalDir(other))
    assert.ok(!r.args.includes('--trust'), 'folder trust is the person\'s answer')
  })

  test('hooks.json: UserPromptSubmit start, Notification permission_prompt waiting, Stop, StopFailure and StopCancelled done; a program with args, TETHER_* in each env', async () => {
    await planOf({})
    const h = hooksOf()
    assert.deepEqual(Object.keys(h), ['UserPromptSubmit', 'Notification', 'Stop', 'StopFailure', 'StopCancelled'])
    const script = join(slotDir(), 'hooks', 'report.mjs')
    assert.deepEqual(h.UserPromptSubmit![0]!.hooks[0]!.args, [script, 'start'])
    assert.equal(h.Notification![0]!.matcher, 'permission_prompt')
    assert.deepEqual(h.Notification![0]!.hooks[0]!.args, [script, 'waiting'])
    for (const ev of ['Stop', 'StopFailure', 'StopCancelled']) assert.deepEqual(h[ev]![0]!.hooks[0]!.args, [script, 'done'], ev)
    const first = h.Stop![0]!.hooks[0]!
    assert.deepEqual([first.type, first.command], ['command', 'node'])
    assert.deepEqual(first.env, { TETHER_HOME: home, TETHER_SLOT_ID: 's1' })
    assert.doesNotMatch(readFileSync(join(slotDir(), 'hooks', 'hooks.json'), 'utf8'), /MCP_KEY|Bearer/)
  })
})

describe('the hook program', () => {
  const run = (kind: string, payload: unknown, env: Record<string, string> = {}) => {
    const h = join(dir, 'hookrun', 'hooks')
    mkdirSync(h, { recursive: true })
    const script = join(h, 'report.mjs')
    writeFileSync(script, grokHookSource())
    const r = spawnSync(process.execPath, [script, kind], { input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8', env: { PATH: process.env.PATH ?? '', TETHER_HOME: home, TETHER_SLOT_ID: 'hk', ...env } })
    assert.equal(r.status, 0)
    assert.equal(r.stdout, '')
    return r
  }
  const attention = () => parseAttentionReport(readFileSync(slotAttentionPath(home, 'hk'), 'utf8'))
  const answer = () => JSON.parse(readFileSync(slotAnswerPath(home, 'hk'), 'utf8')) as { text: string; sessionId: string; from: string }

  test('start, waiting, done: the files the daemon reads; done writes the answer first', () => {
    run('start', { sessionId: 'g1', promptId: 'p1' })
    assert.equal(attention()?.kind, 'start')
    run('waiting', { sessionId: 'g1', promptId: 'p1' })
    assert.equal(attention()?.kind, 'waiting')
    run('done', { sessionId: 'g1', promptId: 'p1', lastAssistantMessage: 'pronto' })
    assert.equal(attention()?.kind, 'done')
    assert.deepEqual([answer().text, answer().sessionId, answer().from], ['pronto', 'g1', 'grok-stop'])
  })

  test('a StopCancelled of the previous turn that arrives after the next start does not end the new turn; the new turn\'s own done does', () => {
    run('start', { sessionId: 'g1', promptId: 'p2' })
    run('done', { sessionId: 'g1', promptId: 'p1' })
    assert.equal(attention()?.kind, 'start')
    run('done', { sessionId: 'g1', promptId: 'p2' })
    assert.equal(attention()?.kind, 'done')
    run('done', { sessionId: 'g1', promptId: 'p1' })
    assert.equal(attention()?.kind, 'done')
  })

  test('an interrupted turn (StopCancelled, no answer) is reported done; a done with no promptId (the session\'s own) settles; the session-end Stop writes no answer', () => {
    run('start', { sessionId: 'g1', promptId: 'p3' })
    run('done', { sessionId: 'g1', promptId: 'p3' })
    assert.equal(attention()?.kind, 'done')
    assert.notEqual(answer().text, undefined)
    run('start', { sessionId: 'g1', promptId: 'p4' })
    run('done', { sessionId: 'g1', reason: 'channel_closed', lastAssistantMessage: 'old' })
    assert.equal(attention()?.kind, 'done')
    assert.equal(answer().text, 'pronto')
  })

  test('a subagent\'s start and done (payload with subagentType) report nothing; its permission prompt still waits for the person', () => {
    run('start', { sessionId: 'g1', promptId: 'p5' })
    run('done', { sessionId: 'g1', subagentType: 'explore', lastAssistantMessage: 'sub answer' })
    assert.equal(attention()?.kind, 'start')
    assert.equal(answer().text, 'pronto')
    run('waiting', { sessionId: 'g1', subagentType: 'explore' })
    assert.equal(attention()?.kind, 'waiting')
  })

  test('the snake_case aliases work; garbage on stdin and a missing env never fail or print', () => {
    run('done', { session_id: 'g2', last_assistant_message: 'alias' })
    assert.equal(answer().text, 'alias')
    run('done', 'not json')
    assert.equal(attention()?.kind, 'done')
    run('start', {}, { TETHER_HOME: '' })
  })

  test('no secrets: the program reads only TETHER_HOME and TETHER_SLOT_ID from the env and holds no path or token', () => {
    const src = grokHookSource()
    assert.deepEqual([...src.matchAll(/process\.env\.(\w+)/g)].map((m) => m[1]).sort(), ['TETHER_HOME', 'TETHER_SLOT_ID'])
    assert.doesNotMatch(src, /MCP_KEY|Bearer|[A-Za-z]:[\\/]/)
  })
})

describe('grok contribution', () => {
  test('profiles grok and grok-dev, reported turns, reserved resume flags, TETHER_GROK_ARGS', () => {
    assert.equal(grokAgent.name, 'grok')
    assert.deepEqual(grokAgent.defaultProfiles({}, 'win32'), [
      { id: 'grok', name: 'Grok Build', agent: 'grok', args: [], default: true },
      { id: 'grok-dev', name: 'Grok Build modo dev', agent: 'grok', args: ['--always-approve'] },
    ])
    assert.deepEqual(grokAgent.attention, { idle: false, bel: false })
    assert.deepEqual(Object.keys(grokAgent.reservedArgs).sort(), ['--continue', '--fork-session', '--resume', '--session-id', '-c', '-r', '-s'])
    assert.equal(grokAgent.envArgsVar, 'TETHER_GROK_ARGS')
    assert.equal(grokAgent.mcp!.http, true)
  })

  test('MCP: HTTP as type http with the key left as ${TETHER_MCP_KEY}, stdio as command; the hooks stay; a relaunch starts empty; collisions refused', async () => {
    const p = await planOf({})
    const A = 'C:/h/a.json'
    const B = 'C:/h/b.json'
    const files: Record<string, unknown> = {
      [A]: { mcpServers: { tether: { type: 'http', url: 'http://localhost:1/mcp', headers: { Authorization: 'Bearer ${TETHER_MCP_KEY}' } } } },
      [B]: { mcpServers: { bridge: { command: 'node', args: ['bridge.js'], env: { K: 'v' } } } },
    }
    const m = grokMcp({ read: async (f) => (f === join(slotDir(), '.mcp.json') ? readFileSync(f, 'utf8') : JSON.stringify(files[f])) })
    const two = await m.inject(await m.inject(p, A, ['tether']), B, ['bridge'])
    assert.deepEqual(mcpOf(), {
      tether: { type: 'http', url: 'http://localhost:1/mcp', headers: { Authorization: 'Bearer ${TETHER_MCP_KEY}' } },
      bridge: { command: 'node', args: ['bridge.js'], env: { K: 'v' } },
    })
    assert.deepEqual(Object.keys(hooksOf()), ['UserPromptSubmit', 'Notification', 'Stop', 'StopFailure', 'StopCancelled'])
    assert.doesNotMatch(readFileSync(join(slotDir(), '.mcp.json'), 'utf8'), /Bearer [^$]/)
    assert.deepEqual(two.args, p.args)
    assert.deepEqual(two.mcpServers, { tether: A, bridge: B })
    await assert.rejects(Promise.resolve(m.inject(two, 'C:/h/c.json', ['bridge'])), McpNameCollisionError)
    await planOf({})
    assert.deepEqual(mcpOf(), {})
    assert.deepEqual(grokMcpServer({ url: 'u' }), { type: 'http', url: 'u' })
  })

  test('skills: the ones meant for grok as a plugin of the kit, --plugin-dir first', async () => {
    const lib = join(dir, 'lib')
    for (const [name, extra] of [['todo', ''], ['only-claude', 'agents: claude\n']] as const) {
      mkdirSync(join(lib, name), { recursive: true })
      writeFileSync(join(lib, name, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n${extra}---\n\nbody\n`)
    }
    const skills = loadSkills(lib)
    const bundle: SkillBundle = { skills, home: join(dir, 'home'), version: skillsVersion(skills), exec }
    const base: LaunchPlan = { command: 'grok', args: ['--model', 'x'], cwd: '.', env: {} }
    const out = await grokAgent.skills!.inject(base, bundle)
    assert.equal(out.args[0], '--plugin-dir')
    assert.deepEqual(out.args.slice(2), ['--model', 'x'])
    assert.ok(existsSync(join(out.args[1]!, 'skills', 'todo', 'SKILL.md')))
    assert.ok(!existsSync(join(out.args[1]!, 'skills', 'only-claude')))
  })

  test('doctor: install hint, version parsed from "grok 1.0.112 (hash)", hooks as the turn report', async () => {
    const checks = grokDoctor({ resolve: async () => ({ command: 'grok.exe', prefix: [], found: true, via: 'binary' }), run: () => 'grok 1.0.112 (87734434fd21)' })
    assert.equal(checks.length, 2)
    const [install, turn] = await Promise.all(checks.map((c) => c()))
    assert.deepEqual([install!.level, turn!.level], ['OK', 'OK'])
    assert.match(install!.hint ?? install!.detail, /1\.0\.112/)
  })

  test('activate registers the agent and the two doctor checks', () => {
    const agents: string[] = []
    let checks = 0
    const api = { agents: { register: (a: { name: string }) => { agents.push(a.name); return { dispose() {} } } }, doctor: { register: () => { checks++; return { dispose() {} } } } }
    const out = activate(api as unknown as Parameters<typeof activate>[0])
    assert.deepEqual(agents, ['grok'])
    assert.equal(checks, 2)
    assert.equal(out.length, 3)
  })

  test('registered in the daemon index right after qwen, in the catalog, with its AgentUi; off by default (no level, no companion)', () => {
    const ids = daemonIndex.map((e) => e.manifest.id)
    assert.equal(ids.indexOf('grok'), ids.indexOf('qwen') + 1)
    assert.ok(manifests.includes(manifest))
    assert.deepEqual(manifest.hosts, ['renderer', 'daemon'])
    assert.equal(grokUi.name, 'grok')
    assert.equal(grokUi.label, 'Grok Build')
    const { builtin, default: byDefault, companions } = PRODUCT_EXTENSIONS
    assert.ok(![...builtin, ...byDefault, ...Object.keys(companions)].includes('grok'))
  })

  test('the adapter does not know the session of a binding', async () => {
    assert.equal(await grokAdapter.sessionExists({} as Binding), 'unknown')
  })
})
