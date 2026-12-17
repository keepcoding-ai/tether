// Derived agents (src/agents/derived.ts, issue #85): the file's shape and the edits on it, the launch plan with the derived
// command in place of claude's, the config folder for the tether's lookups only, and the registry kept in step with the list.
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import {
  DerivedAgentError, DerivedAgentSet, derivedAgentContribution, derivedAgentsText, derivedIdOf, derivedSpec, parseDerivedAgents,
  removeDerivedAgent, upsertDerivedAgent, upsertOriginalEdit, validateDerivedAgent, type DerivedAgent,
} from '../../src/agents/derived.ts'
import { readDerivedAgents, writeDerivedAgents } from '../../src/agents/derived-sync.ts'
import { DerivedAgentStore } from '../../src/agents/derived-store.ts'
import { configDirOf, statusLineArgs } from '../../src/agents/claude-like.ts'
import { AgentRegistry, agentRegistry, baseAgentOf } from '../../src/agents/registry.ts'
import { syncDerivedAgents } from '../../src/agents/load.ts'
import { contextEngineOf } from '../../src/daemon/context-service.ts'
import { claudeConductor } from '../../extensions/conductor-claude/conductor.ts'
import { ENV_AGENT, type LaunchPlan } from '../../src/agents/types.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { createExecutor } from '../../src/exec/executor.ts'

let dir: string
let home: string
let project: string
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'tether-derived-'))
  home = join(dir, 'th')
  project = join(dir, 'project')
  mkdirSync(project, { recursive: true })
})
after(() => { rmSync(dir, { recursive: true, force: true }) })

const exec = createExecutor({ mode: 'inline' })
const SAMPLE: DerivedAgent = { id: 'my-agent', base: 'claude', name: 'Meu agente', icon: 'scales', color: '#12a08a', command: 'C:\\Users\\voce\\meu-agente\\bin\\agent.exe', configDir: 'C:\\Users\\voce\\meu-agente\\config' }
const slot = (agent: string): SlotMeta => ({ v: 1, slotId: 's1', agent, cwd: project, args: ['--model', 'x'], createdAt: '2026-12-16T00:00:00Z' })

describe('the file', () => {
  test('parse: well-formed entries kept, malformed and repeated ones skipped with a problem, no file = none', () => {
    assert.deepEqual(parseDerivedAgents(undefined), { agents: [] })
    const text = JSON.stringify({ v: 1, agents: [SAMPLE, { ...SAMPLE }, { id: 'Bad', base: 'claude' }, { ...SAMPLE, id: 'x', base: 'soul' }] })
    const r = parseDerivedAgents(text)
    assert.deepEqual(r.agents, [SAMPLE])
    assert.match(r.problem ?? '', /3 agente\(s\) malformado/)
    assert.match(parseDerivedAgents('{').problem ?? '', /JSON inválido/)
    assert.match(parseDerivedAgents('{"v":2}').problem ?? '', /formato desconhecido/)
  })

  test('round trip through the disk (sync side)', () => {
    assert.deepEqual(readDerivedAgents(home), { agents: [] })
    writeDerivedAgents(home, [SAMPLE])
    assert.deepEqual(readDerivedAgents(home), { agents: [SAMPLE] })
    assert.equal(readFileSync(join(home, 'agents.json'), 'utf8'), derivedAgentsText([SAMPLE]))
  })
})

