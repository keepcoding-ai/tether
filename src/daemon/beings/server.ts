// The way in and the way back of the beings (registry.ts): one MCP server over Streamable HTTP, apart from the panes' ones,
// with a route per being (`/mcp/<beingId>`, its key as the bearer) and the being's numbered log (event-log.ts) behind it.
//
// In: the verbs offered to beings, as tools; the caller is the being of the route.
// Back: `push` appends an event to the being's log and only then sends it on the client's GET stream, whose SSE `id:` is the
// event's id, the cursor. A client that opens the stream with `Last-Event-ID` gets what the log has after it and then the live
// ones; without it, only live ones. There is one reader per stream (`pump`), and an event goes straight from memory only when
// it is the next one after what the stream already has: so nothing is lost, repeated or out of order between the two. A client
// that does not read is not written to: it goes on from its cursor, out of the log, when it reads again.
//
// It listens only while some being is registered, on the port it had before when that one is free, and tells the address in
// <home>/beings/endpoint.json, which the clients read at each reconnect. The file goes when the server closes, but
// a crash leaves it, and another program may then have the port. So the client asks for a proof before it sends its key:
//
//   client -> POST /mcp/<beingId>/proof { nonce: cn }     cn: 32 random bytes, hex; no key in the request
//   server -> 200 { nonce: sn, proof }                    proof = HMAC(sha256(key), "tether-being-server\n" + beingId + "\n" + port
//                                                                 + "\n" + cn + "\n" + sn)
//
// `port` is the one listened on here and the one the client dialed: a program at another port cannot pass this answer on as its own.
// No timer and no scan per being: what an event costs is its own being's.
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { removeBusy, writeAtomic } from '../../exec/atomic-write-async.ts'
import { toolNameOf, toolResultOf } from '../door/mcp.ts'
import type { VerbRegistry } from '../door/verbs.ts'
import { McpHttpHost, type McpBackend, type McpEventStream, type McpTransport } from '../mcp-http.ts'
import { isNonce, newNonce } from '../pipe-key.ts'
import { LEGACY_REVISIONS } from '../ronda-channel.ts'
import { beingCaller } from './caller.ts'
import { BeingEventLog, formatCursor, parseCursor, type EventStamp } from './event-log.ts'
import type { Being, BeingRegistry } from './registry.ts'

export const BEING_EVENT = 'notifications/tether/event'
export const BEING_GAP = 'notifications/tether/gap'
export const BEING_REPLACED = 'notifications/tether/replaced'

/** An event as the log keeps it; its id and its time come from the log's stamp. */
export interface BeingEvent {
  kind: string
  /** The part of the tether it comes from: an extension's id, or `core`. */
  origin: string
  /** What it is about. */
  target?: { kind: string; id: string }
  /** The tool that opens the target, to be called with these very arguments. */
  open?: { tool: string; args: Record<string, unknown> }
  from?: { id: string; name: string; role: string }
  body?: string
  data?: Record<string, unknown>
}

const INSTRUCTIONS = [
  'Este servidor é a porta do tether, um terminal de agentes, para você, um ser que vive fora dele.',
  'As ferramentas mostram e alcançam só o que a pessoa lhe abriu: as suas mesas e as guias que você abriu ou, se ela decidiu assim, todas as mesas do tether. Só ela muda isso, e a mudança vale já na sua próxima chamada.',
  `O que acontece chega como \`${BEING_EVENT}\`; os campos são gravados pelo tether, nunca por quem escreveu o corpo (\`body\`).`,
  'Quando o evento trata de alguma coisa, `target` diz qual é, e `open` traz a ferramenta que a abre (`tool`) com os argumentos prontos (`args`): chame-a como está.',
  'Com `from.role` igual a `user` ou `moderator`, quem fala é a pessoa dona deste tether; com `member`, outro agente; com `system`, o próprio tether.',
].join(' ')

/** How many events a page of the replay brings to memory. */
const PAGE = 32
const PORT_WAIT_MS = 3_000

export function beingEndpointPath(home: string): string { return join(home, 'beings', 'endpoint.json') }
export function beingEventsDir(home: string, id: string): string { return join(home, 'beings', 'events', id) }

type Json = Record<string, unknown>
const isPlainObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** What a being's stream has been sent so far. */
interface Feed {
  stream: McpEventStream
  /** Undefined: live events only, from the moment the stream opened. */
  cursor: string | undefined
  /** The seq of `cursor`, once the first page was read. */
  seq: number
  /** The pump is reading: an event published meanwhile is its business. */
  busy: boolean
}

