// An agent's own args and env (agents.json: a derived agent's, an original agent's edit) in the launch plan: the args right
// after the command, before everything the tether injects (channels, skills, settings, session, MCP) and the profile's args;
// the env under the profile's (same name: the profile wins).
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DEV_CHANNELS_FLAG } from '../../src/agents/claude-like.ts'
import { derivedAgentContribution, type DerivedAgent } from '../../src/agents/derived.ts'
import { handsAdapter } from '../../src/agents/hands.ts'
import { setOriginalEdits } from '../../src/agents/original-edits.ts'
import { agentRegistry, withAgentLaunch } from '../../src/agents/registry.ts'
import { withLeadingArgs } from '../../src/agents/skills.ts'
import type { LaunchPlan } from '../../src/agents/types.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { withDoorChannel } from '../../src/daemon/door/mcp.ts'
import { DOOR_MCP_SERVER } from '../../src/daemon/door/types.ts'
import { RONDA_MCP_SERVER } from '../../src/daemon/ronda-channel.ts'
import { createExecutor } from '../../src/exec/executor.ts'

let dir: string
let home: string
let project: string
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'tether-agent-launch-'))
  home = join(dir, 'th')
  project = join(dir, 'project')
  mkdirSync(project, { recursive: true })
})
after(() => { rmSync(dir, { recursive: true, force: true }) })

const exec = createExecutor({ mode: 'inline' })
const slot = (agent: string): SlotMeta => ({ v: 1, slotId: 's1', agent, cwd: project, args: ['--model', 'x'], createdAt: '2026-12-17T00:00:00Z' })
const HANDS = 'C:\\Users\\voce\\hands\\hands.exe'
const PORTIA = 'C:\\Users\\voce\\portia\\portia.exe'
const SARA: DerivedAgent = {
  id: 'sara-sobre-a-portia', base: 'claude', name: 'Sara sobre a Portia', icon: 'scales', command: HANDS,
  args: ['launch', 'claude', '--proxy', '-H', 'https://hub.example', '-a', 'sara', '--command', PORTIA, '--'],
  env: { HANDS_CONFIG_DIR: 'C:\\Users\\voce\\sara', SHARED: 'agent' },
}

/** What the daemon does after the plan (server.ts launch): the skills' leading flag, the ronda's channel and MCP, the door's. */
function asTheDaemonInjects(plan: LaunchPlan, agent: string): LaunchPlan {
  const c = agentRegistry.get(agent)!
  let next = withLeadingArgs(plan, ['--plugin-dir', join(home, 'skills')])
  next = c.mcp!.inject(next, join(home, 'ronda.json'), [RONDA_MCP_SERVER]) as LaunchPlan
  const ronda = c.channel!(RONDA_MCP_SERVER)
  next = withLeadingArgs(next, ronda)
  next = c.mcp!.inject(next, join(home, 'door.json'), [DOOR_MCP_SERVER]) as LaunchPlan
  const channel = { args: ronda, inject: c.mcp!.inject }
  const joined = withDoorChannel(next, { agent: c, channel, rondaOffered: true }, true)
  assert.equal(joined.channel, true)
  return joined.plan
}

const sessionOf = (args: string[]): string => args[args.indexOf('--session-id') + 1]!

