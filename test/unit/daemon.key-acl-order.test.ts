// The key file is private before it holds anything and before the process listens. Windows restricts it with whoami beside
// the first icacls (the two children overlap), the owner set to the token's SID, and a read-back pinned to that SID: a group
// written in between (Temper TPK-1: `D:P(A;;FA;;;SY)(A;;FA;;;WD)`), a name that resolved to another account (TPK-2) or a missing
// SID refuses. Two levels: restrictKeyFileWin on a fake system (the order of the calls, the refusals), and ProcHost.listen /
// startDaemon on an executor that watches the staged file and the pipe while the file is restricted.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, test } from 'node:test'
import { keyDaclProblem } from '../../extensions/browser/private-dir-core.ts'
import { setAgentExecutor } from '../../src/agents/agent-exec.ts'
import { fillKeyFile, hostKeyPath, KeyNotPrivateError, pipeKeyPath } from '../../src/daemon/pipe-key.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createExecutor, type Executor } from '../../src/exec/executor.ts'
import { keyAccount, restrictKeyFileWin, type KeyAclSystem } from '../../src/exec/ops-os.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

const win = process.platform === 'win32'
const ME = 'S-1-5-21-111-222-333-1001'
const OTHER = 'S-1-5-21-9-9-9-1002'
const PRIVATE = `D:PAI(A;;FA;;;SY)(A;;FA;;;${ME})`

/** A fake system that records every call (and when the whoami and the first icacls start and end) in order. */
function fakeSystem(over: Partial<KeyAclSystem> = {}): { sys: KeyAclSystem; calls: string[] } {
  const calls: string[] = []
  const tick = (): Promise<void> => new Promise((r) => setImmediate(r))
  const sys: KeyAclSystem = {
    account: () => { calls.push('account'); return 'HOST\\me' },
    sid: async () => { calls.push('sid:start'); await tick(); calls.push('sid:end'); return ME },
    icacls: async (args) => { calls.push(`icacls ${args.slice(1).join(' ')}`); await tick() },
    sddl: async () => { calls.push('sddl'); return PRIVATE },
    ...over,
  }
  return { sys, calls }
}

const withSddl = (sddl: string | undefined): KeyAclSystem => fakeSystem({ sddl: async () => sddl }).sys

