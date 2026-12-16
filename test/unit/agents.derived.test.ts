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
  removeDerivedAgent, upsertDerivedAgent, validateDerivedAgent, type DerivedAgent,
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
const PORTIA: DerivedAgent = { id: 'portia', base: 'claude', name: 'Pórtia', icon: 'scales', color: '#12a08a', command: 'C:\\kc\\bin\\portia.exe', configDir: 'C:\\kc\\claude-config' }
const slot = (agent: string): SlotMeta => ({ v: 1, slotId: 's1', agent, cwd: project, args: ['--model', 'x'], createdAt: '2026-12-16T00:00:00Z' })

describe('the file', () => {
  test('parse: well-formed entries kept, malformed and repeated ones skipped with a problem, no file = none', () => {
    assert.deepEqual(parseDerivedAgents(undefined), { agents: [] })
    const text = JSON.stringify({ v: 1, agents: [PORTIA, { ...PORTIA }, { id: 'Bad', base: 'claude' }, { ...PORTIA, id: 'x', base: 'soul' }] })
    const r = parseDerivedAgents(text)
    assert.deepEqual(r.agents, [PORTIA])
    assert.match(r.problem ?? '', /3 agente\(s\) malformado/)
    assert.match(parseDerivedAgents('{').problem ?? '', /JSON inválido/)
    assert.match(parseDerivedAgents('{"v":2}').problem ?? '', /formato desconhecido/)
  })

  test('round trip through the disk (sync side)', () => {
    assert.deepEqual(readDerivedAgents(home), { agents: [] })
    writeDerivedAgents(home, [PORTIA])
    assert.deepEqual(readDerivedAgents(home), { agents: [PORTIA] })
    assert.equal(readFileSync(join(home, 'agents.json'), 'utf8'), derivedAgentsText([PORTIA]))
  })
})

describe('editing', () => {
  const input = { base: 'claude' as const, name: 'Pórtia', icon: 'scales', command: 'C:\\kc\\bin\\portia.exe' }

  test('a new agent gets an agent name from its name, never one already taken', () => {
    assert.equal(derivedIdOf('Pórtia – cliente A', []), 'portia-cliente-a')
    assert.equal(derivedIdOf('Claude', ['claude', 'soul']), 'claude-2')
    assert.equal(derivedIdOf('42', []), 'agente-42')
    assert.equal(derivedIdOf('shell', []), 'shell-2')
    const { agents, agent } = upsertDerivedAgent([], { ...input, color: '#12A08A', configDir: '  C:\\kc\\claude-config ' }, ['claude'])
    assert.deepEqual(agent, { id: 'portia', base: 'claude', name: 'Pórtia', icon: 'scales', color: '#12a08a', command: 'C:\\kc\\bin\\portia.exe', configDir: 'C:\\kc\\claude-config' })
    assert.deepEqual(agents, [agent])
  })

  test('an edit keeps the id; an empty config folder is dropped; names are unique', () => {
    const { agents } = upsertDerivedAgent([PORTIA], { ...input, id: 'portia', name: 'Pórtia 2', configDir: '' })
    assert.deepEqual(agents, [{ id: 'portia', base: 'claude', name: 'Pórtia 2', icon: 'scales', command: 'C:\\kc\\bin\\portia.exe' }])
    assert.throws(() => upsertDerivedAgent([PORTIA], { ...input, name: 'PÓRTIA' }), /já existe um agente chamado "Pórtia"/)
    assert.throws(() => upsertDerivedAgent([PORTIA], { ...input, id: 'nobody' }), DerivedAgentError)
  })

  test('validation: name, base, command, icon (grid name or an inline SVG/PNG), colour', () => {
    assert.deepEqual(validateDerivedAgent(input), [])
    assert.deepEqual(validateDerivedAgent({ ...input, icon: 'data:image/png;base64,iVBORw0KGgo=' }), [])
    const errors = validateDerivedAgent({ base: 'soul' as never, name: ' ', icon: 'data:text/html;base64,PGI+', command: '', color: 'red' })
    assert.equal(errors.length, 5)
    assert.match(validateDerivedAgent({ ...input, icon: `data:image/svg+xml;base64,${'A'.repeat(300 * 1024)}` }).join(), /grande demais/)
  })

  test('remove', () => {
    assert.deepEqual(removeDerivedAgent([PORTIA], 'portia'), [])
    assert.throws(() => removeDerivedAgent([], 'portia'), /não encontrado/)
  })
})

