// One worker thread drains the ConPTY output of every terminal of the process. node-pty 1.1 starts one Worker per
// terminal (lib/windowsConoutConnection.js) running lib/worker/conoutSocketWorker.js: connect to the conout pipe, serve
// it again on `<pipe>-worker`, post READY (1). The drain only has to happen off the main thread (ClosePseudoConsole is
// synchronous there and may wait for the conout to be read); it does not need one isolate per terminal. The hub does
// the same relay for many terminals, keyed by id, and each node-pty terminal gets a ConoutSession that stands in for its
// Worker: `on('message')` sees READY, `on('error')` sees a connection error, `terminate()` closes that terminal's relay.
// The hub is created on the first open and unref'd while no session is open. If it dies, its relays are gone for good
// (a conout pipe accepts one connection): the death is logged, its sessions are dead (terminate() resolves at once) and
// the next open starts a new hub.
import { EventEmitter } from 'node:events'

/** Heap and stack limits of the hub isolate: one relay per terminal, strings in flight only. */
export const CONOUT_HUB_LIMITS = Object.freeze({ maxYoungGenerationSizeMb: 2, maxOldGenerationSizeMb: 32, stackSizeMb: 1 })

/** How long terminate() waits for the hub to confirm a close before resolving anyway. */
export const CONOUT_CLOSE_TIMEOUT_MS = 2_000

/** node-pty's READY message (lib/types ConoutWorkerMessage.READY). */
const READY = 1

// CommonJS, run with `eval: true`. Per id: the conout socket, the `-worker` server and the sockets it accepted. Mirrors
// conoutSocketWorker.js (utf8 decoding, pipe to every accepted socket); READY is posted once the server listens. Every
// socket and server has an error listener, and an uncaught error is reported instead of killing the hub, so a fault in
// one terminal never takes the output of the others.
export const CONOUT_HUB_SCRIPT = `
'use strict'
const { parentPort } = require('node:worker_threads')
const net = require('node:net')
const sessions = new Map()
const post = (m) => parentPort.postMessage(m)
const reason = (e) => String((e && e.message) || e)
function open(id, pipe) {
  if (sessions.has(id)) return
  const s = { conout: new net.Socket(), server: undefined, sockets: new Set() }
  sessions.set(id, s)
  const live = () => sessions.get(id) === s
  s.conout.setEncoding('utf8')
  s.conout.on('error', (e) => { if (live()) post({ id, error: reason(e) }) })
  s.conout.connect(pipe, () => {
    if (!live()) return
    const server = net.createServer((sock) => {
      sock.on('error', () => {})
      if (!live()) { sock.destroy(); return }
      s.sockets.add(sock)
      sock.on('close', () => s.sockets.delete(sock))
      s.conout.pipe(sock)
    })
    s.server = server
    server.on('error', (e) => { if (live()) post({ id, error: reason(e) }) })
    server.listen(pipe + '-worker', () => { if (live()) post({ id, ready: true }) })
  })
}
function close(id) {
  const s = sessions.get(id)
  if (!s) { post({ id, closed: true }); return }
  sessions.delete(id)
  s.conout.destroy()
  for (const sock of s.sockets) sock.destroy()
  s.sockets.clear()
  if (s.server && s.server.listening) s.server.close(() => post({ id, closed: true }))
  else { if (s.server) s.server.close(); post({ id, closed: true }) }
}
parentPort.on('message', (m) => {
  if (!m || typeof m.id !== 'number') return
  if (m.op === 'open' && typeof m.pipe === 'string') open(m.id, m.pipe)
  else if (m.op === 'close') close(m.id)
  else if (m.op === 'count') post({ id: m.id, count: sessions.size })
})
process.on('uncaughtException', (e) => post({ id: 0, fault: String((e && e.stack) || e) }))
`

type HubReply = { id: number, ready?: true, closed?: true, error?: string, fault?: string, count?: number }

/** The members of worker_threads.Worker the hub uses. */
export interface HubWorker {
  on(event: 'message', fn: (m: HubReply) => void): unknown
  on(event: 'error', fn: (e: Error) => void): unknown
  on(event: 'exit', fn: (code: number) => void): unknown
  off(event: 'message', fn: (m: HubReply) => void): unknown
  postMessage(m: unknown): void
  ref(): void
  unref(): void
  terminate(): Promise<number>
}

export type HubWorkerCtor = new (script: string, options: Record<string, unknown>) => HubWorker

export interface ConoutHubOptions {
  /** Where a hub death or an unheard error goes. Default: conoutHubLog (the ptyd log once set, stderr before). */
  log?: (msg: string) => void
  closeTimeoutMs?: number
}

/** Stands in for node-pty's per-terminal conout Worker. Only the members node-pty and src/daemon/pty.ts touch. */
export class ConoutSession extends EventEmitter {
  readonly id: number
  private readonly hub: ConoutHub
  private closing: Promise<number> | undefined
  private settle: (() => void) | undefined
  private dead = false

  constructor(hub: ConoutHub, id: number) {
    super()
    this.hub = hub
    this.id = id
  }

