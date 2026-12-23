// The key file is private before it holds anything and before the process listens: ProcHost.listen / startDaemon on an executor
// that watches the staged file and the pipe while the private file is made (Windows: createKeyFile, born with its ACL; elsewhere
// restrictKeyFile). What its ACL may hold is keyDaclProblem's: a group in place of the user (Temper TPK-1), a name of another
// account (TPK-2) or a missing SID refuses. The ACL at the instant of birth is daemon.key-birth.test.ts.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, test } from 'node:test'
import { keyDaclProblem } from '../../src/core/private-dir-core.ts'
import { setAgentExecutor } from '../../src/agents/agent-exec.ts'
import { fillKeyFile, hostKeyPath, KeyNotPrivateError, pipeKeyPath } from '../../src/daemon/pipe-key.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createExecutor, type Executor } from '../../src/exec/executor.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

const win = process.platform === 'win32'
const ME = 'S-1-5-21-111-222-333-1001'
const OTHER = 'S-1-5-21-9-9-9-1002'
const PRIVATE = `D:PAI(A;;FA;;;SY)(A;;FA;;;${ME})`

/** The operation that makes the staged file private on this system. */
const PRIVATE_OP = win ? 'createKeyFile' : 'restrictKeyFile'

describe('keyDaclProblem: what a key file may grant', () => {
  test('the user with SYSTEM, and Administrators, pass', () => {
    assert.equal(keyDaclProblem(PRIVATE, ME), undefined)
    assert.equal(keyDaclProblem(`${PRIVATE}(A;;FA;;;BA)`, ME), undefined)
  })

  test('Temper TPK-1: a group in place of the user or beside it is refused', () => {
    for (const g of ['WD', 'AU', 'BU', 'IU', 'S-1-5-11', 'S-1-1-0']) {
      assert.match(keyDaclProblem(`D:P(A;;FA;;;SY)(A;;FA;;;${g})`, ME)!, new RegExp(g))
      assert.match(keyDaclProblem(`${PRIVATE}(A;;FR;;;${g})`, ME)!, new RegExp(g))
    }
  })

  test('Temper TPK-2: another account, no entry for the user, no SID, an inherited or absent DACL are refused', () => {
    assert.match(keyDaclProblem(`D:P(A;;FA;;;SY)(A;;FA;;;${OTHER})`, ME)!, new RegExp(OTHER))
    assert.match(keyDaclProblem('D:P(A;;FA;;;SY)(A;;FA;;;BA)', ME)!, /não concede nada ao usuário/)
    assert.match(keyDaclProblem(PRIVATE, '')!, /SID/)
    assert.match(keyDaclProblem(`D:AI(A;;FA;;;SY)(A;;FA;;;${ME})`, ME)!, /herda/)
    assert.ok(keyDaclProblem('D:NO_ACCESS_CONTROL', ME), 'a volume without ACLs')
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
 * A real inline executor whose PRIVATE_OP is watched: the staged file, the pipe and the key's path are sampled when it
 * starts and again when the real one (or `restrict`) has returned, before the caller goes on. Other operations pass through
 * (`over` answers some instead).
 */
function watchingExecutor(keyPath: string, pipe: string, restrict?: () => Promise<never>, over: Record<string, unknown> = {}): { ex: Executor; seen: Seen[] } {
  const real = createExecutor({ mode: 'inline' })
  const seen: Seen[] = []
  const moment = async (staged: string): Promise<Moment> => ({ size: existsSync(staged) ? statSync(staged).size : -1, listening: await answers(pipe), keyThere: existsSync(keyPath) })
  const run = async (op: string, args: unknown[], opts?: unknown): Promise<unknown> => {
    if (op in over) return over[op]
    if (op !== PRIVATE_OP) return (real.run as (...a: unknown[]) => Promise<unknown>)(op, args, opts)
    const staged = String(args[0])
    const s: Seen = { staged, before: await moment(staged) }
    seen.push(s)
    const value = await (restrict ? restrict() : real.run(PRIVATE_OP, [staged]))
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
    assert.equal(m.size, win && when === 'before' ? -1 : 0, `the staged file is ${win ? 'born by the operation, empty' : 'empty'} (${when})`)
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

  test('Windows: making the private file fails in a private folder: the host refuses all the same, no key and no staged file', { skip: !win }, async () => {
    const home = tempHome()
    homes.push(home)
    const pipe = uniquePipe(home)
    const { ex } = watchingExecutor(hostKeyPath(home, pipe), pipe, async () => { throw new Error('CreateFileW falhou') }, { isPrivateFolder: true })
    setAgentExecutor(ex)
    const host = new ProcHost({ home, pipe, persist: false, idleMs: 600_000 })
    await assert.rejects(host.listen(), (e: Error) => e instanceof KeyNotPrivateError && /CreateFileW falhou/.test(e.message) && /recusei subir/.test(e.message))
    assert.equal(await answers(pipe), false, 'nothing listens')
    assert.deepEqual(readdirSync(home).filter((n) => n.endsWith('.new') || n.endsWith('.key')), [])
  })

  test('TPK-4, elsewhere than Windows: restricting fails in a private folder: the half-restricted file is dropped and the key goes into a NEW one', { skip: win }, async () => {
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