describe('the agent', () => {
  test('the plan runs the derived command with what claude would get; the config folder never reaches the process', async () => {
    const adapter = derivedAgentContribution(PORTIA).adapter
    const p: LaunchPlan = await adapter.plan({ slot: slot('portia'), home, extraArgs: [], profile: { args: ['--verbose'], env: {} }, exec })
    assert.equal(p.command, PORTIA.command)
    assert.equal(p.args[0], '--settings')
    assert.equal(p.args[1], join(home, 'portia-settings.json'))
    assert.ok(p.args.includes('--session-id'))
    assert.deepEqual(p.args.slice(-3), ['--verbose', '--model', 'x'])
    assert.equal(p.env[ENV_AGENT], 'portia')
    assert.equal(p.env.CLAUDE_CONFIG_DIR, undefined)
    assert.ok(!JSON.stringify(p).includes('claude-config'))
  })

  test('the config folder: fixed for the lookups, the status line keeps claude defaults (the command sets the CLI\'s own)', () => {
    const spec = derivedSpec(PORTIA)
    assert.equal(configDirOf(spec.configDir, { env: { CLAUDE_CONFIG_DIR: 'elsewhere' } }), PORTIA.configDir)
    assert.deepEqual(statusLineArgs(spec), [])
    const plain = derivedSpec({ ...PORTIA, configDir: undefined } as DerivedAgent)
    assert.equal(configDirOf(plain.configDir, { env: { CLAUDE_CONFIG_DIR: 'C:\\other' } }), 'C:\\other')
  })

  test('the transcript is looked up under the config folder', async () => {
    const config = join(dir, 'portia-config')
    const sessionId = '11111111-2222-3333-4444-555555555555'
    const projects = join(config, 'projects', project.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(projects, { recursive: true })
    writeFileSync(join(projects, `${sessionId}.jsonl`), '{"type":"custom-title","customTitle":"Pórtia trabalha"}\n')
    const adapter = derivedAgentContribution({ ...PORTIA, configDir: config }).adapter
    const binding = { slotId: 's1', sessionId, cwd: project, agent: 'portia', confirmed: true, updatedAt: '2026-12-16T00:00:00Z' } as never
    assert.equal(await adapter.sessionExists(binding), true)
    assert.equal(await adapter.title?.(binding), 'Pórtia trabalha')
  })

  test('the contribution: claude\'s, under the derived name, with one default profile and its base', () => {
    const c = derivedAgentContribution(PORTIA)
    assert.equal(c.name, 'portia')
    assert.equal(c.adapter.name, 'portia')
    assert.deepEqual(c.defaultProfiles(process.env, process.platform), [{ id: 'portia', name: 'Pórtia', agent: 'portia', args: [], default: true }])
    assert.deepEqual(c.derived, { base: 'claude', configDir: PORTIA.configDir })
    assert.ok(c.reservedArgs['--settings'])
    assert.ok(c.channel)
  })
})

describe('the registry', () => {
  test('apply registers, re-registers on a change, drops the gone, and skips a taken name', () => {
    const registry = new AgentRegistry()
    const logs: string[] = []
    const set = new DerivedAgentSet(registry, (m) => logs.push(m))
    set.apply([PORTIA])
    const first = registry.get('portia')
    assert.ok(first)
    set.apply([PORTIA])
    assert.equal(registry.get('portia'), first)
    set.apply([{ ...PORTIA, command: 'C:\\other.cmd' }])
    assert.notEqual(registry.get('portia'), first)
    set.apply([{ ...PORTIA, id: 'claude' }])
    assert.equal(registry.has('portia'), false)
    set.apply([{ ...PORTIA, id: 'claude' }, { ...PORTIA, id: 'claude', name: 'x' }])
    registry.register(derivedAgentContribution({ ...PORTIA, id: 'soul' }))
    const other = new DerivedAgentSet(registry, (m) => logs.push(m))
    other.apply([{ ...PORTIA, id: 'soul' }])
    assert.match(logs.join('\n'), /soul não registrado: o agente soul já está registrado/)
    set.dispose()
    assert.equal(registry.has('claude'), false)
  })

  test('tetherd: the store registers only once activated, and follows the file on fresh()', async () => {
    const h = join(dir, 'th-store')
    mkdirSync(h, { recursive: true })
    writeDerivedAgents(h, [PORTIA])
    const registry = new AgentRegistry()
    const store = new DerivedAgentStore(h, exec, registry)
    await store.fresh()
    assert.equal(registry.has('portia'), false)
    store.activate()
    assert.equal(registry.has('portia'), true)
    writeDerivedAgents(h, [{ ...PORTIA, id: 'iris', name: 'Íris' }])
    await store.fresh()
    assert.deepEqual([registry.has('portia'), registry.has('iris')], [false, true])
    store.stop()
    assert.equal(registry.has('iris'), false)
  })

  test('the parts keyed by agent name treat a derived agent as its base: conductor and context engine', () => {
    syncDerivedAgents([PORTIA])
    try {
      assert.equal(baseAgentOf('portia'), 'claude')
      assert.equal(baseAgentOf('claude'), 'claude')
      assert.equal(contextEngineOf('portia'), 'claude')
      assert.equal(contextEngineOf('claude'), 'claude')
      assert.equal(contextEngineOf('nobody'), undefined)
      const target = (kind: string) => ({ type: 'terminal', slot: { kind } }) as never
      assert.equal(claudeConductor.match(target('portia')), 10)
      assert.equal(claudeConductor.match(target('soul')), undefined)
      assert.ok(agentRegistry.names().includes('portia'))
    } finally {
      syncDerivedAgents([])
    }
    assert.equal(agentRegistry.has('portia'), false)
  })
})
