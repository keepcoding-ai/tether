// Machines for the sync's tests: each is a temporary home with its own TETHER_HOME, TETHER_USER_DIR and pipe, a real tetherd of
// this checkout with the extension of test/fixtures/synced-ext, and the real CLI. Nothing here can reach the person's tether: the
// TETHER_* variables of the shell go first, the OS's own folders point into the temporary one too (a path resolved by default
// lands there), and `isolated` refuses an environment that resolves anywhere else before any process starts.
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import type { SyncLast } from '../../src/cli/sync.ts'
import { defaultTetherHome, tetherHome, userDir } from '../../src/core/paths.ts'
import { storageRoots } from '../../src/core/storage/areas.ts'
import type { SyncReport } from '../../src/core/sync/engine.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { installExternal } from '../install-external-ext.ts'
import { claim, killOwned, killTestPtyd, type Owned } from '../kill.ts'
import { pidAlive, removeHome, sleep, uniquePipe } from '../unit/daemon.basics.ts'
import { underTestTmp } from './app-env.ts'

const ROOT = resolve(import.meta.dirname, '..', '..')
const DAEMON_MAIN = join(ROOT, 'src', 'daemon', 'main.ts')
const CLI = join(ROOT, 'bin', 'tether.mjs')
export const PROBE = 'synced-probe'

const livePipe = process.env.TETHER_PIPE
for (const k of Object.keys(process.env)) if (/^TETHER_/i.test(k)) delete process.env[k]

/** `env` as it is, or an error: every folder it resolves is a temporary one of a test, and its pipe is not the shell's. */
function isolated(env: Record<string, string>): Record<string, string> {
  for (const dir of [tetherHome(env), userDir(env), storageRoots(env).sync, storageRoots(env).local, defaultTetherHome(env, { homedir: env.USERPROFILE ?? '' })]) {
    if (!underTestTmp(dir)) throw new Error(`refused: ${dir} is not inside a test's temporary folder`)
  }
  if (!env.TETHER_PIPE || env.TETHER_PIPE === livePipe || !/tether-test-|[\\/]d-/.test(env.TETHER_PIPE)) throw new Error('refused: the pipe is not a private one')
  return env
}

export interface Reservation { wanted: number; confirmed: number; lost: string[] }

export class SyncHome {
  readonly name: string
  readonly home: string
  /** The person's folder (TETHER_USER_DIR): another one, not inside the home. */
  readonly user: string
  readonly pipe: string
  readonly env: Record<string, string>
  /** The probe's folder in the synced area. */
  readonly folder: string
  client: DaemonClient | undefined
  private owned: Owned | undefined