describe('restrictKeyFileWin: the order of the calls and the refusals', () => {
  test('whoami beside the first icacls (by name, /inheritance:r and /grant:r together), then the owner by SID, then the read-back', async () => {
    const { sys, calls } = fakeSystem()
    await restrictKeyFileWin('k.key.new', sys)
    assert.deepEqual(calls, [
      'account',
      'sid:start',
      'icacls /inheritance:r /grant:r HOST\\me:(F) *S-1-5-18:(F) /q',
      'sid:end',
      `icacls /setowner *${ME} /q`,
      'sddl',
    ])
  })

  test('Temper TPK-1: Everyone in place of the user, written between the two icacls, is refused', async () => {
    await assert.rejects(restrictKeyFileWin('k', withSddl('D:P(A;;FA;;;SY)(A;;FA;;;WD)')), /WD/)
    assert.match(keyDaclProblem('D:P(A;;FA;;;SY)(A;;FA;;;WD)', ME)!, /WD/)
  })

  test('a group in place of the user (Authenticated Users, Users, Interactive) is refused, alone or beside the user', async () => {
    for (const g of ['AU', 'BU', 'IU', 'S-1-5-11', 'S-1-1-0']) {
      await assert.rejects(restrictKeyFileWin('k', withSddl(`D:P(A;;FA;;;SY)(A;;FA;;;${g})`)), new RegExp(g))
      await assert.rejects(restrictKeyFileWin('k', withSddl(`${PRIVATE}(A;;FR;;;${g})`)), new RegExp(g))
    }
  })

  test('Temper TPK-2: the name resolved to another account (USERDOMAIN wrong) is refused', async () => {
    await assert.rejects(restrictKeyFileWin('k', withSddl(`D:P(A;;FA;;;SY)(A;;FA;;;${OTHER})`)), new RegExp(OTHER))
    await assert.rejects(restrictKeyFileWin('k', withSddl('D:P(A;;FA;;;SY)(A;;FA;;;BA)')), /não concede nada ao usuário/)
  })

  test('no SID refuses: whoami failing, or answering something that is not a SID; nothing is set as owner', async () => {
    const a = fakeSystem({ sid: async () => { throw new Error('whoami falhou') } })
    await assert.rejects(restrictKeyFileWin('k', a.sys), /whoami falhou/)
    assert.ok(!a.calls.some((c) => c.includes('/setowner')), a.calls.join('\n'))
    const b = fakeSystem({ sid: async () => '' })
    await assert.rejects(restrictKeyFileWin('k', b.sys), /SID/)
    assert.ok(!b.calls.some((c) => c.includes('/setowner')), b.calls.join('\n'))
    assert.match(keyDaclProblem(PRIVATE, '')!, /SID/)
  })

  test('icacls failing refuses, and nothing is read back as if it had worked', async () => {
    const { sys, calls } = fakeSystem({ icacls: async () => { calls.push('icacls'); throw new Error('Acesso negado') } })
    await assert.rejects(restrictKeyFileWin('k.key.new', sys), /Acesso negado/)
    assert.ok(!calls.includes('sddl'), calls.join('\n'))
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

  test('the read-back refuses an unreadable or inherited DACL, and passes the user with SYSTEM and Administrators', async () => {
    await assert.rejects(restrictKeyFileWin('k', withSddl(undefined)), /ler de volta/)
    await assert.rejects(restrictKeyFileWin('k', withSddl(`D:AI(A;;FA;;;SY)(A;;FA;;;${ME})`)), /herda/)
    assert.equal(await restrictKeyFileWin('k', withSddl(`${PRIVATE}(A;;FA;;;BA)`)), null)
  })
})

const answers = (pipe: string): Promise<boolean> => new Promise((resolve) => {
  const s = connect(pipe)
  s.once('connect', () => { s.destroy(); resolve(true) })
  s.once('error', () => resolve(false))
})

interface Moment { size: number; listening: boolean; keyThere: boolean }
interface Seen { staged: string; before: Moment; after?: Moment }

/** The DACL of a real file as SDDL (icacls /save into the test's home, removed with it), for the end state. */
function realSddl(path: string): string {
  const out = `${path}.acl-readback`
  execFileSync(`${process.env.SystemRoot}\\System32\\icacls.exe`, [path, '/save', out, '/q'], { windowsHide: true })
  return readFileSync(out).toString('utf16le').split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith('D:'))!
}

const realSid = (): string => /"(S-1-[0-9-]+)"/.exec(execFileSync(`${process.env.SystemRoot}\\System32\\whoami.exe`, ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }))![1]!

/**
 * A real inline executor whose restrictKeyFile is watched: the staged file, the pipe and the key's path are sampled when it
 * starts and again when the real restrict (or `restrict`) has returned, before the caller goes on. Other operations pass through
 * (`over` answers some instead).
 */
function watchingExecutor(keyPath: string, pipe: string, restrict?: () => Promise<null>, over: Record<string, unknown> = {}): { ex: Executor; seen: Seen[] } {
  const real = createExecutor({ mode: 'inline' })
  const seen: Seen[] = []
  const moment = async (staged: string): Promise<Moment> => ({ size: existsSync(staged) ? statSync(staged).size : -1, listening: await answers(pipe), keyThere: existsSync(keyPath) })
  const run = async (op: string, args: unknown[], opts?: unknown): Promise<unknown> => {
    if (op in over) return over[op]
    if (op !== 'restrictKeyFile') return (real.run as (...a: unknown[]) => Promise<unknown>)(op, args, opts)
    const staged = String(args[0])
    const s: Seen = { staged, before: await moment(staged) }
    seen.push(s)
    const value = await (restrict ? restrict() : real.run('restrictKeyFile', [staged]))
    s.after = await moment(staged)
    return value
  }
  const ex = new Proxy(real, {
    get(target, prop) {
      if (prop === 'run') return run
      const v = Reflect.get(target, prop, target) as unknown
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
    },
  }) as Executor
  return { ex, seen }
}

/** The key is never readable before it is private: empty, with the pipe silent and no key, until the read-back has passed. */
function assertOrder(seen: Seen[]): void {
  assert.equal(seen.length, 1)
  const s = seen[0]!
  assert.ok(s.staged.endsWith('.new'), s.staged)
  for (const [when, m] of [['before', s.before], ['after', s.after!]] as const) {
    assert.equal(m.size, 0, `the staged file is empty ${when} it is restricted`)
    assert.equal(m.listening, false, `nothing answers on the pipe ${when} the restrict`)
    assert.equal(m.keyThere, false, `no key file at its path ${when} the restrict`)
  }
}

