// Claude Code conducted by a Soul agent (src/agents/led-claude.ts): the hands' command line without `--proxy`, the person's
// `--append-system-prompt` on the hands' side, who conducts checked before anything runs, the same agent on a resume, and the two
// users of the piece: the `led-claude` agent of the hands extension and a derived agent with a `conductor`.
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { HANDS_CLAUDE_HOME } from '../../extensions/claude-soul/daemon.ts'
import { claudeConductor } from '../../extensions/conductor-claude/conductor.ts'
import { LED_CLAUDE, ledClaude, activate as activateHands } from '../../extensions/hands/daemon.ts'
import { manifest as handsManifest } from '../../extensions/hands/manifest.ts'
import { ledClaudeUi } from '../../extensions/hands/ui.ts'
import { configDirOf } from '../../src/agents/claude-like.ts'
import { DerivedAgentSet, derivedAgentContribution, derivedAgentsText, parseDerivedAgents, upsertDerivedAgent, validateDerivedAgent, type DerivedAgent } from '../../src/agents/derived.ts'
import { ENV_HANDS_REPORT, ENV_HANDS_SLOT, HANDS_CONFIG_DIR_ENV, handsDataDir } from '../../src/agents/hands.ts'
import { TETHER_LICENSE } from '../../src/agents/led-by.ts'
import { handsClaudeHome, leadInSlotArgs, ledClaudeAdapter, ledClaudeSpec, sameLeadArgs } from '../../src/agents/led-claude.ts'
import { withMcpConfigFlag } from '../../src/agents/mcp.ts'
import { AgentRegistry, agentRegistry, withAgentLaunch } from '../../src/agents/registry.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT } from '../../src/agents/types.ts'
import type { Binding, SlotMeta } from '../../src/core/event.ts'
import { contextEngineOf } from '../../src/daemon/context-service.ts'
import { DOOR_MCP_SERVER } from '../../src/daemon/door/types.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { createExecutor } from '../../src/exec/executor.ts'

let dir: string
let home: string
let project: string
const savedCmd = process.env.TETHER_HANDS_CMD
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'tether-led-claude-'))
  home = join(dir, 'th')
  project = join(dir, 'project')
  mkdirSync(project, { recursive: true })
  // A native program: the line stays as written (a node would be replaced by the tether's copy of it).
  process.env.TETHER_HANDS_CMD = 'C:/fake/hands.exe'
})
after(() => {
  if (savedCmd === undefined) delete process.env.TETHER_HANDS_CMD; else process.env.TETHER_HANDS_CMD = savedCmd
  rmSync(dir, { recursive: true, force: true })
})

const exec = createExecutor({ mode: 'inline' })
const ADDRESS = 'https://agentes.exemplo.com'
const WHO = ['-H', ADDRESS, '-a', 'sara']
const HANDS = { command: 'C:/th/bin/tether-hands.exe', args: ['C:/hands/bin/hands'] }
const adapter = ledClaudeAdapter(ledClaudeSpec(LED_CLAUDE, 'Claude Code'), leadInSlotArgs, async () => ({ command: HANDS.command, args: [...HANDS.args] }))
const slot = (args: string[], agent = LED_CLAUDE): SlotMeta => ({ v: 1, slotId: 's1', agent, cwd: project, args, createdAt: '2026-12-24T00:00:00Z' })
const settings = (name = LED_CLAUDE): string => join(home, `${name}-settings.json`)
const binding = (agent: string): Binding => ({ slotId: 's1', agent, sessionId: 'abc-1', cwd: project, since: '', confirmed: true }) as unknown as Binding
/** The plan of a resume: no random session id in it, so the whole line is compared. */
const lineOf = async (args: string[], profile?: { args: string[]; env?: Record<string, string>; lead?: number }) =>
  (await adapter.plan({ slot: slot(args), home, extraArgs: [], profile, exec, resume: binding(LED_CLAUDE) })).args

