// The OpenCode agent (extensions/opencode, src/agents/opencode.ts): the exact launch plan (always --standalone), the
// OPENCODE_CONFIG_CONTENT layer (MCP in the v2 shape, skills, the slot's plugin, merged over the user's own value without
// replacing it), the per-slot plugin that reports the root sessions' turns, the doctor and its place in the registries.
// Nothing in the project or in the user's ~/.config/opencode is written.
// The doctor first: it reaches the daemon index (and this extension) through the agent loader, as in every real host.
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { after, before, describe, test } from 'node:test'
import { activate, checkOpencodeContent, checkOpencodeMajor, opencodeAgent, opencodeDoctor, opencodeMcp } from '../../extensions/opencode/daemon.ts'
import { opencodeUi } from '../../extensions/opencode/ui.ts'
import { manifest } from '../../extensions/opencode/manifest.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import {
  ENV_OPENCODE_CMD, ENV_OPENCODE_CONFIG_CONTENT, ENV_OPENCODE_NO_AUTOUPDATE, OPENCODE_INSTALL_HINT, OPENCODE_PACKAGE_JSON, OPENCODE_UNSAFE_ARG,
  mergeOpencodeContent, opencodeAdapter, opencodeMcpServer, opencodePluginSource,
} from '../../src/agents/opencode.ts'
import { McpNameCollisionError } from '../../src/agents/mcp.ts'
import type { SkillBundle } from '../../src/agents/skills.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT, type LaunchPlan } from '../../src/agents/types.ts'
import type { Binding, SlotMeta } from '../../src/core/event.ts'
import { canonicalDir, slotAttentionPath } from '../../src/core/paths.ts'
import { parseAttentionReport } from '../../src/daemon/attention.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { loadSkills, skillsVersion } from '../../src/exec/ops-agents.ts'

let dir: string
let home: string
let project: string
let userCfg: string
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'tether-opencode-'))
  home = join(dir, 'th')
  project = join(dir, 'project')
  userCfg = join(dir, 'user-config', 'opencode')
  mkdirSync(project, { recursive: true })
  mkdirSync(userCfg, { recursive: true })
  writeFileSync(join(userCfg, 'opencode.json'), '{"mcp":{"servers":{"mine":{"type":"local","command":["x"]}}}}')
})
after(() => { rmSync(dir, { recursive: true, force: true }) })

const exec = createExecutor({ mode: 'inline' })
const slot = (cwd: string): SlotMeta => ({ v: 1, slotId: 's1', agent: 'opencode', cwd, args: ['--model', 'anthropic/x'], createdAt: '2026-12-13T00:00:00Z' })
const plugDir = () => join(home, 'mcp', 'opencode', 's1')
const content = (p: LaunchPlan) => JSON.parse(p.env[ENV_OPENCODE_CONFIG_CONTENT]!) as Record<string, unknown>

/** Runs `fn` with process.env patched (undefined deletes), restoring it after. */
async function withEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(patch).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  try { return await fn() } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
}

const planOf = (patch: Record<string, string | undefined>, extra: Partial<Parameters<typeof opencodeAdapter.plan>[0]> = {}) =>
  withEnv(patch, () => Promise.resolve(opencodeAdapter.plan({ slot: slot(project), home, extraArgs: [], profile: { args: [], env: {} }, exec, ...extra })))