  /** `root`: a temporary folder of the test, for what is not the home. */
  constructor(root: string, name: string) {
    this.name = name
    this.home = mkdtempSync(join(tmpdir(), `tether-sync-${name}-`))
    this.user = join(root, `${name}-user`)
    const os = join(root, `${name}-os`)
    mkdirSync(this.user)
    mkdirSync(os)
    this.pipe = uniquePipe(this.home)
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(TETHER_|CLAUDE|GIT_|LOCALAPPDATA$|USERPROFILE$|HOME$)/i.test(k)) env[k] = v
    this.env = isolated({ ...env, LOCALAPPDATA: join(os, 'local'), USERPROFILE: os, HOME: os, TETHER_HOME: this.home, TETHER_USER_DIR: this.user, TETHER_PIPE: this.pipe })
    this.folder = join(storageRoots(this.env).sync, 'extensions', PROBE)
    installExternal(this.home, join(ROOT, 'test', 'fixtures', 'synced-ext'))
    writeFileSync(join(this.user, 'settings.json'), JSON.stringify({ extensions: { enabled: [PROBE], disabled: PRODUCT_EXTENSIONS.default } }))
  }

  async start(): Promise<void> {
    this.client = await DaemonClient.connect({ home: this.home, pipe: this.pipe, client: 'test', env: isolated(this.env), startTimeoutMs: 60_000 })
    this.owned = await claim(this.client.hello.pid, { cmdIncludes: this.home, what: 'tetherd' })
    if (!this.owned.cmd?.toLowerCase().includes(DAEMON_MAIN.toLowerCase())) throw new Error(`not the tetherd of this checkout: ${this.owned.cmd}`)
  }

  /** Asks tetherd to leave and waits for it. */
  async stop(): Promise<void> {
    const { client, owned } = this
    this.client = undefined
    this.owned = undefined
    if (!client) return
    try {
      await client.request({ t: 'shutdown' }).catch(() => undefined)
      const pid = client.hello.pid
      for (const end = Date.now() + 25_000; pidAlive(pid) && Date.now() < end;) await sleep(100)
      if (pidAlive(pid) && owned) await killOwned(owned, { tree: true })
    } finally { client.close() }
    await killTestPtyd(this.home)
  }

  async discard(): Promise<void> {
    await this.stop()
    await removeHome(this.home)
  }

  /** A second connection to tetherd, as the app's. */
  async app(): Promise<DaemonClient> {
    return await DaemonClient.open(this.pipe, 'app', { home: this.home })
  }

  private async ask<T>(name: string, args: unknown = {}): Promise<T> {
    if (!this.client) throw new Error(`${this.name}: tetherd is not running`)
    return (await this.client.request({ t: 'ext-request', ext: PROBE, name, args })).result as T
  }

  /** One call of `api.synced`, in the extension. */
  call<T = unknown>(op: string, ...args: unknown[]): Promise<T> { return this.ask('call', { op, args }) }
  write(path: string, text: string): Promise<{ changed: boolean }> { return this.call('write', path, text) }
  read(path: string): Promise<string> { return this.call('readText', path) }
  writeBytes(path: string, bytes: Uint8Array): Promise<{ changed: boolean }> { return this.ask('write-bytes', { path, base64: Buffer.from(bytes).toString('base64') }) }
  async readBytes(path: string): Promise<Buffer> { return Buffer.from(await this.ask<string>('read-bytes', { path }), 'base64') }
  conflicts(): Promise<{ id: string; path: string; at: string }[]> { return this.call('conflicts') }
  async readLost(id: string): Promise<Buffer> { return Buffer.from(await this.ask<string>('read-lost', { id }), 'base64') }
  /** What the listeners heard since the last time. */
  heard(): Promise<{ changes: { paths?: string[] }[]; sends: number }> { return this.ask('heard') }
  reserve(from: number): Promise<number> { return this.ask('reserve', { from }) }
  reservation(): Promise<Reservation> { return this.ask('reservation') }

  /** `tether <args>` in a process of its own. */
  cli(args: string[], timeoutMs = 120_000): Promise<{ code: number; out: string; err: string; ms: number }> {
    // With the app of this home open, the command would hand the work to the app through a link of the system.
    if (existsSync(join(this.home, 'electron'))) throw new Error('refused: this home has an app')
    const started = performance.now()
    return new Promise((done, reject) => {
      execFile(process.execPath, [CLI, ...args], { env: isolated(this.env), cwd: this.home, timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (e, out, err) => {
        if (e?.killed) reject(new Error(`tether ${args.join(' ')}: killed after ${timeoutMs} ms\n${err}`))
        else done({ code: typeof e?.code === 'number' ? e.code : e ? 1 : 0, out, err, ms: performance.now() - started })
      })
    })
  }

  private async cycle(args: string[]): Promise<SyncReport> {
    const r = await this.cli([...args, '--json'])
    const last = r.out ? JSON.parse(r.out) as SyncLast : undefined
    if (r.code !== 0 || !last?.ok || !last.report) throw new Error(`${this.name}: tether ${args.join(' ')} failed (${r.code})\n${r.out}${r.err}`)
    return last.report
  }

  connect(remote: string): Promise<SyncReport> { return this.cycle(['sync', 'connect', remote, '--machine', this.name]) }
  sync(): Promise<SyncReport> { return this.cycle(['sync', 'now']) }
}

/** An empty bare repository, the remote. */
export function bareRemote(root: string): string {
  const dir = join(root, 'remote.git')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', dir], { windowsHide: true })
  return dir
}