describe('editing', () => {
  const input = { base: 'claude' as const, name: 'Meu agente', icon: 'scales', command: 'C:\\Users\\voce\\meu-agente\\bin\\agent.exe' }

  test('a new agent gets an agent name from its name, never one already taken', () => {
    assert.equal(derivedIdOf('Meu agente – cliente A', []), 'meu-agente-cliente-a')
    assert.equal(derivedIdOf('Claude', ['claude', 'soul']), 'claude-2')
    assert.equal(derivedIdOf('42', []), 'agente-42')
    assert.equal(derivedIdOf('shell', []), 'shell-2')
    const { agents, agent } = upsertDerivedAgent([], { ...input, color: '#12A08A', configDir: '  C:\\Users\\voce\\meu-agente\\config ' }, ['claude'])
    assert.deepEqual(agent, { id: 'meu-agente', base: 'claude', name: 'Meu agente', icon: 'scales', color: '#12a08a', command: 'C:\\Users\\voce\\meu-agente\\bin\\agent.exe', configDir: 'C:\\Users\\voce\\meu-agente\\config' })
    assert.deepEqual(agents, [agent])
  })

  test('an edit keeps the id; an empty config folder is dropped; names are unique', () => {
    const { agents } = upsertDerivedAgent([SAMPLE], { ...input, id: 'my-agent', name: 'Meu agente 2', configDir: '' })
    assert.deepEqual(agents, [{ id: 'my-agent', base: 'claude', name: 'Meu agente 2', icon: 'scales', command: 'C:\\Users\\voce\\meu-agente\\bin\\agent.exe' }])
    assert.throws(() => upsertDerivedAgent([SAMPLE], { ...input, name: 'MEU AGENTE' }), /já existe um agente chamado "Meu agente"/)
    assert.throws(() => upsertDerivedAgent([SAMPLE], { ...input, id: 'nobody' }), DerivedAgentError)
  })

  test('validation: name, base, command, icon (grid name or an inline SVG/PNG), colour', () => {
    assert.deepEqual(validateDerivedAgent(input), [])
    assert.deepEqual(validateDerivedAgent({ ...input, icon: 'data:image/png;base64,iVBORw0KGgo=' }), [])
    const errors = validateDerivedAgent({ base: 'soul' as never, name: ' ', icon: 'data:text/html;base64,PGI+', command: '', color: 'red' })
    assert.equal(errors.length, 5)
    assert.match(validateDerivedAgent({ ...input, icon: `data:image/svg+xml;base64,${'A'.repeat(300 * 1024)}` }).join(), /grande demais/)
  })

  test('args and env: kept on the agent and on an original\'s edit, empty ones dropped, an old file still valid', () => {
    const { agent } = upsertDerivedAgent([], { ...input, args: ['launch', 'claude', '--'], env: { HANDS_CONFIG_DIR: 'C:\\h', ' ': 'x' } })
    assert.deepEqual(agent.args, ['launch', 'claude', '--'])
    assert.deepEqual(agent.env, { HANDS_CONFIG_DIR: 'C:\\h' })
    assert.equal('args' in upsertDerivedAgent([], { ...input, args: [], env: {} }).agent, false)
    assert.equal('env' in upsertDerivedAgent([], { ...input, args: [], env: {} }).agent, false)
    assert.match(validateDerivedAgent({ ...input, env: { TETHER_SLOT: 'x' } }).join(), /TETHER_SLOT/)
    assert.match(validateDerivedAgent({ ...input, env: { 'A B': 'x' } }).join(), /nome de variável inválido/)
    assert.match(validateDerivedAgent({ ...input, args: 'x' as never }).join(), /linha de comando/)
    const { originals, edit } = upsertOriginalEdit([], { id: 'codex', args: ['--search'], env: { CODEX_HOME: 'C:\\c' } })
    assert.deepEqual(edit, { id: 'codex', args: ['--search'], env: { CODEX_HOME: 'C:\\c' } })
    assert.deepEqual(upsertOriginalEdit(originals, { id: 'codex', args: [], env: {} }).originals, [])
    const text = derivedAgentsText([{ ...SAMPLE, args: ['-x'], env: { A: '1' } }], originals)
    assert.deepEqual(parseDerivedAgents(text), { agents: [{ ...SAMPLE, args: ['-x'], env: { A: '1' } }], originals })
    assert.deepEqual(parseDerivedAgents(derivedAgentsText([SAMPLE])), { agents: [SAMPLE] })
    assert.equal(parseDerivedAgents(JSON.stringify({ v: 1, agents: [{ ...SAMPLE, env: { A: 1 } }] })).agents.length, 0)
  })

  test('remove', () => {
    assert.deepEqual(removeDerivedAgent([SAMPLE], 'my-agent'), [])
    assert.throws(() => removeDerivedAgent([], 'my-agent'), /não encontrado/)
  })
})