describe('opencode launch plan', () => {
  test('profile opencode: command, --standalone first, slot args; TETHER_* env, autoupdate off, plugin in the config content', async () => {
    const p = await planOf({ [ENV_OPENCODE_CMD]: 'C:/bin/opencode.exe', [ENV_OPENCODE_NO_AUTOUPDATE]: undefined, [ENV_OPENCODE_CONFIG_CONTENT]: undefined, CLAUDECODE_TEST_VAR: '1' },
      { extraArgs: ['--prompt', 'oi'] })
    assert.equal(p.command, 'C:/bin/opencode.exe')
    assert.deepEqual(p.args, ['--standalone', '--model', 'anthropic/x', '--prompt', 'oi'])
    assert.equal(p.cwd, await canonicalDir(project))
    assert.equal(p.env[ENV_SLOT], 's1')
    assert.equal(p.env[ENV_AGENT], 'opencode')
    assert.equal(p.env[ENV_HOME], home)
    assert.equal(p.env[ENV_OPENCODE_NO_AUTOUPDATE], '1')
    assert.equal(p.env.CLAUDECODE_TEST_VAR, undefined)
    assert.equal(p.env.OPENCODE_CONFIG_DIR, undefined)
    assert.equal(p.env.OPENCODE_CONFIG, undefined)
    assert.equal(p.mcpServers, undefined)
    assert.deepEqual(content(p), { plugins: [plugDir()] })
  })

  test('profile opencode-dev: --auto after --standalone; profile env on top; the user\'s OPENCODE_DISABLE_AUTOUPDATE wins', async () => {
    const p = await planOf({ [ENV_OPENCODE_CMD]: 'node C:/npm/node_modules/@opencode/cli/bin/opencode.cjs', [ENV_OPENCODE_NO_AUTOUPDATE]: '0', [ENV_OPENCODE_CONFIG_CONTENT]: undefined },
      { profile: { args: [OPENCODE_UNSAFE_ARG], env: { OPENCODE_X: 'y' } } })
    assert.equal(p.command, 'node')
    assert.deepEqual(p.args, ['C:/npm/node_modules/@opencode/cli/bin/opencode.cjs', '--standalone', '--auto', '--model', 'anthropic/x'])
    assert.equal(p.env.OPENCODE_X, 'y')
    assert.equal(p.env[ENV_OPENCODE_NO_AUTOUPDATE], '0')
  })

  test('a binding is resumed with --session <id> in its folder (the slot never writes one by itself)', async () => {
    const other = join(dir, 'other')
    mkdirSync(other, { recursive: true })
    const binding = { sessionId: 'ses_abc', cwd: other, title: 'minha sessão' } as Binding
    const p = await planOf({ [ENV_OPENCODE_CMD]: 'opencode' }, { resume: binding })
    assert.deepEqual(p.args, ['--standalone', '--session', 'ses_abc', '--model', 'anthropic/x'])
    assert.equal(p.cwd, await canonicalDir(other))
    assert.equal(opencodeAdapter.resumes, false)
    assert.equal(await opencodeAdapter.sessionExists(binding), 'unknown')
    assert.equal(await opencodeAdapter.title(binding), 'minha sessão')
  })

  test('the user\'s own OPENCODE_CONFIG_CONTENT is the base: kept whole, the plugin appended to their plugins', async () => {
    const user = { model: 'anthropic/claude', plugins: ['their-plugin'], mcp: { servers: { mine: { type: 'remote', url: 'https://x' } } } }
    const p = await planOf({ [ENV_OPENCODE_CMD]: 'opencode', [ENV_OPENCODE_CONFIG_CONTENT]: JSON.stringify(user) })
    assert.deepEqual(content(p), { ...user, plugins: ['their-plugin', plugDir()] })
  })

  test('the slot folder holds the plugin (server.js, package.json); the project and the user\'s config folder are untouched', async () => {
    const before = readFileSync(join(userCfg, 'opencode.json'), 'utf8')
    await planOf({ [ENV_OPENCODE_CMD]: 'opencode', XDG_CONFIG_HOME: join(dir, 'user-config') })
    assert.deepEqual(readdirSync(plugDir()).sort(), ['package.json', 'server.js'])
    assert.equal(readFileSync(join(plugDir(), 'server.js'), 'utf8'), opencodePluginSource())
    assert.equal(readFileSync(join(plugDir(), 'package.json'), 'utf8'), OPENCODE_PACKAGE_JSON)
    assert.deepEqual(JSON.parse(OPENCODE_PACKAGE_JSON), { private: true, type: 'module' }, 'no name/exports: opencode loads the root server.js')
    assert.deepEqual(readdirSync(project), [], 'no opencode.json nor .opencode/ in the project')
    assert.deepEqual(readdirSync(userCfg), ['opencode.json'])
    assert.equal(readFileSync(join(userCfg, 'opencode.json'), 'utf8'), before)
  })
})