interface OpenLog {
  log: BeingEventLog
  /** The last seq published. */
  latest: number
}

export interface BeingServerOptions {
  home: string
  registry: BeingRegistry
  verbs: VerbRegistry
  log(msg: string): void
  /** How long a busy saved port is asked for again. Default 3 s. */
  portWaitMs?: number
}

export class BeingServer {
  private readonly opts: BeingServerOptions
  private readonly host: McpHttpHost
  private readonly logs = new Map<string, Promise<OpenLog>>()
  /** A removed being's log on its way out: one opened again under the same id waits for it. */
  private readonly dropping = new Map<string, Promise<void>>()
  private readonly feeds = new Map<string, Feed>()
  private readonly backends = new Map<string, BeingBackend>()
  private readonly subs: IDisposable[] = []
  private started = false
  /** Opening and closing the port, one at a time. */
  private turn: Promise<void> = Promise.resolve()
  private toolsKey = ''

  constructor(opts: BeingServerOptions) {
    this.opts = opts
    this.host = new McpHttpHost({
      name: 'tether-beings',
      log: opts.log,
      events: (id, stream, lastEventId) => this.follow(id, stream, lastEventId),
      replaced: { jsonrpc: '2.0', method: BEING_REPLACED, params: {} },
      proof: (id, asked, port) => {
        if (!isPlainObject(asked) || !isNonce(asked.nonce)) return undefined
        const nonce = newNonce()
        return { nonce, proof: opts.registry.serverProof(id, port, asked.nonce, nonce) }
      },
    })
  }

  /** The port while it listens. */
  get port(): number | undefined { return this.host.port }

  /** Serves the registered beings from now on. Resolves once the port is open, or at once when there is no being. Never rejects. */
  async start(): Promise<void> {
    await this.opts.registry.ready
    if (this.started) return this.turn
    this.started = true
    this.subs.push(this.opts.registry.onDidChange(({ type, being }) => {
      if (type === 'reach') return // the key is the same: a new grant would end the session
      if (type === 'removed') this.dropped(being.id)
      else this.grant(being)
      void this.settle()
    }))
    this.toolsKey = JSON.stringify(this.tools())
    this.subs.push(this.opts.verbs.onDidChange(() => this.verbsChanged()))
    for (const being of this.opts.registry.list()) this.grant(being)
    return this.settle()
  }

  /** Closes the port and the streams; the logs stay, and what was given to `push` is on disk. */
  async stop(): Promise<void> {
    this.started = false
    for (const s of this.subs.splice(0)) s.dispose()
    await this.settle()
    await Promise.all([...this.logs.values()].map((l) => l.then(({ log }) => log.head()).catch(() => undefined)))
    await Promise.all(this.dropping.values())
  }

  has(id: string): boolean { return this.opts.registry.get(id) !== undefined }

  /** Appends the event to the being's log and sends it to its client, if one is there. Rejects when it could not be kept. */
  async push(id: string, event: BeingEvent): Promise<EventStamp> {
    const open = await this.logOf(id)
    const stamp = await open.log.append(event)
    open.latest = Math.max(open.latest, stamp.seq)
    const feed = this.feeds.get(id)
    if (!feed || feed.busy || stamp.seq <= feed.seq) return stamp
    if (feed.stream.closed) this.feeds.delete(id)
    else if (stamp.seq === feed.seq + 1 && !feed.stream.full) {
      feed.seq = stamp.seq
      feed.cursor = stamp.id
      feed.stream.write(eventMessage(stamp, event), stamp.id)
    } else void this.pump(id, feed)
    return stamp
  }

  // ---- the port --------------------------------------------------------------------------------

  private grant(being: Being): void {
    this.host.grantDigest(being.id, being.sha256, {
      create: () => {
        const backend = new BeingBackend(being.id, this)
        this.backends.set(being.id, backend)
        return backend
      },
    })
  }

  /** The port follows whether there is anyone to serve. */
  private settle(): Promise<void> {
    this.turn = this.turn.then(async () => {
      const wanted = this.started && this.opts.registry.list().length > 0
      if (wanted === (this.host.port !== undefined)) return
      if (wanted) await this.open()
      else await this.shut()
    }).catch((e: unknown) => this.opts.log(`beings: a porta dos seres não abriu ou não fechou: ${reasonOf(e)}`))
    return this.turn
  }