describe('the command line', () => {
  test('hands -H <address> -a <id> launch claude -- + claude\'s args: no --proxy, the profile\'s args are claude\'s', async () => {
    const p = await adapter.plan({ slot: slot([...WHO, '--model', 'x']), home, extraArgs: ['--effort', 'high'], profile: { args: ['--verbose'] }, exec })
    assert.equal(p.command, HANDS.command)
    const head = [...HANDS.args, ...WHO, 'launch', 'claude', '--', '--settings', settings(), '--session-id']
    assert.deepEqual(p.args.slice(0, head.length), head)
    assert.match(p.args[head.length]!, /^[0-9a-f-]{36}$/)
    assert.deepEqual(p.args.slice(head.length + 1), ['--verbose', '--model', 'x', '--effort', 'high'])
    assert.equal(p.lead, undefined)
  })

  test('a resume: the same agent, --resume after `--`, the slot\'s own session choice dropped', async () => {
    assert.deepEqual(await lineOf([...WHO, '--resume', 'base', '--fork-session', '--model', 'x']),
      [...HANDS.args, ...WHO, 'launch', 'claude', '--', '--settings', settings(), '--resume', 'abc-1', '--model', 'x'])
  })

  test('--append-system-prompt, in both forms and from any of the args, goes to the hands; the last one wins', async () => {
    const line = (prompt: string) => [...HANDS.args, ...WHO, `--append-system-prompt=${prompt}`, 'launch', 'claude', '--', '--settings', settings(), '--resume', 'abc-1', '--model', 'x']
    assert.deepEqual(await lineOf([...WHO, '--append-system-prompt', 'fale pouco', '--model', 'x']), line('fale pouco'))
    assert.deepEqual(await lineOf([...WHO, '--append-system-prompt=a=b', '--model', 'x']), line('a=b'))
    assert.deepEqual(await lineOf([...WHO, '--model', 'x'], { args: ['--append-system-prompt', '- uma lista'] }), line('- uma lista'))
    assert.deepEqual(await lineOf([...WHO, '--append-system-prompt', 'segundo', '--model', 'x'], { args: ['--append-system-prompt', 'primeiro'] }), line('segundo'))
    assert.ok(!(await lineOf([...WHO, '--append-system-prompt', ''])).some((a) => a.startsWith('--append-system-prompt')), 'an empty text adds nothing')
    await assert.rejects(lineOf([...WHO, '--append-system-prompt']), /--append-system-prompt precisa de um texto/)
    // Past the person's own `--` a word is not an option.
    assert.deepEqual((await lineOf([...WHO, '--', '--append-system-prompt', 'x'])).slice(-3), ['--', '--append-system-prompt', 'x'])
  })

  test('an id or an address that does not serve is refused before anything runs', async () => {
    const refused = (args: string[], why: RegExp) => assert.rejects(lineOf(args), why, args.join(' '))
    await refused(['-H', ADDRESS, '-a', '--proxy'], /não começa com "-"/)
    await refused(['-H', ADDRESS, '-a', ' -x'], /não começa com "-"/)
    await refused(['-H', ADDRESS, '-a', 'a\nb'], /caracteres de controle/)
    await refused(['-H', ADDRESS], /falta dizer qual agente/)
    await refused(['-H', ADDRESS, '-a'], /falta dizer qual agente/)
    await refused(['-a', 'sara'], /endereço da organização/)
    for (const bad of ['http://agentes.exemplo.com', 'ftp://x', 'https://u:segredo@x.com', 'a b', '']) await refused(['-H', bad, '-a', 'sara'], /endereço da organização/)
    await assert.rejects(lineOf(['-H', 'https://u:segredo@x.com', '-a', 'sara']), (e: Error) => !e.message.includes('segredo'))
    await assert.rejects(lineOf([], { args: WHO }), /falta dizer qual agente/, 'a profile\'s args never say who conducts')
  })
})

describe('the license of one session', () => {
  test('it lets the tether\'s own tools through and nothing else, and reaches claude after `--`', async () => {
    assert.equal(TETHER_LICENSE, `--allowedTools=mcp__${DOOR_MCP_SERVER}`)
    const line = await lineOf([...WHO, TETHER_LICENSE])
    assert.deepEqual(line, [...HANDS.args, ...WHO, 'launch', 'claude', '--', '--settings', settings(), '--resume', 'abc-1', TETHER_LICENSE])
  })

  test('a copy takes who conducts and leaves the license; an agent that is not led has nothing to copy', () => {
    assert.deepEqual(sameLeadArgs(slot([...WHO, TETHER_LICENSE])), WHO)
    assert.deepEqual(sameLeadArgs(slot([TETHER_LICENSE, ...WHO, '--model', 'x'])), WHO)
    assert.deepEqual(sameLeadArgs(slot(['-a', 'sara'])), [])
    assert.deepEqual(sameLeadArgs(slot([...WHO], 'claude')), [])
  })
})

