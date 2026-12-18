// The Aider agent (extensions/aider, src/agents/aider.ts), an engine on the agent CLI kit: the exact launch plan (no .gitignore edit,
// the two history files of the pane in the slot's folder, the person's own path wins), the profiles, screen-read turns, no MCP and
// no skills, nothing written by a launch, the doctor, and its place in the registries. aider itself is never run.
// The doctor first: it reaches the daemon index (and this extension) through the agent loader, as in every real host.
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { activate, aiderAgent } from '../../extensions/aider/daemon.ts'
import { aiderUi } from '../../extensions/aider/ui.ts'
import { manifest } from '../../extensions/aider/manifest.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import { resolveCliCommand } from '../../src/agents/cli-kit/index.ts'
import { AIDER_UNSAFE_ARG, ENV_AIDER_CMD, aiderAdapter, aiderOwnArgs, aiderResolveSpec } from '../../src/agents/aider.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT } from '../../src/agents/types.ts'
import type { Binding, SlotMeta } from '../../src/core/event.ts'
import { canonicalDir } from '../../src/core/paths.ts'
import { cliProfiles } from '../../src/agents/cli-kit/index.ts'
import { cliDoctor } from '../../src/agents/cli-kit/doctor.ts'

let dir: string
let home: string
before(() => { dir = mkdtempSync(join(tmpdir(), 'tether-aider-')); home = join(dir, 'th') })
after(() => { rmSync(dir, { recursive: true, force: true }) })

const slot = (cwd: string, args: string[] = ['--model', 'sonnet']): SlotMeta => ({ v: 1, slotId: 's1', agent: 'aider', cwd, args, createdAt: '2026-12-18T00:00:00Z' })
const slotDir = () => join(home, 'mcp', 'aider', 's1')

/** Runs `fn` with process.env patched (undefined deletes), restoring it after. */
async function withEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(patch).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  try { return await fn() } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
}
const planOf = (extra: Partial<Parameters<typeof aiderAdapter.plan>[0]> = {}, cwd = dir) =>
  withEnv({ [ENV_AIDER_CMD]: 'C:/Users/u/.local/bin/aider.exe', CLAUDECODE_TEST_VAR: '1' }, () =>
    Promise.resolve(aiderAdapter.plan({ slot: slot(cwd), home, extraArgs: [], profile: { args: [], env: {} }, ...extra })))

describe('aider launch plan', () => {
  test('profile aider: command, our flags first (no .gitignore edit, both history files absolute in the slot folder), the slot args after; TETHER_* env only', async () => {
    const p = await planOf({ extraArgs: ['--read', 'CONVENTIONS.md'] })
    assert.equal(p.command, 'C:/Users/u/.local/bin/aider.exe')
    assert.deepEqual(p.args, [
      '--no-gitignore',
      '--chat-history-file', join(slotDir(), 'chat.history.md'),
      '--input-history-file', join(slotDir(), 'input.history'),
      '--model', 'sonnet', '--read', 'CONVENTIONS.md',
    ])
    assert.equal(p.cwd, await canonicalDir(dir))
    assert.equal(p.env[ENV_SLOT], 's1')
    assert.equal(p.env[ENV_AGENT], 'aider')
    assert.equal(p.env[ENV_HOME], home)
    assert.equal(p.env.CLAUDECODE_TEST_VAR, undefined)
    // nothing of the person's behavior is changed: only our five args, no HOME, no key, no analytics/update/model/env-file option
    assert.equal(p.args.filter((x) => x.startsWith('--')).filter((x) => !['--no-gitignore', '--chat-history-file', '--input-history-file', '--model', '--read'].includes(x)).length, 0)
    assert.ok(!('HOME' in p.env && p.env.HOME !== process.env.HOME))
    assert.ok(!Object.keys(p.env).some((k) => k.startsWith('AIDER_') && process.env[k] === undefined))
  })

  test('profile aider-dev: --yes-always after ours, before the slot\'s; the person\'s own history path comes later and wins', async () => {
    const p = await planOf({ profile: { args: [AIDER_UNSAFE_ARG], env: {} }, slot: slot(dir, ['--chat-history-file', 'D:/mine/chat.md']) })
    assert.deepEqual(p.args.slice(0, 6), ['--no-gitignore', '--chat-history-file', join(slotDir(), 'chat.history.md'), '--input-history-file', join(slotDir(), 'input.history'), '--yes-always'])
    assert.deepEqual(p.args.slice(6), ['--chat-history-file', 'D:/mine/chat.md'])
    assert.equal(p.args.lastIndexOf('--chat-history-file'), p.args.length - 2, 'theirs is the last one')
  })

  test('the history files survive a relaunch: the same paths, and the launch writes and creates nothing', async () => {
    const a = await planOf()
    const b = await planOf()
    assert.deepEqual(a.args, b.args)
    assert.ok(!existsSync(join(home, 'mcp')), 'the plan touches no disk (Aider creates the folder itself, and nothing wipes it)')
    assert.deepEqual(aiderOwnArgs(a), a.args.slice(0, 5))
  })

  test('a resume binding adds nothing: Aider has no session id (the history file of the pane is the resume)', async () => {
    const p = await planOf({ resume: { slotId: 's1', agent: 'aider', sessionId: 'x1', cwd: dir, since: '2026-12-18T00:00:00Z', confirmed: true, ended: false } })
    assert.ok(!p.args.includes('x1') && !p.args.includes('--restore-chat-history'))
    assert.equal(aiderAdapter.resumes, false)
    assert.equal(await aiderAdapter.sessionExists({} as Binding), 'unknown')
  })

  test('uv puts aider.exe in ~/.local/bin: found there even when PATH lacks it', async () => {
    const exe = join(aiderResolveSpec.extraDirs![0]!, 'aider.exe')
    const c = await resolveCliCommand(aiderResolveSpec, { PATH: 'C:\\Windows' }, { platform: 'win32', exists: async (p) => p === exe, readText: async () => undefined })
    assert.deepEqual(c, { command: exe, prefix: [], found: true, via: 'binary' })
  })
})

