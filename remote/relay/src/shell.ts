// The relay shell: an HTTP server whose only WebSocket routes are /v1/house and /v1/device, around the pure core.
// What lives here is what needs a socket: the upgrade (path, subprotocol, Origin, per-IP limits), `permessage-deflate`
// off, `maxPayload`, and the mapping of `ws` events to the core. TLS is not here: in production `wss://` ends at the
// proxy in front; `ws://` is for localhost only (fio-spec 0.3 rule 4).
import { readFileSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { WS_SUBPROTOCOL } from '../../../src/remote/constants.ts'
import type { Leg } from '../../../src/remote/frames.ts'
import { RelayCore, type Clock, type Conn, type RelayLog, type RelayStats, type Timers } from './core.ts'
import { RELAY_LIMITS, type RelayLimits } from './limits.ts'
import { clientAddr, inAnyCidr, ipKey, parseBansText, parseCidrList, parsePrefixesText, type Cidr } from './net.ts'

export interface RelayServerOptions {
  /** Port to listen on; 0 picks a free one. */
  port: number
  /** Interface to bind; `localhost` by default. */
  host?: string
  /** The relay's identity (11 Q6). Defaults to `localhost:<port>` once the port is known. */
  aud?: string
  /**
   * Origins allowed on the device leg (5.7). Undefined: no Origin check, for the bench and for tests only; a
   * production relay always passes the PWA list.
   */
  origins?: readonly string[]
  limits?: Partial<RelayLimits>
  /**
   * Proxies whose `X-Forwarded-For` is believed: CIDRs or bare addresses (IPv4 and IPv6). Only a socket that comes from
   * one of them has its client read from the header; with none, the header is never read. A malformed entry throws
   * before the port opens.
   */
  trustProxy?: readonly string[]
  /**
   * A trusted proxy means a relay published to the internet, and there an Origin list is required (O-4): without one
   * the start refuses, unless this says, explicitly, that any web page may open the device leg.
   */
  allowAnyOrigin?: boolean
  /**
   * The operator's ban file (one houseId per line). Read before the port opens, and a missing or unreadable file
   * throws; `reloadBans()` reads it again. Undefined: no file, `reloadBans()` does nothing.
   */
  bansFile?: string
  /**
   * The operator's file of refused prefixes (one CIDR per line, T8R-8): an upgrade from inside one of them gets 403
   * before anything else. Read before the port opens (missing or unreadable throws); `reloadPrefixes()` reads it again.
   */
  denyPrefixesFile?: string
  clock?: Clock
  timers?: Timers
  log?: RelayLog
}

/** What a reload of the ban file did. `kept` is true when the previous list stayed (no file, or one that could not be used); `size` is then 0. */
export interface BansReload { ok: boolean; kept: boolean; size: number; skipped: number }

export interface RelayServer {
  readonly port: number
  readonly aud: string
  readonly core: RelayCore
  /** Reads the ban file again and replaces the operator's list; on a missing or unreadable file the list stays. */
  reloadBans(): BansReload
  /** Reads the prefix file again and replaces the refused prefixes; on a missing or unreadable file the list stays. */
  reloadPrefixes(): BansReload
  stats(): RelayStats
  /** Closes every socket, empties the core and stops listening. */
  close(): Promise<void>
}

const PATHS: Record<string, Leg> = { '/v1/house': 'house', '/v1/device': 'device' }

/**
 * What a pending socket may send beyond `maxPreAuth`: the WebSocket header of its one frame (at most 14 bytes) and room
 * for a control frame (a close or a ping, at most 131 bytes each).
 */
const PRE_AUTH_SLACK = 512

/** A ban file bigger than this is not read: the core keeps `maxOperatorBans` ids (~65 bytes a line), the rest is noise. */
const MAX_BANS_FILE_BYTES = 8 * 1024 * 1024

type BansRead = { ok: true; ids: string[]; skipped: number } | { ok: false; reason: string }

function readBansFile(path: string): BansRead {
  const r = readSmall(path)
  if (!r.ok) return r
  const { ids, skipped } = parseBansText(r.text)
  return { ok: true, ids, skipped }
}

type PrefixesRead = { ok: true; cidrs: Cidr[]; skipped: number } | { ok: false; reason: string }

function readPrefixesFile(path: string): PrefixesRead {
  const r = readSmall(path)
  if (!r.ok) return r
  const { cidrs, skipped } = parsePrefixesText(r.text)
  return { ok: true, cidrs, skipped }
}

function readSmall(path: string): { ok: true; text: string } | { ok: false; reason: string } {
  try {
    if (statSync(path).size > MAX_BANS_FILE_BYTES) return { ok: false, reason: 'too-big' }
    return { ok: true, text: readFileSync(path, 'utf8') }
  } catch (e) {
    const code = (e as { code?: unknown }).code
    return { ok: false, reason: typeof code === 'string' ? code : 'unreadable' }
  }
}

export async function startRelay(o: RelayServerOptions): Promise<RelayServer> {
  const trusted = parseCidrList(o.trustProxy?.join(','))
  if (trusted.length > 0 && (o.origins?.length ?? 0) === 0 && !o.allowAnyOrigin) {
    throw new Error('com --trust-proxy, o relay é público e pede --origins (as origens do app); para aceitar qualquer origem mesmo assim, --allow-any-origin')
  }
  const bansFile = o.bansFile
  const firstBans = bansFile === undefined ? undefined : readBansFile(bansFile)
  if (firstBans && !firstBans.ok) throw new Error(`lista de banimento ilegível (${firstBans.reason})`)
  const prefixesFile = o.denyPrefixesFile
  const firstPrefixes = prefixesFile === undefined ? undefined : readPrefixesFile(prefixesFile)
  if (firstPrefixes && !firstPrefixes.ok) throw new Error(`lista de prefixos recusados ilegível (${firstPrefixes.reason})`)
  let denied: readonly Cidr[] = firstPrefixes?.ok ? firstPrefixes.cidrs : []
  const http: Server = createServer((req, res) => {
    // The orchestrator's health check. Nothing else is served over plain HTTP.
    if (req.method === 'GET' && req.url === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); return }
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(o.port, o.host ?? 'localhost', () => { http.off('error', reject); resolve() })
  })
  const address = http.address()
  const port = typeof address === 'object' && address ? address.port : o.port
  const aud = o.aud ?? `localhost:${port}`
  const limits = { ...RELAY_LIMITS, ...o.limits }
  const core = new RelayCore({ aud, limits, clock: o.clock, timers: o.timers, log: o.log })
  if (firstBans?.ok) {
    core.setBans(firstBans.ids)
    o.log?.('bans.loaded', { size: firstBans.ids.length, skipped: firstBans.skipped })
  }
  const reloadBans = (): BansReload => {
    if (bansFile === undefined) return { ok: false, kept: true, size: 0, skipped: 0 }
    const read = readBansFile(bansFile)
    if (!read.ok) {
      o.log?.('bans.reload-failed', { reason: read.reason })
      return { ok: false, kept: true, size: 0, skipped: 0 }
    }
    core.setBans(read.ids)
    o.log?.('bans.loaded', { size: read.ids.length, skipped: read.skipped })
    return { ok: true, kept: false, size: read.ids.length, skipped: read.skipped }
  }
  if (firstPrefixes?.ok) o.log?.('prefixes.loaded', { size: firstPrefixes.cidrs.length, skipped: firstPrefixes.skipped })
  const reloadPrefixes = (): BansReload => {
    if (prefixesFile === undefined) return { ok: false, kept: true, size: 0, skipped: 0 }
    const read = readPrefixesFile(prefixesFile)
    if (!read.ok) {
      o.log?.('prefixes.reload-failed', { reason: read.reason })
      return { ok: false, kept: true, size: 0, skipped: 0 }
    }
    denied = read.cidrs
    o.log?.('prefixes.loaded', { size: read.cidrs.length, skipped: read.skipped })
    return { ok: true, kept: false, size: read.cidrs.length, skipped: read.skipped }
  }
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: limits.maxOuter,
    clientTracking: false,
    handleProtocols: protocols => (protocols.has(WS_SUBPROTOCOL) ? WS_SUBPROTOCOL : false),
  })
  const sockets = new Set<WebSocket>()

  http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const leg = PATHS[new URL(req.url ?? '/', 'http://relay').pathname]
    // Behind a proxy every socket comes from the proxy: the client is read from the header it sets, and counted by
    // /64 for IPv6, so the per-IP limits of the core measure one subscriber and not the whole service.
    const addr = clientAddr(req.socket.remoteAddress, req.headers['x-forwarded-for'], trusted)
    const ip = ipKey(addr)
    if (!leg) return reject(socket, 404)
    // A prefix the operator refuses goes first, before any work: O(list), at most MAX_DENY_PREFIXES.
    if (addr && denied.length > 0 && inAnyCidr(addr, denied)) { o.log?.('limit.prefix', { leg }); core.noteRefusal(ip); return reject(socket, 403) }
    if (!offers(req, WS_SUBPROTOCOL)) return reject(socket, 400)
    if (leg === 'device' && o.origins && !o.origins.includes(String(req.headers.origin ?? ''))) return reject(socket, 403)
    // Who makes room under a full ceiling is found once, here, and handed to attach (T8S-2).
    const plan = core.plan(ip, leg)
    if (!plan) { o.log?.('limit.conns', { leg }); core.noteRefusal(ip); return reject(socket, 429) }
    wss.handleUpgrade(req, socket, head, ws => {
      sockets.add(ws)
      const conn: Conn = {
        send: frame => ws.send(frame, { binary: true }),
        buffered: () => ws.bufferedAmount,
        // A paused `ws` never reads the peer's close frame nor its FIN: it would linger until the 30 s close timer.
        close: code => { if (ws.isPaused) ws.resume(); ws.close(code) },
        // Destroys the socket, which emits 'close' whether it was being read or not.
        terminate: () => ws.terminate(),
        pause: () => ws.pause(),
        resume: () => ws.resume(),
      }
      const peer = core.attach(conn, leg, ip, plan)
      ws.on('close', () => { sockets.delete(ws); if (peer) core.closed(peer) })
      ws.on('error', () => ws.terminate())
      if (!peer) return
      // Before admission the one frame may be `maxPreAuth`, but `ws` would buffer up to `maxPayload` (MAX_OUTER) of a
      // frame that never ends, and the core sees a frame only once it is whole. So the bytes of a pending socket are
      // counted as they come, on the raw socket, and past the one frame it may send the socket goes (T8-3). Once the
      // peer is admitted or closed the meter takes itself off at the next chunk: an admitted socket costs nothing here.
      let received = head.length
      const cap = limits.maxPreAuth + PRE_AUTH_SLACK
      const meter = (chunk: Buffer): void => {
        if (!peer.pending) { socket.off('data', meter); return }
        received += chunk.length
        if (received <= cap) return
        socket.off('data', meter)
        o.log?.('frame.too-big', { leg, stage: 'pre-auth' })
        core.closed(peer)
        ws.terminate()
      }
      socket.on('data', meter)
      ws.on('message', (data, isBinary) => {
        // A defect in the core must cost one socket, never the process and every other house.
        try { core.message(peer, toBytes(data), isBinary) }
        catch (e) { o.log?.('core.error', { error: e instanceof Error ? e.name : 'unknown' }); core.closed(peer); ws.terminate() }
      })
    })
  })

  let closing: Promise<void> | undefined
  return {
    port, aud, core, reloadBans, reloadPrefixes,
    stats: () => core.stats(),
    close: () => (closing ??= (async () => {
      core.shutdown()
      for (const ws of sockets) ws.terminate()
      sockets.clear()
      wss.close()
      http.closeAllConnections()
      await new Promise<void>(resolve => http.close(() => resolve()))
    })()),
  }
}

function offers(req: IncomingMessage, protocol: string): boolean {
  const header = req.headers['sec-websocket-protocol']
  if (typeof header !== 'string') return false
  return header.split(',').some(p => p.trim() === protocol)
}

function reject(socket: Duplex, status: number): void {
  socket.end(`HTTP/1.1 ${status} ${status === 429 ? 'Too Many Requests' : 'Refused'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy())
}

function toBytes(data: Buffer | ArrayBuffer | Buffer[]): Uint8Array {
  if (Array.isArray(data)) return Buffer.concat(data)
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  return data
}
