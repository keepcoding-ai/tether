// Agent CLI kit, defineCliAgent: a contribution assembled from data and the kit's pieces registers as any engine does, and
// writing codex's own contribution with it yields the same declared shape (profiles, attention, typing, env var).
// doctor.ts first: it breaks the load-order cycle through src/agents/load.ts (as codex.adapter.test.ts).
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cliProfiles, defineCliAgent, envArgsVarOf, mcpConfigFlag, skillsDirSkills, turnByScreen } from '../../src/agents/cli-kit/index.ts'
import { AgentRegistry } from '../../src/agents/registry.ts'
import type { AgentAdapter } from '../../src/agents/types.ts'
import { codexAgent, CODEX_UNSAFE_ARG } from '../../extensions/codex/daemon.ts'

const adapter = (name: string): AgentAdapter => ({ name, plan: (i) => ({ command: name, args: i.extraArgs, cwd: i.slot.cwd, env: {} }), sessionExists: async () => 'unknown', title: async () => undefined })

test('a whale-like engine in a few lines registers', () => {
  const agent = defineCliAgent({
    adapter: adapter('code-whale'),
    label: 'CodeWhale',
    turn: turnByScreen({ enterDelayMs: 200 }),
    unsafeArg: '--yolo',
    reservedArgs: { '--resume': 'o tether escolhe a sessão' },
    mcp: mcpConfigFlag('--mcp'),
    skills: skillsDirSkills({ agent: 'code-whale', deliver: { flag: '--skills' } }),
  })
  assert.equal(agent.name, 'code-whale')
  assert.equal(agent.envArgsVar, 'TETHER_CODE_WHALE_ARGS')
  assert.deepEqual(agent.attention, { idle: true, bel: true })
  assert.deepEqual(agent.defaultProfiles(process.env, process.platform).map((p) => [p.id, p.name, p.args]), [['code-whale', 'CodeWhale', []], ['code-whale-dev', 'CodeWhale modo dev', ['--yolo']]])
  const reg = new AgentRegistry()
  reg.markLoaded()
  reg.register(agent)
  assert.equal(reg.get('code-whale'), agent)
})

test('codex written with the kit declares what codex declares today', () => {
  const kit = defineCliAgent({ adapter: codexAgent.adapter, label: 'Codex', turn: turnByScreen({ enterDelayMs: 300, pasteEnterDelayMs: 400 }), unsafeArg: CODEX_UNSAFE_ARG, reservedArgs: codexAgent.reservedArgs })
  assert.deepEqual(kit.defaultProfiles(process.env, 'linux'), codexAgent.defaultProfiles(process.env, 'linux'))
  assert.deepEqual(kit.attention, codexAgent.attention)
  assert.equal(kit.envArgsVar, codexAgent.envArgsVar)
  assert.equal(envArgsVarOf('codex'), 'TETHER_CODEX_ARGS')
  assert.deepEqual(kit.typing!.submit('a\nb').map((c) => c.waitMs), codexAgent.typing!.submit('a\nb').map((c) => c.waitMs))
})

test('own profiles win; no unsafe arg means one default profile', () => {
  assert.deepEqual(cliProfiles('x', 'X'), [{ id: 'x', name: 'X', agent: 'x', args: [], default: true }])
  const own = defineCliAgent({ adapter: adapter('x'), label: 'X', turn: turnByScreen(), defaultProfiles: () => [] })
  assert.deepEqual(own.defaultProfiles(process.env, 'linux'), [])
  assert.deepEqual(own.reservedArgs, {})
})