  /** Closes this terminal's relay in the hub. Resolves when the hub confirms, after the timeout, or at once if dead. */
  terminate(): Promise<number> {
    if (this.closing) return this.closing
    if (this.dead) return (this.closing = Promise.resolve(0))
    this.closing = new Promise<number>((resolve) => {
      const timer = setTimeout(() => this.finish(), this.hub.closeTimeoutMs)
      timer.unref()
      this.settle = () => { clearTimeout(timer); resolve(0) }
    })
    this.hub.close(this.id)
    return this.closing
  }

  /** @internal hub -> session */
  ready(): void { if (!this.dead && !this.closing) this.emit('message', READY) }

  /** @internal hub -> session: emitted only when someone listens (a Worker without one would throw). */
  fail(reason: string): void {
    if (this.listenerCount('error') > 0) this.emit('error', new Error(reason))
    else this.hub.log(`conout relay ${this.id}: ${reason}`)
  }

  /** @internal close confirmed, timed out, or the hub died. */
  finish(): void {
    this.dead = true
    this.hub.forget(this.id)
    const settle = this.settle
    this.settle = undefined
    settle?.()
  }
}

export class ConoutHub {
  readonly closeTimeoutMs: number
  readonly log: (msg: string) => void
  private readonly WorkerCtor: HubWorkerCtor
  private worker: HubWorker | undefined
  private readonly sessions = new Map<number, ConoutSession>()
  private nextId = 1

  constructor(WorkerCtor: HubWorkerCtor, options: ConoutHubOptions = {}) {
    this.WorkerCtor = WorkerCtor
    this.closeTimeoutMs = options.closeTimeoutMs ?? CONOUT_CLOSE_TIMEOUT_MS
    this.log = options.log ?? conoutHubLog
  }

  /** Open sessions (not yet closed, timed out or lost). */
  get size(): number { return this.sessions.size }

  /** True while a hub thread runs. */
  get alive(): boolean { return this.worker !== undefined }

  /** Starts relaying `pipe` (node-pty's conout pipe name) and returns the Worker stand-in for it. */
  open(pipe: string): ConoutSession {
    const worker = this.worker ?? this.start()
    // Ids stay positive and unique within one process; 0 is the hub's own (fault reports).
    const id = this.nextId++
    const session = new ConoutSession(this, id)
    if (this.sessions.size === 0) worker.ref()
    this.sessions.set(id, session)
    worker.postMessage({ op: 'open', id, pipe })
    return session
  }

  /** Asks the hub how many relays it holds (tests and leak checks). Undefined when no hub runs. */
  relayCount(): Promise<number | undefined> {
    const worker = this.worker
    if (!worker) return Promise.resolve(undefined)
    return new Promise((resolve) => {
      const id = -this.nextId++
      const onMessage = (m: HubReply): void => {
        if (m.id !== id) return
        worker.off('message', onMessage)
        resolve(m.count)
      }
      worker.on('message', onMessage)
      worker.postMessage({ op: 'count', id })
    })
  }

  /** Ends the hub thread; open sessions are lost exactly as on a crash (logged, dead). No-op without a hub. */
  async stop(): Promise<void> {
    await this.worker?.terminate()
  }

  /** @internal */
  close(id: number): void {
    this.worker?.postMessage({ op: 'close', id })
  }

  /** @internal */
  forget(id: number): void {
    if (!this.sessions.delete(id)) return
    if (this.sessions.size === 0) this.worker?.unref()
  }

  private start(): HubWorker {
    const worker = new this.WorkerCtor(CONOUT_HUB_SCRIPT, { eval: true, resourceLimits: { ...CONOUT_HUB_LIMITS } })
    this.worker = worker
    worker.on('message', (m) => this.onMessage(m))
    worker.on('error', (e) => this.log(`conout hub error: ${e?.stack ?? String(e)}`))
    worker.on('exit', (code) => this.onExit(worker, code))
    return worker
  }

  private onMessage(m: HubReply): void {
    if (!m || typeof m.id !== 'number') return
    if (m.fault !== undefined) { this.log(`conout hub fault (kept running): ${m.fault}`); return }
    const session = this.sessions.get(m.id)
    if (!session) return
    if (m.ready) session.ready()
    else if (m.closed) session.finish()
    else if (m.error !== undefined) session.fail(m.error)
  }

  private onExit(worker: HubWorker, code: number): void {
    if (this.worker !== worker) return
    this.worker = undefined
    const lost = [...this.sessions.values()]
    this.log(`conout hub exited (code ${code}); ${lost.length} terminal(s) lose their output; the next terminal starts a new hub`)
    for (const s of lost) s.finish()
    this.sessions.clear()
  }
}

/** The process's hub log; tether-ptyd points it at its log file once it has one. */
let hubLog: ((msg: string) => void) | undefined
export function setConoutHubLog(log: (msg: string) => void): void { hubLog = log }
/** Reads the current hub log at each call, so a hub created before setConoutHubLog still logs to the file. */
export function conoutHubLog(msg: string): void {
  if (hubLog) hubLog(msg)
  else process.stderr.write(`tether conout hub: ${msg}\n`)
}
