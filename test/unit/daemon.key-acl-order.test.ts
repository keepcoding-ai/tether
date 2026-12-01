// The key file never exists, not for an instant, with entries open to another account (Temper TPK-5: one that opens a handle
// then keeps it through any later restriction, the write and the rename). It is born in <home>/.key-staging, made private
// BEFORE any file is born in it: a folder created now is locked (whoami beside the first icacls, the owner set to the SID, a
// read-back pinned to the SID); one found there is accepted only if its DACL is already exact. The file then gets its own
// protected entries and a read-back pinned to the SID, and the key goes in through the handle opened at its birth. A group in
// place of the user (TPK-1: `D:P(A;;FA;;;SY)(A;;FA;;;WD)`), a name that resolved to another account (TPK-2) or a missing SID
// refuses; a discarded file that cannot be removed refuses and says so (TPK-6). Two levels: the Windows halves on a fake
// system, and ProcHost.listen / startDaemon on an executor that watches the folder, the file and the pipe.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, test } from 'node:test'
import { keyDaclProblem } from '../../extensions/browser/private-dir-core.ts'
import { setAgentExecutor } from '../../src/agents/agent-exec.ts'
import { discardKeyFile, hostKeyPath, keyStagingDir, KeyNotPrivateError, pipeKeyPath } from '../../src/daemon/pipe-key.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createExecutor, type Executor } from '../../src/exec/executor.ts'
import { keyAccount, restrictKeyDirWin, restrictKeyFileWin, type KeyAclSystem } from '../../src/exec/ops-os.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

const win = process.platform === 'win32'
const ME = 'S-1-5-21-111-222-333-1001'
const OTHER = 'S-1-5-21-9-9-9-1002'
const PRIVATE = `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;${ME})`

/** A fake system that records every call (and when the whoami and the first icacls start and end) in order. */
function fakeSystem(over: Partial<KeyAclSystem> = {}): { sys: KeyAclSystem; calls: string[] } {
  const calls: string[] = []
  const tick = (): Promise<void> => new Promise((r) => setImmediate(r))
  const sys: KeyAclSystem = {
    account: () => { calls.push('account'); return 'HOST\\me' },
    sid: async () => { calls.push('sid:start'); await tick(); calls.push('sid:end'); return ME },
    icacls: async (args) => { calls.push(`icacls ${args.join(' ')}`); await tick() },
    sddl: async (p) => { calls.push(`sddl ${p}`); return PRIVATE },
    ...over,
  }
  return { sys, calls }
}

const withSddl = (sddl: string | undefined): KeyAclSystem => fakeSystem({ sddl: async () => sddl }).sys
const lockNew = (sys: KeyAclSystem): Promise<null> => restrictKeyDirWin('d', true, sys)
const useFound = (sys: KeyAclSystem): Promise<null> => restrictKeyDirWin('d', false, sys)

