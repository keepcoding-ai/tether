// The key files are private from the instant they are born (Windows). In a home another account can reach, a file created open and
// restricted afterwards can be opened in between, and that handle outlives the restriction, the write and the rename. A thread
// that knows nothing of how the file is made watches the home and reads the ACL of every staged file as soon as its name shows:
// the FIRST one it sees must already grant nothing to any other account. Homes open to Everyone with full control and with modify.
// Then the same in the three real processes (tetherd, tether-procd, tether-ptyd), launched as the tether launches them: the home
// is not private, so a process that could not load the native call would have refused to start.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterEach, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { setAgentExecutor } from '../../src/agents/agent-exec.ts'
import { checkDacl, keyDaclProblem } from '../../src/core/private-dir-core.ts'
import { spawnDaemon, spawnDetachedNode } from '../../src/daemon/client.ts'
import { discardKeyFile, fillKeyFile, hostKeyPath, pipeKeyPath, prepareKeyFile, readKeyFile } from '../../src/daemon/pipe-key.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createExecutor, type Executor } from '../../src/exec/executor.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { procdPipePath } from '../../src/procd/protocol.ts'
import { ptydPipePath } from '../../src/ptyd/paths.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from './daemon.basics.ts'

const skip = process.platform !== 'win32' ? 'Windows ACLs' : false
const system32 = (exe: string): string => `${process.env.SystemRoot}\\System32\\${exe}`
const ME = skip ? '' : /"(S-1-[0-9-]+)"/.exec(execFileSync(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }))![1]!
const MINE = new Set(['SY', 'BA'])

type Right = 'F' | 'M'
function homeOpenTo(right: Right): string {
  const home = tempHome()
  execFileSync(system32('icacls.exe'), [home, '/grant', `*S-1-1-0:(OI)(CI)(${right})`, '/q'], { windowsHide: true })
  return home
}

const WATCHER = `
const { workerData, parentPort } = require('node:worker_threads')
const { readdirSync } = require('node:fs')
const { join } = require('node:path')
const koffi = require('node:module').createRequire(workerData.from)('koffi')
const a = koffi.load('advapi32.dll')
const get = a.func('int __stdcall GetFileSecurityW(str16 path, uint32_t what, void *sd, uint32_t len, void *needed)')
const text = a.func('int __stdcall ConvertSecurityDescriptorToStringSecurityDescriptorW(void *sd, uint32_t rev, uint32_t what, _Out_ void **s, void *len)') // a Windows function name: secret-guard:allow
const stop = new Int32Array(workerData.stop)
const first = {}
const sd = Buffer.alloc(65536), needed = Buffer.alloc(4)
parentPort.postMessage('ready')
while (Atomics.load(stop, 0) === 0) {
  for (const n of readdirSync(workerData.home)) {
    if (!n.endsWith('.new') || first[n]) continue
    if (!get(join(workerData.home, n), 4, sd, sd.length, needed)) continue
    const out = [null]
    if (text(sd, 1, 4, out, null)) { first[n] = koffi.decode(out[0], 'char16_t', -1); Atomics.add(stop, 1, 1) }
  }
}
parentPort.postMessage(first)
`

/** Runs `act` with the watcher on `home`; the first ACL seen on each staged file, by name. `act` gets an executor to run on. */
async function firstAcls(home: string, act: (ex: Executor) => Promise<void>): Promise<Record<string, string>> {
  const stop = new SharedArrayBuffer(8) // [0] the end, [1] how many files were seen
  const w = new Worker(WATCHER, { eval: true, workerData: { home, stop, from: fileURLToPath(import.meta.url) } })
  const next = (): Promise<unknown> => new Promise((resolve, reject) => { w.once('message', resolve); w.once('error', reject) })
  await next()
  const seen = (): boolean => Atomics.load(new Int32Array(stop), 1) > 0
  try { await act(lingering(home, seen)) } finally { Atomics.store(new Int32Array(stop), 0, 1) }
  return await next() as Record<string, string>
}

/** An inline executor that, once a staged file is there, answers only after the watcher has seen it (a busy machine may starve it). */
function lingering(home: string, seen: () => boolean): Executor {
  const linger = async (): Promise<void> => {
    if (readdirSync(home).some((n) => n.endsWith('.new'))) await waitUntil(seen, 20_000, 'the watcher saw the staged file')
  }
  const real = createExecutor({ mode: 'inline' })
  return new Proxy(real, {
    get(target, prop) {
      if (prop === 'run') return async (...a: Parameters<Executor['run']>) => { try { return await target.run(...a) } finally { await linger() } }
      const v = Reflect.get(target, prop, target) as unknown
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
    },
  }) as Executor
}

function assertBornPrivate(seen: Record<string, string>): void {
  assert.equal(Object.keys(seen).length, 1, `one staged file was seen: ${JSON.stringify(Object.keys(seen))}`)
  const sddl = Object.values(seen)[0]!
  assert.deepEqual(checkDacl(sddl, ME).others.filter((who) => !MINE.has(who)), [], `at its birth the key file grants access to another account: ${sddl.split(ME).join('<me>')}`)
}

function assertKeyPrivate(path: string): void {
  const out = `${path}.acl-readback`
  execFileSync(system32('icacls.exe'), [path, '/save', out, '/q'], { windowsHide: true })
  const sddl = readFileSync(out).toString('utf16le').split(/\r?\n/).find((l) => l.startsWith('D:'))!
  assert.equal(keyDaclProblem(sddl, ME), undefined, sddl.split(ME).join('<me>'))
}