describe('OPENCODE_CONFIG_CONTENT merge', () => {
  test('servers in the v2 shape: stdio as local command[] + environment, HTTP as remote with {env:VAR} and no OAuth', () => {
    assert.deepEqual(opencodeMcpServer({ command: 'node', args: ['door.js', '--x'], env: { TETHER_SLOT_ID: 's1' } }),
      { type: 'local', command: ['node', 'door.js', '--x'], environment: { TETHER_SLOT_ID: 's1' } })
    assert.deepEqual(opencodeMcpServer({ type: 'http', url: 'http://localhost:9/mcp/s1', headers: { Authorization: 'Bearer ${TETHER_DOOR_KEY}' } }),
      { type: 'remote', url: 'http://localhost:9/mcp/s1', headers: { Authorization: 'Bearer {env:TETHER_DOOR_KEY}' }, oauth: false })
  })

  test('never replaces a value already there: a server of the same name, a non-list skills; lists add up once', () => {
    const user = JSON.stringify({ mcp: { servers: { tether: { type: 'local', command: ['mine'] } } }, skills: 'not-a-list', plugins: ['p'] })
    const r = mergeOpencodeContent(user, { servers: { tether: { command: 'node' }, 'tether-browser': { command: 'node', args: ['b.js'] } }, skills: ['C:/sk'], plugins: ['p', 'C:/plug'] })
    assert.deepEqual(JSON.parse(r.text), {
      mcp: { servers: { tether: { type: 'local', command: ['mine'] }, 'tether-browser': { type: 'local', command: ['node', 'b.js'] } } },
      skills: 'not-a-list',
      plugins: ['p', 'C:/plug'],
    })
    assert.deepEqual(r.kept, ['mcp.servers.tether', 'skills'])
  })

  test('a value that is not a JSON object is left untouched, whole', () => {
    const r = mergeOpencodeContent('{ // jsonc', { plugins: ['C:/plug'] })
    assert.equal(r.text, '{ // jsonc')
    assert.deepEqual(r.kept, [ENV_OPENCODE_CONFIG_CONTENT])
    assert.deepEqual(JSON.parse(mergeOpencodeContent(undefined, { skills: ['a'] }).text), { skills: ['a'] })
  })
})