describe('restrictKeyDirWin / restrictKeyFileWin: the order of the calls and the refusals', () => {
  test('a folder created now: whoami beside the lock (by name, inherited by files), then the owner by SID, then the read-back', async () => {
    const { sys, calls } = fakeSystem()
    await lockNew(sys)
    assert.deepEqual(calls, [
      'account',
      'sid:start',
      'icacls d /inheritance:r /grant:r HOST\\me:(OI)(CI)(F) *S-1-5-18:(OI)(CI)(F) /q',
      'sid:end',
      `icacls d /setowner *${ME} /q`,
      'sddl d',
    ])
  })

  test('a folder found there: read beside the whoami, never repaired; exact, then the owner set to the SID (two in a row)', async () => {
    const { sys, calls } = fakeSystem()
    await useFound(sys)
    assert.deepEqual(calls, ['sid:start', 'sddl d', 'sid:end', `icacls d /setowner *${ME} /q`])
  })

  test('a folder found there that is not exactly private refuses, and nothing is granted nor taken', async () => {
    for (const sddl of [`${PRIVATE}(A;OICI;FR;;;WD)`, `D:AI(A;OICI;FA;;;${ME})`, `D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;${OTHER})`, undefined]) {
      const { sys, calls } = fakeSystem({ sddl: async () => sddl })
      await assert.rejects(useFound(sys), /pasta das chaves/)
      assert.ok(!calls.some((c) => c.startsWith('icacls')), `${sddl}: ${calls.join(' | ')}`)
    }
  })

  test('the file: whoami beside /inheritance:d (its own protected entries), then the read-back pinned to the SID', async () => {
    const { sys, calls } = fakeSystem()
    await restrictKeyFileWin('k.new', sys)
    assert.deepEqual(calls, ['sid:start', 'icacls k.new /inheritance:d /q', 'sid:end', 'sddl k.new'])
    // Born with the folder's entries marked inherited, not yet protected: refused.
    await assert.rejects(restrictKeyFileWin('k', withSddl(`D:AI(A;ID;FA;;;SY)(A;ID;FA;;;${ME})`)), /herda/)
    // Born in a folder that also gave someone else (swapped between its check and the birth): refused.
    await assert.rejects(restrictKeyFileWin('k', withSddl(`D:P(A;;FA;;;SY)(A;;FA;;;${ME})(A;;FR;;;${OTHER})`)), new RegExp(OTHER))
  })

  test('Temper TPK-1: Everyone in place of the user is refused (folder and file)', async () => {
    await assert.rejects(lockNew(withSddl('D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;WD)')), /WD/)
    await assert.rejects(restrictKeyFileWin('k', withSddl('D:P(A;;FA;;;SY)(A;;FA;;;WD)')), /WD/)
    assert.match(keyDaclProblem('D:P(A;;FA;;;SY)(A;;FA;;;WD)', ME)!, /WD/)
  })

  test('a group in place of the user (Authenticated Users, Users, Interactive, Everyone) is refused, alone or beside the user', async () => {
    for (const g of ['AU', 'BU', 'IU', 'S-1-5-11', 'S-1-1-0']) {
      await assert.rejects(lockNew(withSddl(`D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;${g})`)), new RegExp(g))
      await assert.rejects(lockNew(withSddl(`${PRIVATE}(A;OICI;FR;;;${g})`)), new RegExp(g))
      await assert.rejects(restrictKeyFileWin('k', withSddl(`D:P(A;;FA;;;SY)(A;;FA;;;${g})`)), new RegExp(g))
    }
  })

  test('Temper TPK-2: the name resolved to another account (USERDOMAIN wrong) is refused', async () => {
    await assert.rejects(lockNew(withSddl(`D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;${OTHER})`)), new RegExp(OTHER))
    await assert.rejects(lockNew(withSddl('D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)')), /não concede nada ao usuário/)
  })

  test('no SID refuses: whoami failing, or answering something that is not a SID; nothing is set as owner', async () => {
    for (const run of [lockNew, useFound, (s: KeyAclSystem) => restrictKeyFileWin('k', s)]) {
      const a = fakeSystem({ sid: async () => { throw new Error('whoami falhou') } })
      await assert.rejects(run(a.sys), /whoami falhou/)
      assert.ok(!a.calls.some((c) => c.includes('/setowner')), a.calls.join('\n'))
      const b = fakeSystem({ sid: async () => '' })
      await assert.rejects(run(b.sys), /SID/)
      assert.ok(!b.calls.some((c) => c.includes('/setowner')), b.calls.join('\n'))
    }
    assert.match(keyDaclProblem(PRIVATE, '')!, /SID/)
  })

  test('icacls failing refuses, and nothing is read back as if it had worked', async () => {
    const { sys, calls } = fakeSystem({ icacls: async () => { calls.push('icacls'); throw new Error('Acesso negado') } })
    await assert.rejects(lockNew(sys), /Acesso negado/)
    assert.ok(!calls.some((c) => c.startsWith('sddl')), calls.join('\n'))
  })

  test('an empty account refuses before any icacls', async () => {
    const calls: string[] = []
    const sys = fakeSystem({ account: () => keyAccount({ USERDOMAIN: '' }, () => 'me') }).sys
    sys.icacls = async () => { calls.push('icacls') }
    await assert.rejects(lockNew(sys), /conta atual/)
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
    await assert.rejects(lockNew(withSddl(undefined)), /ler de volta/)
    await assert.rejects(lockNew(withSddl(`D:AI(A;OICI;FA;;;SY)(A;OICI;FA;;;${ME})`)), /herda/)
    assert.equal(await lockNew(withSddl(`${PRIVATE}(A;OICI;FA;;;BA)`)), null)
  })
})

