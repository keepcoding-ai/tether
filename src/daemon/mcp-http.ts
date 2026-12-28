// MCP servers of the daemon extensions served to the agents over Streamable HTTP (MCP 2025-06-18 transport), so an agent
// whose CLI loads `{ "type": "http" }` servers (AgentMcp.http) spawns NO process of its own for them. One host per extension,
// bound to 127.0.0.1 on a port of the system's choosing, one route per slot: `/mcp/<slotId>`.
//
// The servers run INSIDE the daemon: behind each route there is one server instance of the slot (a library object the
// extension creates, McpBackend), bound to an in-memory transport. No child process, whether the agent uses the tool or not:
//   - the instance is created at the slot's first `initialize` and lives until the slot's key is revoked (the agent exited)
//     or the host closes. It is never stopped for being idle: what it holds (a connection, the tabs it follows) is there when
//     the agent comes back from a pause;
//   - a client that initializes again (a reconnect) gets a new MCP session on the SAME instance (McpBackend.connect again);
//   - messages the server sends on its own (progress, a request to the client such as an elicitation, a notification) go to
//     the stream of the request they belong to, else to the client's GET stream, else they wait (bounded) for that stream.
//
// Security: 127.0.0.1 only; every request carries `Authorization: Bearer <key>` and the key is the slot's own (granted by the
// launch middleware, compared in constant time over sha256 digests, revoked when the agent exits). A request with an Origin
// header is refused (no browser page may drive it, whatever it guesses). The one route with no key is `proof`, off by default. The host keeps only the digest; no log line carries
// a key or a message body.
//
// A swap of tetherd (a crash, a kill, an update: the panes live on in tether-ptyd and the next tetherd adopts them): with
// `persist`, the port and the digests are kept on disk (mcp-state.ts) and `start` takes back those of the adopted slots, all
// before the port opens, so the agent's CLI never meets a 401 on its way back. When the old port does not come free,
// whoever took it may have been sent the bearers: every restored digest is thrown away and the host opens elsewhere.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { perf } from '../core/perf.ts'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { McpStateFile, type SavedHost } from './mcp-state.ts'

/** Rewrites the JSON-RPC lines between the client and the server (extensions/browser/mcp-texts.ts McpRewriter). */
export interface LineRewriter {
  fromClient(line: string): string
  fromServer(line: string): string
}

/**
 * The transport a server instance is bound to: the MCP SDK's `Transport`, by shape (the daemon does not depend on the SDK;
 * the vendored servers carry their own). The server sets the three callbacks in `connect` and calls `send` with its messages.
 */
export interface McpTransport {
  start(): Promise<void>
  send(message: unknown, options?: { relatedRequestId?: string | number }): Promise<void>
  close(): Promise<void>
  onmessage?: (message: unknown, extra?: unknown) => void
  onclose?: () => void
  onerror?: (error: Error) => void
  sessionId?: string
}

/** One slot's server, inside this process (the vendored bundles' `createTetherBrowserServer` / `createBridgeMcp`). */
export interface McpBackend {
  /** Binds a new MCP server to `transport`; called again when the client initializes again (the previous one is closed first). */
  connect(transport: McpTransport): Promise<void>
  /** The slot is over. Never throws. */
  close(): Promise<void>
}

/** How to make the server of one slot. */
export interface McpBackendSpec {
  /** Called once per grant, at the slot's first `initialize`. */
  create(): McpBackend | Promise<McpBackend>
  /** A new rewriter for each MCP session (it follows one connection). */
  rewriter?: () => LineRewriter
  /** What McpPersist.restore needs to make this spec again in a next tetherd. It goes to disk: nothing secret in it. */
  data?: Record<string, unknown>
}

