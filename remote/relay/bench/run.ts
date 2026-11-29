// Load bench of the relay: houses that authenticate, devices admitted by D_ADMIT with valid tickets, frames both ways
// with a timestamp in the body, and a steady come-and-go of devices and houses. The relay runs in a child process
// (`relay-child.ts`) so that its memory is measured alone; every client lives here. Each sample asks the child for a
// post-GC `heapUsed`, its RSS and `stats()`; the end writes a JSON report and a verdict, and exits non-zero on a fail.
//
//   node remote/relay/bench/run.ts [--houses 20] [--devices 5] [--minutes 1] [--churn 0.1] [--house-churn 0.02]
//     [--rate 2] [--bytes 256] [--ramp 200] [--nat 1] [--sample-s N] [--rss-max-mb 512] [--p99-max-ms 250] [--out F]
//     [--heap-diff]
//
// The bench is an honest load: every frame is inside the relay's limits. A violation, a ban or a route the relay drops
// is therefore a finding about the limits, not noise to raise them away.
import { fork, type ChildProcess } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { decodeOuter, encodeOuter, randomBytes, toHex, WS_SUBPROTOCOL, MAX_INNER, type OuterFrame } from '../../../src/remote/index.ts'
import type { RelayStats } from '../src/core.ts'
import { RELAY_LIMITS, type RelayLimits } from '../src/limits.ts'
import { limitEnvName } from '../src/net.ts'
import { deviceAdmit, houseAuth, makeDevice, makeHome, type Device, type Home } from '../test/fixtures.ts'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../..')

// ---------------------------------------------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------------------------------------------

interface Options {
  houses: number
  devices: number
  minutes: number
  /** Fraction of the devices that leave and come back, per minute. */
  churn: number
  /** Fraction of the houses that leave and come back, per minute (their devices drop with them). */
  houseChurn: number
  /** Frames per second per route, in each direction. */
  rate: number
  /** Size of the inner frame (the routed body). */
  bytes: number
  /** New sockets per second, at most: the ramp and every reconnection go through it. */
  ramp: number
  /** Devices behind one address (a NAT). 1: each device has its own. */
  nat: number
  sampleS: number
  rssMaxMb: number
  p99MaxMs: number
  out: string
  /** Two heap snapshots of the relay, after the warmup and at the end of the load, next to the report. */
  heapDiff: boolean
}

const DEFAULT_OUT_DIR = process.env.RELAY_BENCH_OUT_DIR ?? join(tmpdir(), 'tether-relay-bench')

function parseArgs(argv: readonly string[]): Options {
  const raw = new Map<string, string>()
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (!a.startsWith('--')) throw new Error(`argumento inesperado: ${a}`)
    if (a === '--heap-diff') { raw.set('heap-diff', 'sim'); continue }
    const v = argv[i + 1]
    if (v === undefined || v.startsWith('--')) throw new Error(`${a} pede um valor`)
    raw.set(a.slice(2), v)
    i++
  }
  const known = ['houses', 'devices', 'minutes', 'churn', 'house-churn', 'rate', 'bytes', 'ramp', 'nat', 'sample-s', 'rss-max-mb', 'p99-max-ms', 'out', 'heap-diff']
  for (const k of raw.keys()) if (!known.includes(k)) throw new Error(`flag desconhecida: --${k}`)
  const num = (k: string, d: number, ok: (n: number) => boolean, what: string): number => {
    const s = raw.get(k)
    if (s === undefined) return d
    const n = Number(s)
    if (!Number.isFinite(n) || !ok(n)) throw new Error(`--${k} ${what}`)
    return n
  }
  const int = (n: number): boolean => Number.isInteger(n)
  const minutes = num('minutes', 1, n => n > 0, 'pede minutos > 0')
  const o: Options = {
    houses: num('houses', 20, n => int(n) && n >= 1, 'pede um inteiro >= 1'),
    devices: num('devices', 5, n => int(n) && n >= 0 && n <= 32, 'pede um inteiro de 0 a 32 (ROUTES_PER_HOUSE)'),
    minutes,
    churn: num('churn', 0.1, n => n >= 0 && n <= 10, 'pede uma fração por minuto, de 0 a 10'),
    houseChurn: num('house-churn', 0.02, n => n >= 0 && n <= 10, 'pede uma fração por minuto, de 0 a 10'),
    // Below one frame a minute a route would fall to the relay's idle close (90 s) between two frames.
    rate: num('rate', 2, n => n >= 1 / 60, 'pede quadros por segundo >= 1/60 (abaixo disso a rota cai por ociosidade)'),
    bytes: num('bytes', 256, n => int(n) && n >= 12 && n <= MAX_INNER, `pede bytes de 12 a ${MAX_INNER}`),
    ramp: num('ramp', 200, n => n > 0, 'pede sockets por segundo > 0'),
    nat: num('nat', 1, n => int(n) && n >= 1, 'pede um inteiro >= 1'),
    sampleS: num('sample-s', Math.min(30, Math.max(5, Math.round(minutes))), n => n >= 1, 'pede segundos >= 1'),
    rssMaxMb: num('rss-max-mb', 512, n => n > 0, 'pede MB > 0'),
    p99MaxMs: num('p99-max-ms', 250, n => n > 0, 'pede ms > 0'),
    out: raw.get('out') ?? join(DEFAULT_OUT_DIR, `relay-bench-${new Date().toISOString().replace(/[:.]/g, '-')}.json`),
    heapDiff: raw.has('heap-diff'),
  }
  const out = resolve(o.out)
  const rel = relative(repoRoot, out)
  if (!rel.startsWith('..') && !isAbsolute(rel)) throw new Error('--out não pode ficar dentro do repositório')
  o.out = out
  return o
}

// ---------------------------------------------------------------------------------------------------------------
// Latency histogram: log buckets of 2% from 10 µs, so a percentile is within 2% and memory is constant
// ---------------------------------------------------------------------------------------------------------------

const H_BASE = 0.01
const H_STEP = Math.log(1.02)
const H_SIZE = 800

