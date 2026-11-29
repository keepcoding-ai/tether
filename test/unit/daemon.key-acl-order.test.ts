// The key file is private before it holds anything and before the host listens, without whoami (the start of tether-ptyd and
// tether-procd paid one whoami and three icacls before listening). Two levels: restrictKeyFileWin on a fake system (the order
// of the calls, the refusals), and ProcHost.listen on a fake executor that watches the staged file and the pipe at the moment
// the file is restricted.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { connect } from 'node:net'
import { afterEach, describe, test } from 'node:test'
import { keyDaclProblem, resetPrivateDirMemory, sidMemory } from '../../extensions/browser/private-dir-core.ts'
import { setAgentExecutor } from '../../src/agents/agent-exec.ts'
import { KeyNotPrivateError, hostKeyPath } from '../../src/daemon/pipe-key.ts'
import { createExecutor, type Executor } from '../../src/exec/executor.ts'
import { keyAccount, restrictKeyFileWin, type KeyAclSystem } from '../../src/exec/ops-os.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

const ME = 'S-1-5-21-111-222-333-1001'
const PRIVATE = `D:PAI(A;;FA;;;SY)(A;;FA;;;${ME})`

/** A fake system that records every call in order. */
function fakeSystem(over: Partial<KeyAclSystem> = {}): { sys: KeyAclSystem; calls: string[] } {
  const calls: string[] = []
  const sys: KeyAclSystem = {
    account: () => { calls.push('account'); return 'HOST\\me' },
    icacls: async (args) => { calls.push(`icacls ${args.slice(1).join(' ')}`) },
    sddl: async () => { calls.push('sddl'); return PRIVATE },
    knownSid: () => undefined,
    ...over,
  }
  return { sys, calls }
}

describe('restrictKeyFileWin: the order of the calls and the refusals', () => {
  test('no whoami: the account by name, one icacls with /inheritance:r and /grant:r together, the owner, then the read-back', async () => {
    const { sys, calls } = fakeSystem()
    await restrictKeyFileWin('k.key.new', sys)
    assert.deepEqual(calls, [
      'account',
      'icacls /inheritance:r /grant:r HOST\\me:(F) *S-1-5-18:(F) /q',
      'icacls /setowner HOST\\me /q',
      'sddl',
    ])
  })

  test('icacls failing refuses, and nothing is read back as if it had worked', async () => {
    const { sys, calls } = fakeSystem({ icacls: async () => { calls.push('icacls'); throw new Error('Acesso negado') } })
    await assert.rejects(restrictKeyFileWin('k.key.new', sys), /Acesso negado/)
    assert.deepEqual(calls, ['account', 'icacls'])
  })

  test('an empty account refuses before any icacls', async () => {
    const calls: string[] = []
    const sys = fakeSystem({ account: () => keyAccount({ USERDOMAIN: '' }, () => 'me') }).sys
    sys.icacls = async () => { calls.push('icacls') }
    await assert.rejects(restrictKeyFileWin('k.key.new', sys), /conta atual/)
    assert.deepEqual(calls, [])
  })

  test('keyAccount: DOMAIN\\user from USERDOMAIN and the token user; empty or blank parts refuse', () => {
    assert.equal(keyAccount({ USERDOMAIN: 'HOST' }, () => 'me'), 'HOST\\me')
    assert.throws(() => keyAccount({ USERDOMAIN: '  ' }, () => 'me'), /conta atual/)
    assert.throws(() => keyAccount({}, () => 'me'), /conta atual/)
    assert.throws(() => keyAccount({ USERDOMAIN: 'HOST' }, () => ''), /conta atual/)
    assert.throws(() => keyAccount({ USERDOMAIN: 'HOST' }, () => { throw new Error('no user') }), /conta atual/)
  })

  test('the read-back refuses an unreadable, inherited or shared DACL', async () => {
    await assert.rejects(restrictKeyFileWin('k', fakeSystem({ sddl: async () => undefined }).sys), /ler de volta/)
    await assert.rejects(restrictKeyFileWin('k', fakeSystem({ sddl: async () => `D:AI(A;;FA;;;SY)(A;;FA;;;${ME})` }).sys), /herda/)
    await assert.rejects(restrictKeyFileWin('k', fakeSystem({ sddl: async () => `${PRIVATE}(A;;FR;;;WD)` }).sys), /WD/)
    await assert.rejects(restrictKeyFileWin('k', fakeSystem({ sddl: async () => `${PRIVATE}(A;;FR;;;S-1-5-21-9-9-9-1002)` }).sys), /S-1-5-21-9-9-9-1002/)
    // A known SID pins the one account: another one alone is refused.
    await assert.rejects(restrictKeyFileWin('k', fakeSystem({ knownSid: () => 'S-1-5-21-9-9-9-1002' }).sys), new RegExp(ME))
  })

  test('keyDaclProblem without the SID: one account besides SYSTEM and Administrators passes, two do not', () => {
    assert.equal(keyDaclProblem(`${PRIVATE}(A;;FA;;;BA)`, undefined), undefined)
    assert.equal(keyDaclProblem('D:P(A;;FA;;;SY)', undefined), undefined)
    assert.match(keyDaclProblem(`${PRIVATE}(A;;FA;;;S-1-5-21-9-9-9-1002)`, undefined)!, /S-1-5-21-9-9-9-1002/)
    assert.match(keyDaclProblem(`D:AI(A;;FA;;;${ME})`, undefined)!, /herda/)
  })
})