/** How a host survives a swap of tetherd (see the header). */
export interface McpPersist {
  /** TETHER_HOME, asked at each use (undefined = not known yet: nothing is kept). */
  home(): string | undefined
  /** The spec of an adopted slot, from the `data` of its grant (read from disk: check it); undefined when it cannot be made again. */
  restore(slotId: string, data: Record<string, unknown>): McpBackendSpec | undefined
  /** An adopted slot's old grant is gone for good: what else goes with it (its files). */
  onDiscard?(slotId: string): void
  /** The slot's agent was left without this server (`true`), or its client came back (`false`). */
  onLost?(slotId: string, lost: boolean): void
  /** How long the client of a restored slot has to come back before it counts as lost. Default 45 s. */
  lostAfterMs?: number
  /** How long a busy saved port is asked for again. Default 3 s. */
  portWaitMs?: number
}

/** The host as a launch middleware uses it (McpHttpHost; a fake in tests). */
export interface McpSlotRoutes {
  /** The slot's route, or undefined while the host is not listening (then the stdio path applies). */
  urlOf(slotId: string): string | undefined
  grant(slotId: string, key: string, spec: McpBackendSpec): void
  revoke(slotId: string): void
}

/** The client's GET stream, as `McpHttpHostOptions.events` writes to it. */
export interface McpEventStream {
  /** One message, with `id` as its SSE id (the client's `Last-Event-ID` when it comes back). No message: only the id. */
  write(message: unknown, id: string): void
  /** The client is not reading: what is written now stays in memory. */
  readonly full: boolean
  /** Resolves once the client took what was written (at once when not full), or the stream closed. */
  drained(): Promise<void>
  readonly closed: boolean
  /** Runs once, when the connection of the stream ends, whoever ended it. */
  onClose(fn: () => void): void
  end(): void
}

export interface McpHttpHostOptions {
  /** For log lines ("tether-browser"). */
  name: string
  log(msg: string): void
  /** How often an open stream gets a comment line, so no client or proxy drops it for silence. Default 20 s. */
  keepAliveMs?: number
  /** Server messages kept while the client has no stream to take them. Default 64 (the oldest goes first). */
  maxQueued?: number
  maxBodyBytes?: number
  /**
   * The client's GET stream of a slot opened (`true`) or closed (`false`: the client dropped it, the session ended, the slot
   * was revoked). Edges only: a reconnect that replaces an open stream says nothing. What reaches the agent unasked (the
   * ronda's channel) is only delivered at once while this stream is open. A throwing listener never breaks the host.
   */
  onStream?: (slotId: string, open: boolean) => void
  /**
   * A client's GET stream opened: from now on the listener sends on it what it keeps of its own (numbered, so a client that
   * returns with `Last-Event-ID` misses nothing). None of it passes by the queue of `maxQueued`. With it, nothing at all is
   * written to a client that does not read.
   */
  events?: (slotId: string, stream: McpEventStream, lastEventId: string | undefined) => void
  /**
   * What the client of a session hears when another client's `initialize` replaces it: sent on its GET stream before it ends,
   * or on the one it opens later. Its other requests get 409, not the 404 that asks a client to start again.
   */
  replaced?: unknown
  /**
   * An `initialize` with the header `tether-if-free` gets 409, and changes nothing, while another client is there; without
   * this option the header means nothing. A client is there while its GET stream is open or a request of its session waits for
   * the answer, and for `graceMs` after the last of them ended or its last request came: a client between two streams is not
   * gone. A socket that closes takes its stream and its requests with it.
   */
  ifFree?: { graceMs: number }
  /**
   * Opens `POST /mcp/<slotId>/proof`, the one route that asks for no key: the answer to a client that wants to know who listens
   * here before it sends its key. `asked` is the request's JSON; undefined = 400. It must not tell whether the slot exists.
   * Without this option the route does not exist.
   */
  proof?: (slotId: string, asked: unknown, port: number) => object | undefined
  /** Keeps the grants across a swap of tetherd; then the host is opened with `start`. */
  persist?: McpPersist
}

type Json = Record<string, unknown>
type Id = string | number
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const isId = (v: unknown): v is Id => typeof v === 'string' || typeof v === 'number'
const digest = (key: string): Buffer => createHash('sha256').update(key, 'utf8').digest()

interface Pending { res: ServerResponse; sse: boolean; sessionId: string }