describe('a derived agent\'s args and env', () => {
  test('args first, then the profile\'s after the tether\'s; env under the profile\'s', async () => {
    const reg = agentRegistry.register(derivedAgentContribution({ ...SARA, id: 'sara-a', name: 'Sara A', args: ['--outer'], env: { A: 'agent', B: 'agent' } }))
    try {
      const profile = withAgentLaunch('sara-a', { args: ['--verbose'], env: { B: 'profile' } })
      assert.deepEqual(profile, { args: ['--outer', '--verbose'], env: { A: 'agent', B: 'profile' }, lead: 1 })
      const p = await agentRegistry.get('sara-a')!.adapter.plan({ slot: slot('sara-a'), home, extraArgs: [], profile, exec })
      assert.equal(p.lead, 1)
      assert.deepEqual(p.args.slice(0, 2), ['--outer', '--settings'])
      assert.deepEqual(p.args.slice(-3), ['--verbose', '--model', 'x'])
      assert.equal(p.env.A, 'agent')
      assert.equal(p.env.B, 'profile')
      const done = asTheDaemonInjects(p, 'sara-a')
      assert.equal(done.args[0], '--outer')
      assert.equal(done.args[1], DEV_CHANNELS_FLAG)
    } finally { reg.dispose() }
  })

  test('"Sara sobre a Portia": <hands> launch claude ... --command <portia> -- <all the tether gives claude>', async () => {
    const reg = agentRegistry.register(derivedAgentContribution(SARA))
    try {
      const profile = withAgentLaunch(SARA.id, { args: ['--permission-mode', 'plan'], env: { SHARED: 'profile' } })
      const p = await agentRegistry.get(SARA.id)!.adapter.plan({ slot: slot(SARA.id), home, extraArgs: [], profile, exec })
      const done = asTheDaemonInjects(p, SARA.id)
      assert.equal(done.command, HANDS)
      assert.deepEqual(done.args, [
        'launch', 'claude', '--proxy', '-H', 'https://hub.example', '-a', 'sara', '--command', PORTIA, '--',
        DEV_CHANNELS_FLAG, `server:${RONDA_MCP_SERVER}`, `server:${DOOR_MCP_SERVER}`,
        '--plugin-dir', join(home, 'skills'),
        '--settings', join(home, `${SARA.id}-settings.json`),
        '--session-id', sessionOf(done.args),
        '--permission-mode', 'plan', '--model', 'x',
        '--mcp-config', join(home, 'ronda.json'), '--mcp-config', join(home, 'door.json'),
      ])
      assert.equal(done.env.HANDS_CONFIG_DIR, 'C:\\Users\\voce\\sara')
      assert.equal(done.env.SHARED, 'profile')
      console.log(`  line: ${[done.command, ...done.args].join(' ')}`)
    } finally { reg.dispose() }
  })
})

describe('an original agent\'s edit', () => {
  after(() => setOriginalEdits([]))

  test('claude: the edited args before the tether\'s, env under the profile\'s', async () => {
    setOriginalEdits([{ id: 'claude', command: HANDS, args: ['launch', 'claude', '--'], env: { HANDS_CONFIG_DIR: 'C:\\h', B: 'agent' } }])
    const profile = withAgentLaunch('claude', { args: ['--verbose'], env: { B: 'profile' } })
    const p = await agentRegistry.get('claude')!.adapter.plan({ slot: slot('claude'), home, extraArgs: [], profile, exec })
    const done = asTheDaemonInjects(p, 'claude')
    assert.equal(done.command, HANDS)
    assert.deepEqual(done.args.slice(0, 4), ['launch', 'claude', '--', DEV_CHANNELS_FLAG])
    assert.ok(done.args.indexOf('--verbose') > done.args.indexOf('--settings'))
    assert.equal(done.env.HANDS_CONFIG_DIR, 'C:\\h')
    assert.equal(done.env.B, 'profile')
  })

  test('hands (no prefix of its own): the edited command, the edited args first among the args', async () => {
    setOriginalEdits([{ id: 'hands', command: 'C:\\outro\\hands.exe', args: ['-H', 'https://hub.example'], env: { X: '1' } }])
    const profile = withAgentLaunch('hands', { args: ['-g'] })
    const p = await handsAdapter.plan({ slot: slot('hands'), home, extraArgs: [], profile, exec })
    assert.equal(p.command, 'C:\\outro\\hands.exe')
    assert.deepEqual(p.args, ['-H', 'https://hub.example', '-g', '--model', 'x'])
    assert.equal(p.env.X, '1')
  })

  test('no edit: the profile as it is', () => {
    setOriginalEdits([])
    const profile = { args: ['-g'] }
    assert.equal(withAgentLaunch('hands', profile), profile)
    assert.equal(withAgentLaunch('claude', undefined), undefined)
  })
})
