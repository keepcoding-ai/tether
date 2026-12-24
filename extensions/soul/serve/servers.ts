// One `soul serve` per agent folder, shared by every chat tab of that agent: started by the first tab, stopped by pid when the
// last one lets go. A serve that dies leaves the pool at once, so whoever asks next (every tab recovering from it) shares one
// new process.
//
// The access key: serve writes it to the hosts.json of its config folder and says which one on its stdout. It is read into
// memory here, lives in a private field (never in a log, a URL, an argument or an error) and leaves only in the
// Authorization header.
import { dirname } from 'node:path'
import { canonicalDir } from '../../../src/core/paths.ts'
import type { DaemonIo } from '../../../src/daemon/ext-api.ts'
import type { Child, Children } from './child.ts'
import { messageOf, plain, SoulChatError } from './errors.ts'

export interface Program { command: string; args: string[] }

export interface ServeSpec {
  /** The agent's folder (the one with `.soul/`). */
  agentDir: string
  /** The profile that opens the sessions; absent = the agent's saved default. */
  profile?: string
  /** Other options of `soul serve`, as `-g` or `-S <folder>`. */
  args?: readonly string[]
}

export class SoulServer {
  readonly origin: string
  readonly port: number
  readonly configDir: string
  readonly child: Child
  readonly #key: string
  constructor(o: { origin: string; port: number; configDir: string; child: Child; key: string }) {
    this.origin = o.origin
    this.port = o.port
    this.configDir = o.configDir
    this.child = o.child
    this.#key = o.key
  }
  get alive(): boolean { return !this.child.gone }
  authorization(): { Authorization: string } { return { Authorization: `Bearer ${this.#key}` } }
}

export interface ServeLease {
  readonly server: SoulServer
  /** Lets go of the server; resolves after it stopped when this was its last user. Idempotent. */
  release(): Promise<void>
}

export interface ServersDeps {
  children: Children
  io: Pick<DaemonIo, 'readText'>
  soul(): Promise<Program>
  env(): Record<string, string>
  startMs: number
  graceMs: number
  log(msg: string): void
}

interface Entry { options: string; users: number; child?: Child; server: Promise<SoulServer> }

export class SoulServers {
  private readonly d: ServersDeps
  private readonly entries = new Map<string, Entry>()
  /** Folders whose serve is stopping: the next one waits for it (two serves would dispute the agent's clocks). */
  private readonly stopping = new Map<string, Promise<void>>()
  private disposed = false

  constructor(d: ServersDeps) { this.d = d }

  async acquire(spec: ServeSpec): Promise<ServeLease> {
    const dir = await canonicalDir(spec.agentDir)
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir
    const options = JSON.stringify([spec.profile ?? null, spec.args ?? []])
    for (let s; (s = this.stopping.get(key));) await s
    if (this.disposed) throw new SoulChatError('closed', 'o tether está encerrando')
    let entry = this.entries.get(key)
    if (!entry) {
      const e: Entry = { options, users: 0, server: undefined as unknown as Promise<SoulServer> }
      this.entries.set(key, e)
      e.server = this.start(dir, spec, e, () => { if (this.entries.get(key) === e) this.entries.delete(key) })
      entry = e
    } else if (entry.options !== options) {
      throw new SoulChatError('serve-options', 'este agente já está aberto no tether com outro perfil ou outras opções')
    }
    const mine = entry
    mine.users++
    const server = await mine.server // a failed start has already left the pool
    let released: Promise<void> | undefined
    return { server, release: () => (released ??= this.release(key, mine)) }
  }

  private async release(key: string, e: Entry): Promise<void> {
    if (--e.users > 0 || !e.child) return
    if (this.entries.get(key) !== e) return void await e.child.stop()
    this.entries.delete(key)
    const stop = e.child.stop().finally(() => this.stopping.delete(key))
    this.stopping.set(key, stop)
    await stop
  }

  private async start(dir: string, spec: ServeSpec, e: Entry, leave: () => void): Promise<SoulServer> {
    try {
      const soul = await this.d.soul()
      if (this.disposed) throw new Error('o tether está encerrando')
      let origin: string | undefined
      let hosts: { file: string; name: string } | undefined
      let up!: () => void
      const ready = new Promise<void>((r) => { up = r })
      const child = this.d.children.start({
        command: soul.command,
        args: [...soul.args, 'serve', '-a', dir, ...(spec.profile ? ['-P', spec.profile] : []), ...(spec.args ?? [])],
        cwd: dir, env: this.d.env(), stdin: 'none', graceMs: this.d.graceMs,
        onLine: (raw) => {
          const line = plain(raw)
          origin ??= /^\s*address\s+(http:\/\/\S+)/.exec(line)?.[1]
          const k = /^\s*key\s+(.+) \("([^"]+)"\)\s*$/.exec(line)
          if (k) hosts ??= { file: k[1]!, name: k[2]! }
          if (/Ctrl\+C/.test(line)) up()
        },
      })
      e.child = child
      void child.exited.then(leave)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          ready,
          child.exited.then((why) => { throw new Error(why) }),
          new Promise((_, no) => { timer = setTimeout(() => no(new Error('não disse o endereço a tempo')), this.d.startMs) }),
        ])
      } finally { clearTimeout(timer) }
      if (!origin) throw new Error('não disse o endereço')
      if (!hosts) throw new Error('não disse onde guardou a chave (um serve com várias pessoas não serve ao tether)')
      const url = new URL(origin)
      url.hostname = 'localhost'
      this.d.log(`soul serve up: pid ${child.pid}, ${url.origin}, ${dir}`)
      return new SoulServer({ origin: url.origin, port: Number(url.port), configDir: dirname(hosts.file), child, key: await this.readKey(hosts.file, hosts.name) })
    } catch (err) {
      leave()
      await e.child?.stop()
      throw new SoulChatError('serve-start', `o soul serve não subiu: ${messageOf(err)}`)
    }
  }

  private async readKey(file: string, name: string): Promise<string> {
    // The parser's own message may quote the file: it never goes on.
    const parsed = await this.d.io.readText(file).then((t) => JSON.parse(t) as { hosts?: Record<string, { key?: unknown } | undefined> }).catch(() => undefined)
    const key = parsed?.hosts?.[name]?.key
    if (typeof key !== 'string' || !key) throw new Error(`a chave não está em ${file}`)
    return key
  }

  /** No serve starts from now on; the running ones are stopped by the owner of the children. */
  dispose(): void {
    this.disposed = true
    this.entries.clear()
  }
}