/** The key file at the end: 64 hex characters, and (Windows) a protected DACL of the user, SYSTEM and Administrators only. */
function assertPrivateKey(path: string): void {
  assert.match(readFileSync(path, 'utf8'), /^[0-9a-f]{64}$/)
  if (!win) { assert.equal(statSync(path).mode & 0o077, 0); return }
  const sddl = realSddl(path)
  assert.equal(keyDaclProblem(sddl, realSid()), undefined, sddl)
}

describe('the key is private before it holds anything and before the pipe answers (real restrict)', () => {
  const homes: string[] = []
  afterEach(async () => {
    setAgentExecutor(undefined)
    for (const h of homes.splice(0)) await removeHome(h)
  })

  test('ProcHost.listen (tether-procd, tether-ptyd)', async () => {
    const home = tempHome()
    homes.push(home)
    const pipe = uniquePipe(home)
    const { ex, seen } = watchingExecutor(hostKeyPath(home, pipe), pipe)
    setAgentExecutor(ex)
    const host = new ProcHost({ home, pipe, persist: false, idleMs: 600_000 })
    await host.listen()
    try {
      assertOrder(seen)
      assert.equal(await answers(pipe), true, 'the host serves after the key is private')
      assertPrivateKey(hostKeyPath(home, pipe))
    } finally {
      await host.close()
    }
  })

  test('startDaemon (tetherd)', async () => {
    const home = tempHome()
    homes.push(home)
    const pipe = uniquePipe(home)
    const { ex, seen } = watchingExecutor(pipeKeyPath(home), pipe)
    const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, executor: ex })
    try {
      assertOrder(seen)
      assert.equal(await answers(pipe), true, 'tetherd serves after the key is private')
      assertPrivateKey(pipeKeyPath(home))
    } finally {
      await daemon.close()
    }
  })

  test('restricting fails and the folder is not private: the host refuses, serves nothing, leaves no key nor staged file', async () => {
    const home = tempHome()
    homes.push(home)
    const pipe = uniquePipe(home)
    const { ex } = watchingExecutor(hostKeyPath(home, pipe), pipe, async () => { throw new Error('icacls falhou') }, { isPrivateFolder: false })
    setAgentExecutor(ex)
    const host = new ProcHost({ home, pipe, persist: false, idleMs: 600_000 })
    await assert.rejects(host.listen(), (e: Error) => e instanceof KeyNotPrivateError && /icacls falhou/.test(e.message) && /recusei subir/.test(e.message))
    assert.equal(await answers(pipe), false, 'nothing listens')
    assert.equal(existsSync(hostKeyPath(home, pipe)), false, 'no key')
    assert.deepEqual(readdirSync(home).filter((n) => n.endsWith('.new')), [], 'no staged file left')
  })

  test('TPK-4: restricting fails in a private folder: the half-restricted file is dropped and the key goes into a NEW one', async () => {
    const home = tempHome()
    homes.push(home)
    const pipe = uniquePipe(home)
    const { ex, seen } = watchingExecutor(hostKeyPath(home, pipe), pipe, async () => { throw new Error('icacls pela metade') }, { isPrivateFolder: true })
    setAgentExecutor(ex)
    const logs: string[] = []
    const host = new ProcHost({ home, pipe, persist: false, idleMs: 600_000, log: (m) => logs.push(m) })
    await host.listen()
    try {
      assert.equal(seen.length, 1)
      assert.equal(existsSync(seen[0]!.staged), false, 'the file the failed restrict touched is gone, never filled')
      assert.match(readFileSync(hostKeyPath(home, pipe), 'utf8'), /^[0-9a-f]{64}$/)
      assert.deepEqual(readdirSync(home).filter((n) => n.endsWith('.new')), [], 'no staged file left')
      assert.ok(logs.some((l) => /could not restrict .* private to the user/.test(l)), logs.join('\n'))
    } finally {
      await host.close()
    }
  })

  test('TPK-4: the key cannot be written into the staged file: refused, and the staged file does not stay behind', async () => {
    const home = tempHome()
    homes.push(home)
    const staged = join(home, 'k.key.1-abcd.new')
    writeFileSync(staged, '')
    chmodSync(staged, 0o444) // read-only: the write fails
    await assert.rejects(fillKeyFile(join(home, 'k.key'), staged), (e: Error) => e instanceof KeyNotPrivateError && /recusei servir/.test(e.message))
    assert.equal(existsSync(staged), false, 'no staged file left')
    assert.equal(existsSync(join(home, 'k.key')), false, 'no key')
  })
})