/** One MCP session of a slot: the in-memory transport its server is bound to and the HTTP answers waiting on it. */
interface Session {
  id: string
  transport: McpTransport
  rewriter: LineRewriter | undefined
  pending: Map<Id, Pending>
  /** The client's GET stream. */
  stream: ServerResponse | undefined
  /** Server messages waiting for a stream. */
  queued: string[]
  closed: boolean
  /** When its client was last heard of or lost a connection (performance.now). */
  seenAt: number
}

interface Slot {
  id: string
  keyHash: Buffer
  spec: McpBackendSpec
  /** The slot's server, once asked for. */
  backend: Promise<McpBackend> | undefined
  session: Session | undefined
  creates: number
  /** A client initialized under this grant (in this tetherd or in the one before). */
  seen: boolean
  /** Restored from disk, and no client came back yet. */
  awaited: boolean
  /** Reported as lost (McpPersist.onLost). */
  lost: boolean
  /** The last sessions another client's `initialize` replaced (only with `replaced`). */
  replaced: string[]
}

/** How many replaced sessions of a slot are remembered. */
const REPLACED_MAX = 8

const LOST_AFTER_MS = 45_000
const PORT_WAIT_MS = 3_000
const PORT_RETRY_MS = 150
/** A request for a proof comes from anyone: small and quick, or dropped. */
const PROOF_BODY_MAX = 512
const PROOF_TIMEOUT_MS = 5_000

function sseWrite(res: ServerResponse, msg: string): void {
  if (!res.writableEnded && !res.destroyed) res.write(`event: message\ndata: ${msg}\n\n`)
}

function eventStreamOf(res: ServerResponse): McpEventStream {
  const closed = (): boolean => res.writableEnded || res.destroyed
  return {
    get closed() { return closed() },
    get full() { return res.writableNeedDrain },
    write: (message, id) => {
      if (!closed()) res.write(message === undefined ? `id: ${id}\n\n` : `event: message\nid: ${id}\ndata: ${JSON.stringify(message)}\n\n`)
    },
    drained: () => closed() || !res.writableNeedDrain ? Promise.resolve() : new Promise((resolve) => {
      const done = (): void => { res.off('drain', done); res.off('close', done); resolve() }
      res.on('drain', done)
      res.on('close', done)
    }),
    end: () => { res.end() },
    onClose: (fn) => { res.once('close', fn) },
  }
}

export class McpHttpHost {
  private readonly slots = new Map<string, Slot>()
  private readonly opts: McpHttpHostOptions
  private server: Server | undefined
  private portNo: number | undefined
  private beat: NodeJS.Timeout | undefined
  private readonly state: McpStateFile | undefined
  /** The port to keep on disk: the one listening, or the saved one while it is asked for. */
  private savedPort: number | undefined
  /** While `start` runs, the slots granted or revoked meanwhile: what the disk says of them is old. */
  private touched: Set<string> | undefined
  private lostTimer: NodeJS.Timeout | undefined
  /** Bumped by `close`: a `start` under way gives up. */
  private closes = 0

  constructor(opts: McpHttpHostOptions) {
    this.opts = opts
    if (opts.persist) this.state = new McpStateFile(opts.persist.home, opts.name, () => this.saved(), m => opts.log(`${opts.name}: ${m}`))
  }

  /** The port once listening (undefined before `listen` and after `close`). */
  get port(): number | undefined { return this.portNo }

  urlOf(slotId: string): string | undefined {
    return this.portNo === undefined ? undefined : `http://127.0.0.1:${this.portNo}/mcp/${encodeURIComponent(slotId)}`
  }