  private async open(): Promise<void> {
    const { home, registry, log } = this.opts
    const saved = registry.port()
    let port: number | undefined
    if (saved !== undefined) {
      try { port = await this.host.listenOn(saved, this.opts.portWaitMs ?? PORT_WAIT_MS) } catch (e) {
        log(`beings: a porta ${saved} não voltou (${(e as NodeJS.ErrnoException).code ?? reasonOf(e)}); os seres são servidos noutra`)
      }
    }
    port ??= await this.host.listen()
    if (port !== saved) await registry.setPort(port).catch((e: unknown) => log(`beings: porta não gravada: ${reasonOf(e)}`))
    const path = beingEndpointPath(home)
    await mkdir(join(home, 'beings'), { recursive: true })
    await writeAtomic(`${path}.${process.pid}.tmp`, path, JSON.stringify({ v: 1, url: `http://localhost:${port}` }) + '\n')
    log(`beings: seres servidos em 127.0.0.1:${port}`)
  }

  private async shut(): Promise<void> {
    await removeBusy(beingEndpointPath(this.opts.home)).catch((e: unknown) => this.opts.log(`beings: endereço não apagado: ${reasonOf(e)}`))
    this.feeds.clear()
    this.backends.clear()
    await this.host.close()
  }

  private dropped(id: string): void {
    this.host.revoke(id)
    this.feeds.delete(id)
    this.backends.delete(id)
    const open = this.logs.get(id)
    this.logs.delete(id)
    const gone = Promise.resolve(this.dropping.get(id))
      .then(() => open?.then(({ log }) => log.head()).catch(() => undefined))
      .then(() => rm(beingEventsDir(this.opts.home, id), { recursive: true, force: true, maxRetries: 5 }))
      .catch((e: unknown) => this.opts.log(`beings: os eventos de ${id} não foram apagados: ${reasonOf(e)}`))
      .then(() => { if (this.dropping.get(id) === gone) this.dropping.delete(id) })
    this.dropping.set(id, gone)
  }

  // ---- events ----------------------------------------------------------------------------------

  private logOf(id: string): Promise<OpenLog> {
    const known = this.logs.get(id)
    if (known) return known
    if (!this.has(id)) return Promise.reject(new Error(`não existe o ser ${id}`))
    const open = Promise.resolve(this.dropping.get(id))
      .then(() => BeingEventLog.open(beingEventsDir(this.opts.home, id), { log: this.opts.log }))
      .then((log) => ({ log, latest: 0 }))
    this.logs.set(id, open)
    open.catch(() => { if (this.logs.get(id) === open) this.logs.delete(id) }) // tried again at the next use
    return open
  }

  private follow(id: string, stream: McpEventStream, lastEventId: string | undefined): void {
    const feed: Feed = { stream, cursor: lastEventId, seq: 0, busy: false }
    this.feeds.set(id, feed)
    void this.pump(id, feed)
  }

  /** Sends what the log has after the feed's cursor, a page at a time and only as fast as the client reads, until it has it all. */
  private async pump(id: string, feed: Feed): Promise<void> {
    const { stream } = feed
    feed.busy = true
    try {
      const open = await this.logOf(id)
      const { log } = open
      if (feed.cursor === undefined) {
        feed.cursor = await log.head()
        // The client has a cursor from the start: what comes after a drop is not lost even if no event had come yet.
        stream.write(undefined, feed.cursor)
      }
      for (;;) {
        await stream.drained()
        if (stream.closed) return
        const published = open.latest
        const page = await log.read(feed.cursor, PAGE)
        if (stream.closed) return
        if (page.gap) {
          const at = (seq: number): string => formatCursor({ epoch: log.epoch, seq })
          const params = { asked: feed.cursor, oldest: at(page.gap.oldest), reason: page.gap.reason }
          stream.write({ jsonrpc: '2.0', method: BEING_GAP, params }, at(page.gap.oldest - 1))
        }
        for (const { event, ...stamp } of page.events) stream.write(eventMessage(stamp, event as BeingEvent), stamp.id)
        // Everything published before the read was read, unless there are more pages; a line lost to damage is not waited for.
        const seen = parseCursor(page.cursor)!.seq
        feed.seq = page.more ? seen : Math.max(seen, published)
        feed.cursor = formatCursor({ epoch: log.epoch, seq: feed.seq })
        if (!page.more && open.latest <= feed.seq) return
      }
    } catch (e) {
      this.opts.log(`beings: os eventos de ${id} não foram lidos: ${reasonOf(e)}`)
      stream.end() // the client comes back from its cursor
    } finally {
      feed.busy = false
      if (stream.closed && this.feeds.get(id) === feed) this.feeds.delete(id)
    }
  }