describe('opencode plugin (server.js)', () => {
  type Ev = { type: string; data: Record<string, unknown> }
  /** Imports the written server.js and runs its setup with a fake ctx whose event stream yields what `push` gives it. */
  async function bind(sessions: Record<string, { parentID?: string }> = {}) {
    const file = join(dir, 'plug', `server-${Math.random().toString(36).slice(2)}.js`)
    mkdirSync(join(dir, 'plug'), { recursive: true })
    writeFileSync(join(dir, 'plug', 'package.json'), OPENCODE_PACKAGE_JSON)
    writeFileSync(file, opencodePluginSource())
    // The module reads TETHER_HOME/TETHER_SLOT_ID when it loads, as in the standalone server.
    const mod = await withEnv({ TETHER_HOME: home, TETHER_SLOT_ID: 'p1' }, () => import(pathToFileURL(file).href)) as { default: { id: string; setup: (ctx: unknown) => unknown } }
    const queue: Ev[] = []
    let wake: (() => void) | undefined
    let subscribed: { types?: string[] } | undefined
    const gets: string[] = []
    const ctx = {
      session: { get: async ({ sessionID }: { sessionID: string }) => { gets.push(sessionID); if (!(sessionID in sessions)) throw new Error('nope'); return { id: sessionID, ...sessions[sessionID] } } },
      event: {
        subscribe(opts: { types?: string[]; signal: AbortSignal }) {
          subscribed = opts
          return (async function* () {
            while (!opts.signal.aborted) {
              if (!queue.length) await new Promise<void>((r) => { wake = r; opts.signal.addEventListener('abort', () => r(), { once: true }) })
              while (queue.length) yield queue.shift()!
            }
          })()
        },
      },
    }
    const cleanup = await withEnv({ TETHER_HOME: home, TETHER_SLOT_ID: 'p1' }, async () => mod.default.setup(ctx)) as () => void
    const settle = () => new Promise((r) => setTimeout(r, 20))
    return {
      id: mod.default.id,
      types: () => subscribed?.types,
      gets,
      cleanup,
      async push(...events: Ev[]) { queue.push(...events); wake?.(); await settle() },
    }
  }
  const attention = () => existsSync(slotAttentionPath(home, 'p1')) ? parseAttentionReport(readFileSync(slotAttentionPath(home, 'p1'), 'utf8')) : undefined
  const status = (sessionID: string, type: string): Ev => ({ type: 'session.status', data: { sessionID, status: { type } } })

  test('a plain { id, setup } module subscribed to session.status (session.idle as fallback), session.created and permission.asked', async () => {
    const p = await bind()
    assert.equal(p.id, 'tether.turn')
    assert.deepEqual(p.types()!.slice().sort(), ['permission.asked', 'session.created', 'session.idle', 'session.status'])
    p.cleanup()
  })

  test('root session: busy → start, retry stays busy, idle → done; an idle without a busy reports nothing', async () => {
    rmSync(slotAttentionPath(home, 'p1'), { force: true })
    const p = await bind()
    await p.push({ type: 'session.created', data: { sessionID: 'root' } }, status('root', 'idle'))
    assert.equal(attention(), undefined)
    await p.push(status('root', 'busy'))
    assert.deepEqual({ ...attention(), ts: '' }, { ts: '', kind: 'start', sessionId: 'root' })
    await p.push(status('root', 'retry'), status('root', 'idle'))
    assert.deepEqual({ ...attention(), ts: '' }, { ts: '', kind: 'done', sessionId: 'root' })
    assert.deepEqual(p.gets, [], 'session.created told it is a root: no lookup')
    p.cleanup()
  })

  test('a child session (subagent) never ends the person\'s turn: its busy/idle are ignored', async () => {
    const p = await bind()
    await p.push({ type: 'session.created', data: { sessionID: 'root' } }, status('root', 'busy'))
    await p.push({ type: 'session.created', data: { sessionID: 'kid', parentID: 'root' } }, status('kid', 'busy'), status('kid', 'idle'), { type: 'session.idle', data: { sessionID: 'kid' } })
    assert.equal(attention()?.kind, 'start')
    await p.push(status('root', 'idle'))
    assert.equal(attention()?.kind, 'done')
    p.cleanup()
  })

  test('a session seen before the plugin (resumed) is asked once to the server; a child found so is ignored', async () => {
    const p = await bind({ old: {}, oldkid: { parentID: 'old' } })
    await p.push(status('oldkid', 'busy'))
    assert.notEqual(attention()?.sessionId, 'oldkid')
    await p.push(status('old', 'busy'), status('old', 'busy'))
    assert.deepEqual({ ...attention(), ts: '' }, { ts: '', kind: 'start', sessionId: 'old' })
    assert.deepEqual(p.gets, ['oldkid', 'old'])
    p.cleanup()
  })

  test('session.idle closes a turn whose idle status was missed; permission.asked is waiting', async () => {
    const p = await bind()
    await p.push({ type: 'session.created', data: { sessionID: 'r2' } }, status('r2', 'busy'), { type: 'permission.asked', data: { id: 'per_1', sessionID: 'r2', action: 'bash', resources: [] } })
    assert.deepEqual({ ...attention(), ts: '' }, { ts: '', kind: 'waiting', sessionId: 'r2', reason: 'permission_prompt' })
    await p.push({ type: 'session.idle', data: { sessionID: 'r2' } })
    assert.equal(attention()?.kind, 'done')
    p.cleanup()
  })

  test('no secrets: the plugin reads only TETHER_HOME and TETHER_SLOT_ID from the env and holds no path or token', () => {
    const src = opencodePluginSource()
    assert.deepEqual([...src.matchAll(/process\.env\.(\w+)/g)].map((m) => m[1]).sort(), ['TETHER_HOME', 'TETHER_SLOT_ID'])
    assert.doesNotMatch(src, /token|bearer|authorization|api[_-]?key|secret|password/i)
    assert.doesNotMatch(src, /[A-Za-z]:[\\/]|\/home\/|\/Users\//)
  })
})

describe('opencode contribution', () => {
  test('profiles opencode and opencode-dev, reported turns, reserved session flags, TETHER_OPENCODE_ARGS', () => {
    assert.equal(opencodeAgent.name, 'opencode')
    assert.deepEqual(opencodeAgent.defaultProfiles({}, 'win32'), [
      { id: 'opencode', name: 'OpenCode', agent: 'opencode', args: [], default: true },
      { id: 'opencode-dev', name: 'OpenCode modo dev', agent: 'opencode', args: ['--auto'] },
    ])
    assert.deepEqual(opencodeAgent.attention, { idle: false, bel: false })
    assert.deepEqual(Object.keys(opencodeAgent.reservedArgs).sort(), ['--continue', '--server', '--session', '-c', '-s'])
    assert.equal(opencodeAgent.envArgsVar, 'TETHER_OPENCODE_ARGS')
    assert.equal(opencodeAgent.mcp!.http, true)
    assert.equal(opencodeAgent.channel, undefined)
  })

  test('MCP: every server into OPENCODE_CONFIG_CONTENT mcp.servers; no file, args unchanged; collisions refused; no secret', async () => {
    const A = 'C:/h/a.json'
    const B = 'C:/h/b.json'
    const T = 'C:/h/t.json'
    const files: Record<string, unknown> = {
      [A]: { mcpServers: { 'tether-browser': { command: 'node', args: ['browser.js'], env: { TETHER_SLOT_ID: 's1' } } } },
      [B]: { mcpServers: { 'tether-computer': { command: 'node', args: ['computer.js'] } } },
      [T]: { mcpServers: { tether: { type: 'http', url: 'http://localhost:9/mcp/s1', headers: { Authorization: 'Bearer ${TETHER_MCP_KEY}' } } } },
    }
    const m = opencodeMcp({ read: async (f) => JSON.stringify(files[f]) })
    const base: LaunchPlan = { command: 'opencode', args: ['--standalone'], cwd: '.', env: { [ENV_HOME]: 'C:/th', [ENV_SLOT]: 's1', [ENV_OPENCODE_CONFIG_CONTENT]: JSON.stringify({ plugins: ['C:/th/mcp/opencode/s1'] }) } }
    const two = await m.inject(await m.inject(base, A, ['tether-browser']), B, ['tether-computer'])
    const three = await m.inject(two, T, ['tether'])
    assert.deepEqual((content(three).mcp as any).servers.tether, { type: 'remote', url: 'http://localhost:9/mcp/s1', headers: { Authorization: 'Bearer {env:TETHER_MCP_KEY}' }, oauth: false })
    assert.doesNotMatch(three.env[ENV_OPENCODE_CONFIG_CONTENT]!, /dummy|\$\{/)
    assert.deepEqual(two.args, base.args)
    assert.deepEqual(content(two), {
      plugins: ['C:/th/mcp/opencode/s1'],
      mcp: { servers: {
        'tether-browser': { type: 'local', command: ['node', 'browser.js'], environment: { TETHER_SLOT_ID: 's1' } },
        'tether-computer': { type: 'local', command: ['node', 'computer.js'] },
      } },
    })
    assert.doesNotMatch(two.env[ENV_OPENCODE_CONFIG_CONTENT]!, /token|bearer|secret|password|api[_-]?key/i)
    assert.deepEqual(two.mcpServers, { 'tether-browser': A, 'tether-computer': B })
    await assert.rejects(Promise.resolve(m.inject(two, 'C:/h/c.json', ['tether-computer'])), McpNameCollisionError)
  })

  test('skills: the SKILL.md folders under <home>/skills/opencode/skills, added to the content\'s skills list', async () => {
    const lib = join(dir, 'lib')
    for (const [name, extra] of [['todo', ''], ['only-claude', 'agents: claude\n']] as const) {
      mkdirSync(join(lib, name), { recursive: true })
      writeFileSync(join(lib, name, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n${extra}---\n\nbody\n`)
    }
    const skills = loadSkills(lib)
    const bundle: SkillBundle = { skills, home: join(dir, 'home'), version: skillsVersion(skills), exec }
    const base: LaunchPlan = { command: 'opencode', args: ['--standalone'], cwd: '.', env: { [ENV_OPENCODE_CONFIG_CONTENT]: JSON.stringify({ skills: ['C:/their'] }) } }
    const out = await opencodeAgent.skills!.inject(base, bundle)
    const skillsDir = join(bundle.home, 'skills', 'opencode', 'skills')
    assert.deepEqual(out.args, base.args)
    assert.deepEqual(content(out), { skills: ['C:/their', skillsDir] })
    assert.ok(existsSync(join(skillsDir, 'todo', 'SKILL.md')))
    assert.ok(!existsSync(join(skillsDir, 'only-claude')))
  })

  test('skills with agents: agents.<name> in the content; the own agent of the user with that name prevails', async () => {
    const lib = join(dir, 'lib-ag')
    mkdirSync(join(lib, 'dev', 'agents'), { recursive: true })
    writeFileSync(join(lib, 'dev', 'SKILL.md'), '---\nname: dev\ndescription: d\n---\nbody\n')
    writeFileSync(join(lib, 'dev', 'agents', 'knot.md'), '---\nname: knot\ndescription: the "engineer" of x\n---\n\nYou are Knot.\n')
    mkdirSync(join(lib, 'gated'), { recursive: true })
    writeFileSync(join(lib, 'gated', 'SKILL.md'), '---\nname: gated\ndescription: d\nagents: claude\n---\nbody\n')
    mkdirSync(join(lib, 'gated', 'agents'))
    writeFileSync(join(lib, 'gated', 'agents', 'hidden.md'), '---\nname: hidden\ndescription: h\n---\nx\n')
    const skills = loadSkills(lib)
    const bundle: SkillBundle = { skills, home: join(dir, 'home-ag'), version: skillsVersion(skills), exec }
    const out = await opencodeAgent.skills!.inject({ command: 'opencode', args: [], cwd: '.', env: {} }, bundle)
    assert.deepEqual(content(out).agents, { knot: { description: 'the "engineer" of x', mode: 'all', system: 'You are Knot.' } })
    assert.equal(Object.keys(content(out).agents as object).length, 1, 'a skill for another engine brings no agent')
    const mine = { agents: { knot: { description: 'mine', mode: 'primary' }, other: { description: 'o' } } }
    const kept = await opencodeAgent.skills!.inject({ command: 'opencode', args: [], cwd: '.', env: { [ENV_OPENCODE_CONFIG_CONTENT]: JSON.stringify(mine) } }, bundle)
    assert.deepEqual(content(kept).agents, mine.agents)
    assert.deepEqual(mergeOpencodeContent(JSON.stringify(mine), { agents: { knot: { description: 'x', mode: 'all', system: 's' } } }).kept, ['agents.knot'])
    assert.deepEqual(mergeOpencodeContent('{"agents":"x"}', { agents: { knot: { description: 'x', mode: 'all', system: 's' } } }).kept, ['agents'])
  })

  test('doctor: npm install hint, version ≥ 2 (v1 is an ERRO), turn by the slot plugin', async () => {
    assert.equal(OPENCODE_INSTALL_HINT, 'npm i -g @opencode/cli@latest')
    const found = { resolve: async () => ({ command: 'node', prefix: ['C:/npm/opencode.cjs'], found: true, via: 'npm-shim' as const }) }
    const [v2, turn, cfg] = opencodeDoctor({ ...found, run: () => 'opencode v2.5.1\n', env: {} })
    assert.deepEqual(await v2!(), { level: 'OK', name: 'OpenCode', detail: '2.5.1 (C:/npm/opencode.cjs)' })
    assert.equal((await turn!()).level, 'OK')
    assert.equal((await cfg!()).level, 'OK')
    const [v1] = opencodeDoctor({ ...found, run: () => '1.19.6' })
    const r1 = await v1!()
    assert.equal(r1.level, 'ERRO')
    assert.match(r1.hint!, /npm i -g @opencode\/cli@latest/)
    const [missing] = opencodeDoctor({ resolve: async () => ({ command: 'opencode', prefix: [], found: false, via: 'none' }) })
    const m = await missing!()
    assert.equal(m.level, 'AVISO')
    assert.match(m.hint!, /npm i -g @opencode\/cli@latest/)
    assert.equal(checkOpencodeMajor({ level: 'AVISO', name: 'x', detail: 'y' }).level, 'AVISO')
  })

  test('doctor: the user\'s OPENCODE_CONFIG_CONTENT — added to, or what of theirs prevails', () => {
    assert.equal(checkOpencodeContent({}).level, 'OK')
    assert.equal(checkOpencodeContent({ [ENV_OPENCODE_CONFIG_CONTENT]: '{"model":"a","plugins":["p"]}' }).level, 'OK')
    const clash = checkOpencodeContent({ [ENV_OPENCODE_CONFIG_CONTENT]: '{"mcp":{"servers":{"tether-browser":{"type":"local","command":["x"]},"mine":{}}},"skills":"x"}' })
    assert.equal(clash.level, 'AVISO')
    assert.match(clash.detail, /mcp\.servers\.tether-browser/)
    assert.match(clash.detail, /skills/)
    assert.doesNotMatch(clash.detail, /mine/)
    const bad = checkOpencodeContent({ [ENV_OPENCODE_CONFIG_CONTENT]: 'nope' })
    assert.equal(bad.level, 'AVISO')
    assert.match(bad.detail, /não é um objeto JSON/)
  })

  test('activate registers the agent and three doctor checks', () => {
    const agents: string[] = []
    let checks = 0
    const api = { agents: { register: (a: { name: string }) => { agents.push(a.name); return { dispose() {} } } }, doctor: { register: () => { checks++; return { dispose() {} } } } }
    const out = activate(api as unknown as Parameters<typeof activate>[0])
    assert.deepEqual(agents, ['opencode'])
    assert.equal(checks, 3)
    assert.equal(out.length, 4)
  })

  test('registered after omp in the daemon and renderer indexes, in the catalog and the product defaults, with its AgentUi', () => {
    const ids = daemonIndex.map((e) => e.manifest.id)
    assert.equal(ids.indexOf('opencode'), ids.indexOf('omp') + 1)
    // The renderer index pulls monaco (CSS) into node: read as text.
    const renderer = readFileSync(join(import.meta.dirname, '..', '..', 'extensions', 'index.renderer.ts'), 'utf8')
    assert.match(renderer, /\{ manifest: omp\.manifest, activate: omp\.activate \},\r?\n  \{ manifest: opencode\.manifest, activate: opencode\.activate \},/)
    assert.ok(manifests.includes(manifest))
    assert.ok(!PRODUCT_EXTENSIONS.default.includes('opencode'))
    assert.deepEqual(manifest.hosts, ['renderer', 'daemon'])
    assert.equal(opencodeUi.name, 'opencode')
    assert.equal(opencodeUi.label, 'OpenCode')
  })
})