const answers = (pipe: string): Promise<boolean> => new Promise((resolve) => {
  const s = connect(pipe)
  s.once('connect', () => { s.destroy(); resolve(true) })
  s.once('error', () => resolve(false))
})

interface Seen { op: string; staged?: string; size?: number; listening?: boolean; keyThere?: boolean }

/** An executor that records each operation and, at restrictKeyFile, the staged file and the pipe; `restrict` replaces the real one. */
function watchingExecutor(home: string, pipe: string, restrict?: () => Promise<null>): { ex: Executor; seen: Seen[] } {
  const real = createExecutor({ mode: 'inline' })
  const seen: Seen[] = []
  const ex = {
    run: async (op: string, args: unknown[], opts?: unknown) => {
      if (op !== 'restrictKeyFile') { seen.push({ op }); return (real.run as (...a: unknown[]) => Promise<unknown>)(op, args, opts) }
      const staged = String(args[0])
      seen.push({ op, staged, size: statSync(staged).size, listening: await answers(pipe), keyThere: existsSync(hostKeyPath(home, pipe)) })
      return restrict ? restrict() : real.run('restrictKeyFile', [staged])
    },
    close: () => real.close(),
  } as unknown as Executor
  return { ex, seen }
}

describe('ProcHost.listen: the key is private before it holds anything and before the pipe answers', () => {
  const homes: string[] = []
  afterEach(async () => {
    setAgentExecutor(undefined)
    for (const h of homes.splice(0)) await removeHome(h)
  })

  test('restrictKeyFile runs on an empty staged file, with the pipe silent and no key yet; the real one needs no whoami', async () => {
    const home = tempHome()
    homes.push(home)
    const pipe = uniquePipe(home)
    const { ex, seen } = watchingExecutor(home, pipe)
    setAgentExecutor(ex)
    resetPrivateDirMemory()
    const host = new ProcHost({ home, pipe, persist: false, idleMs: 600_000 })
    await host.listen()
    try {
      const r = seen.filter((s) => s.op === 'restrictKeyFile')
      assert.equal(r.length, 1)
      assert.ok(r[0]!.staged!.endsWith('.new'), r[0]!.staged)
      assert.equal(r[0]!.size, 0, 'the staged file is empty when it is restricted')
      assert.equal(r[0]!.listening, false, 'nothing answers on the pipe yet')
      assert.equal(r[0]!.keyThere, false, 'no key file at its path yet')
      if (process.platform === 'win32') assert.equal(sidMemory.sid, undefined, 'no whoami ran to restrict the key')
      assert.equal(await answers(pipe), true, 'the host serves after the key is private')
      assert.equal(statSync(hostKeyPath(home, pipe)).size, 64, 'the key went in after')
    } finally {
      await host.close()
    }
  })

  test('restricting fails and the folder is not private: the host refuses, serves nothing, leaves no key nor staged file', async () => {
    const home = tempHome()
    homes.push(home)
    const pipe = uniquePipe(home)
    const { ex } = watchingExecutor(home, pipe, async () => { throw new Error('icacls falhou') })
    const fakeFolder = ex.run.bind(ex)
    ;(ex as unknown as { run: unknown }).run = async (op: string, args: unknown[], opts?: unknown) =>
      (op === 'isPrivateFolder' ? false : (fakeFolder as (...a: unknown[]) => Promise<unknown>)(op, args, opts))
    setAgentExecutor(ex)
    const host = new ProcHost({ home, pipe, persist: false, idleMs: 600_000 })
    await assert.rejects(host.listen(), (e: Error) => e instanceof KeyNotPrivateError && /icacls falhou/.test(e.message) && /recusei subir/.test(e.message))
    assert.equal(await answers(pipe), false, 'nothing listens')
    assert.equal(existsSync(hostKeyPath(home, pipe)), false, 'no key')
    assert.deepEqual(readdirSync(home).filter((n) => n.endsWith('.new')), [], 'no staged file left')
  })
})