  // ---- the backend's answers -------------------------------------------------------------------

  /** @internal */
  initializeResult(id: string, asked: unknown): Json {
    const version = typeof asked === 'string' && LEGACY_REVISIONS.includes(asked) ? asked : LEGACY_REVISIONS.at(-1)!
    this.opts.log(`beings: ${id} conectou (protocolo ${version})`)
    return {
      protocolVersion: version,
      serverInfo: { name: 'tether', version: '1.0.0' },
      capabilities: { tools: { listChanged: true }, experimental: { 'tether/event': {} } },
      instructions: INSTRUCTIONS,
    }
  }

  /** @internal The verbs offered to beings. */
  tools(): Json[] {
    return this.opts.verbs.list('mcp', 'being').map(({ verb }) => ({ name: toolNameOf(verb), description: verb.description, inputSchema: verb.input, ...(verb.outputSchema ? { outputSchema: verb.outputSchema } : {}) }))
  }

  /** The one place that turns a verb named by an event into the tool a being calls; undefined when it is not offered to beings. */
  toolCallOf(open: { ns: string; verb: string; args: Record<string, unknown> }): BeingEvent['open'] {
    const entry = this.opts.verbs.list('mcp', 'being').find(({ verb }) => verb.ns === open.ns && verb.name === open.verb)
    return entry && { tool: toolNameOf(entry.verb), args: open.args }
  }

  /** @internal `tools/call`, with the being of the route as the caller. */
  async call(id: string, params: Json): Promise<Json> {
    const name = typeof params.name === 'string' ? params.name : ''
    const entry = this.opts.verbs.list('mcp', 'being').find(({ verb }) => toolNameOf(verb) === name)
    if (!entry) return { error: { code: -32602, message: `Unknown tool: ${name}` } }
    const args = params.arguments ?? {}
    if (!isPlainObject(args)) return { error: { code: -32602, message: 'arguments must be an object' } }
    const being = this.opts.registry.get(id)
    if (!being) return { result: { content: [{ type: 'text', text: `não existe o ser ${id}` }], isError: true } }
    const r = await this.opts.verbs.run(entry, beingCaller(being), args)
    return { result: toolResultOf(r, entry.verb.outputSchema !== undefined, entry.verb.textComplete === true) }
  }

  private verbsChanged(): void {
    const key = JSON.stringify(this.tools())
    if (key === this.toolsKey) return
    this.toolsKey = key
    for (const b of this.backends.values()) b.send('notifications/tools/list_changed')
  }
}

function eventMessage(stamp: EventStamp, event: BeingEvent): Json {
  return { jsonrpc: '2.0', method: BEING_EVENT, params: { id: stamp.id, at: new Date(stamp.at).toISOString(), ...event } }
}

/** One being's MCP server: the handshake and the tools. Its events do not pass here (they go on the stream, from the log). */
class BeingBackend implements McpBackend {
  private transport: McpTransport | undefined
  private readonly id: string
  private readonly owner: BeingServer
  constructor(id: string, owner: BeingServer) { this.id = id; this.owner = owner }

  async connect(t: McpTransport): Promise<void> {
    await this.close()
    this.transport = t
    t.onmessage = (raw) => {
      if (!isPlainObject(raw) || typeof raw.method !== 'string' || raw.id === undefined) return // notifications and answers: nothing to do
      const { id, method } = raw
      const reply = (body: Json): void => { void t.send({ jsonrpc: '2.0', id, ...body }) }
      const params = isPlainObject(raw.params) ? raw.params : {}
      if (method === 'initialize') reply({ result: this.owner.initializeResult(this.id, params.protocolVersion) })
      else if (method === 'ping') reply({ result: {} })
      else if (method === 'tools/list') reply({ result: { tools: this.owner.tools() } })
      else if (method === 'tools/call') void this.owner.call(this.id, params).then(reply, (e: unknown) => reply({ error: { code: -32603, message: reasonOf(e) } }))
      else reply({ error: { code: -32601, message: 'Method not found' } })
    }
    await t.start()
  }

  send(method: string): void { void this.transport?.send({ jsonrpc: '2.0', method }) }

  async close(): Promise<void> {
    const t = this.transport
    this.transport = undefined
    await t?.close()
  }
}
