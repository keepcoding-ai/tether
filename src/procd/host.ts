// tether-procd's core, startable in process (tests): owns one PTY per running background process, keeps its raw
// output (Scrollback) and a clean log on disk, records pid / start time / exit in <home>/procs/<name>.run.json and
// tells its clients. It decides nothing: tetherd sends ready plans and asks to stop. Small on purpose: if this
// process dies, every process it hosts dies with it (ConPTY closes with its owner).
import { chmod, rm } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { processStartTime } from '../core/liveness.ts'
import { encode, guessId, LineParser } from '../daemon/ndjson.ts'
import { clientProof, daemonProof, discardKeyFile, fillKeyFile, hostKeyPath, isNonce, newNonce, prepareKeyFile, sameProof, servePipeHome, unservePipeHome } from '../daemon/pipe-key.ts'
import { commandLineLength, killTree, spawnPty, type PtyHandle } from '../daemon/pty.ts'
import { describeSpawnFailureAsync, errorText, explainSpawnFailure } from '../daemon/spawn-failure.ts'
import { Scrollback } from '../daemon/scrollback.ts'
import { makePrioritySetter, prioritiesEnabled, PRIORITY_BELOW_NORMAL, type SetPriority } from './priority.ts'
import {
  PROCD_PROTOCOL_VERSION,
  PROCD_VERSION,
  type HostErrorCode,
  type HostCap,
  type HostEvent,
  type HostNotice,
  type HostReply,
  type HostRequest,
  type HostRun,
  type RunExit,
  type RunFile,
} from './protocol.ts'

/** Without a live process for this long the host leaves (TETHER_PROCD_IDLE_MS overrides). */
export const PROCD_IDLE_MS = 5 * 60_000
/** A log file above this keeps its newer half. */
export const LOG_MAX_BYTES = 20 * 1024 * 1024
/** After `release`, the run is declared ended if the pty did not report an exit by itself. */
const RELEASE_EXIT_MS = 1_500
const SCROLLBACK_CHARS = 256 * 1024
/** A client socket takes direct writes only while its own buffer holds less than this; the rest waits in its queue. */
export const OUT_HIGH_WATER = 256 * 1024
/** A client queue above this is dropped and the client is told `lag` (it re-attaches from its last offset). */
export const OUT_QUEUE_MAX = 2 * 1024 * 1024
/** Output of one name arriving within this window after a send leaves together in one `data`. */
export const BATCH_MS = 5
/** A `write` is dropped while the pty already has more than this waiting for its process. */
export const INPUT_MAX = 1024 * 1024

export interface HostOptions {
  home: string
  pipe: string
  log?: (msg: string) => void
  idleMs?: number
  /** Called when the host should leave: idle, or a `shutdown` was honoured. */
  onExit?: (reason: string) => void
  logMaxBytes?: number
  /** Default: true when a `store` is given. False: no clean log, no run.json, no process start-time lookup (terminal panes). */
  persist?: boolean
  /** The clean log and run.json writers (tether-procd gives run-store.ts; the terminal-pane host persists nothing and has none). */
  store?: HostStore
  /** Per-client socket buffer ceiling for direct writes (default OUT_HIGH_WATER). */
  outHighWater?: number
  /** Per-client queue ceiling before it is dropped with `lag` (default OUT_QUEUE_MAX). */
  outQueueMax?: number
  /** Output coalescing window in ms (default BATCH_MS); 0 sends every chunk on its own. */
  batchMs?: number
  /** Pending pty input ceiling in bytes (default INPUT_MAX). */
  inputMax?: number
  /** Scrollback ring size in characters (default 256 KiB). */
  scrollbackChars?: number
  /** Priority setter for hosted processes (tests inject one). Default: the OS one; TETHER_PRIORITIES=0 turns it off. */
  setPriority?: SetPriority
  /** Overrides HOST_HELLO_TIMEOUT_MS (tests). */
  helloTimeoutMs?: number
}

export interface HostStats {
  /** `write` notices dropped because the pty input was above the ceiling. */
  inputDropped: number
  /** Client queues dropped (each one sent `lag` for the names it affected). */
  queuesDropped: number
}