describe('a key file is born private in a home open to Everyone', { skip }, () => {
  const homes: string[] = []
  const pids: number[] = []
  afterEach(async () => {
    setAgentExecutor(undefined)
    for (const pid of pids.splice(0)) { try { process.kill(pid) } catch { /* gone */ } }
    for (const h of homes.splice(0)) await removeHome(h)
  })
  const open = (right: Right): string => { const h = homeOpenTo(right); homes.push(h); return h }

  for (const right of ['F', 'M'] as const) {
    test(`tetherd.key (Everyone: ${right})`, async () => {
      const home = open(right)
      const seen = await firstAcls(home, async (executor) => {
        const daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, executor })
        try { assertKeyPrivate(pipeKeyPath(home)) } finally { await daemon.close() }
      })
      assertBornPrivate(seen)
    })

    test(`host-*.key (Everyone: ${right})`, async () => {
      const home = open(right)
      const pipe = uniquePipe(home)
      const seen = await firstAcls(home, async (executor) => {
        setAgentExecutor(executor)
        const host = new ProcHost({ home, pipe, persist: false, idleMs: 600_000 })
        await host.listen()
        try { assertKeyPrivate(hostKeyPath(home, pipe)) } finally { await host.close() }
      })
      assertBornPrivate(seen)
    })
  }

  test('the staged file cannot be swapped, removed or written by anyone until the key is in place; a discard removes it', async () => {
    const home = open('F')
    const path = join(home, 'k.key')
    const staged = await prepareKeyFile(home, path, () => {})
    assert.throws(() => renameSync(staged, `${staged}.moved`), /EBUSY|EPERM|EACCES/)
    assert.throws(() => unlinkSync(staged), /EBUSY|EPERM|EACCES/)
    assert.throws(() => writeFileSync(staged, 'x'), /EBUSY|EPERM|EACCES/)
    const key = await fillKeyFile(path, staged)
    assert.ok((await readKeyFile(path))!.equals(key), 'the file holds the key drawn')
    assertKeyPrivate(path)
    renameSync(path, `${path}.old`) // the handle was let go
    const other = await prepareKeyFile(home, path, () => {})
    await discardKeyFile(other)
    assert.deepEqual(readdirSync(home).filter((n) => n.endsWith('.new')), [])
  })

  test('the key replaces the old one while a reader holds it open; a name that cannot be replaced refuses and leaves nothing', async () => {
    const home = open('M')
    const path = join(home, 'k.key')
    writeFileSync(path, 'old')
    const { open: openFile, mkdir } = await import('node:fs/promises')
    const reader = await openFile(path, 'r')
    try {
      const key = await fillKeyFile(path, await prepareKeyFile(home, path, () => {}))
      assert.ok((await readKeyFile(path))!.equals(key))
    } finally { await reader.close() }
    const taken = join(home, 'folder.key')
    await mkdir(taken)
    await assert.rejects(fillKeyFile(taken, await prepareKeyFile(home, taken, () => {})), /recusei servir/)
    assert.deepEqual(readdirSync(home).filter((n) => n.endsWith('.new')), [])
  })

  test('the key held for a while by someone who does not let it be replaced: the rename waits and goes through', async () => {
    const home = open('M')
    const path = join(home, 'k.key')
    writeFileSync(path, 'old')
    const koffi = createRequire(import.meta.url)('koffi') as { load(name: string): { func(signature: string): (...a: unknown[]) => unknown } }
    const kernel = koffi.load('kernel32.dll')
    const hold = kernel.func('intptr_t __stdcall CreateFileW(str16 path, uint32_t access, uint32_t share, void *sa, uint32_t how, uint32_t flags, intptr_t t)')
    const release = kernel.func('int __stdcall CloseHandle(intptr_t h)')
    const staged = await prepareKeyFile(home, path, () => {})
    const held = hold(path, 0x80000000, 1 /* readers only: no replacing, no deleting */, null, 3, 0, 0)
    assert.notEqual(Number(held), -1)
    setTimeout(() => release(held), 1200)
    const key = await fillKeyFile(path, staged)
    assert.ok((await readKeyFile(path))!.equals(key))
  })

  test('the real processes, launched as the tether launches them, load the native call', async () => {
    const src = (p: string): string => fileURLToPath(new URL(`../../src/${p}`, import.meta.url))
    const home = open('F')
    const pipe = uniquePipe(home)
    // Nothing of a tether this test may be running inside: only this home and this pipe.
    const env = Object.fromEntries(Object.entries(process.env).filter(([n]) => !n.startsWith('TETHER_')))
    Object.assign(env, { TETHER_HOME: home, TETHER_PIPE: pipe })
    const wanted: [string, string][] = [
      ['tetherd', pipeKeyPath(home)],
      ['tether-procd', hostKeyPath(home, procdPipePath(pipe, home, env))],
      ['tether-ptyd', hostKeyPath(home, ptydPipePath(pipe, home, env))],
    ]
    const started: (number | undefined)[] = [
      await spawnDaemon({ home, pipe, env }),
      await spawnDetachedNode({ name: 'tether-procd', what: 'procd', home, node: process.execPath, mainPath: src('procd/main.ts'), env }),
      await spawnDetachedNode({ name: 'tether-ptyd', what: 'ptyd', home, node: process.execPath, mainPath: src('ptyd/main.ts'), env }),
    ]
    for (const pid of started) if (pid) pids.push(pid)
    for (const [name, path] of wanted) {
      await waitUntil(() => existsSync(path), 60_000, `${name} wrote its key`)
      assertKeyPrivate(path)
    }
  })
})
