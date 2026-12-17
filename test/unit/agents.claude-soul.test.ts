// Claude pela Soul (extensions/claude-soul): Claude Code launched by the hands. The command line puts the profile's args (the
// hands' connection) before `launch claude --proxy --` and the Claude-like plan after it; the hands' own report stays off; the
// transcript is read from the hands' claude home; the conductor, the default profile and its validation.
// The doctor first: it reaches the daemon index (and this extension) through the agent loader, as in every real host.
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { CLAUDE_SOUL, HANDS_CLAUDE_HOME, claudeSoulAdapter, claudeSoulAdapterWith, claudeSoulAgent } from '../../extensions/claude-soul/daemon.ts'
import { claudeConductor, claudeSoulConductor } from '../../extensions/conductor-claude/conductor.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { ENV_HANDS_REPORT, ENV_HANDS_SLOT, handsDataDir } from '../../src/agents/hands.ts'
import { tetherHome } from '../../src/core/paths.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT } from '../../src/agents/types.ts'
import type { Binding, SlotMeta } from '../../src/core/event.ts'
import { validateProfile } from '../../src/core/profile.ts'
import { createExecutor } from '../../src/exec/executor.ts'

let dir: string
let home: string
let project: string
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'tether-claude-soul-'))
  home = join(dir, 'th')
  project = join(dir, 'project')
  mkdirSync(project, { recursive: true })
})
after(() => { rmSync(dir, { recursive: true, force: true }) })

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const exec = createExecutor({ mode: 'inline' })
const slot = (cwd: string): SlotMeta => ({ v: 1, slotId: 's1', agent: CLAUDE_SOUL, cwd, args: ['--model', 'x'], createdAt: '2026-12-16T00:00:00Z' })
const HANDS = { command: 'C:/th/bin/tether-hands.exe', args: ['C:/hands/bin/hands'] }
const adapter = claudeSoulAdapterWith(async () => ({ command: HANDS.command, args: [...HANDS.args] }))

async function withEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(patch).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  try { return await fn() } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
}

const PROFILE = { args: ['-g', '-H', 'https://soul.example', '-a', 'atlas'], env: {} }

describe('claude-soul launch plan', () => {
  test('hands + profile args + launch claude --proxy -- + --settings and a new session id + the slot\'s and this launch\'s args', async () => {
    const p = await adapter.plan({ slot: slot(project), home, extraArgs: ['--effort', 'high'], profile: PROFILE, exec })
    assert.equal(p.command, HANDS.command)
    const head = [...HANDS.args, ...PROFILE.args, 'launch', 'claude', '--proxy', '--', '--settings', join(home, 'claude-soul-settings.json'), '--session-id']
    assert.deepEqual(p.args.slice(0, head.length), head)
    assert.match(p.args[head.length]!, UUID)
    assert.deepEqual(p.args.slice(head.length + 1), ['--model', 'x', '--effort', 'high'])
  })

  test('a resume: --resume <id> after `--`, the profile args still before `launch`, the slot\'s session choice dropped', async () => {
    const binding = { slotId: 's1', agent: CLAUDE_SOUL, sessionId: 'abc-1', cwd: project, since: '', confirmed: true } as Binding
    const p = await adapter.plan({ slot: { ...slot(project), args: ['--resume', 'base', '--fork-session', '--model', 'x'] }, home, extraArgs: [], profile: PROFILE, exec, resume: binding })
    assert.deepEqual(p.args, [...HANDS.args, ...PROFILE.args, 'launch', 'claude', '--proxy', '--', '--settings', join(home, 'claude-soul-settings.json'), '--resume', 'abc-1', '--model', 'x'])
  })

  test('env: Claude-like (CLAUDE* stripped, TETHER_* of the slot), never the hands\' own report', async () => {
    const p = await withEnv({ [ENV_HANDS_REPORT]: 'x.jsonl', [ENV_HANDS_SLOT]: 'x', CLAUDECODE: '1' }, async () =>
      adapter.plan({ slot: slot(project), home, extraArgs: [], profile: { args: [], env: {} }, exec }))
    assert.equal(p.env[ENV_AGENT], 'claude-soul')
    assert.equal(p.env[ENV_SLOT], 's1')
    assert.equal(p.env[ENV_HOME], home)
    assert.equal(p.env[ENV_HANDS_REPORT], undefined)
    assert.equal(p.env[ENV_HANDS_SLOT], undefined)
    assert.equal(p.env.CLAUDECODE, undefined)
  })
})

