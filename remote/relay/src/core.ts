// The relay core (fio-spec 5): admission of houses and devices, and the routing of opaque frames between them. Pure:
// no socket, no `ws`, no disk. The shell hands it one `Conn` per WebSocket and forwards what arrives; the core
// answers through the same `Conn`. It never opens an inner frame: it reads the outer frame, checks sizes and routes.
// The one exception is a byte: on a pair route it reads the type of what the house sends, to know whether a P4 went
// (a pair route that ends without one counts against the device's IP, E-16). Nothing else of an inner frame is read.
//
// Scale (hundreds of houses, dozens of routes each): every map has a ceiling (sockets, IPs, routes per house, rvs per
// house, the deny list per house, accounts, bans), work per frame is O(1), and the timers are shared: one FIFO for the
// auth deadline, one FIFO for the uniform refusal of both legs (both delays are constants, so arrival order is
// deadline order), one idle sweep that also forgets expired accounts and bans. The only per-object timers are the
// rare ones: a pair listen and a second-house contest, at most one each per house, and the end of a pause, one per
// device being held back. Token buckets refill lazily, on the frame that uses them: no timer per house.
//
// An admitted device is held back, never punished: over its rate, or with its house slow to read, the relay stops
// reading its socket (TCP backpressure bounds the memory) and every frame already read still goes. Dropping one frame
// would break the record counter of the end-to-end channel, and with it the session.
//
// What a house used (listens, discards, buckets, violations) lives in an account keyed by houseId, not in the socket:
// reconnecting does not reset it. A banned house is, to every device and to its own H_AUTH, a house that is offline:
// the same bytes at the same instant (arrival + failDelayMs).
import { DenyList, verifyDeviceAdmit, verifyHouseAuth, type RelayHouse } from '../../../src/remote/admission.ts'
import { equal, randomBytes, toHex, WireError, type Bytes } from '../../../src/remote/bytes.ts'
import {
  decodeOuter, encodeOuter, ITYPE, NOTICE, PAIR_STATE, R_AUTH_FAIL_CODE, ROUTE_KIND, type Leg, type OuterFrame,
} from '../../../src/remote/frames.ts'
import { houseIdOf } from '../../../src/remote/keys.ts'
import { RELAY_LIMITS, WS_CLOSE, type RelayLimits } from './limits.ts'
import { isV4Key, refusalPrefix, wideKey } from './net.ts'

type Frame<T extends OuterFrame['type']> = Extract<OuterFrame, { type: T }>

/** One WebSocket, as the core sees it. `close` runs the closing handshake with no reason; `terminate` drops at once. */
export interface Conn {
  send(frame: Uint8Array): void
  /** Bytes accepted by `send` and not yet written to the network. */
  buffered(): number
  /** On a paused socket it also resumes the reading: the closing handshake needs the peer's reply. */
  close(code: number): void
  terminate(): void
  /** Stops reading the socket. Messages already parsed may still arrive. */
  pause?(): void
  resume?(): void
}

export interface Clock {
  /** Monotonic milliseconds, for deadlines and delays. */
  mono(): number
  /** Unix seconds, for certificates and tickets. */
  wallS(): number
}

export interface Timers {
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

/**
 * Structured log line. The core never passes a ticket, an rv, a proof of possession, a nonce, a houseId or an IP
 * alongside a houseId (5.6, M-10): fields are counters, reasons and sizes.
 */
export type RelayLog = (event: string, fields?: Record<string, string | number>) => void

export interface RelayCoreOptions {
  /** The relay's own identity, as houses and devices sign it: lowercase host, with the port if any (11 Q6). */
  aud: string
  limits?: Partial<RelayLimits>
  clock?: Clock
  timers?: Timers
  log?: RelayLog
}

type PeerState = 'awaiting' | 'verifying' | 'contest' | 'open' | 'closed'

/** One socket. The shell keeps it opaque and gives it back with each message and on close. */
export class Peer {
  readonly leg: Leg
  readonly ip: string
  /** The IPv6 /48 around `ip`, counted too; undefined for IPv4. */
  readonly wide: string | undefined
  readonly conn: Conn
  /** R_CHALLENGE `r` on the house leg, R_HELLO `n_R` on the device leg: fresh per socket. */
  readonly nonce: Bytes
  state: PeerState = 'awaiting'
  lastSeen: number
  /** Counted in the pending (not admitted) sockets of its IP. */
  pending = true
  /** House leg: its own entry once open, or the contested entry during a contest. Device leg: the house of its route. */
  house: HouseEntry | undefined
  routeId = 0
  ticketId: Bytes | undefined
  /** House leg, while verifying: the verdict is a refusal, sent when the refusal instant comes. */
  failed = false
  /** House leg, while verifying: the refusal instant passed before the verdict, so a refusal goes at once. */
  due = false
  /** `buffered()` as last seen, part of the relay-wide sum. */
  queued = 0
  /** The house whose queues this socket's bytes count in: its own entry (house leg, open), the house of its route. */
  owner: HouseEntry | undefined
  /** Device leg on a pair route the house has not sent a P4 on yet: if the route ends so, it counts for this IP. */
  pairPending = false
  /** Device leg, once routed: its own d2h bucket (deviceFlowPercent of the house's), and the bytes of this second. */
  flow: Flow | undefined
  spentSec = 0
  spent = 0
  /** Device leg, admitted: set while its socket is not being read; the timer that reads it again. */
  pauseTimer: unknown
  /** Paused because the queue of its house is long: it also waits for that queue to drain. */
  clogged = false

  constructor(leg: Leg, ip: string, conn: Conn, nonce: Bytes, now: number) {
    this.leg = leg
    this.ip = ip
    this.wide = wideKey(ip)
    this.conn = conn
    this.nonce = nonce
    this.lastSeen = now
  }
}

interface Listen {
  rvs: string[]; exp: number; timer: unknown
  /** rv → D_PAIR routes opened on it (spec 3.3 rule 3: at most PAIR_ENTRIES_PER_RV). */
  entries: Map<string, number>
}

interface Contest { challenger: Peer; info: RelayHouse; echo: Bytes; timer: unknown }

interface HouseEntry {
  readonly id: string
  readonly peer: Peer
  readonly info: RelayHouse
  /** What this houseId used, across its sockets. */
  readonly account: Account
  /** routeId → device socket. Per house socket, never global (5.4). */
  readonly routes: Map<number, Peer>
  nextRouteId: number
  /** The route counter went around u32 once: from then on every id counts as one this house had. */
  wrapped: boolean
  readonly deny: DenyList
  listen: Listen | undefined
  contest: Contest | undefined
  /** Sum of `Peer.queued` over the sockets it owns (its own and its routes), as last seen. */
  queued: number
}

/** A token bucket with one rate. Refilled on use: `tokens` as of the instant `at`. */
interface Bucket { tokens: number; at: number }

/** The two buckets of one direction of routed traffic, refilled together. */
interface Flow { frames: number; bytes: number; at: number }

/**
 * What one houseId used, kept across its sockets (reconnecting does not reset it) for `accountTtlMs` after its last
 * use. The map is in order of last use, so the oldest is first: expiry stops at the first live one, and a full table
 * drops the oldest that is not online.
 */
interface Account {
  readonly id: string
  used: number
  /** Monotonic instants of the listens of the last hour (at most `listensPerHour`). */
  listenTimes: number[]
  discards: number
  violations: number
  violationStart: number
  /** Instant of the last counted violation, -Infinity before the first. */
  lastViolation: number
  readonly d2h: Flow
  readonly h2d: Flow
  readonly deny: Bucket
  readonly control: Bucket
}

/** An automatic ban: in force until `until`, remembered until `forget` so that the next one is longer. */
interface AutoBan { until: number; strikes: number; forget: number }

/**
 * The sockets of one IP key, or of one IPv6 /48, open now. The entry goes with the last socket. `peers` is in order of
 * arrival, the oldest first: when a process-wide ceiling makes room, the socket that goes is picked from it.
 */
interface ConnCount {
  conns: number; pending: number; houses: number; readonly peers: Set<Peer>
  /** The indexes this count is kept in, by sockets and by pending ones (T8S-2). */
  readonly connIdx: CountIndex; readonly pendIdx: CountIndex
}

/** What one more socket takes: the sockets that make room under full process-wide ceilings (T8S-2). */
export interface Admission { conn?: Peer; pending?: Peer }

/**
 * The rate counters of one IP key or /48, kept apart from its sockets: a socket is never refused because this table
 * is full. `used` is the last instant a counter moved, and the table is in that order (the oldest first).
 */
interface Rates {
  missCount: number; missStart: number; verifies: number; verifyStart: number
  /** Verifications in the second `sec` (Math.floor of mono / 1000), for the share while the budget is short. */
  sec: number; secVerifies: number
  used: number
}

/** Bytes one house routed, both directions, in the hour and the day that started at `hourStart` and `dayStart`. */
interface Quota { hourStart: number; hour: number; dayStart: number; day: number }

const DAY_MS = 86_400_000

/** Pair failures of one IP in the window that started at `start` (monotonic). */
interface PairFails { count: number; start: number }

export interface RelayStats {
  peers: number
  houses: number
  routes: number
  listens: number
  /** IP keys (an IPv4 address, an IPv6 /64) with a socket open. */
  ips: number
  /** IP keys and /48s whose rate counters are kept (maxRateIps). */
  rateIps: number
  /** Sockets not yet admitted or authenticated (maxPending). */
  pending: number
  queued: number
  /** Bytes waiting in all sockets, as last seen (maxBufferedBytes). */
  buffered: number
  /** Highest `buffered()` seen on any socket right before the relay wrote to it. */
  peakBuffered: number
  /** Houses banned now: the operator's list and the automatic bans in force. */
  banned: number
  /** Per-house accounts kept. */
  accounts: number
  /** Violations counted since the core started. */
  violations: number
  /** IPs with pair failures kept (pairFailPerIp). */
  pairFailIps: number
}

const HOUR_MS = 3_600_000
const MINUTE_MS = 60_000
const U32 = 0x1_0000_0000
/** An account is moved to the end of the table (last use) at most this often, not on every frame. */
const TOUCH_MS = 1_000
const HOUSE_ID_HEX = /^[0-9a-f]{64}$/
/**
 * A full rate table looks at most this many of its oldest entries for one with no socket open; the ones it passes go to
 * the end. Past it the oldest goes anyway: the eviction is O(1), whatever an attacker holds open.
 */
const RATE_EVICT_SCAN = 64
/** Prefixes whose refusals are counted in one period of `relay.stats`; more fold into one count of others. */
const MAX_REFUSED_PREFIXES = 4_096
/** Spec 3.3 rule 3: an rv takes at most this many D_PAIR; one more and the relay discards the listen. */
const PAIR_ENTRIES_PER_RV = 3
/** Shortest wait before a paused socket is looked at again, and the pace at which a slow house's queue is polled. */
const PAUSE_TICK_MS = 100

/** Refills `b` to `now` at `perMs` tokens a millisecond, up to `burst`, and takes one token if there is one. */
function take(b: Bucket, now: number, perMs: number, burst: number): boolean {
  b.tokens = Math.min(burst, b.tokens + Math.max(0, now - b.at) * perMs)
  b.at = now
  if (b.tokens < 1) return false
  b.tokens -= 1
  return true
}

/** Items ordered by a constant delay: arrival order is deadline order, so one timer for the head serves them all. */
class FifoTimer<T> {
  readonly #clock: Clock
  readonly #timers: Timers
  readonly #fire: (item: T) => void
  #at: number[] = []
  /**
   * Slots before `#head` already fired and are cleared at once (undefined): the queue must not keep alive what it no
   * longer holds, such as a closed socket with its WebSocket and buffers, until the next slice. From `#head` on every
   * slot holds an item.
   */
  #items: (T | undefined)[] = []
  #head = 0
  #handle: unknown