describe('env, sessions and what the tether adds', () => {
  test('claude\'s env, the hands\' own report off, its data always in the tether\'s folder', async () => {
    process.env[ENV_HANDS_REPORT] = 'x.jsonl'
    process.env[ENV_HANDS_SLOT] = 'x'
    process.env.CLAUDECODE = '1'
    try {
      const p = await adapter.plan({ slot: slot(WHO), home, extraArgs: [], profile: { args: [], env: { [HANDS_CONFIG_DIR_ENV]: 'C:/outra' } }, exec })
      assert.deepEqual([p.env[ENV_AGENT], p.env[ENV_SLOT], p.env[ENV_HOME]], [LED_CLAUDE, 's1', home])
      assert.deepEqual([p.env[ENV_HANDS_REPORT], p.env[ENV_HANDS_SLOT], p.env.CLAUDECODE], [undefined, undefined, undefined])
      assert.equal(p.env[HANDS_CONFIG_DIR_ENV], handsDataDir(home), 'where the sessions are looked up')
    } finally {
      for (const k of [ENV_HANDS_REPORT, ENV_HANDS_SLOT, 'CLAUDECODE']) delete process.env[k]
    }
  })

  test('the sessions are read from the folder the hands gives claude, the same as claude-soul\'s', async () => {
    assert.equal(handsClaudeHome(), HANDS_CLAUDE_HOME)
    const spec = ledClaudeSpec(LED_CLAUDE, 'Claude Code', home)
    assert.equal(configDirOf(spec.configDir, { env: { CLAUDE_CONFIG_DIR: 'elsewhere' } }), handsClaudeHome(home))
    const folder = join(handsClaudeHome(home), 'projects', project.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'abc-1.jsonl'), '{"type":"custom-title","customTitle":"com a Sara"}\n')
    const a = ledClaudeAdapter(spec, leadInSlotArgs)
    assert.equal(await a.sessionExists(binding(LED_CLAUDE)), true)
    assert.equal(await a.title(binding(LED_CLAUDE)), 'com a Sara')
    assert.equal(a.resumes, true)
  })

  test('no channel; the skills and the MCP file go after `--`', async () => {
    const p = await adapter.plan({ slot: slot(WHO), home, extraArgs: [], exec })
    assert.equal(ledClaude.channelPlan!(p, ['tether']), undefined)
    assert.equal(ledClaude.channel, undefined)
    assert.equal(ledClaude.mcp?.http, true)
    const lib = join(dir, 'lib', 'todo')
    mkdirSync(lib, { recursive: true })
    writeFileSync(join(lib, 'SKILL.md'), '---\nname: todo\ndescription: x\n---\nbody\n')
    const skilled = await ledClaude.skills!.inject(p, { skills: [{ name: 'todo', description: 'x', dir: lib, text: 'body' }], home, version: 'v1', exec } as never)
    const args = withMcpConfigFlag(skilled, 'mcp.json').args
    assert.deepEqual(args.slice(0, args.indexOf('--') + 1), [...HANDS.args, ...WHO, 'launch', 'claude', '--'])
    assert.ok(args.indexOf('--plugin-dir') > args.indexOf('--'))
    assert.deepEqual(args.slice(-2), ['--mcp-config', 'mcp.json'])
  })
})

describe('led-claude, of the hands extension', () => {
  test('it comes with the hands turned on while tetherd runs, with no profile, treated as claude', () => {
    const agents = new AgentRegistry()
    const host = new DaemonExtensionHost({ home, log: () => {}, agents, extensions: [{ manifest: handsManifest, activate: activateHands }], catalog: [handsManifest], product: { builtin: [], default: [], companions: {} } })
    try {
      host.activate()
      assert.equal(agents.has(LED_CLAUDE), false)
      assert.deepEqual(host.activateLive({ enabled: ['hands'], disabled: [] }), ['hands'])
      const c = agents.get(LED_CLAUDE)!
      assert.deepEqual(c.defaultProfiles(process.env, process.platform), [])
      assert.deepEqual(c.derived, { base: 'claude', configDir: handsClaudeHome() })
      assert.ok(host.remoteCatalog.some((e) => e.id === LED_CLAUDE && e.use === 'direct'))
      assert.deepEqual([ledClaudeUi.name, ledClaudeUi.label], [LED_CLAUDE, 'Claude Code'])
    } finally { host.dispose() }
  })

  test('the conductor and the context gauge serve it as claude', () => {
    const reg = agentRegistry.has(LED_CLAUDE) ? undefined : agentRegistry.register(ledClaude)
    try {
      assert.equal(contextEngineOf(LED_CLAUDE), 'claude')
      assert.equal(claudeConductor.match({ type: 'terminal', slot: { kind: LED_CLAUDE } } as never), 10)
    } finally { reg?.dispose() }
  })
})