  listen(port = 0): Promise<number> {
    if (this.portNo !== undefined) return Promise.resolve(this.portNo)
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => { void this.handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end() }) })
      server.on('error', reject)
      server.listen(port, '127.0.0.1', () => {
        const addr = server.address()
        this.server = server
        this.portNo = typeof addr === 'object' && addr ? addr.port : port
        this.beat = setInterval(() => this.keepAlive(), this.opts.keepAliveMs ?? 20_000)
        this.beat.unref()
        resolve(this.portNo)
      })
    })
  }

  /** `listen` on this port, asked for again for `waitMs` while it is busy; rejects when it does not come free. */
  listenOn(port: number, waitMs: number): Promise<number> {
    const closes = this.closes
    return this.listenAgain(port, waitMs, () => { if (this.closes !== closes) throw new Error('o servidor fechou enquanto subia') })
  }

  /** Whether the tetherd before this one left a grant of one of these slots: `start` is worth it now. If not, what it left goes. */
  async holds(adopted: readonly string[]): Promise<boolean> {
    const saved = adopted.length > 0 ? await this.state?.read() : undefined
    if (adopted.some(id => saved?.slots.has(id))) return true
    this.state?.save()
    return false
  }

  /**
   * `listen`, taking back first the saved grants of the `adopted` slots (live panes of the tetherd before this one); every
   * other saved grant is dropped. With grants to honour it asks for the saved port, for a few seconds if it is busy.
   */
  async start(adopted: readonly string[] = []): Promise<number> {
    const { persist } = this.opts
    const state = this.state
    if (!persist || !state || this.portNo !== undefined) return this.listen()
    const closes = this.closes
    const alive = (): void => { if (this.closes !== closes) throw new Error('o servidor fechou enquanto subia') }
    const touched = this.touched = new Set<string>()
    try {
      const saved = adopted.length > 0 ? await state.read() : undefined
      alive()
      const restored: Slot[] = []
      /** The adopted slots whose saved grant is not honoured. */
      const gone: { id: string; seen: boolean }[] = []
      for (const id of adopted) {
        const was = saved?.slots.get(id)
        if (!was || touched.has(id) || this.slots.has(id)) continue
        const data = was.data ?? {}
        const seen = was.seen === true
        const spec = persist.restore(id, data)
        if (!spec) { gone.push({ id, seen }); continue }
        const slot: Slot = { id, keyHash: Buffer.from(was.sha256, 'hex'), spec: { ...spec, data }, backend: undefined, session: undefined, creates: 0, seen, awaited: true, lost: false, replaced: [] }
        this.slots.set(id, slot)
        restored.push(slot)
      }
      const held = (s: Slot): boolean => this.slots.get(s.id) === s
      let port: number
      if (saved && restored.length > 0) {
        this.savedPort = saved.port
        try {
          port = await this.listenAgain(saved.port, persist.portWaitMs ?? PORT_WAIT_MS, alive)
        } catch (e) {
          alive()
          for (const s of restored.filter(held)) { this.drop(s.id); gone.push({ id: s.id, seen: s.seen }) }
          this.savedPort = undefined
          this.opts.log(`${this.opts.name}: a porta ${saved.port} não voltou (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}); as chaves dos agentes adotados foram descartadas e o servidor abre noutra porta`)
          port = await this.listen()
        }
      } else port = await this.listen()
      if (this.closes !== closes) { await this.close(); alive() }
      state.save() // the file is this tetherd's from here on: the entries not taken back go
      // Told before the owner lets go of them (its revoke would count as news of the slot).
      const discarded = gone.filter(g => !touched.has(g.id))
      for (const g of discarded) { if (g.seen) this.tellLost(g.id, 'a chave antiga não vale mais'); persist.onDiscard?.(g.id) }
      const back = restored.filter(held)
      if (back.length > 0) this.opts.log(`${this.opts.name}: ${back.length} agente(s) adotado(s) com a chave de volta na porta ${port}`)
      const missed = back.filter(s => s.seen)
      if (missed.length > 0) {
        this.lostTimer = setTimeout(() => {
          for (const s of missed) if (held(s) && s.awaited) { s.lost = true; this.tellLost(s.id, 'o agente não reconectou') }
        }, persist.lostAfterMs ?? LOST_AFTER_MS)
        this.lostTimer.unref()
      }
      return port
    } finally { if (this.touched === touched) this.touched = undefined }
  }

  /** The port of the tetherd before this one, which may take a moment to come free. */
  private async listenAgain(port: number, waitMs: number, alive: () => void): Promise<number> {
    const until = Date.now() + waitMs
    for (;;) {
      try { return await this.listen(port) } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || Date.now() >= until) throw e
      }
      await new Promise(r => setTimeout(r, PORT_RETRY_MS))
      alive()
    }
  }

  private tellLost(slotId: string, why: string): void {
    this.opts.log(`slot ${slotId}: o agente ficou sem as ferramentas de ${this.opts.name} (${why}); reiniciar o agente as traz de volta`)
    this.opts.persist?.onLost?.(slotId, true)
  }

  /** What goes to disk now: digests, never a key. Undefined = no slot to keep. */
  private saved(): SavedHost | undefined {
    const port = this.portNo ?? this.savedPort
    if (port === undefined || this.slots.size === 0) return undefined
    const slots = [...this.slots.values()].map(s => [s.id, { sha256: s.keyHash.toString('hex'), ...(s.seen ? { seen: true as const } : {}), ...(s.spec.data ? { data: s.spec.data } : {}) }] as const)
    return { v: 1, port, slots: Object.fromEntries(slots) }
  }

  /** `keep` (tests: a hard death): the grants stay on disk for the next tetherd, as a kill leaves them. */
  async close(o: { keep?: boolean } = {}): Promise<void> {
    this.closes++
    if (this.beat) { clearInterval(this.beat); this.beat = undefined }
    if (this.lostTimer) { clearTimeout(this.lostTimer); this.lostTimer = undefined }
    if (o.keep) await this.state?.flush()
    for (const id of [...this.slots.keys()]) { if (o.keep) this.drop(id); else this.revoke(id) }
    const s = this.server
    this.server = undefined
    this.portNo = undefined
    this.savedPort = undefined
    if (s) await new Promise<void>(r => { s.closeAllConnections?.(); s.close(() => r()) })
    await this.state?.flush()
  }

  /** The slot's key from now on (a previous grant, its session and its server are dropped). */
  grant(slotId: string, key: string, spec: McpBackendSpec): void {
    this.grantDigest(slotId, digest(key).toString('hex'), spec)
  }

  /** `grant` by who knows only the key's digest (sha256, hex). */
  grantDigest(slotId: string, sha256: string, spec: McpBackendSpec): void {
    this.revoke(slotId)
    this.slots.set(slotId, { id: slotId, keyHash: Buffer.from(sha256, 'hex'), spec, backend: undefined, session: undefined, creates: 0, seen: false, awaited: false, lost: false, replaced: [] })
    this.state?.save()
  }

  /** The key stops working, the session ends and the slot's server is closed. Never throws. */
  revoke(slotId: string): void {
    this.touched?.add(slotId)
    if (this.drop(slotId)) this.state?.save()
  }

  /** The slot's grant, session and server go, in memory only; false when it had none. */
  private drop(slotId: string): boolean {
    const s = this.slots.get(slotId)
    if (!s) return false
    this.slots.delete(slotId)
    this.endSession(s)
    const backend = s.backend
    s.backend = undefined
    void backend?.then(b => b.close()).catch(() => undefined)
    return true
  }

  /** A client has its server: worth keeping from now on, and no longer missed if the slot was restored. */
  private clientCame(slot: Slot): void {
    slot.awaited = false
    if (!slot.seen) { slot.seen = true; this.state?.save() }
    if (!slot.lost) return
    slot.lost = false
    this.opts.log(`slot ${slot.id}: as ferramentas de ${this.opts.name} voltaram`)
    this.opts.persist?.onLost?.(slot.id, false)
  }

  /** How many slots have a live server instance now (doctor, tests). */
  running(): number {
    let n = 0
    for (const s of this.slots.values()) if (s.backend) n++
    return n
  }

  /** The slot's client has its GET stream open now (what the server says unasked reaches it at once). */
  streamOpen(slotId: string): boolean {
    const s = this.slots.get(slotId)?.session
    return !!s && !s.closed && !!s.stream && !s.stream.writableEnded && !s.stream.destroyed
  }

  /** How many times a slot's server was created under the current grant (tests): 1 however many sessions it served. */
  createsOf(slotId: string): number { return this.slots.get(slotId)?.creates ?? 0 }

  // ---- HTTP --------------------------------------------------------------------------------------------------------

  private authorize(req: IncomingMessage): Slot | undefined {
    const m = /^\/mcp\/([^/?#]+)(?:[?#].*)?$/.exec(req.url ?? '')
    if (!m) return undefined
    let slotId: string
    try { slotId = decodeURIComponent(m[1]!) } catch { return undefined }
    const auth = req.headers.authorization
    const given = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    // Digest first, so the comparison is constant-time whatever the length; an unknown slot still costs a digest.
    const hash = digest(given)
    const s = this.slots.get(slotId)
    if (!s || !given) return undefined
    return timingSafeEqual(hash, s.keyHash) ? s : undefined
  }

  /** `McpHttpHostOptions.ifFree`: a client holds the slot now. */
  private taken(slot: Slot, graceMs: number): boolean {
    const s = slot.session
    return !!s && (!!s.stream || s.pending.size > 0 || performance.now() - s.seenAt < graceMs)
  }

  /** `McpHttpHostOptions.proof`. False when the request is for another route. */
  private async prove(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const m = this.opts.proof && req.method === 'POST' ? /^\/mcp\/([^/?#]+)\/proof$/.exec(req.url ?? '') : null
    if (!m) return false
    const timer = setTimeout(() => req.destroy(), PROOF_TIMEOUT_MS)
    let answer: object | undefined
    try {
      const slotId = decodeURIComponent(m[1]!)
      const asked: unknown = JSON.parse(await this.body(req, PROOF_BODY_MAX))
      if (this.portNo !== undefined) answer = this.opts.proof!(slotId, asked, this.portNo)
    } catch { /* not a request for a proof */ } finally { clearTimeout(timer) }
    if (answer) res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(answer))
    else res.writeHead(400).end()
    return true
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.headers.origin !== undefined) { res.writeHead(403).end(); return }
    if (await this.prove(req, res)) return
    const slot = this.authorize(req)
    // One answer for "no such slot" and "wrong key": a caller learns nothing about which slots exist.
    if (!slot) { res.writeHead(401, { 'www-authenticate': 'Bearer' }).end(); return }
    const sid = req.headers['mcp-session-id']
    const live = slot.session
    if (live && sid === live.id) live.seenAt = performance.now()
    const replaced = typeof sid === 'string' && slot.replaced.includes(sid)
    if (req.method === 'GET') {
      if (!String(req.headers.accept ?? '').includes('text/event-stream')) { res.writeHead(405).end(); return }
      if (replaced) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'mcp-session-id': sid })
        sseWrite(res, JSON.stringify(this.opts.replaced))
        res.end()
        return
      }
      if (!live || sid !== live.id) { res.writeHead(live && sid ? 404 : 400).end(); return }
      const had = !!live.stream
      if (live.stream) this.endStream(live.stream)
      live.stream = res
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'mcp-session-id': live.id })
      res.flushHeaders()
      res.on('close', () => { if (live.stream === res) { live.stream = undefined; live.seenAt = performance.now(); this.streamEdge(slot, false) } })
      if (!had) this.streamEdge(slot, true)
      // What the server said while the client had no stream.
      const flush = (): void => { if (live.stream === res) for (const line of live.queued.splice(0)) sseWrite(res, line) }
      flush()
      if (this.opts.events) {
        res.on('drain', flush)
        const last = req.headers['last-event-id']
        this.opts.events(slot.id, eventStreamOf(res), typeof last === 'string' && last !== '' ? last : undefined)
      }
      return
    }
    if (req.method === 'DELETE') {
      if (!live || sid !== live.id) { res.writeHead(404).end(); return }
      // The session ends; the slot's server stays (it lives as long as the slot).
      this.endSession(slot)
      res.writeHead(200).end()
      return
    }
    if (req.method !== 'POST') { res.writeHead(405, { allow: 'GET, POST, DELETE' }).end(); return }

    let text: string
    let msg: unknown
    try { text = await this.body(req); const raw = text; msg = perf.timed(`mcp:${this.opts.name}:parse`, () => JSON.parse(raw)) } catch { res.writeHead(400).end(); return }
    if (!isObject(msg)) { res.writeHead(400).end(); return } // batches left the protocol in 2025-06-18
    const isRequest = typeof msg.method === 'string' && isId(msg.id)
    const sse = String(req.headers.accept ?? '').includes('text/event-stream')

    if (isRequest && msg.method === 'initialize') {
      // From this check to `slot.session = session` nothing is awaited: of two that ask at once, one finds the other there.
      const { ifFree } = this.opts
      if (ifFree && req.headers['tether-if-free'] !== undefined && this.taken(slot, ifFree.graceMs)) { res.writeHead(409).end(); return }
      // The session of now: another client may have initialized while this body was read.
      const old = slot.session
      if (old && this.opts.replaced !== undefined) {
        slot.replaced = [...slot.replaced, old.id].slice(-REPLACED_MAX)
        if (old.stream && !old.stream.writableNeedDrain) sseWrite(old.stream, JSON.stringify(this.opts.replaced))
      }
      this.endSession(slot)
      const session: Session = { id: randomUUID(), transport: undefined as unknown as McpTransport, rewriter: slot.spec.rewriter?.(), pending: new Map(), stream: undefined, queued: [], closed: false, seenAt: performance.now() }
      session.transport = this.transportOf(slot, session)
      slot.session = session
      this.answerLater(session, msg.id as Id, res, sse)
      try {
        if (!slot.backend) { slot.creates++; slot.backend = Promise.resolve().then(() => slot.spec.create()) }
        const backend = await slot.backend
        if (slot.session !== session) return // revoked or initialized again meanwhile
        await backend.connect(session.transport)
      } catch (e) {
        this.opts.log(`${this.opts.name}: servidor MCP não iniciou (${e instanceof Error ? e.message : String(e)})`)
        // A server that could not be made is asked for again at the next initialize.
        if (slot.session === session) { slot.backend = undefined; slot.session = undefined }
        this.failSession(session, 'o servidor MCP não iniciou', slot)
        return
      }
      if (slot.session !== session) return
      this.clientCame(slot)
      this.toServer(slot, session, text, msg)
      return
    }
    if (replaced) { res.writeHead(409).end(); return }
    // A session id that is not the live one (ended, or never ours) is 404: the client starts a new session.
    if (!live || sid !== live.id) { res.writeHead(sid ? 404 : 400).end(); return }

    if (!isRequest) {
      // A notification, or the client's answer to a request of the server (an elicitation's result).
      this.toServer(slot, live, text, msg)
      res.writeHead(202, { 'mcp-session-id': live.id }).end()
      return
    }
    this.answerLater(live, msg.id as Id, res, sse)
    this.toServer(slot, live, text, msg)
  }

  private body(req: IncomingMessage, max = this.opts.maxBodyBytes ?? 32 * 1024 * 1024): Promise<string> {
    return new Promise((resolve, reject) => {
      const parts: Buffer[] = []
      let n = 0
      req.on('data', (c: Buffer) => { n += c.length; if (n > max) { reject(new Error('body too large')); req.destroy() } else parts.push(c) })
      req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')))
      req.on('error', reject)
    })
  }

  private answerLater(session: Session, id: Id, res: ServerResponse, sse: boolean): void {
    session.pending.set(id, { res, sse, sessionId: session.id })
    if (sse) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'mcp-session-id': session.id })
      res.flushHeaders()
    }
    res.on('close', () => {
      if (session.pending.get(id)?.res !== res) return
      session.pending.delete(id)
      session.seenAt = performance.now()
    })
  }

  // ---- the session's transport -------------------------------------------------------------------------------------

  /** The in-memory transport of one session: `send` is the server talking, `onmessage` (set by the server) is the client. */
  private transportOf(slot: Slot, session: Session): McpTransport {
    const transport: McpTransport = {
      sessionId: session.id,
      start: async () => undefined,
      send: async (message, options) => { if (!session.closed) this.fromServer(session, message, options?.relatedRequestId) },
      // The server closed its side (McpBackend.connect again, or its own shutdown): the session is over.
      close: async () => { if (slot.session === session) slot.session = undefined; this.failSession(session, 'o servidor MCP encerrou', slot) },
    }
    return transport
  }

  private toServer(slot: Slot, session: Session, text: string, msg: Json): void {
    if (session.closed) return
    // The rewriter only notes what was asked (it never changes a client line).
    // One label per JSON-RPC method (bounded: the method name is cut), so a slow handler is named in the ruler.
    const method = typeof msg.method === 'string' ? msg.method.slice(0, 40) : 'reply'
    try {
      perf.timed(`mcp:${this.opts.name}:${method}`, () => {
        session.rewriter?.fromClient(text)
        session.transport.onmessage?.(msg)
      }, slot.id)
    } catch (e) {
      this.opts.log(`${this.opts.name}: o servidor MCP recusou uma mensagem (${e instanceof Error ? e.message : String(e)})`)
    }
  }

  private fromServer(session: Session, message: unknown, related: Id | undefined): void {
    if (!isObject(message)) return
    let line: string
    try {
      line = perf.timed(`mcp:${this.opts.name}:encode`, () => {
        const raw = JSON.stringify(message)
        return session.rewriter ? session.rewriter.fromServer(raw) : raw
      })
    } catch { return }
    if (isId(message.id) && typeof message.method !== 'string' && ('result' in message || 'error' in message)) {
      const p = session.pending.get(message.id)
      if (!p) return
      session.pending.delete(message.id)
      session.seenAt = performance.now()
      this.deliver(p, line)
      return
    }
    // A notification or a request of the server (progress, an elicitation): on the stream of the request it belongs to, else
    // the client's GET stream, else any request's stream still open; with none, it waits for the GET stream.
    const own = related !== undefined ? session.pending.get(related) : undefined
    const target = own?.sse ? own.res : session.stream ?? [...session.pending.values()].reverse().find(p => p.sse)?.res
    if (target && !(this.opts.events && target.writableNeedDrain)) { sseWrite(target, line); return }
    session.queued.push(line)
    const max = this.opts.maxQueued ?? 64
    if (session.queued.length > max) session.queued.splice(0, session.queued.length - max)
  }

  private deliver(p: Pending, text: string): void {
    if (p.res.writableEnded || p.res.destroyed) return
    if (p.sse) { sseWrite(p.res, text); p.res.end(); return }
    p.res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': p.sessionId }).end(text)
  }

  /** Every answer still waited for gets an error, the streams end, and the server learns its transport is closed. Once. */
  private failSession(session: Session, why: string, slot?: Slot): void {
    if (session.closed) return
    session.closed = true
    const hadStream = !!session.stream
    for (const [id, p] of session.pending) this.deliver(p, JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: `${this.opts.name}: ${why}` } }))
    session.pending.clear()
    if (session.stream) this.endStream(session.stream)
    session.stream = undefined
    session.queued.length = 0
    if (hadStream && slot) this.streamEdge(slot, false)
    try { session.transport.onclose?.() } catch { /* the server's own cleanup */ }
  }

  /** A client that does not read would hold what was written to it for as long as its connection lives. */
  private endStream(res: ServerResponse): void {
    if (this.opts.events && res.writableNeedDrain) res.destroy()
    else res.end()
  }

  private streamEdge(slot: Slot, open: boolean): void {
    try { this.opts.onStream?.(slot.id, open) } catch { /* the listener's own problem */ }
  }

  private endSession(slot: Slot): void {
    const session = slot.session
    slot.session = undefined
    if (session) this.failSession(session, 'a sessão MCP terminou', slot)
  }

  /** A comment line on every open stream (an SSE comment is ignored by the client; it only keeps the connection used). */
  private keepAlive(): void {
    for (const slot of this.slots.values()) {
      const s = slot.session
      if (!s) continue
      for (const res of [s.stream, ...[...s.pending.values()].filter(p => p.sse).map(p => p.res)]) {
        if (res && !res.writableEnded && !res.destroyed && !(this.opts.events && res.writableNeedDrain)) res.write(': keepalive\n\n')
      }
    }
  }
}