class Hist {
  readonly counts = new Float64Array(H_SIZE)
  n = 0
  max = 0
  add(ms: number): void {
    const i = ms <= H_BASE ? 0 : Math.min(H_SIZE - 1, Math.ceil(Math.log(ms / H_BASE) / H_STEP))
    this.counts[i]!++
    this.n++
    if (ms > this.max) this.max = ms
  }
  /** Upper edge of the bucket that holds the p-quantile. */
  pct(p: number): number {
    if (this.n === 0) return 0
    const target = p * this.n
    let acc = 0
    for (let i = 0; i < H_SIZE; i++) {
      acc += this.counts[i]!
      if (acc >= target) return Math.min(this.max, H_BASE * Math.exp(i * H_STEP))
    }
    return this.max
  }
  summary(): { n: number; p50: number; p95: number; p99: number; max: number } {
    const r = (x: number): number => Math.round(x * 1000) / 1000
    return { n: this.n, p50: r(this.pct(0.5)), p95: r(this.pct(0.95)), p99: r(this.pct(0.99)), max: r(this.max) }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The child process
// ---------------------------------------------------------------------------------------------------------------

interface Sample {
  gcMs: number
  memory: NodeJS.MemoryUsage
  /** Bytes used per V8 heap space (`old_space`, `code_space`, ...). */
  spaces: Record<string, number>
  cpu: NodeJS.CpuUsage
  stats: RelayStats
  counts: Record<string, number>
}

class RelayProcess {
  readonly child: ChildProcess
  port = 0
  aud = ''
  pid = 0
  exited: Promise<number | null>
  #next = 1
  readonly #waiting = new Map<number, (m: unknown) => void>()

  constructor(config: { env: Record<string, string>; trustProxy: string[] }) {
    this.child = fork(join(here, 'relay-child.ts'), [JSON.stringify({ trustProxy: config.trustProxy })], {
      execArgv: ['--expose-gc'],
      env: { ...process.env, ...config.env },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    })
    this.exited = new Promise(r => this.child.once('exit', code => r(code)))
    this.child.on('message', (m: { id?: number }) => {
      const w = m.id === undefined ? undefined : this.#waiting.get(m.id)
      if (w && m.id !== undefined) { this.#waiting.delete(m.id); w(m) }
    })
  }

  ready(): Promise<void> {
    return new Promise((resolveReady, reject) => {
      const onMsg = (m: { type?: string; port?: number; aud?: string; pid?: number }): void => {
        if (m.type !== 'ready') return
        this.child.off('message', onMsg)
        this.port = m.port!
        this.aud = m.aud!
        this.pid = m.pid!
        resolveReady()
      }
      this.child.on('message', onMsg)
      void this.exited.then(code => reject(new Error(`o relay saiu antes de abrir a porta (código ${code})`)))
    })
  }

  #ask<T>(type: 'sample' | 'stop' | 'snapshot', ms: number, extra: Record<string, unknown> = {}): Promise<T> {
    const id = this.#next++
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.#waiting.delete(id); rej(new Error(`o relay não respondeu a ${type} em ${ms} ms`)) }, ms)
      this.#waiting.set(id, m => { clearTimeout(t); res(m as T) })
      this.child.send({ id, type, ...extra })
    })
  }