describe('the agent', () => {
  test('the plan runs the derived command with what claude would get; the config folder never reaches the process', async () => {
    const adapter = derivedAgentContribution(SAMPLE).adapter
    const p: LaunchPlan = await adapter.plan({ slot: slot('my-agent'), home, extraArgs: [], profile: { args: ['--verbose'], env: {} }, exec })
    assert.equal(p.command, SAMPLE.command)
    assert.equal(p.args[0], '--settings')
    assert.equal(p.args[1], join(home, 'my-agent-settings.json'))
    assert.ok(p.args.includes('--session-id'))
    assert.deepEqual(p.args.slice(-3), ['--verbose', '--model', 'x'])
    assert.equal(p.env[ENV_AGENT], 'my-agent')
    assert.equal(p.env.CLAUDE_CONFIG_DIR, undefined)
    assert.ok(!JSON.stringify(p).includes('claude-config'))
  })

  test('the config folder: fixed for the lookups, the status line keeps claude defaults (the command sets the CLI\'s own)', () => {
    const spec = derivedSpec(SAMPLE)
    assert.equal(configDirOf(spec.configDir, { env: { CLAUDE_CONFIG_DIR: 'elsewhere' } }), SAMPLE.configDir)
    assert.deepEqual(statusLineArgs(spec), [])
    const plain = derivedSpec({ ...SAMPLE, configDir: undefined } as DerivedAgent)
    assert.equal(configDirOf(plain.configDir, { env: { CLAUDE_CONFIG_DIR: 'C:\\other' } }), 'C:\\other')
  })

  test('the transcript is looked up under the config folder', async () => {
    const config = join(dir, 'my-agent-config')
    const sessionId = '11111111-2222-3333-4444-555555555555'
    const projects = join(config, 'projects', project.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(projects, { recursive: true })
    writeFileSync(join(projects, `${sessionId}.jsonl`), '{"type":"custom-title","customTitle":"Meu agente trabalha"}\n')
    const adapter = derivedAgentContribution({ ...SAMPLE, configDir: config }).adapter
    const binding = { slotId: 's1', sessionId, cwd: project, agent: 'my-agent', confirmed: true, updatedAt: '2026-12-16T00:00:00Z' } as never
    assert.equal(await adapter.sessionExists(binding), true)
    assert.equal(await adapter.title?.(binding), 'Meu agente trabalha')
  })

  test('the contribution: claude\'s, under the derived name, with one default profile and its base', () => {
    const c = derivedAgentContribution(SAMPLE)
    assert.equal(c.name, 'my-agent')
    assert.equal(c.adapter.name, 'my-agent')
    assert.deepEqual(c.defaultProfiles(process.env, process.platform), [{ id: 'my-agent', name: 'Meu agente', agent: 'my-agent', args: [], default: true }])
    assert.deepEqual(c.derived, { base: 'claude', configDir: SAMPLE.configDir })
    assert.ok(c.reservedArgs['--settings'])
    assert.ok(c.channel)
  })
})

describe('the registry', () => {
  test('apply registers, re-registers on a change, drops the gone, and skips a taken name', () => {
    const registry = new AgentRegistry()
    const logs: string[] = []
    const set = new DerivedAgentSet(registry, (m) => logs.push(m))
    set.apply([SAMPLE])
    const first = registry.get('my-agent')
    assert.ok(first)
    set.apply([SAMPLE])
    assert.equal(registry.get('my-agent'), first)
    set.apply([{ ...SAMPLE, command: 'C:\\other.cmd' }])
    assert.notEqual(registry.get('my-agent'), first)
    set.apply([{ ...SAMPLE, id: 'claude' }])
    assert.equal(registry.has('my-agent'), false)
    set.apply([{ ...SAMPLE, id: 'claude' }, { ...SAMPLE, id: 'claude', name: 'x' }])
    registry.register(derivedAgentContribution({ ...SAMPLE, id: 'soul' }))
    const other = new DerivedAgentSet(registry, (m) => logs.push(m))
    other.apply([{ ...SAMPLE, id: 'soul' }])
    assert.match(logs.join('\n'), /soul não registrado: o agente soul já está registrado/)
    set.dispose()
    assert.equal(registry.has('claude'), false)
  })

  test('tetherd: the store registers only once activated, and follows the file on fresh()', async () => {
    const h = join(dir, 'th-store')
    mkdirSync(h, { recursive: true })
    writeDerivedAgents(h, [SAMPLE])
    const registry = new AgentRegistry()
    const store = new DerivedAgentStore(h, exec, registry)
    await store.fresh()
    assert.equal(registry.has('my-agent'), false)
    store.activate()
    assert.equal(registry.has('my-agent'), true)
    writeDerivedAgents(h, [{ ...SAMPLE, id: 'iris', name: 'Íris' }])
    await store.fresh()
    assert.deepEqual([registry.has('my-agent'), registry.has('iris')], [false, true])
    store.stop()
    assert.equal(registry.has('iris'), false)
  })

  test('the parts keyed by agent name treat a derived agent as its base: conductor and context engine', () => {
    syncDerivedAgents([SAMPLE])
    try {
      assert.equal(baseAgentOf('my-agent'), 'claude')
      assert.equal(baseAgentOf('claude'), 'claude')
      assert.equal(contextEngineOf('my-agent'), 'claude')
      assert.equal(contextEngineOf('claude'), 'claude')
      assert.equal(contextEngineOf('nobody'), undefined)
      const target = (kind: string) => ({ type: 'terminal', slot: { kind } }) as never
      assert.equal(claudeConductor.match(target('my-agent')), 10)
      assert.equal(claudeConductor.match(target('soul')), undefined)
      assert.ok(agentRegistry.names().includes('my-agent'))
    } finally {
      syncDerivedAgents([])
    }
    assert.equal(agentRegistry.has('my-agent'), false)
  })
})
