// Every path that ends in `spawn-failed` carries its reason: the open verb's JSON has `reason` (executable, resolved path, OS code,
// next step), a plan that threw says which engine and what, and the Codex plan is built here as `open` builds it.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
// The doctor first: it reaches the daemon index (and the Codex extension) through the agent loader, as in every real host.
import '../../src/doctor.ts'
import { codexAdapter } from '../../src/agents/codex.ts'
import { describePlanFailure, describeSpawnFailure, errorText } from '../../src/daemon/spawn-failure.ts'
import { fail, failOf } from '../../extensions/for-agents/daemon/verbs/common.ts'
import { codexConductor } from '../../extensions/conductor-codex/conductor.ts'
import type { SlotMeta } from '../../src/core/event.ts'

const dir = mkdtempSync(join(tmpdir(), 'tether-spawn-reason-'))
after(() => { rmSync(dir, { recursive: true, force: true }) })

describe('the reason of a spawn-failed', () => {
  test('the JSON of the open verb has `reason` with the executable, the resolved path, the OS code and the next step', () => {
    const message = describeSpawnFailure(
      { command: 'C:/n/node.exe', args: ['C:/c/codex.js'], cwd: 'C:/w', env: { PATH: 'C:/n' } },
      Object.assign(new Error('Cannot create process, error code: 2'), { code: 'ENOENT' }),
      { platform: 'win32', exists: (f) => f === 'C:/n/node.exe' || f === 'C:/w' },
    )
    const r = failOf(Object.assign(new Error(message), { code: 'spawn-failed' }))
    assert.equal(r.isError, true)
    const data = r.data as { error: string; reason: string }
    assert.equal(data.error, 'spawn-failed')
    assert.equal(data.reason, message)
    assert.match(data.reason, /não foi possível abrir C:\/n\/node\.exe/)
    assert.match(data.reason, /resolvido em C:[\\/]n[\\/]node\.exe/)
    assert.match(data.reason, /erro do sistema: ENOENT/)
    assert.match(data.reason, /o script C:\/c\/codex\.js não existe/)
  })

  test('other refusals keep their data as before (no reason added)', () => {
    assert.deepEqual(fail('cwd-missing', 'x').data, { error: 'cwd-missing' })
  })

  test('errorText is never empty and keeps the cause', () => {
    assert.equal(errorText(new Error('')), 'Error')
    assert.equal(errorText(new TypeError('')), 'TypeError')
    assert.equal(errorText('texto'), 'texto')
    assert.equal(errorText(undefined), 'undefined')
    assert.equal(errorText(new Error('de cima', { cause: new Error('de baixo') })), 'de cima (causa: de baixo)')
  })

  test('a plan that threw says the engine and what threw, even with no message', () => {
    const msg = describePlanFailure('codex', new Error(''))
    assert.match(msg, /montar o plano de abertura de codex: Error;/)
    assert.match(msg, /próximo passo:/)
  })

  test('the Codex plan, built as open builds it, names a command and a script the spawn failure can describe', async () => {
    const work = join(dir, 'work')
    mkdirSync(work)
    const launch = codexConductor.launchArgs!({ model: 'gpt-5.6-luna', effort: 'low', cwd: work }).value
    const slot: SlotMeta = { v: 1, slotId: 's-reason', agent: 'codex', cwd: work, args: [...launch, '-a', 'on-request', '-s', 'read-only'], createdAt: '2026-12-09T00:00:00Z' }
    const plan = await codexAdapter.plan({ slot, home: dir, resume: undefined, extraArgs: [], profile: undefined })
    assert.ok(plan.command, 'the plan has a command')
    assert.ok(plan.args.length >= 2 && plan.args.includes('-c'), 'the plan has args')
    assert.ok(plan.args.some((a) => a.startsWith('check_for_update')), 'the conductor args reach the plan')
    const msg = describeSpawnFailure(plan, new Error('File not found: '), { exists: () => false })
    assert.ok(msg.includes(plan.command), 'the reason names the executable of the plan')
    const script = plan.args[0]
    if (script && /[\\/]/.test(script) && !script.startsWith('-')) assert.match(msg, /o script .* não existe|pasta de trabalho/)
  })
})