interface OutItem { line: string; name?: string }
interface NameOut { buf: string; off: number; timer: NodeJS.Timeout | undefined; lagged: boolean }

/** What one client's socket still owes: ordered lines waiting for the socket to drain, and per-name batching. */
class ClientOut {
  queue: OutItem[] = []
  queued = 0
  names = new Map<string, NameOut>()
  readonly socket: Socket
  /** The hello's proof was checked: only then does this client get events and answers to anything but auth/hello. */
  greeted = false
  /** The nonces of this connection's `auth`, waiting for the hello's proof (used once). */
  challenge: { client: string; daemon: string } | undefined
  helloTimer: NodeJS.Timeout | undefined
  /** Close once the reply in flight is written (a refused hello). */
  closeAfterReply = false
  constructor(socket: Socket) { this.socket = socket }
}

/** A connection that has not completed its hello by then is dropped (tetherd and the app send it at once). */
export const HOST_HELLO_TIMEOUT_MS = 10_000

const CAPS: HostCap[] = ['write', 'offsets', 'lag']

export class HostError extends Error {
  readonly code: HostErrorCode
  constructor(code: HostErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

/** What a persisting host leaves on disk: one run's clean log and its run.json. run-store.ts is the (synchronous) implementation. */
export interface HostStore {
  openLog(home: string, name: string, run: number, maxBytes: number, log: (msg: string) => void): RunLogSink
  writeRun(home: string, run: RunFile): void
}

/** One run's clean log, as the host uses it. */
export interface RunLogSink {
  push(data: string): void
  close(): void
}

interface Run extends HostRun {
  pty: PtyHandle
  scrollback: Scrollback
  log: RunLogSink | undefined
  /** Ends the run once (the pty's exit, or the release fallback). */
  finish: (code: number) => Promise<void>
  finished?: boolean
  attached: Set<Socket>
  /** The size the pty has now (spawn, then every resize): the `attach` reply carries it, so an adopter learns it. */
  cols: number
  rows: number
  /** Resolves with the exit once the process ended and run.json says so. */
  ended: Promise<RunExit>
  stopping?: Promise<RunExit>
}

export class ProcHost {
  readonly pid = process.pid
  startedAt = new Date().toISOString()
  private readonly home: string
  private readonly pipe: string
  private readonly log: (msg: string) => void
  private readonly idleMs: number
  private readonly onExit: (reason: string) => void
  private readonly logMaxBytes: number
  private readonly persist: boolean
  private readonly store: HostStore | undefined
  private readonly outHigh: number
  private readonly outMax: number
  private readonly batchMs: number
  private readonly inputMax: number
  private readonly scrollbackChars: number
  private readonly setPriority: SetPriority
  private readonly outs = new Map<Socket, ClientOut>()
  private readonly counters: HostStats = { inputDropped: 0, queuesDropped: 0 }
  private readonly server: Server
  private readonly clients = new Set<Socket>()
  private readonly runs = new Map<string, Run>()

  /** Read-only counts for the persisted ruler: runs still alive and runs kept in the map. */
  runCounts(): { live: number; total: number } {
    let live = 0
    for (const r of this.runs.values()) if (!r.exit) live++
    return { live, total: this.runs.size }
  }
  private idleTimer: NodeJS.Timeout | undefined
  private closing = false
  private readonly helloTimeoutMs: number
  /** This host's own key (pipe-key.ts hostKeyPath), drawn once the pipe is ours; `auth` waits for it. */
  private key: Promise<Buffer> = new Promise(() => {})

  constructor(opts: HostOptions) {
    this.home = opts.home
    this.pipe = opts.pipe
    this.log = opts.log ?? (() => {})
    this.idleMs = opts.idleMs ?? PROCD_IDLE_MS
    this.onExit = opts.onExit ?? (() => {})
    this.logMaxBytes = opts.logMaxBytes ?? LOG_MAX_BYTES
    this.persist = opts.persist ?? opts.store !== undefined
    if (this.persist && !opts.store) throw new Error('a persisting ProcHost needs a store (procd/run-store.ts)')
    this.store = opts.store
    this.outHigh = opts.outHighWater ?? OUT_HIGH_WATER
    this.outMax = opts.outQueueMax ?? OUT_QUEUE_MAX
    this.batchMs = opts.batchMs ?? BATCH_MS
    this.inputMax = opts.inputMax ?? INPUT_MAX
    this.scrollbackChars = opts.scrollbackChars ?? SCROLLBACK_CHARS
    this.helloTimeoutMs = opts.helloTimeoutMs ?? HOST_HELLO_TIMEOUT_MS
    this.setPriority = makePrioritySetter({ enabled: prioritiesEnabled(), set: opts.setPriority, log: this.log })
    // The queue is pumped only on 'drain', and a socket emits 'drain' only after a write found it at or above its own
    // highWaterMark. With that mark equal to outHigh, every item that waits (queued because writableLength >= outHigh)
    // has a 'drain' coming; with the default mark (16 KiB) above a smaller outHigh, a queue filled while writableLength
    // sat between the two never moved again (a `lag` stuck in it froze the name for good).
    this.server = createServer({ highWaterMark: this.outHigh }, (socket) => this.onConnection(socket))
  }

  async listen(): Promise<void> {
    // The key file first: one that cannot be private stops the host before it serves anything (pipe-key.ts).
    const keyPath = hostKeyPath(this.home, this.pipe)
    const staged = await prepareKeyFile(this.home, keyPath, this.log)
    try {
      if (this.persist) this.startedAt = (await processStartTime(process.pid)) ?? this.startedAt
      if (process.platform !== 'win32') await rm(this.pipe, { force: true }) // a socket file left by a dead host
      await new Promise<void>((resolve, reject) => {
        this.server.once('error', reject)
        this.server.listen(this.pipe, () => { this.server.off('error', reject); resolve() })
      })
    } catch (e) {
      await discardKeyFile(staged)
      throw e
    }
    try {
      if (process.platform !== 'win32') await chmod(this.pipe, 0o600)
      // Only the owner of the pipe draws the key: a host that lost the race never replaces the winner's.
      this.key = fillKeyFile(keyPath, staged)
      await this.key
    } catch (e) {
      await discardKeyFile(staged)
      this.server.close()
      throw e
    }
    servePipeHome(this.pipe, this.home)
    this.server.on('error', (e) => this.log(`server error: ${e.message}`))
    this.armIdle()
    this.log(`listening on ${this.pipe}`)
  }

  live(): HostRun[] {
    return [...this.runs.values()].filter((r) => !r.exit).map(publicRun)
  }

  stats(): HostStats {
    return { ...this.counters }
  }

  /** Kills every live process tree, drops the clients and closes the server. */
  async close(): Promise<void> {
    if (this.closing) return
    this.closing = true
    if (this.idleTimer) clearTimeout(this.idleTimer)
    await Promise.all([...this.runs.values()].filter((r) => !r.exit).map((r) => r.pty.kill()))
    for (const c of this.clients) c.destroy()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
    unservePipeHome(this.pipe, this.home)
    this.log('closed')
  }

  private armIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = undefined
    if (this.closing || this.live().length) return
    this.idleTimer = setTimeout(() => {
      if (!this.live().length) this.onExit(`idle for ${this.idleMs} ms`)
    }, this.idleMs)
    this.idleTimer.unref()
  }

  // ---- connections ---------------------------------------------------------------------------

  private onConnection(socket: Socket): void {
    const parser = new LineParser()
    this.clients.add(socket)
    const out = new ClientOut(socket)
    this.outs.set(socket, out)
    // Any account of the machine may open the pipe (Windows gives Everyone read): one that never says hello is dropped.
    // The check waits one more turn of the loop, so a hello already read but not yet handled is not lost to the timer.
    out.helloTimer = setTimeout(() => setImmediate(() => {
      if (out.greeted || socket.destroyed) return
      this.log(`client dropped: no hello in ${this.helloTimeoutMs} ms`)
      socket.destroy()
    }), this.helloTimeoutMs)
    out.helloTimer.unref()
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      for (const line of parser.push(chunk)) void this.onLine(socket, line.value, line.raw)
    })
    socket.on('error', () => { /* surfaces as close */ })
    socket.on('drain', () => this.pump(out))
    socket.on('close', () => {
      clearTimeout(out.helloTimer)
      this.clients.delete(socket)
      this.outs.delete(socket)
      for (const n of out.names.values()) if (n.timer) clearTimeout(n.timer)
      out.names.clear()
      out.queue = []
      out.queued = 0
      for (const r of this.runs.values()) r.attached.delete(socket)
    })
  }

  /** Replies, errors and exits keep their order after every data already produced for this client. */
  private send(socket: Socket, msg: HostReply | HostEvent): void {
    const out = this.outs.get(socket)
    if (!out || socket.destroyed || !socket.writable) return
    for (const [name, n] of out.names) if (n.buf) this.emitData(out, name, n)
    this.enqueue(out, { line: encode(msg) })
  }

  /** Output of a run for one attached client: first chunk now, what follows within batchMs together. */
  private sendData(socket: Socket, name: string, off: number, data: string): void {
    const out = this.outs.get(socket)
    if (!out || socket.destroyed || !socket.writable) return
    let n = out.names.get(name)
    if (!n) out.names.set(name, (n = { buf: '', off: 0, timer: undefined, lagged: false }))
    if (n.lagged) return // dropped: the client re-attaches from its last offset
    if (this.batchMs <= 0) { this.enqueue(out, { line: encode({ t: 'data', name, off, data }), name }); return }
    if (n.timer) { n.buf += data; n.off = off; return }
    this.enqueue(out, { line: encode({ t: 'data', name, off, data }), name })
    this.openWindow(out, name, n)
  }

  private openWindow(out: ClientOut, name: string, n: NameOut): void {
    n.timer = setTimeout(() => {
      n.timer = undefined
      if (!n.buf) return
      this.emitData(out, name, n)
      this.openWindow(out, name, n)
    }, this.batchMs)
    n.timer.unref()
  }

  private emitData(out: ClientOut, name: string, n: NameOut): void {
    const data = n.buf
    n.buf = ''
    if (!n.lagged) this.enqueue(out, { line: encode({ t: 'data', name, off: n.off, data }), name })
  }

  private enqueue(out: ClientOut, item: OutItem): void {
    if (!out.queue.length && out.socket.writableLength < this.outHigh) { out.socket.write(item.line); return }
    out.queue.push(item)
    out.queued += item.line.length
    if (out.queued > this.outMax) this.dropQueue(out)
  }

  /** Keeps replies and exits, drops the data, and tells the client which names to recover. */
  private dropQueue(out: ClientOut): void {
    const lagged = new Set<string>()
    const kept: OutItem[] = []
    for (const it of out.queue) {
      if (it.name === undefined) kept.push(it)
      else lagged.add(it.name)
    }
    for (const [name, n] of out.names) if (n.buf) { n.buf = ''; lagged.add(name) }
    this.counters.queuesDropped++
    for (const name of lagged) {
      let n = out.names.get(name)
      if (!n) out.names.set(name, (n = { buf: '', off: 0, timer: undefined, lagged: true }))
      n.lagged = true
      kept.push({ line: encode({ t: 'lag', name }) })
    }
    out.queue = kept
    out.queued = kept.reduce((a, it) => a + it.line.length, 0)
    this.log(`client queue dropped; lag for ${[...lagged].join(', ')}`)
  }

  private pump(out: ClientOut): void {
    let i = 0
    while (i < out.queue.length && out.socket.writableLength < this.outHigh && !out.socket.destroyed) {
      const it = out.queue[i++]!
      out.queued -= it.line.length
      out.socket.write(it.line)
    }
    if (i) out.queue.splice(0, i)
  }

  private async onLine(socket: Socket, value: Record<string, unknown> | undefined, raw: string): Promise<void> {
    if (!value) {
      const id = guessId(raw)
      if (id !== undefined) this.send(socket, { t: 'error', id, code: 'bad-request', message: 'linha não é JSON válido' })
      return
    }
    const out = this.outs.get(socket)
    if (!out) return
    if (!out.greeted && value.t !== 'auth' && value.t !== 'hello') {
      // Before the hello nothing is done: input is dropped, any other request refused.
      if (typeof value.id === 'number') this.send(socket, { t: 'error', id: value.id, code: 'auth-required', message: 'identifique-se primeiro (hello)' })
      return
    }
    if (value.t === 'write') { this.onWrite(value as unknown as HostNotice); return }
    const req = value as unknown as HostRequest
    if (typeof req.id !== 'number') return
    let reply: HostReply
    try {
      reply = await this.handle(socket, req)
    } catch (e) {
      const err = e instanceof HostError ? e : new HostError('bad-request', (e as Error).message)
      reply = { t: 'error', id: req.id, code: err.code, message: err.message }
      const r = req as { name?: unknown; run?: unknown }
      this.log(`${String(req.t)}${typeof r.name === 'string' ? ` ${r.name}` : ''}${typeof r.run === 'number' ? ` run ${r.run}` : ''} refused (${err.code}): ${err.message}`)
    }
    this.send(socket, reply)
    if (out.closeAfterReply) socket.end()
  }

  /** `auth`: the handshake's first step (daemon/pipe-key.ts, scope 'tether-host'). Never twice for a greeted client. */
  private async auth(out: ClientOut, req: Extract<HostRequest, { t: 'auth' }>): Promise<HostReply> {
    if (out.greeted) throw new HostError('bad-request', 'conexão já identificada')
    if (!isNonce(req.nonce)) throw new HostError('bad-request', 'nonce inválido (64 dígitos hexadecimais)')
    const key = await this.key
    const daemon = newNonce()
    out.challenge = { client: req.nonce, daemon }
    return { t: 'ok', id: req.id, auth: { nonce: daemon, proof: daemonProof(key, req.nonce, daemon, 'tether-host') } }
  }

  /** The hello's proof, once per connection; a refusal closes the connection after its reply. */
  private async checkHello(out: ClientOut, req: Extract<HostRequest, { t: 'hello' }>): Promise<void> {
    if (out.greeted) return
    const challenge = out.challenge
    out.challenge = undefined
    if (req.proof === undefined || !challenge) {
      out.closeAfterReply = true
      this.log(`client refused: hello without proof (protocol ${String(req.v)})`)
      throw new HostError('auth-required', `este anfitrião (versão ${PROCD_VERSION}) só atende quem prova ser o mesmo usuário, e este cliente é de uma versão anterior do tether: reinicie o tetherd (tether daemon restart)`)
    }
    if (!sameProof(req.proof, clientProof(await this.key, challenge.client, challenge.daemon, 'tether-host'))) {
      out.closeAfterReply = true
      this.log("client refused: the hello's proof does not match")
      throw new HostError('auth-failed', 'a identificação não confere com a chave deste anfitrião')
    }
    out.greeted = true
    clearTimeout(out.helloTimer)
  }

  private onWrite(n: HostNotice): void {
    const r = typeof n.name === 'string' ? this.runs.get(n.name) : undefined
    if (!r || r.exit || typeof n.data !== 'string') return
    if (r.pty.pendingInput() > this.inputMax) {
      if (++this.counters.inputDropped === 1) this.log(`input of ${n.name} dropped: pty input above ${this.inputMax} bytes`)
      return
    }
    r.pty.write(n.data)
  }

  private run(name: unknown): Run {
    const r = typeof name === 'string' ? this.runs.get(name) : undefined
    if (!r) throw new HostError('unknown-run', `nenhuma execução de ${String(name)} neste anfitrião`)
    return r
  }

  private async handle(socket: Socket, req: HostRequest): Promise<HostReply> {
    const { id } = req
    switch (req.t) {
      case 'auth':
        return await this.auth(this.outs.get(socket)!, req)
      case 'hello':
        await this.checkHello(this.outs.get(socket)!, req)
        if (req.v !== PROCD_PROTOCOL_VERSION) throw new HostError('version', `anfitrião fala a versão ${PROCD_PROTOCOL_VERSION} do protocolo, o cliente a ${String(req.v)}`)
        return { t: 'ok', id, hello: { v: PROCD_PROTOCOL_VERSION, caps: CAPS, pid: this.pid, version: PROCD_VERSION, startedAt: this.startedAt } }
      case 'spawn': {
        const started = await this.spawn(req)
        return { t: 'ok', id, pid: started.pid, startedAt: started.startedAt }
      }
      case 'stop':
        return { t: 'ok', id, exit: await this.stop(this.run(req.name), req.graceMs) }
      case 'list':
        return { t: 'ok', id, runs: [...this.runs.values()].map(publicRun) }
      case 'attach': {
        const r = this.run(req.name)
        r.attached.add(socket)
        // The reply carries everything up to scrollback.end: batched or dropped output of this name is superseded.
        const no = this.outs.get(socket)?.names.get(req.name)
        if (no) { no.buf = ''; no.lagged = false }
        const epoch = r.spawnedAt
        const sb = req.from !== undefined && req.epoch === epoch ? r.scrollback.since(req.from) : { data: r.scrollback.text(), off: r.scrollback.end }
        return { t: 'ok', id, scrollback: sb.data, off: sb.off, epoch, cols: r.cols, rows: r.rows }
      }
      case 'release': {
        const r = this.run(req.name)
        r.pty.release()
        // A released console may never report an exit: end the run ourselves after a short wait.
        if (!r.exit) setTimeout(() => void r.finish(-1), RELEASE_EXIT_MS).unref()
        return { t: 'ok', id }
      }
      case 'detach':
        this.run(req.name).attached.delete(socket)
        return { t: 'ok', id }
      case 'resize': {
        const r = this.run(req.name)
        r.pty.resize(req.cols, req.rows)
        r.cols = req.cols
        r.rows = req.rows
        return { t: 'ok', id }
      }
      case 'forget': {
        const r = this.runs.get(req.name)
        if (r && !r.exit) throw new HostError('already-running', `${req.name} ainda está rodando`)
        this.runs.delete(req.name)
        return { t: 'ok', id }
      }
      case 'shutdown': {
        const live = this.live()
        if (live.length && !req.force) throw new HostError('busy', `processos vivos: ${live.map((r) => r.name).join(', ')}`)
        this.log(`shutdown requested${req.force ? ' (force)' : ''}; ${live.length} live`)
        await Promise.all([...this.runs.values()].filter((r) => !r.exit).map((r) => r.pty.kill()))
        setImmediate(() => void this.close().then(() => this.onExit('shutdown request')))
        return { t: 'ok', id }
      }
      default:
        throw new HostError('bad-request', `mensagem desconhecida: ${String((req as { t?: unknown }).t)}`)
    }
  }

  // ---- runs ----------------------------------------------------------------------------------

  private async spawn(req: Extract<HostRequest, { t: 'spawn' }>): Promise<HostRun> {
    if (typeof req.name !== 'string' || typeof req.run !== 'number' || !req.plan) throw new HostError('bad-request', 'spawn sem name/run/plan')
    const nArgs = typeof req.plan.args === 'string' ? 1 : req.plan.args?.length ?? 0
    this.log(`spawn ${req.name} run ${req.run} requested: ${req.plan.command}, ${nArgs} args, command line ${commandLineLength(req.plan)} chars, ${Object.keys(req.plan.env ?? {}).length} env vars, cwd ${req.plan.cwd}, ${req.cols}x${req.rows}`)
    const prev = this.runs.get(req.name)
    if (prev && !prev.exit) throw new HostError('already-running', `${req.name} já roda neste anfitrião (pid ${prev.pid})`)
    const home = req.home
    const spawnedAt = new Date().toISOString()
    const log = this.store?.openLog(home, req.name, req.run, this.logMaxBytes, this.log)
    let resolveEnded!: (e: RunExit) => void
    const ended = new Promise<RunExit>((r) => { resolveEnded = r })
    let run: Run | undefined
    let identity: Promise<string> | undefined
    const scrollback = new Scrollback(this.scrollbackChars)
    let pty: PtyHandle
    const cols = req.cols > 0 ? req.cols : 120
    const rows = req.rows > 0 ? req.rows : 30
    const finish = (code: number): Promise<void> => this.onRunExit(req.name, home, () => run, identity, log, code, resolveEnded)
    try {
      pty = spawnPty(req.plan, {
        cols,
        rows,
        onData: (data) => {
          scrollback.push(data)
          log?.push(data)
          if (run) for (const s of run.attached) this.sendData(s, req.name, scrollback.end, data)
        },
        onExit: (e) => void finish(e.exitCode),
      })
    } catch (e) {
      log?.close()
      throw new HostError('spawn-failed', await explainSpawnFailure(e))
    }
    // On Windows the pid arrives once ConPTY created the process (~500 ms): priority, identity and run.json wait for it.
    const pid = await pty.pidReady
    if (pid === undefined) {
      log?.close()
      pty.release()
      // node-pty's own error (ConPTY refused the process, "error code: N") when there was one; it carries the OS code.
      const why = pty.failure ? `ConPTY recusou: ${pty.failure.message}` : 'o console não conectou'
      throw new HostError('spawn-failed', await describeSpawnFailureAsync(req.plan, new Error(`o processo de ${req.name} não chegou a existir (${why})`)))
    }
    // Below normal: what the host launches (and, on Windows, what that launches) yields to the interactive processes.
    this.setPriority(pid, PRIORITY_BELOW_NORMAL)
    identity = this.persist ? processStartTime(pid).then((t) => t ?? spawnedAt) : Promise.resolve(spawnedAt)
    const startedAt = await identity
    run = { name: req.name, run: req.run, pid, startedAt, spawnedAt, pty, scrollback, log, finish, attached: new Set(), ended, cols, rows }
    if (pty.exit) run.exit = { code: pty.exit.exitCode, at: new Date().toISOString() }
    this.runs.set(req.name, run)
    if (!run.exit) this.writeRun(home, run)
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.log(`spawned ${req.name} run ${req.run} pid ${pid}: ${req.plan.command}`)
    return publicRun(run)
  }

  /** run.json gets the exit BEFORE any client hears of it; with no client connected it is written all the same. */
  private async onRunExit(name: string, home: string, current: () => Run | undefined, identity: Promise<string> | undefined, log: RunLogSink | undefined, code: number, done: (e: RunExit) => void): Promise<void> {
    const exit: RunExit = { code, at: new Date().toISOString() }
    log?.close()
    await identity
    // Let output already read from the console reach the clients before the exit does.
    if (!this.persist) await new Promise<void>((r) => setImmediate(r))
    const run = current()
    if (!run || run.finished) return
    run.finished = true
    run.exit = exit
    this.writeRun(home, run)
    this.log(`${name} run ${run.run} pid ${run.pid} ended with code ${code}`)
    done(exit)
    for (const c of this.clients) if (this.outs.get(c)?.greeted) this.send(c, { t: 'exit', name, run: run.run, exit })
    this.armIdle()
  }

  private writeRun(home: string, run: Run): void {
    if (!this.persist) return
    try {
      this.store!.writeRun(home, { v: 1, ...publicRun(run), hostPid: this.pid, hostStartedAt: this.startedAt })
    } catch (e) {
      this.log(`run file of ${run.name}: ${(e as Error).message}`)
    }
  }

  /** Ctrl+C (the console's own stop signal), wait up to graceMs, then the whole tree by pid. */
  private stop(run: Run, graceMs: number): Promise<RunExit> {
    if (run.exit) return Promise.resolve(run.exit)
    run.stopping ??= (async () => {
      run.pty.write('\x03')
      let timer: NodeJS.Timeout | undefined
      const gentle = await Promise.race([run.ended.then(() => true), new Promise<false>((r) => { timer = setTimeout(() => r(false), Math.max(0, graceMs)) })])
      clearTimeout(timer)
      if (!gentle) {
        this.log(`${run.name} pid ${run.pid} did not end in ${graceMs} ms after Ctrl+C; killing the tree`)
        await killTree(run.pid)
        await run.pty.kill()
      }
      return run.ended
    })()
    return run.stopping
  }
}

function publicRun(r: Run): HostRun {
  return { name: r.name, run: r.run, pid: r.pid, startedAt: r.startedAt, spawnedAt: r.spawnedAt, ...(r.exit ? { exit: r.exit } : {}) }
}