const answers = (pipe: string): Promise<boolean> => new Promise((resolve) => {
  const s = connect(pipe)
  s.once('connect', () => { s.destroy(); resolve(true) })
  s.once('error', () => resolve(false))
})

interface Moment { files: string[]; size: number; listening: boolean; keyThere: boolean }
interface Seen { op: string; target: string; before: Moment; after?: Moment }

/** The DACL of a real file or folder as SDDL (icacls /save into the test's home, removed with it). */
function realSddl(path: string, home: string): string {
  const out = join(home, `acl-readback-${Math.random().toString(16).slice(2)}`)
  execFileSync(`${process.env.SystemRoot}\\System32\\icacls.exe`, [path, '/save', out, '/q'], { windowsHide: true })
  return readFileSync(out).toString('utf16le').split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith('D:'))!
}

const realSid = (): string => /"(S-1-[0-9-]+)"/.exec(execFileSync(`${process.env.SystemRoot}\\System32\\whoami.exe`, ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }))![1]!

/**
 * A real inline executor whose restrictKeyDir and restrictKeyFile are watched: the staging folder's files, the staged file, the
 * pipe and the key's path are sampled when each starts and when the real one (or `stub[op]`) has returned. Other operations
 * pass through (`over` answers some instead).
 */
function watchingExecutor(home: string, keyPath: string, pipe: string, stub: Record<string, () => Promise<null>> = {}, over: Record<string, unknown> = {}): { ex: Executor; seen: Seen[] } {
  const real = createExecutor({ mode: 'inline' })
  const seen: Seen[] = []
  const dir = keyStagingDir(home)
  const moment = async (file: string | undefined): Promise<Moment> => ({
    files: existsSync(dir) ? readdirSync(dir) : [],
    size: file && existsSync(file) ? statSync(file).size : -1,
    listening: await answers(pipe),
    keyThere: existsSync(keyPath),
  })
  const run = async (op: string, args: unknown[], opts?: unknown): Promise<unknown> => {
    if (op in over) return over[op]
    if (op !== 'restrictKeyFile' && op !== 'restrictKeyDir') return (real.run as (...a: unknown[]) => Promise<unknown>)(op, args, opts)
    const target = String(args[0])
    const file = op === 'restrictKeyFile' ? target : undefined
    const s: Seen = { op, target, before: await moment(file) }
    seen.push(s)
    const value = await (stub[op] ? stub[op]!() : (real.run as (...a: unknown[]) => Promise<unknown>)(op, args))
    s.after = await moment(file)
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

/**
 * The order: the staging folder is made private and checked with no file in it; only then the file is born there (so it never
 * had open entries), empty, gets its own entries and is read back; all of it with the pipe silent and no key at its path.
 */
function assertOrder(seen: Seen[], home: string): void {
  assert.deepEqual(seen.map((s) => s.op), ['restrictKeyDir', 'restrictKeyFile'])
  const [d, f] = seen as [Seen, Seen]
  assert.equal(d.target, keyStagingDir(home))
  assert.deepEqual(d.before.files.filter((n) => n.endsWith('.new')), [], 'no file in the folder before it is private')
  assert.deepEqual(d.after!.files.filter((n) => n.endsWith('.new')), [], 'no file in the folder until its check passed')
  assert.ok(f.target.startsWith(keyStagingDir(home)) && f.target.endsWith('.new'), f.target)
  for (const [when, m] of [['dir before', d.before], ['dir after', d.after!], ['file before', f.before], ['file after', f.after!]] as const) {
    assert.equal(m.listening, false, `nothing answers on the pipe (${when})`)
    assert.equal(m.keyThere, false, `no key file at its path (${when})`)
  }
  assert.equal(f.before.size, 0, 'the staged file is empty when it gets its entries')
  assert.equal(f.after!.size, 0, 'the staged file is empty until its read-back passed')
}

/**
 * The end state: the key file holds 64 hex characters with its OWN protected entries (the rename carried the file's DACL, not
 * the destination folder's), the user, SYSTEM and Administrators only; the staging folder protected and private.
 */
function assertPrivateKey(path: string, home: string): void {
  assert.match(readFileSync(path, 'utf8'), /^[0-9a-f]{64}$/)
  if (!win) {
    assert.equal(statSync(path).mode & 0o077, 0)
    assert.equal(statSync(keyStagingDir(home)).mode & 0o077, 0)
    return
  }
  const sddl = realSddl(path, home)
  assert.equal(keyDaclProblem(sddl, realSid()), undefined, sddl)
  assert.doesNotMatch(sddl, /\(A;[^;]*ID/, `no inherited entry on the key file: ${sddl}`)
  const dirSddl = realSddl(keyStagingDir(home), home)
  assert.equal(keyDaclProblem(dirSddl, realSid()), undefined, dirSddl)
}

describe('the key file is born private and stays empty until the pipe is owned (real ACLs)', () => {
  const homes: string[] = []
  afterEach(async () => {
    setAgentExecutor(undefined)
    for (const h of homes.splice(0)) await removeHome(h)
  })

  test('ProcHost.listen (tether-procd, tether-ptyd): folder private and checked before the wx, then the file', async () => {
    const home = tempHome()
    homes.push(home)
    const pipe = uniquePipe(home)
    const { ex, seen } = watchingExecutor(home, hostKeyPath(home, pipe), pipe)
    setAgentExecutor(ex)
    const host = new ProcHost({ home, pipe, persist: false, idleMs: 600_000 })
    await host.listen()
    try {
      assertOrder(seen, home)
      assert.equal(await answers(pipe), true, 'the host serves after the key is private')
      assertPrivateKey(hostKeyPath(home, pipe), home)
      assert.deepEqual(readdirSync(keyStagingDir(home)), [], 'the staged file left the folder by the rename')
    } finally {
      await host.close()
    }
  })

  test('startDaemon (tetherd): the same order', async () => {
    const home = tempHome()
    homes.push(home)
    const pipe = uniquePipe(home)
    const { ex, seen } = watchingExecutor(home, pipeKeyPath(home), pipe)
    const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, executor: ex })
    try {
      assertOrder(seen, home)
      assert.equal(await answers(pipe), true, 'tetherd serves after the key is private')
      assertPrivateKey(pipeKeyPath(home), home)
    } finally {
      await daemon.close()
    }
  })

  test('a second start finds the folder private and uses it as it is (never repaired)', async () => {
    const home = tempHome()
    homes.push(home)
    for (let i = 0; i < 2; i++) {
      const pipe = uniquePipe(home)
      const host = new ProcHost({ home, pipe, persist: false, idleMs: 600_000 })
      await host.listen()
      try { assertPrivateKey(hostKeyPath(home, pipe), home) } finally { await host.close() }
    }
  })

  test('a staging folder planted open (an extra entry for Everyone) refuses, serves nothing, writes no key', { skip: !win }, async () => {
    const home = tempHome()
    homes.push(home)
    const pipe = uniquePipe(home)
    mkdirSync(keyStagingDir(home))
    execFileSync('icacls.exe', [keyStagingDir(home), '/grant', '*S-1-1-0:(OI)(CI)(R)', '/q'], { windowsHide: true })
    const { ex } = watchingExecutor(home, hostKeyPath(home, pipe), pipe, {}, { isPrivateFolder: false })
    setAgentExecutor(ex)
    const host = new ProcHost({ home, pipe, persist: false, idleMs: 600_000 })
    await assert.rejects(host.listen(), (e: Error) => e instanceof KeyNotPrivateError && /já existia e não é só sua/.test(e.message) && /recusei subir/.test(e.message))
    assert.equal(await answers(pipe), false, 'nothing listens')
    assert.equal(existsSync(hostKeyPath(home, pipe)), false, 'no key')
    assert.deepEqual(readdirSync(keyStagingDir(home)), [], 'no file was born in the planted folder')
  })

  test('a staging folder found with the home\'s inherited entries (not protected) refuses', async () => {
    const home = tempHome()
    homes.push(home)
    const pipe = uniquePipe(home)
    mkdirSync(keyStagingDir(home))
    if (!win) execFileSync('chmod', ['755', keyStagingDir(home)])
    const { ex } = watchingExecutor(home, hostKeyPath(home, pipe), pipe, {}, { isPrivateFolder: false })
    setAgentExecutor(ex)
    const host = new ProcHost({ home, pipe, persist: false, idleMs: 600_000 })
    await assert.rejects(host.listen(), (e: Error) => e instanceof KeyNotPrivateError && /recusei subir/.test(e.message))
    assert.deepEqual(readdirSync(keyStagingDir(home)), [], 'no file was born in it')
  })

  test('a link at the staging folder\'s name refuses', async () => {
    const home = tempHome()
    homes.push(home)
    const pipe = uniquePipe(home)
    const elsewhere = join(home, 'elsewhere')
    mkdirSync(elsewhere)
    symlinkSync(elsewhere, keyStagingDir(home), 'junction')
    const { ex } = watchingExecutor(home, hostKeyPath(home, pipe), pipe, {}, { isPrivateFolder: false })
    setAgentExecutor(ex)
    const host = new ProcHost({ home, pipe, persist: false, idleMs: 600_000 })
    await assert.rejects(host.listen(), (e: Error) => e instanceof KeyNotPrivateError && /não é uma pasta comum/.test(e.message))
    assert.deepEqual(readdirSync(elsewhere), [], 'nothing was born through the link')
  })

  test('the staged file fails its check and the home is not private: refuses, serves nothing, no key nor staged file', async () => {
    const home = tempHome()
    homes.push(home)
    const pipe = uniquePipe(home)
    const { ex } = watchingExecutor(home, hostKeyPath(home, pipe), pipe, { restrictKeyFile: async () => { throw new Error('nasceu aberto') } }, { isPrivateFolder: false })
    setAgentExecutor(ex)
    const host = new ProcHost({ home, pipe, persist: false, idleMs: 600_000 })
    await assert.rejects(host.listen(), (e: Error) => e instanceof KeyNotPrivateError && /nasceu aberto/.test(e.message) && /recusei subir/.test(e.message))
    assert.equal(await answers(pipe), false, 'nothing listens')
    assert.equal(existsSync(hostKeyPath(home, pipe)), false, 'no key')
    assert.deepEqual(readdirSync(keyStagingDir(home)).filter((n) => n.endsWith('.new')), [], 'the file that failed is gone')
    assert.deepEqual(readdirSync(home).filter((n) => n.endsWith('.new')), [], 'no staged file left')
  })

  test('the check fails in a home private to the user: the failed file is dropped and the key is born in the home', async () => {
    const home = tempHome()
    homes.push(home)
    const pipe = uniquePipe(home)
    const { ex, seen } = watchingExecutor(home, hostKeyPath(home, pipe), pipe, { restrictKeyFile: async () => { throw new Error('pela metade') } }, { isPrivateFolder: true })
    setAgentExecutor(ex)
    const logs: string[] = []
    const host = new ProcHost({ home, pipe, persist: false, idleMs: 600_000, log: (m) => logs.push(m) })
    await host.listen()
    try {
      const f = seen.find((s) => s.op === 'restrictKeyFile')!
      assert.equal(existsSync(f.target), false, 'the file that failed its check is gone, never filled')
      assert.match(readFileSync(hostKeyPath(home, pipe), 'utf8'), /^[0-9a-f]{64}$/)
      assert.deepEqual(readdirSync(home).filter((n) => n.endsWith('.new')), [], 'no staged file left')
      assert.ok(logs.some((l) => /could not restrict .* private to the user/.test(l)), logs.join('\n'))
    } finally {
      await host.close()
    }
  })

  test('TPK-6: a discarded file that cannot be removed refuses and names the path', async () => {
    const home = tempHome()
    homes.push(home)
    const stuck = join(home, 'k.key.1-abcd.new')
    mkdirSync(stuck) // a non-empty folder: unlink fails
    writeFileSync(join(stuck, 'x'), '')
    await assert.rejects(discardKeyFile(stuck, new Error('motivo')), (e: Error) => e instanceof KeyNotPrivateError
      && e.message.includes(stuck) && /motivo/.test(e.message) && /recusei subir/.test(e.message))
    await discardKeyFile(join(home, 'gone.new')) // a missing one is fine
  })
})