  sample(): Promise<Sample> { return this.#ask<Sample>('sample', 60_000) }

  /** A V8 heap snapshot of the relay, written by the child to `path`. */
  snapshot(path: string): Promise<{ file: string; ms: number }> { return this.#ask('snapshot', 300_000, { path }) }

  /** Asks the relay to close and waits for the process to end; kills it (it is ours) if it does not in 15 s. */
  async stop(): Promise<number | null> {
    if (this.child.exitCode !== null) return this.child.exitCode
    try { await this.#ask('stop', 15_000) } catch { /* waited on below */ }
    const timeout = new Promise<'timeout'>(r => setTimeout(() => r('timeout'), 15_000).unref())
    const code = await Promise.race([this.exited, timeout])
    if (code !== 'timeout') return code
    this.child.kill()
    return await this.exited
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Simulated houses, devices and routes
// ---------------------------------------------------------------------------------------------------------------

/** One direction of one route. `seq` of the next frame sent; `next` is the seq the receiver expects. */
interface Dir { sent: number; recv: number; next: number; gap: number; credit: number }

/** One admission of one device: from R_HELLO until both ends saw it end. */
interface Route {
  id: number
  readonly device: Dev
  readonly d2h: Dir
  readonly h2d: Dir
  /** The house got ROUTE_OPEN; the device got R_OK. Each end sends only once it knows the route. */
  atHouse: boolean
  atDevice: boolean
  /** The bench is closing this route: neither end sends any more. */
  draining: boolean
  /** The bench meant this route to end (a churn, a house that left, the end of the run). */
  planned: boolean
  deviceGone: boolean
  houseGone: boolean
  done: boolean
}

type HouseState = 'off' | 'queued' | 'connecting' | 'online'
type DevState = 'off' | 'queued' | 'waiting' | 'connecting' | 'online'

interface House {
  readonly idx: number
  readonly home: Home
  readonly ip: string
  readonly devices: Dev[]
  readonly byTicket: Map<string, Dev>
  readonly routes: Map<number, Route>
  ws: WebSocket | undefined
  state: HouseState
  handshaking: boolean
  leaving: boolean
  authTimer: ReturnType<typeof setTimeout> | undefined
  lastPing: number
}

interface Dev {
  readonly idx: number
  readonly house: House
  readonly dev: Device
  readonly ip: string
  ws: WebSocket | undefined
  state: DevState
  handshaking: boolean
  leaving: boolean
  refused: boolean
  authTimer: ReturnType<typeof setTimeout> | undefined
  route: Route | undefined
}

const newDir = (): Dir => ({ sent: 0, recv: 0, next: 0, gap: 0, credit: Math.random() })

function ipOf(range: number, n: number): string {
  return `${range}.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`
}

/** Counters with a small, fixed set of keys. */
const bump = (m: Record<string, number>, k: string | number, by = 1): void => { m[k] = (m[k] ?? 0) + by }

// ---------------------------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------------------------

/**
 * The limits the relay of the bench starts with, beyond the defaults: only what the shape of the load needs, so that
 * every other limit judges an honest load as it would in production. Each house comes from an address of its own and
 * the devices from one address per `--nat` of them (`X-Forwarded-For` from a trusted loopback), so the per-IP limits
 * only bite when `--nat` puts more devices behind one address than they allow, and the process-wide budgets only when
 * the bench holds more sockets, or opens them faster, than they allow. Passed to the child as `RELAY_LIMIT_*` in its
 * environment, through the same ranges the operator's variables go through; the report says which.
 */
function benchLimits(o: Options, totalSockets: number): Partial<RelayLimits> {
  const l: Partial<RelayLimits> = {}
  const raise = (k: keyof RelayLimits, need: number): void => { if (need > RELAY_LIMITS[k]) l[k] = need }
  raise('maxConns', Math.ceil(totalSockets * 1.25))
  // Behind one NAT every device of it may be connected, and all of them may be handshaking at once.
  // The bench's clients are IPv4: their ceiling of connections is connsPerIp4.
  raise('connsPerIp4', o.nat)
  raise('pendingPerIp', o.nat)
  // Three verifications per socket an address may hold per minute, as the default is sized.
  raise('verifiesPerIpPerMinute', 3 * o.nat)
  // A key must not be allowed more than its /48 (the start checks it): the /48 ceilings follow, though the bench is IPv4.
  raise('pendingPer48', o.nat)
  raise('verifiesPer48PerMinute', 3 * o.nat)
  // The ramp and every reconnection go through `--ramp` new sockets a second, each one verification, at most
  // MAX_HANDSHAKES of them pending at once.
  raise('verifiesPerSecond', 2 * o.ramp)
  raise('maxPending', 2 * MAX_HANDSHAKES)
  return l
}

/** The relay trusts the loopback as its proxy, and the bench sets `X-Forwarded-For` to a synthetic client per socket. */
const TRUST_PROXY = ['::1', '127.0.0.0/8']
const AUTH_TIMEOUT_MS = 15_000
const DRAIN_MS = 300
const END_DRAIN_MS = 2_000
const TICK_MS = 50
const HOUSE_PING_MS = 20_000
/** Above this many bytes waiting in a client socket the bench skips a frame: it is the bench that cannot keep up. */
const CLIENT_BACKLOG = 1024 * 1024
const MAX_HANDSHAKES = 256
/**
 * Least span of post-warmup samples for a slope to fail a run: shorter runs come out `plano` or `inconclusivo`, unless
 * the heap grew past HEAP_GROWTH_MAX.
 */
const MIN_SPAN_MIN = 15
/** Growth over the window, as a fraction of the mean heap, that fails a run in any window. */
const HEAP_GROWTH_MAX = 0.1
/** Bytes of heap a device coming and going may leave behind before it weighs at scale. Shown, not judged. */
const BYTES_PER_ENTRY_MAX = 64

const rand = (a: number, b: number): number => a + Math.random() * (b - a)
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const mb = (b: number): number => Math.round(b / 1024 / 1024 * 10) / 10

async function main(): Promise<number> {
  const o = parseArgs(process.argv.slice(2))
  const totalSockets = o.houses * (1 + o.devices)
  const limits = benchLimits(o, totalSockets)
  const env = Object.fromEntries(Object.entries(limits).map(([k, v]) => [limitEnvName(k), String(v)]))

  process.stdout.write(`bancada do relay: ${o.houses} casas × ${o.devices} aparelhos (${totalSockets} sockets), ${o.minutes} min, ` +
    `entra e sai ${o.churn}/min (casas ${o.houseChurn}/min), ${o.rate} quadros/s por rota e sentido de ${o.bytes} bytes\n`)
  if (Object.keys(env).length > 0) {
    process.stdout.write(`limites do relay da bancada (só no filho, pelo ambiente): ${Object.entries(env).map(([k, v]) => `${k}=${v}`).join(' ')}\n`)
  }

  const relay = new RelayProcess({ env, trustProxy: TRUST_PROXY })
  await relay.ready()
  const sim: Sim = { houses: [], devices: [], stopping: false, ticker: undefined, loop: monitorEventLoopDelay({ resolution: 10 }) }
  try {
    return await load(o, relay, sim, env, totalSockets)
  } finally {
    // Clients first, then the relay, so that nothing the bench started is left running.
    sim.stopping = true
    if (sim.ticker) clearInterval(sim.ticker)
    sim.loop.disable()
    const sockets = [...sim.houses.map(h => h.ws), ...sim.devices.map(d => d.ws)].filter((w): w is WebSocket => w !== undefined)
    for (const ws of sockets) ws.close(1000)
    const deadline = performance.now() + 5_000
    while (performance.now() < deadline && sockets.some(ws => ws.readyState !== WebSocket.CLOSED)) await sleep(50)
    for (const ws of sockets) if (ws.readyState !== WebSocket.CLOSED) ws.terminate()
    const code = await relay.stop()
    process.stdout.write(`relay (PID ${relay.pid}) encerrado com código ${code}\n`)
  }
}

/** What the shutdown in `main` needs from a run, whatever point it reached. */
interface Sim {
  readonly houses: House[]
  readonly devices: Dev[]
  stopping: boolean
  ticker: ReturnType<typeof setInterval> | undefined
  readonly loop: ReturnType<typeof monitorEventLoopDelay>
}

async function load(o: Options, relay: RelayProcess, sim: Sim, limitEnv: Record<string, string>, totalSockets: number): Promise<number> {
  const aud = relay.aud
  const url = (leg: string): string => `ws://localhost:${relay.port}/v1/${leg}`
  const { houses, devices, loop } = sim

  // ---- Keys: every house and every device, made before the load starts -----------------------------------------
  for (let h = 0; h < o.houses; h++) {
    const home = await makeHome()
    const house: House = {
      idx: h, home, ip: ipOf(10, h + 1), devices: [], byTicket: new Map(), routes: new Map(),
      ws: undefined, state: 'off', handshaking: false, leaving: false, authTimer: undefined, lastPing: 0,
    }
    for (let d = 0; d < o.devices; d++) {
      const g = devices.length
      const dev: Dev = {
        idx: g, house, dev: await makeDevice(home, aud), ip: ipOf(11, Math.floor(g / o.nat) + 1),
        ws: undefined, state: 'off', handshaking: false, leaving: false, refused: false, authTimer: undefined, route: undefined,
      }
      house.devices.push(dev)
      house.byTicket.set(toHex(dev.dev.ticketId), dev)
      devices.push(dev)
    }
    houses.push(house)
  }

  // ---- Counters -------------------------------------------------------------------------------------------------
  const c = {
    framesSent: 0, framesRecv: 0, gapLost: 0, reordered: 0,
    /** Frames still in flight on a route the bench closed on purpose (after DRAIN_MS): a bench artefact. */
    inFlightPlanned: 0,
    /** Frames never delivered on a route the bench did not close. */
    lostUnplanned: 0,
    /** Frames not delivered by the end of the run, after END_DRAIN_MS with no traffic. */
    lostAtEnd: 0,
    routesOpened: 0, routesPlanned: 0, routesUnplanned: 0,
    houseAuthOk: 0, houseAuthFail: 0, admitOk: 0, admitFail: 0, authTimeouts: 0,
    benchSkipped: 0, decodeErrors: 0, unknownRoute: 0, orphanRouteOpen: 0,
    deviceLeaves: 0, houseLeaves: 0,
    upgradeRefused: {} as Record<string, number>,
    deviceUnplannedClose: {} as Record<string, number>,
    houseUnplannedClose: {} as Record<string, number>,
    notices: {} as Record<string, number>,
  }
  const histAll = new Hist()
  const histClean = new Hist()
  let histInterval = new Hist()
  /** Forced GCs of the relay: frames that crossed one go to `histAll` only. */
  const gcWindows: { from: number; to: number }[] = []
  let gcOpenSince: number | undefined
  const crossedGc = (sentAt: number, now: number): boolean => {
    if (gcOpenSince !== undefined && now >= gcOpenSince) return true
    for (let i = gcWindows.length - 1; i >= 0 && i >= gcWindows.length - 4; i--) {
      const w = gcWindows[i]!
      if (w.from < now && w.to > sentAt) return true
    }
    return false
  }

  let sending = true
  const live = new Set<Route>()

  // ---- Frames -----------------------------------------------------------------------------------------------------
  const body = (d: Dir): Uint8Array<ArrayBuffer> => {
    const inner = new Uint8Array(o.bytes)
    const v = new DataView(inner.buffer)
    v.setUint32(0, d.sent >>> 0)
    v.setFloat64(4, performance.now())
    d.sent++
    c.framesSent++
    return inner
  }
  const received = (d: Dir, inner: Uint8Array): void => {
    const now = performance.now()
    const v = new DataView(inner.buffer, inner.byteOffset, inner.byteLength)
    const seq = v.getUint32(0)
    const sentAt = v.getFloat64(4)
    if (seq >= d.next) { d.gap += seq - d.next; c.gapLost += seq - d.next; d.next = seq + 1 } else c.reordered++
    d.recv++
    c.framesRecv++
    const ms = now - sentAt
    histAll.add(ms)
    histInterval.add(ms)
    if (!crossedGc(sentAt, now)) histClean.add(ms)
  }

  const finalize = (r: Route, end = false): void => {
    if (r.done) return
    if (!end && !(r.deviceGone && r.houseGone)) return
    r.done = true
    live.delete(r)
    for (const d of [r.d2h, r.h2d]) {
      const tail = d.sent - d.recv - d.gap
      if (tail <= 0) continue
      if (end) c.lostAtEnd += tail
      else if (r.planned) c.inFlightPlanned += tail
      else c.lostUnplanned += tail
    }
    if (!r.atDevice && !r.atHouse) return
    if (end || r.planned) c.routesPlanned++
    else c.routesUnplanned++
  }

  // ---- Connection queue: the ramp and every reconnection, at most `ramp` sockets a second -------------------------
  const queue: (() => void)[] = []
  let handshakes = 0
  let tokens = 0
  const enqueue = (job: () => void): void => { queue.push(job) }
  const later = (ms: number, fn: () => void): void => { setTimeout(() => { if (!sim.stopping) fn() }, ms) }

  const openWs = (leg: 'house' | 'device', ip: string): WebSocket => new WebSocket(url(leg), [WS_SUBPROTOCOL], {
    perMessageDeflate: false, handshakeTimeout: AUTH_TIMEOUT_MS, headers: { 'x-forwarded-for': ip },
  })
  const refusedStatus = (e: Error): void => {
    const m = /Unexpected server response: (\d+)/.exec(e.message)
    if (m) bump(c.upgradeRefused, m[1]!)
  }

  // ---- Houses -----------------------------------------------------------------------------------------------------
  const queueHouse = (h: House): void => { h.state = 'queued'; enqueue(() => connectHouse(h)) }

  function connectHouse(h: House): void {
    h.state = 'connecting'
    h.leaving = false
    h.handshaking = true
    handshakes++
    const ws = openWs('house', h.ip)
    h.ws = ws
    h.authTimer = setTimeout(() => { c.authTimeouts++; ws.terminate() }, AUTH_TIMEOUT_MS)
    ws.on('error', refusedStatus)
    ws.on('message', (data: Buffer) => onHouseFrame(h, ws, data))
    ws.on('close', code => onHouseClose(h, ws, code))
  }

  const houseHandshakeDone = (h: House): void => {
    if (!h.handshaking) return
    h.handshaking = false
    handshakes--
    clearTimeout(h.authTimer)
  }

  function onHouseFrame(h: House, ws: WebSocket, data: Uint8Array): void {
    let f: OuterFrame
    try { f = decodeOuter('house', 'relay', data) } catch { c.decodeErrors++; return }
    switch (f.type) {
      case 'R_CHALLENGE':
        void houseAuth(h.home, f.r, aud).then(b => { if (ws.readyState === WebSocket.OPEN) ws.send(b) })
        return
      case 'R_AUTH_OK':
        houseHandshakeDone(h)
        c.houseAuthOk++
        h.state = 'online'
        h.lastPing = performance.now()
        for (const d of h.devices) if (d.state === 'waiting' || d.state === 'off') { d.state = 'queued'; later(rand(100, 1500), () => queueDevice(d)) }
        return
      case 'R_AUTH_FAIL':
        houseHandshakeDone(h)
        c.houseAuthFail++
        return
      case 'ROUTE_OPEN': {
        const d = h.byTicket.get(toHex(f.hint))
        const r = d?.route
        if (!r || r.atHouse || r.done) { c.orphanRouteOpen++; return }
        r.id = f.routeId
        r.atHouse = true
        h.routes.set(f.routeId, r)
        c.routesOpened++
        return
      }
      case 'ROUTE_DATA': {
        const r = h.routes.get(f.routeId)
        if (!r) { c.unknownRoute++; return }
        received(r.d2h, f.inner)
        return
      }
      case 'ROUTE_CLOSE': {
        const r = h.routes.get(f.routeId)
        if (!r) return
        h.routes.delete(f.routeId)
        r.houseGone = true
        finalize(r)
        return
      }
      case 'LINK_PING':
        ws.send(encodeOuter({ type: 'LINK_PONG', echo: f.echo }))
        return
      case 'R_NOTICE':
        bump(c.notices, f.code)
        return
      default:
        return
    }
  }

  function onHouseClose(h: House, ws: WebSocket, code: number): void {
    if (h.ws !== ws) return
    houseHandshakeDone(h)
    h.ws = undefined
    const planned = h.leaving || sim.stopping
    if (!planned) bump(c.houseUnplannedClose, code)
    for (const d of h.devices) {
      const r = d.route
      if (!r || r.done) continue
      r.houseGone = true
      if (planned) r.planned = true
      finalize(r)
    }
    h.routes.clear()
    h.state = 'off'
    if (sim.stopping) return
    later(planned ? rand(1000, 5000) : rand(1000, 3000), () => queueHouse(h))
  }

  function houseLeave(h: House): void {
    if (h.state !== 'online' || !h.ws) return
    c.houseLeaves++
    h.leaving = true
    for (const d of h.devices) if (d.route && !d.route.done) { d.route.draining = true; d.route.planned = true }
    const ws = h.ws
    setTimeout(() => ws.close(1000), DRAIN_MS)
  }

  // ---- Devices ----------------------------------------------------------------------------------------------------
  function queueDevice(d: Dev): void {
    if (d.house.state !== 'online') { d.state = 'waiting'; return }
    d.state = 'queued'
    enqueue(() => connectDevice(d))
  }

  function connectDevice(d: Dev): void {
    if (d.house.state !== 'online') { d.state = 'waiting'; return }
    d.state = 'connecting'
    d.leaving = false
    d.refused = false
    d.handshaking = true
    handshakes++
    const ws = openWs('device', d.ip)
    d.ws = ws
    d.authTimer = setTimeout(() => { c.authTimeouts++; ws.terminate() }, AUTH_TIMEOUT_MS)
    ws.on('error', refusedStatus)
    ws.on('message', (data: Buffer) => onDeviceFrame(d, ws, data))
    ws.on('close', code => onDeviceClose(d, ws, code))
  }

  const deviceHandshakeDone = (d: Dev): void => {
    if (!d.handshaking) return
    d.handshaking = false
    handshakes--
    clearTimeout(d.authTimer)
  }

  function onDeviceFrame(d: Dev, ws: WebSocket, data: Uint8Array): void {
    let f: OuterFrame
    try { f = decodeOuter('device', 'relay', data) } catch { c.decodeErrors++; return }
    switch (f.type) {
      case 'R_HELLO': {
        const r: Route = {
          id: 0, device: d, d2h: newDir(), h2d: newDir(), atHouse: false, atDevice: false,
          draining: false, planned: false, deviceGone: false, houseGone: false, done: false,
        }
        d.route = r
        live.add(r)
        void deviceAdmit(d.dev, f.nR, aud).then(b => { if (ws.readyState === WebSocket.OPEN) ws.send(b) })
        return
      }
      case 'R_OK':
        deviceHandshakeDone(d)
        c.admitOk++
        if (d.route) d.route.atDevice = true
        d.state = 'online'
        return
      case 'R_FAIL':
        deviceHandshakeDone(d)
        c.admitFail++
        d.refused = true
        return
      case 'DATA':
        if (d.route?.atDevice) received(d.route.h2d, f.inner)
        return
      default:
        return
    }
  }

  function onDeviceClose(d: Dev, ws: WebSocket, code: number): void {
    if (d.ws !== ws) return
    deviceHandshakeDone(d)
    d.ws = undefined
    const planned = d.leaving || d.house.leaving || sim.stopping
    if (!planned && !d.refused) bump(c.deviceUnplannedClose, code)
    const r = d.route
    if (r && !r.done) {
      r.deviceGone = true
      if (planned) r.planned = true
      // A route the relay never opened has no traffic and no ROUTE_CLOSE to wait for.
      if (!r.atDevice && !r.atHouse && !planned) r.houseGone = true
      finalize(r)
    }
    if (sim.stopping) { d.state = 'off'; return }
    if (d.house.state === 'online' && !d.house.leaving) {
      d.state = 'queued'
      later(d.refused ? rand(2000, 5000) : rand(500, 3000), () => queueDevice(d))
    } else {
      d.state = 'waiting'
    }
  }

  function deviceLeave(d: Dev): void {
    if (d.state !== 'online' || !d.ws || !d.route) return
    c.deviceLeaves++
    d.leaving = true
    d.route.draining = true
    d.route.planned = true
    const ws = d.ws
    setTimeout(() => ws.close(1000), DRAIN_MS)
  }

  // ---- The tick: the connection queue, the traffic of every route, the come-and-go ---------------------------------
  let last = performance.now()
  let churnOn = false
  const tick = (): void => {
    const now = performance.now()
    const dt = (now - last) / 1000
    last = now
    tokens = Math.min(o.ramp, tokens + o.ramp * dt)
    while (queue.length > 0 && tokens >= 1 && handshakes < MAX_HANDSHAKES) { tokens--; queue.shift()!() }
    const pDevice = churnOn ? o.churn / 60 * dt : 0
    const pHouse = churnOn ? o.houseChurn / 60 * dt : 0
    for (const h of houses) {
      if (h.state !== 'online' || !h.ws) continue
      const hws = h.ws
      if (pHouse > 0 && !h.leaving && Math.random() < pHouse) { houseLeave(h); continue }
      if (now - h.lastPing > HOUSE_PING_MS && !h.leaving) { h.lastPing = now; hws.send(encodeOuter({ type: 'LINK_PING', echo: randomBytes(8) })) }
      for (const d of h.devices) {
        const r = d.route
        if (d.state !== 'online' || !d.ws || !r || r.draining || r.done) continue
        if (pDevice > 0 && Math.random() < pDevice) { deviceLeave(d); continue }
        if (!sending) continue
        const dws = d.ws
        r.d2h.credit += o.rate * dt
        while (r.d2h.credit >= 1) {
          r.d2h.credit--
          if (dws.bufferedAmount > CLIENT_BACKLOG) { c.benchSkipped++; continue }
          dws.send(encodeOuter({ type: 'DATA', inner: body(r.d2h) }))
        }
        if (!r.atHouse) continue
        r.h2d.credit += o.rate * dt
        while (r.h2d.credit >= 1) {
          r.h2d.credit--
          if (hws.bufferedAmount > CLIENT_BACKLOG) { c.benchSkipped++; continue }
          hws.send(encodeOuter({ type: 'ROUTE_DATA', routeId: r.id, inner: body(r.h2d) }))
        }
      }
    }
  }
  sim.ticker = setInterval(tick, TICK_MS)

  // ---- Samples --------------------------------------------------------------------------------------------------
  loop.enable()
  const t0 = performance.now()
  const elapsedS = (): number => Math.round((performance.now() - t0) / 100) / 10
  type Phase = 'rampa' | 'carga' | 'dreno'
  const samples: Record<string, unknown>[] = []
  const heapPoints: { tMin: number; heap: number; code: number }[] = []
  let rssMax = 0
  let steadyAt = 0
  const countOnline = (): { houses: number; devices: number } => ({
    houses: houses.filter(h => h.state === 'online').length,
    devices: devices.filter(d => d.state === 'online').length,
  })

  const takeSample = async (phase: Phase): Promise<Sample> => {
    const from = performance.now()
    gcOpenSince = from
    const s = await relay.sample()
    gcWindows.push({ from, to: performance.now() })
    if (gcWindows.length > 64) gcWindows.splice(0, gcWindows.length - 8)
    gcOpenSince = undefined
    if (s.memory.rss > rssMax) rssMax = s.memory.rss
    const on = countOnline()
    const lat = histInterval.summary()
    histInterval = new Hist()
    const benchMem = process.memoryUsage()
    const t = elapsedS()
    const record = {
      t, phase, gcMs: Math.round(s.gcMs * 10) / 10,
      relay: { heapUsed: s.memory.heapUsed, rss: s.memory.rss, external: s.memory.external, arrayBuffers: s.memory.arrayBuffers, cpuUserMs: Math.round(s.cpu.user / 1000), cpuSystemMs: Math.round(s.cpu.system / 1000) },
      heapSpaces: s.spaces, stats: s.stats, relayLog: s.counts,
      online: on,
      repasse: lat,
      frames: { sent: c.framesSent, recv: c.framesRecv },
      bench: { rss: benchMem.rss, heapUsed: benchMem.heapUsed, loopP99Ms: Math.round(loop.percentile(99) / 1e4) / 100 },
    }
    loop.reset()
    samples.push(record)
    if (phase === 'carga') heapPoints.push({ tMin: (performance.now() - steadyAt) / 60_000, heap: s.memory.heapUsed, code: codeBytes(s.spaces) })
    process.stdout.write(`[${String(Math.round(t)).padStart(5)}s ${phase.padEnd(5)}] relay: heap pós-GC ${mb(s.memory.heapUsed)} MB, RSS ${mb(s.memory.rss)} MB, ` +
      `GC ${record.gcMs} ms · casas ${on.houses}/${o.houses} · aparelhos ${on.devices}/${devices.length} · rotas ${s.stats.routes} · ` +
      `repasse p99 ${lat.p99} ms (n ${lat.n}) · violações ${s.stats.violations} · banidas ${s.stats.banned} · ` +
      `bancada RSS ${mb(benchMem.rss)} MB, atraso do laço p99 ${record.bench.loopP99Ms} ms\n`)
    return s
  }

  // ---- Heap snapshots (--heap-diff): written by the relay, next to the report ------------------------------------
  const snapshots: { at: number; file: string; ms: number; peers: number }[] = []
  const snapshot = async (n: number): Promise<void> => {
    const path = `${o.out.replace(/\.json$/i, '')}-heap-${n}.heapsnapshot`
    const from = performance.now()
    gcOpenSince = from
    const peers = (await relay.sample()).stats.peers
    const r = await relay.snapshot(path)
    gcWindows.push({ from, to: performance.now() })
    gcOpenSince = undefined
    snapshots.push({ at: elapsedS(), file: r.file, ms: Math.round(r.ms), peers })
    process.stdout.write(`retrato do heap ${n}: ${r.file} (${Math.round(r.ms)} ms, ${peers} sockets)\n`)
  }

  // ---- Ramp ---------------------------------------------------------------------------------------------------------
  for (const h of houses) queueHouse(h)
  const rampBudgetMs = (totalSockets / o.ramp) * 2000 + 60_000
  const rampStart = performance.now()
  let nextSample = performance.now() + o.sampleS * 1000
  let rampComplete = false
  while (performance.now() - rampStart < rampBudgetMs) {
    const on = countOnline()
    if (on.houses === o.houses && on.devices === devices.length) { rampComplete = true; break }
    if (performance.now() >= nextSample) { await takeSample('rampa'); nextSample = performance.now() + o.sampleS * 1000 }
    await sleep(100)
  }
  const rampS = Math.round((performance.now() - rampStart) / 100) / 10
  process.stdout.write(rampComplete ? `rampa completa em ${rampS} s\n` : `rampa INCOMPLETA após ${rampS} s\n`)

  // ---- Steady load with come-and-go ------------------------------------------------------------------------------
  steadyAt = performance.now()
  churnOn = true
  const steadyMs = o.minutes * 60_000
  const warmupMin = Math.min(5, o.minutes * 0.25)
  await takeSample('carga')
  nextSample = performance.now() + o.sampleS * 1000
  while (performance.now() - steadyAt < steadyMs) {
    const wait = Math.min(nextSample, steadyAt + steadyMs) - performance.now()
    if (wait > 0) await sleep(wait)
    if (performance.now() >= nextSample) {
      await takeSample('carga')
      if (o.heapDiff && snapshots.length === 0 && (performance.now() - steadyAt) / 60_000 >= warmupMin) await snapshot(1)
      nextSample = performance.now() + o.sampleS * 1000
    }
  }
  await takeSample('carga')
  if (o.heapDiff) await snapshot(2)

  // ---- Drain: no new frames, then whatever is still undelivered is lost --------------------------------------------
  churnOn = false
  sending = false
  await sleep(END_DRAIN_MS)
  for (const r of [...live]) finalize(r, true)
  const final = await takeSample('dreno')

  // ---- Verdict ----------------------------------------------------------------------------------------------------
  const points = heapPoints.filter(p => p.tMin >= warmupMin)
  const xs = points.map(p => p.tMin)
  // Judged without V8's code space: the JIT keeps compiling for minutes, and that growth is not the relay's state.
  const ys = points.map(p => p.heap - p.code)
  const reg = regression(xs, ys)
  // Kept for the report: the line with the code space, what the verdict used to judge.
  const regWithCode = regression(xs, points.map(p => p.heap))
  const meanHeap = ys.length > 0 ? ys.reduce((a, y) => a + y, 0) / ys.length : 0
  // "Flat": growing less than 5% of the mean heap per hour, with a floor of 256 KiB/h for small heaps. A leak that
  // matters at scale (a few hundred bytes per route that comes and goes, at thousands of comings a minute) is far
  // above it; the GC noise of a heap that legitimately breathes with the come-and-go stays below.
  const slopeMax = Math.max(0.05 * meanHeap, 256 * 1024) / 60
  // A step (a Map that doubles its capacity, a promotion to the old generation) tilts one half of the window; a leak
  // tilts both. Each half gets its own line, and only both above the threshold say `cresce`.
  const half = Math.floor(points.length / 2)
  const firstHalf = regression(xs.slice(0, half), ys.slice(0, half))
  const secondHalf = regression(xs.slice(half), ys.slice(half))
  const spanMin = points.length > 0 ? points.at(-1)!.tMin - points[0]!.tMin : 0
  // Growth over the whole window, by the line: past HEAP_GROWTH_MAX of the mean heap it fails in any window.
  const growth = reg.slope * spanMin
  let heapVerdict: 'plano' | 'cresce' | 'inconclusivo'
  if (points.length < 4) heapVerdict = 'inconclusivo'
  else if (growth > HEAP_GROWTH_MAX * meanHeap) heapVerdict = 'cresce'
  else if (reg.slope <= slopeMax) heapVerdict = 'plano'
  // Under MIN_SPAN_MIN of window, a slope is the JIT and the first GCs warming up as much as anything else.
  else if (spanMin < MIN_SPAN_MIN) heapVerdict = 'inconclusivo'
  // Above the line but within two standard errors of zero: noise, not a trend.
  else if (reg.slope <= 2 * reg.se) heapVerdict = 'inconclusivo'
  else if (firstHalf.slope > slopeMax && secondHalf.slope > slopeMax) heapVerdict = 'cresce'
  // One half tilted, the other flat: a step, not a leak.
  else heapVerdict = 'inconclusivo'
  const comings = c.deviceLeaves + c.houseLeaves * o.devices
  const comingsPerMin = comings / o.minutes

  const log = final.counts
  const dropsByLimit = (log['limit.rate'] ?? 0) + (log['route.slow'] ?? 0)
  const limitEvents = Object.fromEntries(Object.entries(log).filter(([k]) =>
    k.startsWith('limit.') || k.startsWith('ban.') || k === 'route.slow' || k === 'idle' || k === 'route.discard'))
  const clean = histClean.summary()
  const all = histAll.summary()
  const lost = c.gapLost + c.lostUnplanned + c.lostAtEnd
  const checks = {
    rampa: rampComplete,
    heap: heapVerdict !== 'cresce',
    rss: rssMax <= o.rssMaxMb * 1024 * 1024,
    p99: clean.n > 0 && clean.p99 <= o.p99MaxMs,
    perdas: lost === 0,
    honestidade: final.stats.violations === 0 && final.stats.banned === 0 && dropsByLimit === 0 && c.admitFail === 0 && c.houseAuthFail === 0 &&
      Object.keys(c.upgradeRefused).length === 0 && (log['limit.verify'] ?? 0) === 0 && (log['limit.conns'] ?? 0) === 0,
  }
  const ok = Object.values(checks).every(Boolean)
  const report = {
    quando: new Date().toISOString(),
    parametros: { ...o, totalSockets },
    // Only in the child of the bench, through its environment: the defaults of the relay are untouched.
    limitesDoRelayDaBancada: limitEnv,
    proxyConfiavel: TRUST_PROXY,
    veredito: {
      aprovado: ok,
      checagens: checks,
      heap: {
        veredito: heapVerdict, amostras: points.length, aquecimentoMin: warmupMin,
        janelaMin: Math.round(spanMin * 100) / 100,
        // Every number below is of the heap without V8's code space, the one the verdict judges.
        semCodigoDoJit: true,
        inclinacaoBytesPorMin: Math.round(reg.slope), erroPadraoBytesPorMin: Number.isFinite(reg.se) ? Math.round(reg.se) : null,
        inclinacaoPrimeiraMetade: Math.round(firstHalf.slope), inclinacaoSegundaMetade: Math.round(secondHalf.slope),
        limiarBytesPorMin: Math.round(slopeMax),
        janelaMinimaMin: MIN_SPAN_MIN,
        crescimentoBytes: Math.round(growth), crescimentoMaxBytes: Math.round(HEAP_GROWTH_MAX * meanHeap),
        inclinacaoComCodigoBytesPorMin: Math.round(regWithCode.slope),
        mediaBytes: Math.round(meanHeap), inicioBytes: ys[0] ?? 0, fimBytes: ys.at(-1) ?? 0,
        entradasPorMin: Math.round(comingsPerMin),
        bytesPorEntrada: comingsPerMin > 0 ? Math.round(reg.slope / comingsPerMin * 10) / 10 : null,
        bytesPorEntradaTeto: BYTES_PER_ENTRY_MAX,
      },
      rss: { maxBytes: rssMax, maxMB: mb(rssMax), tetoMB: o.rssMaxMb },
      repasse: { semGcForcado: clean, todos: all, limiteP99Ms: o.p99MaxMs },
      perdas: {
        total: lost, lacunas: c.gapLost, rotasNaoPlanejadas: c.lostUnplanned, noFim: c.lostAtEnd,
        emVooNoFechamentoPlanejado: c.inFlightPlanned, foraDeOrdem: c.reordered,
      },
      honestidade: {
        violacoes: final.stats.violations, banidas: final.stats.banned, rotasDerrubadasPorLimite: dropsByLimit,
        recusasDeAdmissao: c.admitFail, recusasDeCasa: c.houseAuthFail, upgradesRecusados: c.upgradeRefused, eventosDeLimite: limitEvents,
      },
    },
    retratosDoHeap: snapshots,
    contadores: c,
    amostras: samples,
  }
  mkdirSync(dirname(o.out), { recursive: true })
  writeFileSync(o.out, JSON.stringify(report, null, 2))

  const yes = (b: boolean): string => (b ? 'ok' : 'REPROVA')
  const unplanned = Object.keys(c.deviceUnplannedClose).length + Object.keys(c.houseUnplannedClose).length > 0
  process.stdout.write([
    '',
    `veredito: ${ok ? 'APROVADO' : 'REPROVADO'}`,
    `  rampa: ${yes(checks.rampa)} (${rampS} s)`,
    `  heap pós-GC sem o código do JIT: ${heapVerdict} (${yes(checks.heap)}): ${mb(ys[0] ?? 0)} → ${mb(ys.at(-1) ?? 0)} MB em ${points.length} amostras ` +
      `em ${Math.round(spanMin * 10) / 10} min, depois de ${warmupMin} min de aquecimento; inclinação ${Math.round(reg.slope / 1024)} KiB/min ± ${Math.round(reg.se / 1024)} ` +
      `(metades ${Math.round(firstHalf.slope / 1024)} e ${Math.round(secondHalf.slope / 1024)} KiB/min; limiar ${Math.round(slopeMax / 1024)} KiB/min, ` +
      `e só diz cresce com as duas metades acima dele e ${MIN_SPAN_MIN} min de janela, ou com crescimento acima de ${HEAP_GROWTH_MAX * 100} % do heap; ` +
      `com o código do JIT ${Math.round(regWithCode.slope / 1024)} KiB/min)` +
      (comingsPerMin > 0
        ? `, ${report.veredito.heap.bytesPorEntrada} bytes por entrada de aparelho (${Math.round(comingsPerMin)}/min; teto de referência ${BYTES_PER_ENTRY_MAX} B` +
          `${(report.veredito.heap.bytesPorEntrada ?? 0) > BYTES_PER_ENTRY_MAX ? ', ACIMA' : ''})`
        : ''),
    `  RSS máximo do relay: ${mb(rssMax)} MB, teto ${o.rssMaxMb} MB (${yes(checks.rss)})`,
    `  repasse sem GC forçado: p50 ${clean.p50} · p95 ${clean.p95} · p99 ${clean.p99} · máx ${clean.max} ms, limite p99 ${o.p99MaxMs} ms ` +
      `(${yes(checks.p99)}); com os GC forçados: p99 ${all.p99} · máx ${all.max} ms`,
    `  quadros: ${c.framesSent} enviados, ${c.framesRecv} entregues; perdidos ${lost} (lacunas ${c.gapLost}, em rotas que caíram sem a bancada pedir ` +
      `${c.lostUnplanned}, no fim ${c.lostAtEnd}); em voo no fechamento planejado ${c.inFlightPlanned} (${yes(checks.perdas)})`,
    `  carga honesta: violações ${final.stats.violations}, banidas ${final.stats.banned}, rotas derrubadas por limite ${dropsByLimit}, ` +
      `recusas de admissão ${c.admitFail}, de casa ${c.houseAuthFail}, upgrades recusados ${JSON.stringify(c.upgradeRefused)} (${yes(checks.honestidade)})`,
    `  entra e sai: ${c.deviceLeaves} saídas de aparelho, ${c.houseLeaves} de casa; ${c.routesOpened} rotas abertas, ` +
      `${c.routesUnplanned} caíram sem a bancada pedir` +
      (unplanned ? ` (aparelho ${JSON.stringify(c.deviceUnplannedClose)}, casa ${JSON.stringify(c.houseUnplannedClose)})` : ''),
    c.benchSkipped > 0 ? `  ATENÇÃO: a bancada pulou ${c.benchSkipped} quadros por fila cheia no cliente: ela não deu conta da taxa` : '',
    `relatório: ${o.out}`,
    snapshots.length === 2 ? `comparar os retratos: node remote/relay/bench/heap-diff.ts "${snapshots[0]!.file}" "${snapshots[1]!.file}"` : '',
    '',
  ].filter(Boolean).join('\n') + '\n')
  return ok ? 0 : 1
}

/** What the JIT holds: machine code, and bytecode with its metadata (V8's trusted spaces). */
function codeBytes(spaces: Record<string, number>): number {
  return (spaces.code_space ?? 0) + (spaces.code_large_object_space ?? 0) + (spaces.trusted_space ?? 0) + (spaces.trusted_large_object_space ?? 0)
}

/** Least squares of y on x: slope and its standard error. */
function regression(x: readonly number[], y: readonly number[]): { slope: number; se: number } {
  const n = x.length
  if (n < 2) return { slope: 0, se: Infinity }
  const mx = x.reduce((a, b) => a + b, 0) / n
  const my = y.reduce((a, b) => a + b, 0) / n
  let sxx = 0
  let sxy = 0
  for (let i = 0; i < n; i++) { sxx += (x[i]! - mx) ** 2; sxy += (x[i]! - mx) * (y[i]! - my) }
  if (sxx === 0) return { slope: 0, se: Infinity }
  const slope = sxy / sxx
  let sse = 0
  for (let i = 0; i < n; i++) sse += (y[i]! - my - slope * (x[i]! - mx)) ** 2
  const se = n > 2 ? Math.sqrt(sse / (n - 2) / sxx) : Infinity
  return { slope, se }
}

main().then(code => { process.exitCode = code }, e => {
  process.stderr.write(`bancada falhou: ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`)
  process.exitCode = 1
})