describe('claude-soul sessions on disk', () => {
  test('the transcript is looked up in <TETHER_HOME>/hands/data/launch/claude/home (the config folder the tether gives its hands)', async () => {
    assert.equal(HANDS_CLAUDE_HOME, join(handsDataDir(tetherHome()), 'launch', 'claude', 'home'))
    const fakeHome = join(dir, 'user')
    const cwd = 'C:\\work\\p'
    const id = '0b6f1111-2222-4333-8444-555555555555'
    const folder = join(fakeHome, 'hands', 'data', 'launch', 'claude', 'home', 'projects', 'C--work-p')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, `${id}.jsonl`), '{"type":"user"}\n{"type":"custom-title","customTitle":"pela soul"}\n')
    const binding = { slotId: 's1', agent: CLAUDE_SOUL, sessionId: id, cwd, since: '', confirmed: true } as Binding
    await withEnv({ TETHER_CLAUDE_SOUL_CONFIG_DIR: join(fakeHome, 'hands', 'data', 'launch', 'claude', 'home'), CLAUDE_CONFIG_DIR: undefined }, async () => {
      assert.equal(await claudeSoulAdapter.sessionExists(binding), true)
      assert.equal(await claudeSoulAdapter.title(binding), 'pela soul')
      assert.deepEqual(await claudeSoulAdapter.transcript!(binding), { file: join(folder, `${id}.jsonl`), format: 'claude' })
    })
    assert.equal(claudeSoulAdapter.resumes, true)
  })
})

describe('claude-soul registration', () => {
  test('the conductor takes claude-soul panes, and Claude\'s does not', () => {
    assert.equal(claudeSoulConductor.match({ type: 'terminal', slot: { kind: 'claude-soul' } } as never), 10)
    assert.equal(claudeSoulConductor.match({ type: 'terminal', slot: { kind: 'claude' } } as never), undefined)
    assert.equal(claudeConductor.match({ type: 'terminal', slot: { kind: 'claude-soul' } } as never), undefined)
  })

  test('the default profile, and a profile with the hands\' flags valid while -r is refused', () => {
    assert.deepEqual(claudeSoulAgent.defaultProfiles(process.env, process.platform), [{ id: 'claude-pela-soul', name: 'Claude pela Soul', agent: 'claude-soul', args: [], default: true }])
    const ok = validateProfile({ name: 'Soul', agent: 'claude-soul', args: ['-g', '-H', 'https://h', '-a', 'atlas', '--config-dir', 'C:/c'] })
    assert.deepEqual(ok.errors, [])
    for (const arg of ['-r', '--resume', '-c', '--continue', '--session-id', '--fork-session']) {
      assert.equal(validateProfile({ name: 'Soul', agent: 'claude-soul', args: [arg] }).errors.length, 1, arg)
    }
  })

  test('no channel: the hands\' claude has no claude.ai login, so the door\'s channel would never open', () => {
    const plan = { command: 'hands', args: ['launch', 'claude', '--', '--settings', 's.json'], cwd: '.', env: {} }
    assert.equal(claudeSoulAgent.channelPlan!(plan, ['tether']), undefined)
    assert.equal(claudeSoulAgent.channel, undefined)
  })

  test('in the daemon index and the catalog', () => {
    assert.ok(daemonIndex.some((e) => e.manifest.id === 'claude-soul'))
    assert.ok(manifests.some((m) => m.id === 'claude-soul'))
  })
})