  constructor(clock: Clock, timers: Timers, fire: (item: T) => void) {
    this.#clock = clock
    this.#timers = timers
    this.#fire = fire
  }

  get length(): number { return this.#items.length - this.#head }

  push(at: number, item: T): void {
    this.#at.push(at)
    this.#items.push(item)
    if (this.length === 1) this.#arm()
  }

  /** Drops items that can no longer fire. The caller bounds the live ones, so this keeps the queue bounded too. */
  compact(live: (item: T) => boolean): void {
    const at: number[] = []
    const items: T[] = []
    for (let i = this.#head; i < this.#items.length; i++) {
      const item = this.#items[i] as T
      if (live(item)) { at.push(this.#at[i]!); items.push(item) }
    }
    this.#at = at
    this.#items = items
    this.#head = 0
    if (this.#handle !== undefined) { this.#timers.clear(this.#handle); this.#handle = undefined }
    if (this.length > 0) this.#arm()
  }

  clear(): void {
    if (this.#handle !== undefined) this.#timers.clear(this.#handle)
    this.#handle = undefined
    this.#at = []
    this.#items = []
    this.#head = 0
  }

  #arm(): void {
    const wait = Math.max(0, this.#at[this.#head]! - this.#clock.mono())
    this.#handle = this.#timers.set(() => this.#run(), wait)
  }

  #run(): void {
    this.#handle = undefined
    const now = this.#clock.mono()
    while (this.#head < this.#items.length && this.#at[this.#head]! <= now) {
      const item = this.#items[this.#head] as T
      this.#items[this.#head] = undefined
      this.#head++
      this.#fire(item)
    }
    if (this.#head > 1024 && this.#head * 2 > this.#items.length) {
      this.#at = this.#at.slice(this.#head)
      this.#items = this.#items.slice(this.#head)
      this.#head = 0
    }
    if (this.length > 0 && this.#handle === undefined) this.#arm()
  }
}

const systemClock: Clock = { mono: () => performance.now(), wallS: () => Math.floor(Date.now() / 1000) }

const systemTimers: Timers = {
  set: (fn, ms) => {
    const t = setTimeout(fn, ms)
    t.unref()
    return t
  },
  clear: h => clearTimeout(h as ReturnType<typeof setTimeout>),
}

export class RelayCore {
  readonly aud: string
  readonly limits: RelayLimits
  readonly #clock: Clock
  readonly #timers: Timers
  readonly #log: RelayLog
  readonly #peers = new Set<Peer>()
  /** houseId (hex) → the one authenticated socket of that house. */
  readonly #houses = new Map<string, HouseEntry>()
  /** rv (hex) → the house listening on it. At most two rvs per house. */
  readonly #listens = new Map<string, HouseEntry>()
  /** IP key → its sockets open now. At most one entry per socket. */
  readonly #conns = new Map<string, ConnCount>()
  /** IPv6 /48 → its sockets open now. At most one entry per IPv6 socket. */
  readonly #wideConns = new Map<string, ConnCount>()
  // The counts above, by group, for "who holds the most" in O(1) (T8S-2).
  readonly #idxConns4 = new CountIndex()
  readonly #idxConns6 = new CountIndex()
  readonly #idxConnsWide = new CountIndex()
  readonly #idxPendKey = new CountIndex()
  readonly #idxPendWide = new CountIndex()
  /** Work done to choose who makes room (index tops looked at, sockets of a key passed): it must not grow with keys. */
  victimSteps = 0
  /** IP key or /48 → its rate counters, in order of last use. At most `maxRateIps`. */
  readonly #rates = new Map<string, Rates>()
  /** Sockets not yet admitted or authenticated, in the whole process. */
  #pending = 0
  /** The process-wide budget of signature verifications. */
  readonly #verifyBudget: Bucket
  /** The band of the houses the relay knows (verifiesKnownPerSecond). */
  readonly #knownBudget: Bucket
  /** houseId → verifications of the band in the second `#knownSec` (T8S-1). */
  readonly #knownByHouse = new Map<string, number>()
  #knownSec = -1
  /** IP → pair routes that ended before a P4, in order of the start of their window. At most `maxPairFailIps`. */
  readonly #pairFails = new Map<string, PairFails>()
  /** `${ip} ${houseId}` → d2h overflows of pair routes in the window, in order of window start. At most `maxRateIps`. */
  readonly #floods = new Map<string, PairFails>()
  /**
   * houseId → bytes routed in its hour and its day (B-5), in order of the start of its day window: the sweep stops at
   * the first live one, a full table (maxAccounts) forgets the oldest.
   */
  readonly #quotas = new Map<string, Quota>()
  /** /24 or /48 → refusals since the last `takeRefusedPrefixes`. At most MAX_REFUSED_PREFIXES; past it, `#refusedOther`. */
  readonly #refused = new Map<string, number>()
  #refusedOther = 0
  /** houseId → what it used, in order of last use. At most `maxAccounts`. */
  readonly #accounts = new Map<string, Account>()
  /** The operator's list: houseId → end of the ban (Infinity until `unban`). At most `maxOperatorBans`. */
  #operatorBans = new Map<string, number>()
  /** houseId → automatic ban, in order of the last ban. At most `maxAutoBans`. */
  readonly #autoBans = new Map<string, AutoBan>()
  readonly #deadlines: FifoTimer<Peer>
  readonly #refusals: FifoTimer<Peer>
  #sweep: unknown
  #stopped = false
  #peakBuffered = 0
  /** Sum of `Peer.queued` over the live sockets: the bytes the relay holds, as last seen. */
  #buffered = 0
  #violations = 0

  constructor(o: RelayCoreOptions) {
    this.aud = o.aud
    this.limits = { ...RELAY_LIMITS, ...o.limits }
    this.#clock = o.clock ?? systemClock
    this.#timers = o.timers ?? systemTimers
    this.#log = o.log ?? (() => {})
    this.#verifyBudget = { tokens: this.limits.verifiesPerSecond, at: this.#clock.mono() }
    this.#knownBudget = { tokens: this.limits.verifiesKnownPerSecond, at: this.#clock.mono() }
    this.#deadlines = new FifoTimer(this.#clock, this.#timers, p => {
      if (p.state === 'awaiting') { this.#log('auth.deadline', { leg: p.leg }); this.#drop(p, WS_CLOSE.policy) }
    })
    this.#refusals = new FifoTimer(this.#clock, this.#timers, p => this.#refuseNow(p))
    this.#armSweep()
  }

  // -------------------------------------------------------------------------------------------------------------
  // What the shell calls
  // -------------------------------------------------------------------------------------------------------------

  /**
   * Whether one more socket from `ip` on `leg` fits the limits (5.7): the process (sockets, pending), the IP key and,
   * for IPv6, its /48. With no `leg` the house ceilings are not asked. The shell asks before upgrading; `attach` asks
   * again.
   */
  canAccept(ip: string, leg?: Leg): boolean {
    return this.plan(ip, leg) !== undefined
  }

  /**
   * What one more socket from `ip` on `leg` takes (T8S-2): undefined when it does not fit, otherwise the sockets that
   * make room under a full `maxConns` and `maxPending` (none while they have room). Found once per upgrade: the shell
   * asks before upgrading and hands the plan to `attach`, which uses it if its victims are still open. Each search is
   * O(1) on the count index plus a pass over the sockets of one key (at most its ceiling), whatever the number of keys.
   */
  plan(ip: string, leg?: Leg): Admission | undefined {
    const l = this.limits
    if (this.#stopped) return undefined
    const v4 = isV4Key(ip)
    if (!fitsCount(this.#conns.get(ip), leg, v4 ? l.connsPerIp4 : l.connsPerIp, l.pendingPerIp, v4 ? l.housesPerIp4 : l.housesPerIp)) return undefined
    const wide = wideKey(ip)
    if (wide !== undefined && !fitsCount(this.#wideConns.get(wide), leg, l.connsPer48, l.pendingPer48, l.housesPer48)) return undefined
    // A full process-wide ceiling makes room, at the expense of whoever holds the most of it (T8R-1, T8R-2).
    const plan: Admission = {}
    if (this.#peers.size >= l.maxConns) {
      plan.conn = this.#connVictim(ip)
      if (!plan.conn) return undefined
    }
    // The socket that goes for maxConns, if pending, also frees a pending place.
    if (this.#pending - (plan.conn?.pending ? 1 : 0) >= l.maxPending) {
      plan.pending = this.#pendingVictim(ip, plan.conn)
      if (!plan.pending) return undefined
    }
    return plan
  }

  /**
   * A WebSocket opened on `leg`. Returns undefined, with the socket already closed, when it does not fit. `plan` is what
   * `plan` found for this socket before the upgrade; a victim closed since then is looked for again.
   */
  attach(conn: Conn, leg: Leg, ip: string, plan?: Admission): Peer | undefined {
    const stale = !plan || plan.conn?.state === 'closed' || plan.pending?.state === 'closed'
    const p = stale ? this.plan(ip, leg) : plan
    if (!p) { conn.close(WS_CLOSE.policy); this.#log('limit.conns', { leg }); this.noteRefusal(ip); return undefined }
    if (p.conn) { this.#log('limit.conns-evict', { leg: p.conn.leg }); this.#drop(p.conn, WS_CLOSE.policy) }
    if (p.pending && p.pending.state !== 'closed') { this.#log('limit.pending-evict', { leg: p.pending.leg }); this.#drop(p.pending, WS_CLOSE.policy) }
    const now = this.#clock.mono()
    const peer = new Peer(leg, ip, conn, randomBytes(32), now)
    this.#peers.add(peer)
    this.#pending++
    this.#countIn(peer)
    this.#deadlines.push(now + this.limits.authDeadlineMs, peer)
    if (this.#deadlines.length > 2 * this.#peers.size + 1024) this.#deadlines.compact(p => p.state === 'awaiting')
    conn.send(encodeOuter(leg === 'house' ? { type: 'R_CHALLENGE', r: peer.nonce } : { type: 'R_HELLO', nR: peer.nonce }))
    return peer
  }

  /** One WebSocket message. `binary` false is a text frame, which closes (2.1 rule 4). */
  message(peer: Peer, data: Uint8Array, binary: boolean): void {
    if (peer.state === 'closed') return
    const arrival = this.#clock.mono()
    peer.lastSeen = arrival
    if (!binary) { this.#log('frame.text', { leg: peer.leg }); return this.#drop(peer, WS_CLOSE.unsupported) }
    if (peer.state !== 'open') return this.#preAuth(peer, data, arrival)
    let f: OuterFrame
    try { f = decodeOuter(peer.leg, 'end', data) }
    catch (e) { return this.#malformed(peer, e) }
    if (peer.leg === 'device') return this.#fromDevice(peer, f, data.length, arrival)
    return this.#fromHouse(peer, f, data.length, arrival)
  }

  /** The WebSocket closed, from either side. Idempotent. */
  closed(peer: Peer): void { this.#detach(peer) }

  /** Closes every socket and empties every map. The core refuses new sockets afterwards. */
  shutdown(): void {
    this.#stopped = true
    for (const p of [...this.#peers]) this.#drop(p, WS_CLOSE.goingAway)
    this.#deadlines.clear()
    this.#refusals.clear()
    if (this.#sweep !== undefined) this.#timers.clear(this.#sweep)
    this.#sweep = undefined
    this.#houses.clear()
    this.#listens.clear()
    this.#conns.clear()
    this.#wideConns.clear()
    for (const idx of [this.#idxConns4, this.#idxConns6, this.#idxConnsWide, this.#idxPendKey, this.#idxPendWide]) idx.clear()
    this.#rates.clear()
    this.#pending = 0
    this.#pairFails.clear()
    this.#floods.clear()
    this.#quotas.clear()
    this.#refused.clear()
    this.#refusedOther = 0
    this.#accounts.clear()
    this.#operatorBans.clear()
    this.#autoBans.clear()
    this.#buffered = 0
  }

  stats(): RelayStats {
    let routes = 0
    for (const h of this.#houses.values()) routes += h.routes.size
    const now = this.#clock.mono()
    let banned = 0
    for (const until of this.#operatorBans.values()) if (until > now) banned++
    for (const [id, b] of this.#autoBans) if (b.until > now && !((this.#operatorBans.get(id) ?? 0) > now)) banned++
    return {
      peers: this.#peers.size, houses: this.#houses.size, routes, listens: this.#listens.size, ips: this.#conns.size,
      rateIps: this.#rates.size, pending: this.#pending, buffered: this.#buffered, queued: this.#deadlines.length + this.#refusals.length, peakBuffered: this.#peakBuffered,
      banned, accounts: this.#accounts.size, violations: this.#violations, pairFailIps: this.#pairFails.size,
    }
  }

  /**
   * One refusal of a client from the IP key `ip`, counted under its /24 or /48 for the operator (T8R-8). The core
   * counts its own (a socket over a ceiling, every uniform refusal); the shell calls this for the upgrades it refuses.
   */
  noteRefusal(ip: string): void {
    const prefix = refusalPrefix(ip)
    const n = this.#refused.get(prefix)
    if (n !== undefined) this.#refused.set(prefix, n + 1)
    else if (this.#refused.size < MAX_REFUSED_PREFIXES) this.#refused.set(prefix, 1)
    else this.#refusedOther++
  }

  /**
   * The `n` prefixes with the most refusals since the last call, as `prefix=count` joined by commas (and `other=N` for
   * what did not fit the table), then the period starts again. Only blocks and counts: never a houseId, never an address.
   * O(prefixes), once per stats period.
   */
  takeRefusedPrefixes(n: number): string {
    const top = [...this.#refused].sort((a, b) => b[1] - a[1]).slice(0, Math.max(0, n)).map(([p, c]) => `${p}=${c}`)
    if (this.#refusedOther > 0) top.push(`other=${this.#refusedOther}`)
    this.#refused.clear()
    this.#refusedOther = 0
    return top.join(',')
  }

  // -------------------------------------------------------------------------------------------------------------
  // Bans (memory only). To the house and to its devices a banned house is one that is offline.
  // -------------------------------------------------------------------------------------------------------------

  /**
   * Puts `houseId` (lowercase hex) on the operator's list, for `ms` or, with no `ms`, until `unban`. A house online
   * loses its socket and its routes at once. A full list keeps what it has and logs.
   */
  ban(houseId: string, ms?: number): void {
    if (!HOUSE_ID_HEX.test(houseId)) throw new TypeError('houseId must be 64 lowercase hex digits')
    const until = ms === undefined ? Infinity : this.#clock.mono() + Math.max(0, ms)
    if (!this.#operatorBans.has(houseId) && this.#operatorBans.size >= this.limits.maxOperatorBans) {
      this.#log('ban.operator-full', { size: this.#operatorBans.size })
      return
    }
    this.#operatorBans.set(houseId, until)
    this.#log('ban.operator', { ms: ms ?? 'forever', size: this.#operatorBans.size })
    this.#evict(houseId)
  }

  /** Lifts every ban of `houseId`, the operator's and the automatic one (and forgets its strikes). */
  unban(houseId: string): boolean {
    const was = this.isBanned(houseId)
    this.#operatorBans.delete(houseId)
    this.#autoBans.delete(houseId)
    if (was) this.#log('ban.lifted', {})
    return was
  }

  /**
   * Replaces the whole operator's list (a reloaded file): every entry lasts until the next `setBans` or `unban`.
   * The automatic bans stay. Entries that are not a houseId are skipped; past `maxOperatorBans` the list is cut.
   */
  setBans(houseIds: Iterable<string>): void {
    const next = new Map<string, number>()
    let invalid = 0
    let dropped = 0
    for (const id of houseIds) {
      if (!HOUSE_ID_HEX.test(id)) { invalid++; continue }
      if (next.has(id)) continue
      if (next.size >= this.limits.maxOperatorBans) { dropped++; continue }
      next.set(id, Infinity)
    }
    this.#operatorBans = next
    if (dropped > 0) this.#log('ban.truncated', { kept: next.size, dropped })
    this.#log('ban.list', { size: next.size, invalid })
    for (const id of next.keys()) if (this.#houses.has(id)) this.#evict(id)
  }

  isBanned(houseId: string): boolean {
    const now = this.#clock.mono()
    const op = this.#operatorBans.get(houseId)
    if (op !== undefined) {
      if (op > now) return true
      this.#operatorBans.delete(houseId)
    }
    const auto = this.#autoBans.get(houseId)
    return auto !== undefined && auto.until > now
  }

  /** The house of a ban that just began loses its socket, its routes and its listen. */
  #evict(houseId: string): void {
    const entry = this.#houses.get(houseId)
    if (entry) this.#drop(entry.peer, WS_CLOSE.policy)
  }

  // -------------------------------------------------------------------------------------------------------------
  // Before admission: one D_ADMIT, D_PAIR or H_AUTH, nothing else (5.7)
  // -------------------------------------------------------------------------------------------------------------

  #preAuth(peer: Peer, data: Uint8Array, arrival: number): void {
    if (peer.state !== 'awaiting') { this.#log('frame.unexpected', { leg: peer.leg }); return this.#drop(peer, WS_CLOSE.policy) }
    if (data.length > this.limits.maxPreAuth) { this.#log('frame.too-big', { leg: peer.leg }); return this.#drop(peer, WS_CLOSE.tooBig) }
    let f: OuterFrame
    try { f = decodeOuter(peer.leg, 'end', data, { preAuth: true }) }
    catch (e) { return this.#malformed(peer, e) }
    if (peer.leg === 'house' && f.type === 'H_AUTH') return this.#houseAuth(peer, f, arrival)
    if (peer.leg === 'device' && f.type === 'D_ADMIT') return this.#deviceAdmit(peer, f, arrival)
    if (peer.leg === 'device' && f.type === 'D_PAIR') return this.#devicePair(peer, f, arrival)
    this.#log('frame.unexpected', { leg: peer.leg })
    this.#drop(peer, WS_CLOSE.policy)
  }

  /**
   * The uniform refusal (5.3): R_FAIL with no body at arrival + FAIL_DELAY, then close 1000 with no reason. The
   * instant comes from the arrival, not from the verification: a verdict that is not ready by then is a refusal too.
   *
   * The house leg shares the instant: every refusal of an H_AUTH (no verification, a banned house, a full IP, a
   * contest pending) is the one R_AUTH_FAIL at arrival + FAIL_DELAY, so none of them can be told apart by time. An
   * acceptance does not wait; a refusal whose verdict comes after that instant goes when the verdict comes.
   */
  #refuseLater(peer: Peer, arrival: number): void {
    peer.state = 'verifying'
    this.#refusals.push(arrival + this.limits.failDelayMs, peer)
    if (this.#refusals.length > 2 * this.#peers.size + 1024) this.#refusals.compact(p => p.state === 'verifying')
  }

  #refuseNow(peer: Peer): void {
    if (peer.state !== 'verifying') return
    if (peer.leg === 'house') {
      if (peer.failed) this.#refuseHouse(peer)
      else peer.due = true
      return
    }
    peer.conn.send(encodeOuter({ type: 'R_FAIL' }))
    this.noteRefusal(peer.ip)
    this.#drop(peer, WS_CLOSE.normal)
  }

  /** The verdict of an H_AUTH is a refusal: it goes at the refusal instant, or now if that instant passed. */
  #failHouse(peer: Peer): void {
    if (peer.state !== 'verifying') return
    if (peer.due) this.#refuseHouse(peer)
    else peer.failed = true
  }

  /**
   * One signature verification (H_AUTH, D_ADMIT) for `peer`, if its IP key is under `verifiesPerIpPerMinute`, its /48
   * under `verifiesPer48PerMinute` and the process under `verifiesPerSecond`. Undefined when it may go; otherwise the
   * cap that stopped it, and the caller refuses with no check: the refusal is the uniform one, at the same instant, so
   * no cap is visible. Nothing is charged for a refused one, so an IP over its cap does not spend the process budget.
   *
   * While the process budget is under half, a key gets `verifiesPerIpPerSecondShort` a second and a /48
   * `verifiesPer48PerSecondShort` ('share'): what is left is shared. With the process budget spent, `known` (a house
   * the relay knows and that behaved) still verifies in the band of its own, `verifiesKnownPerSecond` (T8R-1).
   */
  #chargeVerify(peer: Peer, now: number, known: string | undefined): 'ip' | '48' | 'share' | 'process' | undefined {
    const l = this.limits
    const own = this.#rate(peer.ip, now)
    rollVerifies(own, now)
    if (own.verifies >= l.verifiesPerIpPerMinute) return 'ip'
    const wide = peer.wide === undefined ? undefined : this.#rate(peer.wide, now)
    if (wide) {
      rollVerifies(wide, now)
      if (wide.verifies >= l.verifiesPer48PerMinute) return '48'
    }
    const sec = Math.floor(now / 1000)
    for (const r of wide ? [own, wide] : [own]) if (r.sec !== sec) { r.sec = sec; r.secVerifies = 0 }
    const budget = this.#verifyBudget
    budget.tokens = Math.min(l.verifiesPerSecond, budget.tokens + Math.max(0, now - budget.at) * l.verifiesPerSecond / 1000)
    budget.at = now
    if (budget.tokens < l.verifiesPerSecond / 2) {
      if (own.secVerifies >= l.verifiesPerIpPerSecondShort) return 'share'
      if (wide && wide.secVerifies >= l.verifiesPer48PerSecondShort) return 'share'
    }
    if (budget.tokens >= 1) budget.tokens -= 1
    else if (known === undefined || !this.#takeKnown(known, now)) return 'process'
    own.verifies++
    own.secVerifies++
    if (wide) { wide.verifies++; wide.secVerifies++ }
    return undefined
  }

  /**
   * One verification of the band of known houses for house `id` (hex): at most `verifiesKnownPerHousePercent` of the
   * band per house per second (T8S-1), then the band itself. The per-house counts live for one second; the map holds at
   * most the houses that used the band in it (≤ verifiesKnownPerSecond).
   */
  #takeKnown(id: string, now: number): boolean {
    const l = this.limits
    const sec = Math.floor(now / 1000)
    if (sec !== this.#knownSec) { this.#knownSec = sec; this.#knownByHouse.clear() }
    const used = this.#knownByHouse.get(id) ?? 0
    if (used >= Math.max(1, Math.floor(l.verifiesKnownPerSecond * l.verifiesKnownPerHousePercent / 100))) return false
    if (!take(this.#knownBudget, now, l.verifiesKnownPerSecond / 1000, l.verifiesKnownPerSecond)) return false
    this.#knownByHouse.set(id, used + 1)
    return true
  }

  /** A house the relay knows and that behaved: an account kept (seen within accountTtlMs), no violation in the window. */
  #knownHouse(id: string, now: number): boolean {
    const a = this.#accounts.get(id)
    return a !== undefined && now - a.lastViolation >= this.limits.violationWindowMs && !this.isBanned(id)
  }

  #deviceAdmit(peer: Peer, f: Frame<'D_ADMIT'>, arrival: number): void {
    this.#refuseLater(peer, arrival)
    const id = toHex(f.houseId)
    // A device of a house online that behaved has the band of known houses: reaching home is what the relay is for.
    const capped = this.#chargeVerify(peer, arrival, this.#houses.has(id) && this.#knownHouse(id, arrival) ? id : undefined)
    if (capped) { this.#log('limit.verify', { leg: 'device', scope: capped }); return }
    const entry = this.#houses.get(id)
    // A banned house is never online (its socket goes with the ban); the check only covers a ban in this instant.
    const house = entry && entry.peer.state === 'open' && !this.isBanned(id) ? entry : undefined
    verifyDeviceAdmit({ admit: f, nR: peer.nonce, aud: this.aud, nowS: this.#clock.wallS(), house: house?.info, deny: house?.deny })
      .then(v => {
        if (peer.state !== 'verifying') return
        if (!v.ok) { this.#log('device.refused', { reasons: v.failed.join(',') }); return }
        // The house may have gone, or been replaced, while the signatures were checked.
        if (!house || this.#houses.get(house.id) !== house || house.peer.state !== 'open' || this.isBanned(house.id)) {
          this.#log('device.refused', { reasons: 'house-online' })
          return
        }
        if (house.deny.has(v.ticketId, this.#clock.wallS())) { this.#log('device.refused', { reasons: 'not-denied' }); return }
        peer.ticketId = v.ticketId
        if (!this.#openRoute(peer, house, ROUTE_KIND.admit, v.ticketId)) this.#log('limit.routes', {})
      })
      .catch(e => { this.#log('device.error', { error: errorName(e) }) })
  }

  #devicePair(peer: Peer, f: Frame<'D_PAIR'>, arrival: number): void {
    const now = this.#clock.mono()
    const missBlocked = this.#missBlocked(peer, now)
    const failBlocked = this.#pairFailed(peer.ip, now)
    const rv = toHex(f.rv)
    const entry = this.#listens.get(rv)
    const live = entry !== undefined && entry.listen !== undefined && entry.listen.exp > now && entry.peer.state === 'open' &&
      !this.isBanned(entry.id)
    const floodBlocked = live && this.#flooded(peer.ip, entry.id, now)
    const blocked = missBlocked || failBlocked || floodBlocked
    if (!missBlocked) this.#chargeMiss(peer, now)
    if (missBlocked) this.#log('limit.pair-miss', {})
    if (failBlocked) this.#log('limit.pair-fail', {})
    if (floodBlocked) this.#log('limit.flood', {})
    this.#refuseLater(peer, arrival)
    if (!blocked && live) {
      const listen = entry.listen!
      const entries = listen.entries.get(rv) ?? 0
      if (entries >= PAIR_ENTRIES_PER_RV) {
        // Spec 3.3 rule 3: one entry past the ceiling and the listen goes; the house hears it ended, the device the
        // uniform refusal.
        this.#log('limit.pair-entries', {})
        this.#clearListen(entry)
        return this.#send(entry.peer, encodeOuter({ type: 'R_PAIR_STATE', code: PAIR_STATE.expired }))
      }
      if (this.#openRoute(peer, entry, ROUTE_KIND.pair, f.rv)) { listen.entries.set(rv, entries + 1); peer.pairPending = true }
      else this.#log('limit.routes', {})
    }
    if (!live) this.#log('device.refused', { reasons: 'no-listen' })
  }

  // ---- A pair route that overflows d2h (T8-4): its IP pays, never the house nor an admitted device ---------------

  /** The pair route of `peer` overflowed d2h: one flood for its IP towards that house. */
  #flood(peer: Peer, now: number): void {
    const house = peer.house
    if (!house) return
    // Per (IP, house): behind a CGNAT, everyone else's way into their own houses stays open (T8R-5).
    const key = `${peer.ip} ${house.id}`
    let e = this.#floods.get(key)
    if (e && now - e.start >= this.limits.floodWindowMs) { this.#floods.delete(key); e = undefined }
    if (!e) {
      // A new window goes to the end, so the map stays in order of window start (the sweep stops at the first live).
      if (this.#floods.size >= this.limits.maxRateIps) {
        const oldest = this.#floods.keys().next()
        if (!oldest.done) this.#floods.delete(oldest.value)
      }
      e = { count: 0, start: now }
      this.#floods.set(key, e)
    }
    e.count++
  }

  /**
   * Whether `ip` used up its d2h overflows towards house `houseId` (hex) in the current window (floodsPerIp). Asked of
   * a D_PAIR only: a stranger behind the same address must not keep a paired device out.
   */
  #flooded(ip: string, houseId: string, now: number): boolean {
    const e = this.#floods.get(`${ip} ${houseId}`)
    return e !== undefined && now - e.start < this.limits.floodWindowMs && e.count >= this.limits.floodsPerIp
  }

  /**
   * Whether `peer`'s IP key used up its meeting points in the current window (pairMissPerIp), or its /48 did
   * (pairMissPer48). Every D_PAIR and every H_PAIR_LISTEN is one meeting point tried, hit or not: asking whether an rv
   * is in use costs what guessing one does, so the search for someone's code goes at one pace on both legs (T8R-6).
   */
  #missBlocked(peer: Peer, now: number): boolean {
    const l = this.limits
    const blocked = (key: string | undefined, cap: number): boolean => {
      const r = key === undefined ? undefined : this.#rates.get(key)
      if (r && now - r.missStart >= l.pairMissWindowMs) { r.missCount = 0; r.missStart = now }
      return r !== undefined && r.missCount >= cap
    }
    return blocked(peer.ip, l.pairMissPerIp) || blocked(peer.wide, l.pairMissPer48)
  }

  #chargeMiss(peer: Peer, now: number): void {
    for (const key of peer.wide === undefined ? [peer.ip] : [peer.ip, peer.wide]) {
      const r = this.#rate(key, now)
      if (r.missCount === 0) r.missStart = now
      r.missCount++
    }
  }

  /** Whether `ip` used up its pair failures in the current window (pairFailPerIp, E-16). */
  #pairFailed(ip: string, now: number): boolean {
    const e = this.#pairFails.get(ip)
    return e !== undefined && now - e.start < this.limits.pairFailWindowMs && e.count >= this.limits.pairFailPerIp
  }

  /**
   * A pair route ended before the house sent a P4: one failure for the device's IP. The house is not told and its
   * PAIR_LOCKOUT does not move; a stranger who reached a meeting point spends the attempts of its own IP only.
   */
  #chargePairFail(ip: string, now: number): void {
    let e = this.#pairFails.get(ip)
    if (e && now - e.start >= this.limits.pairFailWindowMs) { this.#pairFails.delete(ip); e = undefined }
    if (!e) {
      // A new window goes to the end, so the map stays in order of window start (the sweep stops at the first live).
      if (this.#pairFails.size >= this.limits.maxPairFailIps) {
        const oldest = this.#pairFails.keys().next()
        if (!oldest.done) { this.#pairFails.delete(oldest.value); this.#log('limit.pair-fail-evict', {}) }
      }
      e = { count: 0, start: now }
      this.#pairFails.set(ip, e)
    }
    e.count++
    this.#log('pair.fail', { count: e.count })
  }

  /** Admits a device into a route of `house`, or leaves it to the uniform refusal when the house is full. */
  #openRoute(peer: Peer, house: HouseEntry, kind: number, hint: Bytes): boolean {
    if (house.routes.size >= this.limits.routesPerHouse) return false
    // A house past its bytes of the hour or the day takes no route until the window ends (B-5): a limit, not a ban.
    if (this.#quotaSpent(house.id, this.#clock.mono())) { this.#log('limit.house-quota', { at: 'route' }); return false }
    let id = house.nextRouteId
    while (house.routes.has(id) || id === 0) id = (id + 1) % U32
    house.nextRouteId = (id + 1) % U32
    if (house.nextRouteId === 0) house.wrapped = true
    house.routes.set(id, peer)
    peer.house = house
    peer.routeId = id
    this.#own(peer, house)
    const share = this.limits.deviceFlowPercent / 100
    peer.flow = { frames: this.limits.routeFramesBurst * share, bytes: this.limits.routeBytesBurst * share, at: this.#clock.mono() }
    this.#settle(peer)
    this.#send(house.peer, encodeOuter({ type: 'ROUTE_OPEN', routeId: id, kind, hint }))
    this.#send(peer, encodeOuter({ type: 'R_OK' }))
    // Its house may already be slow to read: it waits as the others do, before its first frame meets the ceiling.
    this.#holdWriters(house, peer)
    return true
  }

  #houseAuth(peer: Peer, f: Frame<'H_AUTH'>, arrival: number): void {
    this.#refuseLater(peer, arrival)
    const capped = this.#chargeVerify(peer, arrival, undefined)
    if (capped === 'process') {
      // The process budget is spent: a house the relay knows still has its band. Which house it claims to be is one
      // hash of its key, far cheaper than the signatures, and the claim is checked by the verification that follows.
      houseIdOf(f.pubH)
        .then(raw => {
          if (peer.state !== 'verifying') return
          const now = this.#clock.mono()
          const claimed = toHex(raw)
          const again = this.#knownHouse(claimed, now) ? this.#chargeVerify(peer, now, claimed) : 'process'
          if (again) { this.#log('limit.verify', { leg: 'house', scope: again }); return this.#failHouse(peer) }
          this.#verifyHouse(peer, f)
        })
        .catch(() => { this.#log('house.refused', { reason: 'bad-key' }); this.#failHouse(peer) })
      return
    }
    if (capped) { this.#log('limit.verify', { leg: 'house', scope: capped }); return this.#failHouse(peer) }
    this.#verifyHouse(peer, f)
  }

  #verifyHouse(peer: Peer, f: Frame<'H_AUTH'>): void {
    verifyHouseAuth({ auth: f, r: peer.nonce, aud: this.aud, nowS: this.#clock.wallS() })
      .then(v => {
        if (peer.state !== 'verifying') return
        if (!v.ok) { this.#log('house.refused', { reason: v.reason }); return this.#failHouse(peer) }
        const id = toHex(v.house.houseId)
        // A banned house gets what a wrong signature gets: the same R_AUTH_FAIL at the same instant.
        if (this.isBanned(id)) { this.#log('house.refused', { reason: 'banned' }); return this.#failHouse(peer) }
        const current = this.#houses.get(id)
        if (!current) return this.#acceptHouse(peer, id, v.house)
        if (current.contest) { this.#log('house.refused', { reason: 'contest-pending' }); return this.#failHouse(peer) }
        // A second socket proves the same key (5.1, M-2): the live one is asked first, never dropped in silence.
        peer.state = 'contest'
        peer.house = current
        const echo = randomBytes(8)
        current.contest = {
          challenger: peer, info: v.house, echo,
          timer: this.#timers.set(() => this.#contestTimeout(current), this.limits.secondHousePingMs),
        }
        this.#send(current.peer, encodeOuter({ type: 'LINK_PING', echo }))
      })
      .catch(e => { this.#log('house.error', { error: errorName(e) }); this.#drop(peer, WS_CLOSE.policy) })
  }

  #refuseHouse(peer: Peer): void {
    peer.conn.send(encodeOuter({ type: 'R_AUTH_FAIL', code: R_AUTH_FAIL_CODE }))
    this.noteRefusal(peer.ip)
    this.#drop(peer, WS_CLOSE.normal)
  }

  #acceptHouse(peer: Peer, id: string, info: RelayHouse): void {
    const entry: HouseEntry = {
      id, peer, info, account: this.#account(id), routes: new Map(), nextRouteId: 1, wrapped: false, deny: new DenyList(),
      listen: undefined, contest: undefined, queued: 0,
    }
    this.#houses.set(id, entry)
    peer.house = entry
    this.#own(peer, entry)
    this.#settle(peer)
    this.#send(peer, encodeOuter({ type: 'R_AUTH_OK' }))
    this.#log('house.up', { houses: this.#houses.size })
  }

  /** The first house answered LINK_PING: it is alive, so the second is refused and the first is told. */
  #contestAnswered(entry: HouseEntry): void {
    const c = entry.contest
    if (!c) return
    entry.contest = undefined
    this.#timers.clear(c.timer)
    this.#log('house.second-refused', {})
    if (c.challenger.state === 'contest') this.#refuseHouse(c.challenger)
    this.#send(entry.peer, encodeOuter({ type: 'R_NOTICE', code: NOTICE.secondHouse }))
  }

  /** The first house did not answer in time, or closed: it goes, and the second takes its place. */
  #contestTimeout(entry: HouseEntry): void {
    const c = entry.contest
    if (!c) return
    entry.contest = undefined
    this.#timers.clear(c.timer)
    this.#log('house.replaced', {})
    if (entry.peer.state !== 'closed') this.#drop(entry.peer, WS_CLOSE.goingAway)
    if (c.challenger.state !== 'contest') return
    // The first went because the house was banned: the second does not take its place.
    if (this.isBanned(entry.id)) return this.#refuseHouse(c.challenger)
    this.#acceptHouse(c.challenger, entry.id, c.info)
  }

  // -------------------------------------------------------------------------------------------------------------
  // After admission: routing (5.4) and the house's own frames
  // -------------------------------------------------------------------------------------------------------------

  /**
   * The routed traffic of a house is metered per direction: device-to-house (every DATA of its devices) and
   * house-to-device (every ROUTE_DATA of the house). Per direction and not summed, so that a noisy device can starve
   * only the other devices' uplink, never the house's own frames, and so that an overflow is charged to the side that
   * wrote. Each frame costs its size as received, before the route is looked up: a frame to a closed route still
   * cost the relay its reading. Who pays is who wrote: an h2d overflow drops the route and is a violation of the house;
   * a d2h overflow pauses an admitted device, and drops a pair route and counts against its IP (`#flood`).
   *
   * False when the bucket is short of this frame. With `debt` the frame is taken anyway and the bucket goes negative.
   */
  #flow(flow: Flow, size: number, now: number, share = 1, debt = false): boolean {
    this.#refill(flow, now, share)
    const fits = flow.frames >= 1 && flow.bytes >= size
    if (!fits && !debt) return false
    flow.frames -= 1
    flow.bytes -= size
    return fits
  }

  #refill(flow: Flow, now: number, share: number): void {
    const dt = Math.max(0, now - flow.at)
    flow.at = now
    const l = this.limits
    flow.frames = Math.min(l.routeFramesBurst * share, flow.frames + dt * l.routeFramesPerSecond * share / 1000)
    flow.bytes = Math.min(l.routeBytesBurst * share, flow.bytes + dt * l.routeBytesPerSecond * share / 1000)
  }

  /** Milliseconds until `flow` is out of debt (a whole frame and a byte to spend); 0 when it is. */
  #debtMs(flow: Flow, now: number, share: number): number {
    this.#refill(flow, now, share)
    const l = this.limits
    return Math.max(0, (1 - flow.frames) / (l.routeFramesPerSecond * share / 1000), (1 - flow.bytes) / (l.routeBytesPerSecond * share / 1000))
  }

  // ---- Holding back an admitted device: its socket is not read for a while ----------------------------------------

  /** Stops reading `peer` until `#mayRead`. One timer per paused socket, whatever the reasons; it goes with the socket. */
  #pause(peer: Peer, scope: 'route' | 'house' | 'queue'): void {
    if (peer.state !== 'open' || !peer.conn.pause) return
    if (scope === 'queue') peer.clogged = true
    if (peer.pauseTimer !== undefined) return
    peer.conn.pause()
    this.#log('route.pause', { scope })
    this.#armResume(peer)
  }

  #armResume(peer: Peer): void {
    const wait = Math.max(PAUSE_TICK_MS, Math.ceil(this.#readWait(peer)))
    peer.pauseTimer = this.#timers.set(() => {
      peer.pauseTimer = undefined
      if (peer.state !== 'open') return
      if (this.#readWait(peer) > 0) return this.#armResume(peer)
      peer.clogged = false
      peer.lastSeen = this.#clock.mono()
      peer.conn.resume?.()
    }, wait)
  }

  /** Milliseconds a paused `peer` still waits: its own bucket, its house's, and the queue of its house if that held it. */
  #readWait(peer: Peer): number {
    const house = peer.house
    if (!house || !peer.flow) return 0
    const now = this.#clock.mono()
    const wait = Math.max(this.#debtMs(peer.flow, now, this.limits.deviceFlowPercent / 100), this.#debtMs(house.account.d2h, now, 1))
    if (wait > 0 || !peer.clogged) return wait
    return house.peer.conn.buffered() < this.#houseCeiling() / 4 ? 0 : PAUSE_TICK_MS
  }

  /** The bytes that may wait towards the socket of one house: whichever of its two ceilings is lower. */
  #houseCeiling(): number { return Math.min(this.limits.houseQueueBytes, this.limits.houseBufferedBytes) }

  /**
   * `house` is slow to read: from half of its queue's ceiling on, every admitted device is paused, not only `writer`. The
   * others may be halfway through a frame each, and together those would pass the half that is left. At most
   * ROUTES_PER_HOUSE looked at, and not once the writer is already held.
   */
  #holdWriters(house: HouseEntry, writer: Peer): void {
    if (writer.clogged || house.peer.conn.buffered() < this.#houseCeiling() / 2) return
    for (const d of house.routes.values()) if (d.ticketId) this.#pause(d, 'queue')
  }

  #fromDevice(peer: Peer, f: OuterFrame, size: number, now: number): void {
    const house = peer.house
    if (f.type !== 'DATA' || !house || !peer.flow) { this.#log('frame.unexpected', { leg: 'device' }); return this.#drop(peer, WS_CLOSE.policy) }
    const account = house.account
    this.#touch(account, now)
    // Admitted by a ticket: over a rate it goes into debt and is paused. A pair route is still a stranger.
    const admitted = peer.ticketId !== undefined
    if (!this.#flow(peer.flow, size, now, this.limits.deviceFlowPercent / 100, admitted)) {
      if (!admitted) {
        this.#log('limit.rate', { dir: 'd2h', scope: 'route' })
        this.#flood(peer, now)
        return this.#drop(peer, 'terminate')
      }
      this.#pause(peer, 'route')
    }
    const sec = Math.floor(now / 1000)
    if (peer.spentSec !== sec) { peer.spentSec = sec; peer.spent = 0 }
    peer.spent += size
    // The house's bucket ran dry: several devices at once. The route that spent the most in this second (at most
    // ROUTES_PER_HOUSE looked at) and the writer are held back; of those, a pair route loses its socket or its frame.
    if (!this.#flow(account.d2h, size, now, 1, admitted)) {
      let top: Peer | undefined
      for (const d of house.routes.values()) if (d.spentSec === sec && (!top || d.spent > top.spent)) top = d
      if (top?.ticketId) this.#pause(top, 'house')
      else if (top) this.#slow(top)
      if (!admitted) { this.#log('limit.rate', { dir: 'd2h', scope: 'house' }); return }
      this.#pause(peer, 'house')
    }
    if (!this.#chargeQuota(house.id, size, now)) return this.#overQuota(peer)
    const frame = encodeOuter({ type: 'ROUTE_DATA', routeId: peer.routeId, inner: f.inner })
    // The house queue is full: the route writing into it goes, the relay does not hold its bytes (5.7). The pause below
    // keeps an admitted device from getting here by itself; this is the last resort for memory.
    if (!this.#fits(house.peer, frame, this.limits.houseQueueBytes)) return this.#slow(peer)
    // A relay-wide shed may have cut this route (its house held the most): the house already has its ROUTE_CLOSE.
    if (peer.state === 'closed') return
    house.peer.conn.send(frame)
    this.#holdWriters(house, peer)
  }

  #fromHouse(peer: Peer, f: OuterFrame, size: number, now: number): void {
    const house = peer.house
    if (!house) return this.#drop(peer, WS_CLOSE.policy)
    const account = house.account
    this.#touch(account, now)
    if (f.type === 'ROUTE_DATA') {
      const device = house.routes.get(f.routeId)
      if (!this.#flow(account.h2d, size, now)) {
        this.#log('limit.rate', { dir: 'h2d' })
        if (device) this.#drop(device, 'terminate')
        return this.#violation(account, now)
      }
      if (!device) return this.#discard(house, f.routeId)
      if (!this.#chargeQuota(house.id, size, now)) return this.#overQuota(device)
      // The one byte of an inner frame the relay reads: a P4 means the house opened a P3, and the route no longer counts.
      if (device.pairPending && f.inner[0] === ITYPE.P4) device.pairPending = false
      const frame = encodeOuter({ type: 'DATA', inner: f.inner })
      if (!this.#fits(device, frame, this.limits.routeQueueBytes)) return this.#slow(device)
      device.conn.send(frame)
      return
    }
    if (f.type === 'H_DENY') {
      if (take(account.deny, now, this.limits.denyPerMinute / MINUTE_MS, this.limits.denyBurst)) return this.#deny(house, f)
      // Refused whole, as a full list is: the house hears the same R_NOTICE 0x02 and the portal keeps refusing.
      this.#log('limit.deny-rate', {})
      this.#send(peer, encodeOuter({ type: 'R_NOTICE', code: NOTICE.limit }))
      return this.#violation(account, now)
    }
    if (!take(account.control, now, this.limits.controlPerSecond / 1000, this.limits.controlBurst)) {
      this.#log('limit.control', {})
      this.#violation(account, now)
      if (peer.state === 'closed') return
      // What would make the relay work or answer is not done; what only frees state still is.
      if (f.type === 'H_PAIR_LISTEN') return this.#send(peer, encodeOuter({ type: 'R_NOTICE', code: NOTICE.limit }))
      if (f.type === 'LINK_PING') return
    }
    switch (f.type) {
      case 'ROUTE_CLOSE': {
        const device = house.routes.get(f.routeId)
        if (!device) return this.#discard(house, f.routeId)
        house.routes.delete(f.routeId)
        device.house = undefined
        // The house ended a pair route: not the device's failure (T8-7). A house that wants to lock an IP out of
        // pairing, opening routes on its own rv and closing them, gains nothing: the IP is not charged.
        device.pairPending = false
        return this.#drop(device, WS_CLOSE.normal)
      }
      case 'H_PAIR_LISTEN': return this.#listen(house, f)
      case 'H_PAIR_CANCEL': return this.#clearListen(house)
      case 'LINK_PING': return this.#send(peer, encodeOuter({ type: 'LINK_PONG', echo: f.echo }))
      case 'LINK_PONG':
        if (house.contest && equal(house.contest.echo, f.echo)) this.#contestAnswered(house)
        return
      default:
        this.#log('frame.unexpected', { leg: 'house' })
        return this.#drop(peer, WS_CLOSE.policy)
    }
  }

  /**
   * A routeId with no live route of this house is dropped (5.4). It is counted, and three close the house, only when
   * this house never had it: a frame still in flight to a route of its own that just closed (the device left, or the
   * relay dropped it as slow) is the normal race of a closing route, not a probe of another house's routes. Route ids
   * of a house are handed out in sequence from 1, so "had it" is `id < nextRouteId` until the counter wraps.
   */
  #discard(house: HouseEntry, routeId: number): void {
    if (routeId >= 1 && (routeId < house.nextRouteId || house.wrapped)) return
    // Counted per houseId: a new socket does not buy three more probes. Reaching the ceiling closes the socket,
    // counts a violation and starts the count again.
    const account = house.account
    account.discards++
    this.#log('route.discard', { count: account.discards })
    if (account.discards < this.limits.houseDiscards) return
    account.discards = 0
    this.#drop(house.peer, WS_CLOSE.policy)
    this.#violation(account, this.#clock.mono())
  }

  #deny(house: HouseEntry, f: Frame<'H_DENY'>): void {
    const nowS = this.#clock.wallS()
    const r = house.deny.apply(f, nowS)
    if (!r.ok) {
      this.#log('limit.deny', { size: house.deny.size })
      return this.#send(house.peer, encodeOuter({ type: 'R_NOTICE', code: r.notice }))
    }
    // A denied ticket with a live route loses it now: the revoked device does not keep the relay (6.1).
    for (const device of [...house.routes.values()]) {
      if (device.ticketId && house.deny.has(device.ticketId, nowS)) this.#drop(device, WS_CLOSE.normal)
    }
  }

  #listen(house: HouseEntry, f: Frame<'H_PAIR_LISTEN'>): void {
    const now = this.#clock.mono()
    const account = house.account
    // An IP out of guesses gets the notice of a spent budget, whatever the rvs: the refusal says nothing of them.
    if (this.#missBlocked(house.peer, now)) {
      this.#log('limit.pair-miss', { leg: 'house' })
      return this.#send(house.peer, encodeOuter({ type: 'R_NOTICE', code: NOTICE.limit }))
    }
    account.listenTimes = account.listenTimes.filter(t => now - t < HOUR_MS)
    if (account.listenTimes.length >= this.limits.listensPerHour) {
      this.#log('limit.listen', {})
      return this.#send(house.peer, encodeOuter({ type: 'R_NOTICE', code: NOTICE.limit }))
    }
    // Every listen is a meeting point tried, whether its rvs are in use or not (T8R-6): the question "is this rv in
    // use?" costs the same whatever the answer, and a fresh account buys no fresh budget, the IP and its /48 pay.
    this.#chargeMiss(house.peer, now)
    const rvs = f.rvs.map(toHex)
    for (const rv of rvs) {
      const holder = this.#listens.get(rv)
      if (holder && holder !== house) {
        // "This rv is in use" also spends a listen of the account (T8-5). An honest house collides with N live
        // listens in 10^9 codes: almost never.
        account.listenTimes.push(now)
        this.#log('pair.rv-in-use', {})
        return this.#send(house.peer, encodeOuter({ type: 'R_PAIR_STATE', code: PAIR_STATE.rvInUse }))
      }
    }
    account.listenTimes.push(now)
    // One active listen per house: a new one replaces the previous.
    this.#clearListen(house)
    if (f.ttl === 0) return this.#send(house.peer, encodeOuter({ type: 'R_PAIR_STATE', code: PAIR_STATE.expired }))
    const listen: Listen = {
      rvs, exp: now + f.ttl * 1000, entries: new Map(),
      timer: this.#timers.set(() => {
        if (house.listen !== listen) return
        this.#clearListen(house)
        this.#send(house.peer, encodeOuter({ type: 'R_PAIR_STATE', code: PAIR_STATE.expired }))
      }, f.ttl * 1000),
    }
    house.listen = listen
    for (const rv of rvs) this.#listens.set(rv, house)
    this.#send(house.peer, encodeOuter({ type: 'R_PAIR_STATE', code: PAIR_STATE.listening }))
  }

  #clearListen(house: HouseEntry): void {
    const l = house.listen
    if (!l) return
    house.listen = undefined
    this.#timers.clear(l.timer)
    for (const rv of l.rvs) if (this.#listens.get(rv) === house) this.#listens.delete(rv)
  }

  // -------------------------------------------------------------------------------------------------------------
  // Queues, closing and housekeeping
  // -------------------------------------------------------------------------------------------------------------

  /**
   * Whether `frame` fits the queue of `target` (`cap`), the sum of the queues of its house (`houseBufferedBytes`) and
   * the relay-wide `maxBufferedBytes`. False on the first two: the caller drops the route involved, inside that house.
   * On the third the writer is not blamed: the houses that hold the most are cut (`#shed`), and the frame goes if that
   * freed room and left `target` open.
   *
   * The sums are kept, not computed: each socket's `buffered()` as last seen here (refreshed on every write to it and
   * on the sweep), so a write costs O(1). A socket that drained since its last write still counts what it had, so the
   * sums err high; before a sum refuses, the sockets it covers are asked again (the house's: at most ROUTES_PER_HOUSE
   * + 1; the relay's: every socket, only at the instant of an overflow).
   */
  #fits(target: Peer, frame: Uint8Array, cap: number): boolean {
    const size = frame.length
    const buffered = target.conn.buffered()
    if (buffered > this.#peakBuffered) this.#peakBuffered = buffered
    this.#requeue(target, buffered)
    if (buffered + size > cap) return false
    const l = this.limits
    const house = target.owner
    if (house && house.queued + size > l.houseBufferedBytes) {
      this.#refreshHouse(house)
      // Over the house's sum, its biggest queue goes, not the route that writes (T8R-4): a slow device must not cost
      // a fast one its route. When the biggest is the house socket (the house does not read), the frame does not go and
      // the caller drops the route involved, as with a full house queue. At most ROUTES_PER_HOUSE + 1 looked at.
      while (house.queued + size > l.houseBufferedBytes) {
        let top: Peer = house.peer
        for (const d of house.routes.values()) if (d.queued > top.queued) top = d
        this.#log('limit.house-buffered', {})
        if (top === house.peer || top.queued === 0) return false
        this.#slow(top)
        if (top === target) return false
      }
    }
    if (this.#buffered + size > l.maxBufferedBytes) {
      this.#shed(size)
      if (target.state === 'closed' || this.#buffered + size > l.maxBufferedBytes) return false
    }
    this.#requeue(target, buffered + size)
    return true
  }

  #requeue(peer: Peer, queued: number): void {
    const delta = queued - peer.queued
    this.#buffered += delta
    if (peer.owner) peer.owner.queued += delta
    peer.queued = queued
  }

  /** `peer` starts counting in the queues of `house`, with what it already holds. */
  #own(peer: Peer, house: HouseEntry): void {
    peer.owner = house
    house.queued += peer.queued
  }

  #refreshHouse(house: HouseEntry): void {
    this.#requeue(house.peer, house.peer.conn.buffered())
    for (const d of house.routes.values()) this.#requeue(d, d.conn.buffered())
  }

  /**
   * The relay-wide ceiling is reached (T8-2): the bytes are held by whoever does not read, never by the route that
   * writes now. So the houses that hold the most lose their biggest queues (a route, or the house socket with every
   * route), until the relay holds `bufferedShedPercent` of the ceiling. Who did not read pays: a route whose device
   * does not read goes as a slow route, with no charge to its house (a stolen device must not get its house banned,
   * T8R-4); only the house socket itself, bytes for the house that the house does not read, counts a violation of the
   * house, and a house that keeps doing it is banned. Walks every socket once to refresh the sum and sorts the houses
   * that hold bytes: O(sockets), but only at the instant of an overflow, and each run frees half the ceiling, which an
   * attacker must fill again against its buckets and its bans before the next.
   */
  #shed(need: number): void {
    const l = this.limits
    for (const p of this.#peers) this.#requeue(p, p.conn.buffered())
    if (this.#buffered + need <= l.maxBufferedBytes) return
    this.#log('limit.buffered', {})
    const goal = Math.floor(l.maxBufferedBytes * Math.min(100, l.bufferedShedPercent) / 100)
    const now = this.#clock.mono()
    const holders = [...this.#houses.values()].filter(h => h.queued > 0).sort((a, b) => b.queued - a.queued)
    let houses = 0
    let sockets = 0
    const cut = (p: Peer): void => {
      if (p.state === 'closed') return
      this.#drop(p, 'terminate')
      sockets++
    }
    for (const h of holders) {
      if (this.#buffered + need <= goal) break
      if (h.peer.state === 'closed') continue
      const queues = [h.peer, ...h.routes.values()].filter(p => p.queued > 0).sort((a, b) => b.queued - a.queued)
      let houseCut = false
      for (const p of queues) {
        if (this.#buffered + need <= goal) break
        if (p !== h.peer) { if (p.state !== 'closed') { this.#slow(p); sockets++ } continue }
        // The house socket goes with every route: the routes that hold bytes are terminated too, not closed politely,
        // or their bytes would stay in memory for the closing handshake.
        for (const d of [...h.routes.values()]) if (d.queued > 0) cut(d)
        cut(p)
        houseCut = true
      }
      houses++
      if (houseCut) this.#violation(h.account, now)
    }
    this.#log('limit.buffered-shed', { houses, sockets })
  }

  // ---- Accounts and violations --------------------------------------------------------------------------------

  /** The account of `id`, made if there is none. A full table first drops the oldest account not online. */
  #account(id: string): Account {
    const now = this.#clock.mono()
    const had = this.#accounts.get(id)
    if (had) {
      had.used = now
      this.#accounts.delete(id)
      this.#accounts.set(id, had)
      return had
    }
    if (this.#accounts.size >= this.limits.maxAccounts) this.#evictAccount()
    const l = this.limits
    const account: Account = {
      id, used: now, listenTimes: [], discards: 0, violations: 0, violationStart: now, lastViolation: -Infinity,
      d2h: { frames: l.routeFramesBurst, bytes: l.routeBytesBurst, at: now },
      h2d: { frames: l.routeFramesBurst, bytes: l.routeBytesBurst, at: now },
      deny: { tokens: l.denyBurst, at: now },
      control: { tokens: l.controlBurst, at: now },
    }
    this.#accounts.set(id, account)
    return account
  }

  /**
   * Drops the oldest account whose house is not online. Runs only when a house comes up with the table full, and
   * passes at most the online houses (each touched within TOUCH_MS of its last frame, so they sit at the end).
   */
  #evictAccount(): void {
    for (const [id, a] of this.#accounts) {
      if (this.#houses.get(id)?.account === a) continue
      this.#accounts.delete(id)
      this.#log('account.evict', {})
      return
    }
    // Every account is of a house online: the oldest goes anyway; its socket keeps the object until it closes.
    const first = this.#accounts.keys().next()
    if (!first.done) { this.#accounts.delete(first.value); this.#log('account.evict', {}) }
  }

  /** Moves an account to the end of the table (last use), at most once per TOUCH_MS. */
  #touch(account: Account, now: number): void {
    if (now - account.used < TOUCH_MS) return
    account.used = now
    // An account dropped from a full table while its house was online is not put back: the table keeps its ceiling.
    if (this.#accounts.get(account.id) !== account) return
    this.#accounts.delete(account.id)
    this.#accounts.set(account.id, account)
  }

  /**
   * One violation of the house of `account`. Overflows within `violationGapMs` of the last counted one are not
   * counted again; `violationsToBan` within `violationWindowMs` ban the house.
   */
  #violation(account: Account, now: number): void {
    if (now - account.lastViolation < this.limits.violationGapMs) return
    account.lastViolation = now
    if (now - account.violationStart >= this.limits.violationWindowMs) { account.violations = 0; account.violationStart = now }
    if (account.violations === 0) account.violationStart = now
    account.violations++
    this.#violations++
    if (account.violations >= this.limits.violationsToBan) {
      account.violations = 0
      this.#autoBan(account.id, now)
    }
  }

  /** Bans `id` for `banBaseMs`, doubled for every earlier ban still remembered, up to `banMaxMs`. */
  #autoBan(id: string, now: number): void {
    const l = this.limits
    const before = this.#autoBans.get(id)
    const strikes = before && now < before.forget ? before.strikes + 1 : 1
    const ms = Math.min(l.banMaxMs, l.banBaseMs * 2 ** Math.min(strikes - 1, 52))
    this.#autoBans.delete(id)
    if (this.#autoBans.size >= l.maxAutoBans) {
      const first = this.#autoBans.keys().next()
      if (!first.done) { this.#autoBans.delete(first.value); this.#log('ban.evict', {}) }
    }
    this.#autoBans.set(id, { until: now + ms, strikes, forget: now + ms + l.banMemoryMs })
    this.#log('ban.auto', { strikes, ms })
    this.#evict(id)
  }

  // ---- Bytes per house per hour and per day (B-5) -------------------------------------------------------------

  #quotaOf(id: string, now: number): Quota {
    let q = this.#quotas.get(id)
    if (q && now - q.dayStart >= DAY_MS) { this.#quotas.delete(id); q = undefined }
    if (!q) {
      if (this.#quotas.size >= this.limits.maxAccounts) {
        const oldest = this.#quotas.keys().next()
        if (!oldest.done) this.#quotas.delete(oldest.value)
      }
      q = { hourStart: now, hour: 0, dayStart: now, day: 0 }
      this.#quotas.set(id, q)
    }
    if (now - q.hourStart >= HOUR_MS) { q.hourStart = now; q.hour = 0 }
    return q
  }

  /** Counts `size` routed bytes for house `id`; false, with nothing counted, when that passes the hour or the day. */
  #chargeQuota(id: string, size: number, now: number): boolean {
    const q = this.#quotaOf(id, now)
    const l = this.limits
    if (q.hour + size > l.houseBytesPerHour || q.day + size > l.houseBytesPerDay) {
      // The window is spent from now on: new routes are refused until it ends, not only this frame.
      if (q.hour + size > l.houseBytesPerHour) q.hour = l.houseBytesPerHour
      if (q.day + size > l.houseBytesPerDay) q.day = l.houseBytesPerDay
      return false
    }
    q.hour += size
    q.day += size
    return true
  }

  #quotaSpent(id: string, now: number): boolean {
    const q = this.#quotas.get(id)
    if (!q) return false
    const day = now - q.dayStart < DAY_MS && q.day >= this.limits.houseBytesPerDay
    const hour = now - q.hourStart < HOUR_MS && q.hour >= this.limits.houseBytesPerHour
    return day || hour
  }

  /** A frame past the house's quota: the route goes, as with a limit; the house is not charged a violation. */
  #overQuota(route: Peer): void {
    this.#log('limit.house-quota', { at: 'frame' })
    if (route.state !== 'closed') this.#drop(route, 'terminate')
  }

  /** The slow route is dropped at once: its socket is terminated and its bytes are not kept (5.7). */
  #slow(device: Peer): void {
    if (device.state === 'closed') return
    this.#log('route.slow', {})
    this.#drop(device, 'terminate')
  }

  #send(peer: Peer, frame: Uint8Array): void {
    if (peer.state !== 'closed') peer.conn.send(frame)
  }

  #malformed(peer: Peer, e: unknown): void {
    if (!(e instanceof WireError)) throw e
    this.#log('frame.malformed', { leg: peer.leg, code: e.code })
    this.#drop(peer, e.code === 'too-large' ? WS_CLOSE.tooBig : WS_CLOSE.policy)
  }

  /** The socket leaves the pending count of its IP: it is admitted or authenticated. */
  #settle(peer: Peer): void {
    peer.state = 'open'
    if (!peer.pending) return
    peer.pending = false
    this.#pending--
    for (const c of this.#countsOf(peer)) { c.pendIdx.move(c, c.pending, c.pending - 1); c.pending-- }
  }

  /** The counts `peer` is in: its key's and, for IPv6, its /48's. */
  #countsOf(peer: Peer): ConnCount[] {
    const out: ConnCount[] = []
    const e = this.#conns.get(peer.ip)
    if (e) out.push(e)
    const w = peer.wide === undefined ? undefined : this.#wideConns.get(peer.wide)
    if (w) out.push(w)
    return out
  }

  #countIn(peer: Peer): void {
    const v4 = isV4Key(peer.ip)
    const add = (counts: Map<string, ConnCount>, key: string, connIdx: CountIndex, pendIdx: CountIndex): void => {
      let c = counts.get(key)
      if (!c) { c = { conns: 0, pending: 0, houses: 0, peers: new Set<Peer>(), connIdx, pendIdx }; counts.set(key, c) }
      connIdx.move(c, c.conns, c.conns + 1)
      pendIdx.move(c, c.pending, c.pending + 1)
      c.conns++
      c.pending++
      if (peer.leg === 'house') c.houses++
      c.peers.add(peer)
    }
    add(this.#conns, peer.ip, v4 ? this.#idxConns4 : this.#idxConns6, this.#idxPendKey)
    if (peer.wide !== undefined) add(this.#wideConns, peer.wide, this.#idxConnsWide, this.#idxPendWide)
  }

  /** `peer` leaves the counts of its key and /48; called before `peer.pending` is cleared. */
  #countOut(peer: Peer): void {
    const drop = (counts: Map<string, ConnCount>, key: string): void => {
      const c = counts.get(key)
      if (!c) return
      c.connIdx.move(c, c.conns, c.conns - 1)
      c.conns--
      if (peer.pending) { c.pendIdx.move(c, c.pending, c.pending - 1); c.pending-- }
      if (peer.leg === 'house') c.houses--
      c.peers.delete(peer)
      if (c.conns <= 0) counts.delete(key)
    }
    drop(this.#conns, peer.ip)
    if (peer.wide !== undefined) drop(this.#wideConns, peer.wide)
  }

  /**
   * The pending socket that makes room under a full `maxPending` for one more from `ip`: the oldest of the key, or of
   * the /48, that holds the most pending sockets, by more than one over the asker's own at the same level. One still
   * waiting for its first frame goes before one already verifying: an honest client sends its one frame in a round trip,
   * so a socket that sat silent is the stranger's. Undefined when nobody holds more than the asker: then it is refused.
   */
  #pendingVictim(ip: string, besides?: Peer): Peer | undefined {
    const l = this.limits
    const pick = this.#heaviestOf(c => c.pending, [
      [this.#idxPendKey, this.#conns.get(ip)?.pending ?? 0, l.pendingPerIp],
      [this.#idxPendWide, this.#ownWide(ip)?.pending ?? 0, l.pendingPer48],
    ])
    if (!pick) return undefined
    let first: Peer | undefined
    for (const p of pick.peers) {
      this.victimSteps++
      if (!p.pending || p === besides) continue
      if (p.state === 'awaiting') return p
      first ??= p
    }
    return first
  }

  #ownWide(ip: string): ConnCount | undefined {
    const wide = wideKey(ip)
    return wide === undefined ? undefined : this.#wideConns.get(wide)
  }

  /**
   * The socket that makes room under a full `maxConns` for one more from `ip` (T8R-2): one of the key, or of the /48,
   * that holds the most sockets, by more than one over the asker's own. The oldest pending one first, then the oldest
   * device, then the oldest house: a house costs its devices too. Undefined when nobody holds more than the asker.
   */
  #connVictim(ip: string): Peer | undefined {
    const l = this.limits
    const v4 = isV4Key(ip)
    const own = this.#conns.get(ip)?.conns ?? 0
    const pick = this.#heaviestOf(c => c.conns, [
      [this.#idxConns4, v4 ? own : 0, l.connsPerIp4],
      [this.#idxConns6, v4 ? 0 : own, l.connsPerIp],
      [this.#idxConnsWide, this.#ownWide(ip)?.conns ?? 0, l.connsPer48],
    ])
    if (!pick) return undefined
    let device: Peer | undefined
    let any: Peer | undefined
    for (const p of pick.peers) {
      this.victimSteps++
      if (p.pending) return p
      if (p.leg === 'device') device ??= p
      any ??= p
    }
    return device ?? any
  }

  /**
   * Of the groups (IPv4 keys, IPv6 keys, /48s), the count that holds the most of its own ceiling, if it holds more
   * than one over the asker's own in that group: the top of each group's index, O(1) each. `groups` is [index, the
   * asker's own, the ceiling of that level]. In fractions, not in sockets (T8S-3): an IPv4 address is shared by a whole
   * CGNAT and has a ceiling five times a /64's, so 60 sockets there are less of a share than 8 on one /64.
   */
  #heaviestOf(measure: (c: ConnCount) => number, groups: readonly (readonly [CountIndex, number, number])[]): ConnCount | undefined {
    let best: ConnCount | undefined
    let bestShare = 0
    for (const [idx, own, ceiling] of groups) {
      this.victimSteps++
      const top = idx.top()
      if (!top || measure(top) - own <= 1) continue
      const share = measure(top) / Math.max(1, ceiling)
      if (share > bestShare) { best = top; bestShare = share }
    }
    return best
  }

  // ---- Per-IP rate counters -------------------------------------------------------------------------------------

  /** The rate counters of `key`, made if there are none, moved to the end of the table (last use). */
  #rate(key: string, now: number): Rates {
    let r = this.#rates.get(key)
    if (r) this.#rates.delete(key)
    else {
      if (this.#rates.size >= this.limits.maxRateIps) this.#evictRate()
      r = { missCount: 0, missStart: now, verifies: 0, verifyStart: now, sec: 0, secVerifies: 0, used: now }
    }
    r.used = now
    this.#rates.set(key, r)
    return r
  }

  /** Forgets the rate counters used longest ago, preferring a key with no socket open (RATE_EVICT_SCAN). */
  #evictRate(): void {
    for (let i = 0; i < RATE_EVICT_SCAN; i++) {
      const first = this.#rates.entries().next()
      if (first.done) return
      const [key, r] = first.value
      this.#rates.delete(key)
      if (!this.#conns.has(key) && !this.#wideConns.has(key)) { this.#log('limit.rate-evict', {}); return }
      // A key with a socket open keeps its counters and goes to the end; its `used` stays, so the sweep can still drop it.
      this.#rates.set(key, r)
    }
    const oldest = this.#rates.keys().next()
    if (!oldest.done) { this.#rates.delete(oldest.value); this.#log('limit.rate-evict', {}) }
  }

  #drop(peer: Peer, how: number | 'terminate'): void {
    if (peer.state === 'closed') return
    this.#detach(peer)
    if (how === 'terminate') peer.conn.terminate()
    else peer.conn.close(how)
  }

  #detach(peer: Peer): void {
    if (peer.state === 'closed') return
    const was = peer.state
    peer.state = 'closed'
    if (peer.pauseTimer !== undefined) { this.#timers.clear(peer.pauseTimer); peer.pauseTimer = undefined }
    this.#peers.delete(peer)
    this.#requeue(peer, 0)
    peer.owner = undefined
    // The rate counters of the IP are in their own table and outlive its sockets: closing does not reset them.
    this.#countOut(peer)
    if (peer.pending) this.#pending--
    peer.pending = false
    // A pair route that ends before a P4, by either side, by a limit or by a timeout: one failure for this IP (E-16).
    if (peer.pairPending) { peer.pairPending = false; this.#chargePairFail(peer.ip, this.#clock.mono()) }
    const house = peer.house
    peer.house = undefined
    if (!house) return
    if (peer.leg === 'device') {
      if (house.routes.get(peer.routeId) === peer) {
        house.routes.delete(peer.routeId)
        this.#send(house.peer, encodeOuter({ type: 'ROUTE_CLOSE', routeId: peer.routeId }))
      }
      return
    }
    if (was === 'contest') {
      // The challenger went away while the live house was being asked.
      if (house.contest?.challenger === peer) { this.#timers.clear(house.contest.timer); house.contest = undefined }
      return
    }
    // The house socket closed: its routes, its listen and its deny list go with it (5.6: memory only).
    if (this.#houses.get(house.id) === house) this.#houses.delete(house.id)
    this.#clearListen(house)
    for (const device of house.routes.values()) {
      device.house = undefined
      // The house went away: that is not the device's failure, and its IP is not charged.
      device.pairPending = false
      this.#drop(device, WS_CLOSE.goingAway)
    }
    house.routes.clear()
    this.#log('house.down', { houses: this.#houses.size })
    if (house.contest) this.#contestTimeout(house)
  }

  #armSweep(): void {
    const every = Math.max(10, Math.min(10_000, Math.floor(this.limits.idleMs / 3)))
    this.#sweep = this.#timers.set(() => { this.#runSweep(); if (!this.#stopped) this.#armSweep() }, every)
  }

  /**
   * Idle sockets close (5.7), and the relay-wide buffered sum is brought up to date with each socket. Rate counters
   * whose windows all ended, accounts past their TTL and bans past their end are forgotten.
   */
  #runSweep(): void {
    const now = this.#clock.mono()
    for (const p of [...this.#peers]) {
      // A paused socket is silent because the relay does not read it.
      if (p.pauseTimer === undefined && now - p.lastSeen > this.limits.idleMs) { this.#log('idle', { leg: p.leg }); this.#drop(p, WS_CLOSE.goingAway); continue }
      this.#requeue(p, p.conn.buffered())
    }
    // In order of last use, and every window starts at or before it: the first one used within a window ends the pass.
    const rateTtl = Math.max(this.limits.pairMissWindowMs, MINUTE_MS)
    for (const [key, r] of this.#rates) {
      if (now - r.used < rateTtl) break
      this.#rates.delete(key)
    }
    // In order of window start: the first window still open ends the pass.
    for (const [ip, e] of this.#pairFails) {
      if (now - e.start < this.limits.pairFailWindowMs) break
      this.#pairFails.delete(ip)
    }
    for (const [key, e] of this.#floods) {
      if (now - e.start < this.limits.floodWindowMs) break
      this.#floods.delete(key)
    }
    for (const [id, q] of this.#quotas) {
      if (now - q.dayStart < DAY_MS) break
      this.#quotas.delete(id)
    }
    // In order of last use: the first live account ends the pass. One online is kept and moves to the end.
    const ttl = Math.max(1, this.limits.accountTtlMs)
    for (const [id, a] of this.#accounts) {
      if (now - a.used < ttl) break
      this.#accounts.delete(id)
      if (this.#houses.get(id)?.account === a) { a.used = now; this.#accounts.set(id, a) }
    }
    for (const [id, until] of this.#operatorBans) if (until <= now) this.#operatorBans.delete(id)
    for (const [id, b] of this.#autoBans) if (b.forget <= now) this.#autoBans.delete(id)
  }
}

/**
 * The counts of one group (IPv4 keys, IPv6 keys or /48s; by sockets or by pending ones), bucketed by their value, so
 * that "who holds the most" is the top bucket: O(1) (T8S-2). Every count moves by one at a time, so `max` follows it in
 * one step down; an empty count (0) is in no bucket. Buckets go up to the group's ceiling.
 */
class CountIndex {
  readonly #buckets: (Set<ConnCount> | undefined)[] = []
  #max = 0

  move(c: ConnCount, from: number, to: number): void {
    if (from > 0) this.#buckets[from]?.delete(c)
    if (to > 0) (this.#buckets[to] ??= new Set()).add(c)
    if (to > this.#max) this.#max = to
    while (this.#max > 0 && !this.#buckets[this.#max]?.size) this.#max--
  }

  /** A count with the highest value, or undefined when the group is empty. */
  top(): ConnCount | undefined {
    const b = this.#buckets[this.#max]
    if (!b) return undefined
    for (const c of b) return c
    return undefined
  }

  clear(): void {
    this.#buckets.length = 0
    this.#max = 0
  }
}

/** Whether one more socket on `leg` fits the counts `c` of one key (none yet: it fits). */
function fitsCount(c: ConnCount | undefined, leg: Leg | undefined, conns: number, pending: number, houses: number): boolean {
  if (!c) return true
  return c.conns < conns && c.pending < pending && (leg !== 'house' || c.houses < houses)
}

/** Starts a new verification minute for `r` when the last one ended. */
function rollVerifies(r: Rates, now: number): void {
  if (r.verifies === 0 || now - r.verifyStart >= MINUTE_MS) { r.verifies = 0; r.verifyStart = now }
}

function errorName(e: unknown): string {
  return e instanceof Error ? e.name : 'unknown'
}