describe('a derived agent with a conductor', () => {
  const conductor = { address: ADDRESS, agentId: 'sara', agentName: 'Sara' }
  const PLAIN: DerivedAgent = { id: 'my-agent', base: 'claude', name: 'Meu agente', icon: 'scales', command: 'C:\\x\\agent.exe', configDir: 'C:\\x\\config' }
  const LED: DerivedAgent = { id: 'sara-code', base: 'claude', name: 'Sara Code', icon: 'scales', command: '', conductor }

  test('it opens through the hands with its agent, whatever command and folder the entry has; its args are claude\'s', async () => {
    const d: DerivedAgent = { ...LED, command: 'C:\\ignorado.exe', configDir: 'C:\\ignorada', args: ['--model', 'opus'] }
    const c = derivedAgentContribution(d)
    assert.deepEqual(c.derived, { base: 'claude', configDir: handsClaudeHome(), args: d.args })
    assert.deepEqual(c.defaultProfiles(process.env, process.platform), [{ id: 'sara-code', name: 'Sara Code', agent: 'sara-code', args: [], default: true }])
    assert.equal(c.channelPlan!({ command: '', args: [], cwd: '', env: {} }, ['tether']), undefined)
    const reg = agentRegistry.register(c)
    try {
      const profile = withAgentLaunch('sara-code', { args: ['--verbose'] })
      const p = await c.adapter.plan({ slot: slot(['--effort', 'high'], 'sara-code'), home, extraArgs: [], profile, exec, resume: binding('sara-code') })
      assert.equal(p.command, 'C:/fake/hands.exe')
      assert.deepEqual(p.args, [...WHO, 'launch', 'claude', '--', '--settings', settings('sara-code'), '--resume', 'abc-1', '--model', 'opus', '--verbose', '--effort', 'high'])
      assert.equal(p.env[ENV_AGENT], 'sara-code')
      assert.equal(contextEngineOf('sara-code'), 'claude')
      assert.equal(claudeConductor.match({ type: 'terminal', slot: { kind: 'sara-code' } } as never), 10)
    } finally { reg.dispose() }
  })

  test('without one nothing changes: the plan, the contribution and the text of the file', async () => {
    const c = derivedAgentContribution(PLAIN)
    assert.deepEqual(c.derived, { base: 'claude', configDir: PLAIN.configDir })
    assert.ok(c.channel)
    assert.equal((await c.adapter.plan({ slot: slot([], 'my-agent'), home, extraArgs: [], exec })).command, PLAIN.command)
    const { id: _id, ...input } = PLAIN
    const { agent } = upsertDerivedAgent([], input)
    assert.equal(derivedAgentsText([agent]), `${JSON.stringify({ v: 1, agents: [{ ...input, id: 'meu-agente' }].map(({ id, base, name, icon, command, configDir }) => ({ id, base, name, icon, command, configDir })) }, null, 2)}\n`)
    assert.match(validateDerivedAgent({ ...input, command: undefined }).join(), /comando é obrigatório/)
  })

  test('saving: no command asked for, the hands\' fields left out, the address as an origin; a bad one is refused', () => {
    const input = { base: 'claude' as const, name: 'Sara Code', icon: 'scales', conductor: { address: 'agentes.exemplo.com/', agentId: ' sara ', agentName: ' Sara ' } }
    const { agents, agent } = upsertDerivedAgent([], { ...input, configDir: 'C:\\x' })
    assert.deepEqual(agent, LED)
    const text = derivedAgentsText(agents)
    assert.deepEqual(parseDerivedAgents(text), { agents: [LED] })
    // What a tether from before the conductor asks of an entry to keep it: `command` a text.
    assert.equal(JSON.parse(text).agents[0].command, '')
    const why = (c: unknown) => validateDerivedAgent({ ...input, conductor: c as never }).join('\n')
    assert.match(why({ ...conductor, agentId: '-x' }), /não começa com "-"/)
    assert.match(why({ ...conductor, address: 'http://fora.com' }), /endereço da organização/)
    assert.match(why({ ...conductor, agentName: ' ' }), /falta o nome/)
    assert.match(why(null), /quem conduz/)
  })

  test('the file: an old one reads as before; a malformed conductor skips its entry with the usual warning; no command is fine', () => {
    assert.deepEqual(parseDerivedAgents(JSON.stringify({ v: 1, agents: [PLAIN] })), { agents: [PLAIN] })
    const { command: _c, ...bare } = LED
    assert.deepEqual(parseDerivedAgents(JSON.stringify({ v: 1, agents: [bare] })), { agents: [LED] })
    const bad = [null, 'sara', [], {}, { ...conductor, agentId: 7 }, { ...conductor, address: '' }, { address: ADDRESS, agentId: 'sara' }]
    const r = parseDerivedAgents(JSON.stringify({ v: 1, agents: [PLAIN, ...bad.map((c, i) => ({ ...LED, id: `x${i}`, conductor: c }))] }))
    assert.deepEqual(r.agents, [PLAIN])
    assert.match(r.problem ?? '', /7 agente\(s\) malformado/)
    const { command: _p, ...noCommand } = PLAIN
    assert.deepEqual(parseDerivedAgents(JSON.stringify({ v: 1, agents: [noCommand] })).agents, [])
  })

  test('an edited conductor re-registers the agent', () => {
    const registry = new AgentRegistry()
    const set = new DerivedAgentSet(registry)
    set.apply([LED])
    const first = registry.get('sara-code')
    set.apply([{ ...LED, conductor: { ...conductor, agentId: 'theo' } }])
    assert.notEqual(registry.get('sara-code'), first)
    set.dispose()
  })
})
