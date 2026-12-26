// sync.json and sync-last.json are read by tetherd, the app and an antivirus while the CLI writes or removes them, and Windows refuses a
// rename over a file somebody has open. The holder here is another process, over the real files.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { cmdSync, readSyncConfig, readSyncLast, type SyncIo } from '../../src/cli/sync.ts'

const windows = { skip: process.platform !== 'win32' && 'only Windows refuses it' }
let root: string
let seq = 0
before(() => { root = mkdtempSync(join(tmpdir(), 'tether-sync-held-')) })
after(() => { rmSync(root, { recursive: true, force: true }) })

interface Holder { release(): Promise<void> }
/** Opens `file` in a process of its own, for `ms` or until the release. `share`: what the others may do meanwhile, besides reading. */
async function hold(file: string, share: 'Delete' | 'None', ms?: number): Promise<Holder> {
  const script = `$f = [IO.File]::Open($env:HELD_FILE, 'Open', 'Read', ${share === 'Delete' ? "'Read, Delete'" : "'Read'"}); [Console]::Out.WriteLine('held'); `
    + `${ms === undefined ? '[void][Console]::In.ReadLine()' : `Start-Sleep -Milliseconds ${ms}`}; $f.Close()`
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, HELD_FILE: file }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
  child.stdin.on('error', () => { /* it had ended by itself */ })
  const ended = new Promise<void>((r) => { child.once('close', () => { r() }) })
  await new Promise<void>((resolve, reject) => { child.stdout.once('data', () => { resolve() }); child.once('close', () => { reject(new Error('the holder ended before it held')) }) })
  return { release: async () => { child.stdin.end('\n'); await ended } }
}

/** A home and what the sync does right before it writes sync.json for the last time. */
function box(beforeWrite: (file: string) => Promise<void> = async () => {}): { home: string; config: string; run(...argv: string[]): Promise<number>; err(): string; remote: string } {
  const base = join(root, `m${++seq}`)
  const [home, user, remote] = [join(base, 'home'), join(base, 'user'), join(base, 'remote.git')]
  mkdirSync(home, { recursive: true })
  mkdirSync(user)
  execFileSync('git', ['init', '--bare', '-b', 'main', remote], { stdio: 'ignore', windowsHide: true })
  const config = join(home, 'sync.json')
  let err = ''
  const daemon = { request: async (m: { t: string }) => { if (m.t === 'synced-sent') await beforeWrite(config); return { t: 'ok', id: 1, slots: [] } }, close: () => {} }
  const io: SyncIo = { env: { TETHER_HOME: home, TETHER_USER_DIR: user }, home, homedir: user, out: () => {}, err: (t) => { err += t }, connect: async () => daemon as never, appRunning: () => false }
  return { home, config, remote, err: () => err, run: (...argv) => { err = ''; return cmdSync(argv, io) } }
}
const temps = (home: string): string[] => readdirSync(home).filter((n) => n.endsWith('.tmp'))
/** What the write met: a plain rename is refused now. */
function refused(file: string): void {
  writeFileSync(`${file}.probe`, readFileSync(file))
  assert.throws(() => { renameSync(`${file}.probe`, file) }, { code: 'EPERM' })
}

test('held for a moment, the write of the connection goes through', windows, async () => {
  let held: Holder | undefined
  const b = box(async (file) => { held = await hold(file, 'Delete', 250); refused(file) })
  assert.equal(await b.run('connect', b.remote), 0, b.err())
  await held!.release()
  assert.equal(readSyncConfig(b.home)?.pending, undefined)
  assert.equal(readSyncLast(b.home)?.ok, true)
  assert.deepEqual(temps(b.home), [])
})

test('held for ever, it fails saying so, and leaves nothing half written', windows, async () => {
  let held: Holder | undefined
  const b = box(async (file) => { held = await hold(file, 'Delete') })
  try {
    assert.equal(await b.run('connect', b.remote), 1)
    assert.match(readSyncLast(b.home)!.error!.message, /^EPERM: operation not permitted, rename .*sync\.json'\. Nada ficou conectado\.$/)
    assert.deepEqual(temps(b.home), [])
  } finally { await held?.release() }
  assert.equal(existsSync(b.config), false)
})

test('a disconnection waits for who has sync.json open', windows, async () => {
  const b = box()
  assert.equal(await b.run('connect', b.remote), 0, b.err())
  const held = await hold(b.config, 'None', 250)
  assert.throws(() => { rmSync(b.config, { force: true }) })
  assert.equal(await b.run('disconnect'), 0, b.err())
  await held.release()
  assert.equal(existsSync(b.config), false)
})
