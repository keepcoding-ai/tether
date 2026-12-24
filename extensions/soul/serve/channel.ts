// One connection to the `soul serve` channel: JSON-RPC 2.0 over WebSocket, `hello` first. The protocol lives in the soul-cli
// (src/operator/serve/channel.ts), which exports nothing, so its frames are written here. The server pings and node answers
// by itself, so there is no timer of ours: only one per request in flight.
import { SoulChatError } from './errors.ts'
import type { SoulServer } from './servers.ts'

const MAX_IN_FLIGHT = 64
/** Bytes waiting in the socket past which a new request is refused. */
const MAX_BUFFERED = 8 * 1024 * 1024

/** An event of the conversation exactly as the server sent it; `seq` grows by one per event of the session. */
export interface SoulEventEnvelope { sessionId: string; seq: number; event: unknown }

export interface ChannelHandlers {
  event(e: SoulEventEnvelope): void
  /** The server ended the session (`session/closed`). */
  sessionClosed(sessionId: string, reason: string): void
  /** The connection is gone; not called for a `close()` of ours. */
  closed(reason: string): void
}

interface Waiting {
  method: string
  timer: ReturnType<typeof setTimeout>
  resolve(v: unknown): void
  reject(e: Error): void
  onResult?: (v: unknown) => void
}

export class SoulChannel {
  /** Identifies the server's run: another one means its event numbers started over. */
  bootEpoch = ''
  private readonly ws: WebSocket
  private readonly h: ChannelHandlers
  private readonly timeoutMs: number
  private readonly waiting = new Map<number, Waiting>()
  private nextId = 0
  private over = false

  private constructor(ws: WebSocket, h: ChannelHandlers, timeoutMs: number) {
    this.ws = ws
    this.h = h
    this.timeoutMs = timeoutMs
  }

  /** Connects and says hello as `channelId`: a second connection with the same one takes the first one's place. */
  static async open(server: SoulServer, channelId: string, h: ChannelHandlers, timeoutMs: number): Promise<SoulChannel> {
    // The key goes in a header, never in the URL. (`headers` is node's own extension of the WebSocket constructor.)
    const ws = new WebSocket(`${server.origin.replace(/^http/, 'ws')}/api/v1/agentic/channel`, { headers: server.authorization() } as unknown as string[])
    const channel = new SoulChannel(ws, h, timeoutMs)
    await new Promise<void>((resolve, reject) => {
      const settled = new AbortController() // takes the three listeners off: past the opening, a close is `lost`'s to tell
      const fail = (why: string): void => { clearTimeout(timer); settled.abort(); channel.close(); reject(new SoulChatError('channel', `o soul serve não aceitou a conexão (${why})`)) }
      const timer = setTimeout(() => fail('sem resposta'), timeoutMs)
      ws.addEventListener('open', () => { clearTimeout(timer); settled.abort(); resolve() }, { signal: settled.signal })
      ws.addEventListener('error', () => fail('erro no socket'), { signal: settled.signal })
      ws.addEventListener('close', (e) => fail(`fechado, ${e.code}`), { signal: settled.signal })
    })
    ws.addEventListener('message', (m) => { if (typeof m.data === 'string') channel.receive(m.data) })
    ws.addEventListener('close', (e) => channel.lost(`socket fechado (${e.code}${e.reason ? ` ${e.reason}` : ''})`))
    try {
      const hello = await channel.call('hello', { protocolVersion: 1, client: { name: 'tether', version: '1' }, channelId }) as { bootEpoch?: unknown } | null
      channel.bootEpoch = String(hello?.bootEpoch ?? '')
      return channel
    } catch (e) {
      channel.close()
      throw e
    }
  }

  /** `onResult` runs before any later frame is read, so what it sets is in place for the events that follow the answer. */
  call(method: string, params: Record<string, unknown>, onResult?: (result: unknown) => void): Promise<unknown> {
    if (this.over || this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new SoulChatError('channel', 'sem conexão com o soul serve'))
    if (this.waiting.size >= MAX_IN_FLIGHT || this.ws.bufferedAmount > MAX_BUFFERED) return Promise.reject(new SoulChatError('busy', 'há pedidos demais esperando o soul serve'))
    return new Promise((resolve, reject) => {
      const id = ++this.nextId
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new SoulChatError('timeout', `o soul serve não respondeu a ${method}`)) }, this.timeoutMs)
      this.waiting.set(id, { method, timer, resolve, reject, ...(onResult ? { onResult } : {}) })
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    })
  }

  close(): void {
    this.end('conexão encerrada')
    this.ws.close()
  }

  private lost(reason: string): void {
    if (this.over) return
    this.end(reason)
    this.h.closed(reason)
  }

  private end(reason: string): void {
    this.over = true
    for (const w of this.waiting.values()) { clearTimeout(w.timer); w.reject(new SoulChatError('channel', `${w.method}: ${reason}`)) }
    this.waiting.clear()
  }

  private receive(data: string): void {
    if (this.over) return
    let f: { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code?: number; message?: string } }
    try { f = JSON.parse(data) } catch { return }
    if (!f || typeof f !== 'object') return
    if (f.method === undefined) {
      const w = f.id === undefined ? undefined : this.waiting.get(f.id)
      if (!w) return // answered after its timeout
      this.waiting.delete(f.id!)
      clearTimeout(w.timer)
      if (f.error) return w.reject(new SoulChatError('refused', f.error.message ?? `${w.method} recusado`, f.error.code))
      w.onResult?.(f.result)
      return w.resolve(f.result)
    }
    if (f.id !== undefined) { // the server asks hands of whoever lends them: this connection never does
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id: f.id, error: { code: -32601, message: 'this connection lends no hands' } }))
    } else if (f.method === 'session/event') this.h.event(f.params as unknown as SoulEventEnvelope)
    else if (f.method === 'session/closed') this.h.sessionClosed(String(f.params?.sessionId), String(f.params?.reason ?? ''))
  }
}