describe('aider as a contribution', () => {
  test('profiles aider and aider-dev; turn by the screen; nothing reserved; no MCP and no skills (a launch with the tether\'s MCP servers on leaves it be)', () => {
    assert.deepEqual(aiderAgent.defaultProfiles!({} as never, 'linux' as never).map((p) => [p.id, p.name, p.args]), [['aider', 'Aider', []], ['aider-dev', 'Aider modo dev', ['--yes-always']]])
    assert.deepEqual(cliProfiles('aider', 'Aider', AIDER_UNSAFE_ARG).map((p) => p.id), ['aider', 'aider-dev'])
    assert.deepEqual(aiderAgent.attention, { idle: true, bel: true })
    assert.deepEqual(aiderAgent.reservedArgs, {})
    assert.equal(aiderAgent.envArgsVar, 'TETHER_AIDER_ARGS')
    assert.equal(aiderAgent.mcp, undefined)
    assert.equal(aiderAgent.skills, undefined)
    assert.equal(aiderAgent.channelPlan, undefined)
  })

  test('doctor: the install hint and the screen as the turn report; activate registers the agent and the two checks', async () => {
    const [install, turn] = cliDoctor({ ...aiderResolveSpec, label: 'Aider', install: 'uv tool install aider-chat', turnReport: { via: 'screen' } }, { resolve: async () => ({ command: 'aider.exe', prefix: [], found: true, via: 'binary' }), run: () => 'aider 0.86.2' })
    assert.equal((await install!()).level, 'OK')
    assert.equal((await turn!()).level, 'AVISO')
    const agents: string[] = []
    let checks = 0
    const api = { agents: { register: (a: { name: string }) => { agents.push(a.name); return { dispose() {} } } }, doctor: { register: () => { checks++; return { dispose() {} } } } }
    const out = activate(api as unknown as Parameters<typeof activate>[0])
    assert.deepEqual(agents, ['aider'])
    assert.equal(checks, 2)
    assert.equal(out.length, 3)
  })

  test('registered in the daemon index right after crush, in the catalog, with its AgentUi; off by default (no level, no companion)', () => {
    const ids = daemonIndex.map((e) => e.manifest.id)
    assert.equal(ids.indexOf('aider'), ids.indexOf('crush') + 1)
    assert.ok(manifests.includes(manifest))
    assert.deepEqual(manifest.hosts, ['renderer', 'daemon'])
    assert.equal(aiderUi.name, 'aider')
    assert.equal(aiderUi.label, 'Aider')
    const { builtin, default: byDefault, companions } = PRODUCT_EXTENSIONS
    assert.ok(![...builtin, ...byDefault, ...Object.keys(companions)].includes('aider'))
  })
})
