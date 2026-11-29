// Limits of the relay (fio-spec 5.7, 5.1, 5.6). The wire constants come from the remote module; the ones that exist
// only at the relay live here. Every structure the relay keeps has a ceiling derived from these numbers.
import {
  AUTH_DEADLINE_MS, FAIL_DELAY_MS, MAX_OUTER, MAX_PRE_AUTH, ROUTES_PER_HOUSE,
} from '../../../src/remote/index.ts'
import { limitEnvName } from './net.ts'

export const RELAY_LIMITS = {
  /** Biggest frame before the socket is admitted or authenticated (5.7). */
  maxPreAuth: MAX_PRE_AUTH,
  /** Biggest frame after; also the `maxPayload` of the WebSocket server, so a bigger one never gets buffered. */
  maxOuter: MAX_OUTER,
  /** From socket open to the one D_ADMIT, D_PAIR or H_AUTH (5.7). */
  authDeadlineMs: AUTH_DEADLINE_MS,
  /** Every uniform refusal goes out at arrival + this (5.3). */
  failDelayMs: FAIL_DELAY_MS,
  /** No frame received for this long closes the socket (5.7). */
  idleMs: 90_000,
  /** How long the first house has to answer LINK_PING when a second one proves the same key (5.1). */
  secondHousePingMs: 5_000,
  connsPerIp: 20,
  pendingPerIp: 5,
  /**
   * Sockets of the house leg per IP key, pending or open. A person rarely has more than two or three houses, and a
   * house that reconnects holds a second socket while the first is asked (5.1): three houses, two sockets each.
   */
  housesPerIp: 6,
  /**
   * The same two ceilings for an IPv4 address, which is not one subscriber as a /64 is: behind a CGNAT, thousands share
   * it (T8R-5). Larger, and the process-wide ceilings, which make room at the expense of the key that holds the most
   * (T8R-1, T8R-2), keep one address from taking the relay.
   */
  connsPerIp4: 100,
  housesPerIp4: 30,
  routesPerHouse: ROUTES_PER_HOUSE,
  /** D_PAIR with no listen, per IP, in `pairMissWindowMs`; beyond it every D_PAIR of that IP is refused (5.7). */
  pairMissPerIp: 5,
  /**
   * The same count for an IPv6 /48, ten times the key's. Every D_PAIR and every H_PAIR_LISTEN counts, hit or not: the
   * search for a code goes at one pace however it is asked (T8R-6).
   */
  pairMissPer48: 50,
  pairMissWindowMs: 60_000,
  /**
   * Pair routes of one device IP that ended before the house sent P4, in `pairFailWindowMs`; beyond it every D_PAIR of
   * that IP is refused until the window ends (3.4, E-16). These failures happen before the house opened a P3, so they
   * never count for its PAIR_LOCKOUT: they are counted here, against the device's IP, and never touch the house. Ten, not
   * five: houses behind one NAT fail honestly too.
   */
  pairFailPerIp: 10,
  pairFailWindowMs: 3_600_000,
  /** IPs whose pair failures are kept at once; a full table forgets the oldest window first. */
  maxPairFailIps: 10_000,
  /** Bytes waiting towards one device (one route): above it the route is dropped (5.7). */
  routeQueueBytes: 1024 * 1024,
  /** Bytes waiting towards one house: a route that writes while it is above this is dropped (5.7). */
  houseQueueBytes: 8 * 1024 * 1024,
  /**
   * Bytes waiting in all the queues of one house together: its own socket and every route. A write that would pass it
   * drops the route involved, as a full queue does. Far below `maxBufferedBytes` over the houses one process serves,
   * so that a few houses that never read cannot hold the relay-wide ceiling. While it is below `houseQueueBytes`, it is
   * also the ceiling of the house socket alone.
   */
  houseBufferedBytes: 4 * 1024 * 1024,
  /** Pair listens: one active per house, this many per hour per house (5.7). Counted per houseId: reconnecting keeps it. */
  listensPerHour: 10,
  /** Frames from a house to routeIds it never had before its socket closes (5.4). Counted per houseId. */
  houseDiscards: 3,
  /** Ceiling of sockets on one relay process. */
  maxConns: 10_000,
  /**
   * Sockets not yet admitted or authenticated, in the whole process: 20 % of `maxConns`. Lower it with `maxConns`.
   * Pending sockets are what an attacker gets for free; admitted ones cost a ticket or a house key. When it is full a
   * new socket is not refused: the oldest pending socket of the key (or /48) that holds the most goes instead (T8R-1).
   */
  maxPending: 2_000,
  /**
   * IP keys (and IPv6 /48s) whose rate counters (misses, verifications) are kept at once. A full table forgets the one
   * used longest ago, preferring one with no socket open: losing a stranger's counter for a minute is cheap, refusing
   * every new IP is not. Its size never decides whether a socket is accepted.
   */
  maxRateIps: 20_000,

  // ---- The /48 around an IPv6 /64: one tunnel broker hands out 65 536 /64s at once, so a /64 alone is no ceiling --
  // Ten times the /64 ceilings. IPv4 has no second level.

  connsPer48: 200,
  pendingPer48: 50,
  housesPer48: 60,
  verifiesPer48PerMinute: 600,

  // ---- Per-house accounts: what a house used, kept by houseId so that reconnecting does not reset it ------------

  /**
   * Accounts kept at once. Twice `maxConns`: every socket could be a house, and as many again recently offline. An
   * account is a few dozen numbers (~300 bytes), so the table stays under ~6 MiB.
   */
  maxAccounts: 20_000,
  /** An account nobody used for this long is forgotten. One hour: the window of `listensPerHour`. */
  accountTtlMs: 3_600_000,

  // ---- Routed traffic: one token bucket per house and per direction (d2h, h2d), for frames and for bytes ---------

  /**
   * Routed frames per second, per direction (DATA from the devices; ROUTE_DATA from the house). Real use: 20 devices
   * peeking a terminal at ~25 updates/s is 500 frames/s house-to-device; twice that leaves room for bursts of acts.
   */
  routeFramesPerSecond: 1_000,
  /** Frames a direction may send at once: four seconds at the full rate (a reconnect of every device at once). */
  routeFramesBurst: 4_000,
  /**
   * Routed bytes per second, per direction. Real use: 20 devices, each a terminal (~20 KiB/s) and a tab photo of up to
   * MAX_OUTER (256 KiB) every ~2 s, is ~2.9 MiB/s; 4 MiB/s keeps ~40% above it.
   */
  routeBytesPerSecond: 4 * 1024 * 1024,
  /**
   * Bytes a direction may send at once: what the queue ceilings already let a house have in flight, every route queue
   * full (ROUTES_PER_HOUSE × routeQueueBytes = 32 MiB) plus the house queue (8 MiB). 160 photos of MAX_OUTER.
   */
  routeBytesBurst: 40 * 1024 * 1024,

  // ---- A device that overflows the uplink (d2h) -----------------------------------------------------------------
  // The uplink is the devices' traffic, not the house's: an overflow costs the ticket and the IP that sent it, never
  // the house account, so a stolen device cannot get its own house banned (and with it, the revocation kept out).

  /**
   * Each route has a d2h bucket of its own, this percent of the house's (rates and bursts). Only its own overflowing
   * is the device's fault and costs its ticket and its IP; one device alone cannot empty the house's bucket, so it
   * cannot make another device of the house pay (T8R-3). When the house's bucket does run dry (several devices at
   * once), the route that spent the most in the last second goes, and no ticket is refused.
   */
  deviceFlowPercent: 50,
  /** A ticket whose route overflowed d2h is refused by the relay for this long, as the ticket of an offline house. */
  ticketDenyMs: 600_000,
  /** Tickets so refused, kept at once; a full table forgets the oldest first. */
  maxDeniedTickets: 10_000,
  /**
   * d2h overflows of one IP towards one house in `floodWindowMs`; beyond it every D_ADMIT of that IP to that house is
   * refused with no check. Per pair, not per IP: it punishes who floods a house, not everyone behind the same CGNAT.
   */
  floodsPerIp: 5,
  floodWindowMs: 600_000,

  // ---- Bytes a house routes, both directions together (B-5) -------------------------------------------------------
  // A peek session of one device: a terminal is ~20 KiB/s (72 MiB/h); with a tab photo of up to 256 KiB every ~2 s it
  // is ~150 KiB/s (~530 MiB/h). A busy house, 4 devices peeking photos for an hour: ~2.1 GiB/h. A busy day, 8 such
  // hours: ~17 GiB. The quotas sit about twice above: they stop a house that relays a film, not one that is used.

  /** Bytes per house per hour, both directions; past it, its routes are refused as a limit until the hour ends. */
  houseBytesPerHour: 4 * 1024 * 1024 * 1024,
  /** Bytes per house per day, both directions. */
  houseBytesPerDay: 32 * 1024 * 1024 * 1024,

  // ---- The house's own frames ---------------------------------------------------------------------------------

  /**
   * H_DENY frames per minute per house. Each one walks the deny list (up to DENY_MAX) and the routes, so it has its
   * own bucket. The house sends its whole list (at most 4 frames of 256) when the link comes up, then one per
   * revocation: 30/min is a full list every 8 s, a link that flaps every 8 s.
   */
  denyPerMinute: 30,
  /** H_DENY frames at once: four full lists. */
  denyBurst: 16,
  /**
   * Every other frame of the house that is not ROUTE_DATA (LINK_PING, LINK_PONG, ROUTE_CLOSE, H_PAIR_LISTEN,
   * H_PAIR_CANCEL), per second. Real use: a LINK_PING every 5 s and a ROUTE_CLOSE per route that ends.
   */
  controlPerSecond: 20,
  /** Control frames at once: every route closing together (32) three times over. */
  controlBurst: 100,

  // ---- Violations and the automatic ban ----------------------------------------------------------------------

  /** Violations (a bucket overflow, the discard ceiling) in `violationWindowMs` that ban a house. */
  violationsToBan: 5,
  violationWindowMs: 600_000,
  /**
   * After a violation, overflows of the same house in this gap shed the traffic but are not counted again: one flood
   * is one violation per second, so a noisy device does not ban its house in one burst.
   */
  violationGapMs: 1_000,
  /** The first automatic ban; each new one within `banMemoryMs` of the last doubles it, up to `banMaxMs`. */
  banBaseMs: 60_000,
  banMaxMs: 3_600_000,
  /** How long after a ban ends the relay remembers it, for the next one to be longer. */
  banMemoryMs: 86_400_000,
  /** Automatic ban records kept at once (the oldest goes first). As many as the sockets of one process. */
  maxAutoBans: 10_000,
  /** Entries of the operator's list (`ban`, `setBans`). A bigger list is truncated, and the truncation is logged. */
  maxOperatorBans: 10_000,

  // ---- Process-wide ceilings ---------------------------------------------------------------------------------

  /**
   * Bytes waiting in all sockets together. The per-socket caps add up to ~10 GiB at `maxConns`; the process keeps at
   * most this (a quarter of a 1 GiB node). Above it the writer is never what goes: the houses that hold the most lose
   * their biggest queues, and each house cut so counts one violation.
   */
  maxBufferedBytes: 256 * 1024 * 1024,
  /**
   * After an overflow of `maxBufferedBytes`, queues are cut until the relay holds at most this percent of it. Half:
   * the search for the biggest queues walks every socket, so each run must free enough that it does not run again soon.
   */
  bufferedShedPercent: 50,
  /**
   * Signature verifications (H_AUTH, D_ADMIT) per IP per minute. Three per socket the IP may hold (`connsPerIp` 20):
   * every device behind one NAT reconnecting three times a minute. Above it the uniform refusal goes with no check.
   */
  verifiesPerIpPerMinute: 60,
  /**
   * Signature verifications per second in the whole process, a token bucket of one second. Each H_AUTH or D_ADMIT is
   * two or three ECDSA checks on the libuv pool; this keeps the pool for honest work when many IPs ask at once. Above
   * it the uniform refusal goes with no check, as with the per-IP cap.
   */
  verifiesPerSecond: 1_000,
  /**
   * A band of its own, beside `verifiesPerSecond`, for the houses the relay already knows: an account seen within
   * `accountTtlMs` and no violation in `violationWindowMs`. The house that reconnects, and a device of a house online,
   * still verify while strangers hold the process budget (T8R-1).
   */
  verifiesKnownPerSecond: 200,
  /**
   * One house takes at most this percent of that band in a second (T8S-1): a stranger with houses of his own, known
   * and behaved, takes his slice and not everyone else's. Per houseId, not per IP, so a CGNAT with many houses is not
   * slowed by it.
   */
  verifiesKnownPerHousePercent: 10,
  /**
   * While the process budget is under half, each IP key verifies at most this many a second, and each IPv6 /48 the
   * second number: the budget left is shared, not taken by whoever asks fastest.
   */
  verifiesPerIpPerSecondShort: 1,
  verifiesPer48PerSecondShort: 10,
} as const

export type RelayLimits = { -readonly [K in keyof typeof RELAY_LIMITS]: number }

/**
 * Constants of the wire (spec 0.2): what a house and a device expect of any relay. Code may pass them (the tests do);
 * the environment may not, so a value copied from a forum cannot turn off the uniform refusal (`failDelayMs`) or make
 * every pending socket hold 100 MB (`maxOuter`).
 */
export const WIRE_LIMITS = ['maxPreAuth', 'maxOuter', 'authDeadlineMs', 'failDelayMs', 'routesPerHouse'] as const

export type TunableLimit = Exclude<keyof RelayLimits, (typeof WIRE_LIMITS)[number]>

const KIB = 1024
const MIB = 1024 * KIB
const GIB = 1024 * MIB
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * What each operational limit may be set to through `RELAY_LIMIT_<NAME>`, [min, max]. Outside it the relay refuses to
 * start. The floors keep a limit from turning into an outage (a route queue below one MAX_OUTER frame drops every
 * photo); the ceilings keep it from turning into no limit at all.
 */
export const LIMIT_RANGES: Readonly<Record<TunableLimit, readonly [number, number]>> = {
  idleMs: [10_000, HOUR],
  secondHousePingMs: [1_000, MINUTE],
  connsPerIp: [1, 1_000],
  pendingPerIp: [1, 1_000],
  housesPerIp: [1, 1_000],
  connsPerIp4: [1, 10_000],
  housesPerIp4: [1, 10_000],
  // These three hold up E-16 (the 10^9 codes against the pace of the search): a constant of security, nearly.
  pairMissPerIp: [1, 20],
  pairMissPer48: [1, 200],
  pairMissWindowMs: [MINUTE, HOUR],
  pairFailPerIp: [1, 1_000],
  pairFailWindowMs: [MINUTE, DAY],
  maxPairFailIps: [100, 10_000_000],
  routeQueueBytes: [MAX_OUTER, 64 * MIB],
  houseQueueBytes: [MAX_OUTER, 256 * MIB],
  houseBufferedBytes: [MAX_OUTER, 64 * MIB],
  listensPerHour: [1, 1_000],
  houseDiscards: [1, 1_000],
  maxConns: [1, 1_000_000],
  maxPending: [1, 1_000_000],
  maxRateIps: [100, 10_000_000],
  connsPer48: [1, 100_000],
  pendingPer48: [1, 100_000],
  housesPer48: [1, 100_000],
  verifiesPer48PerMinute: [1, 1_000_000],
  maxAccounts: [100, 10_000_000],
  accountTtlMs: [MINUTE, DAY],
  routeFramesPerSecond: [1, 1_000_000],
  routeFramesBurst: [1, 10_000_000],
  routeBytesPerSecond: [KIB, GIB],
  routeBytesBurst: [MAX_OUTER, 4 * GIB],
  deviceFlowPercent: [10, 100],
  houseBytesPerHour: [64 * MIB, 256 * GIB],
  houseBytesPerDay: [256 * MIB, 4096 * GIB],
  ticketDenyMs: [1_000, DAY],
  maxDeniedTickets: [100, 10_000_000],
  floodsPerIp: [1, 1_000],
  floodWindowMs: [1_000, DAY],
  denyPerMinute: [1, 10_000],
  // The house sends its whole list, up to four frames, when its link comes up.
  denyBurst: [4, 10_000],
  controlPerSecond: [1, 10_000],
  controlBurst: [1, 100_000],
  violationsToBan: [1, 1_000],
  violationWindowMs: [1_000, DAY],
  violationGapMs: [1, MINUTE],
  banBaseMs: [1_000, DAY],
  banMaxMs: [1_000, 7 * DAY],
  // Below an hour the escalation of bans forgets too soon to escalate.
  banMemoryMs: [HOUR, 30 * DAY],
  maxAutoBans: [100, 10_000_000],
  maxOperatorBans: [100, 10_000_000],
  // A ceiling past what a host holds is no ceiling; 4 GiB is a large host's quarter.
  maxBufferedBytes: [16 * MIB, 4 * GIB],
  // Each shed walks every socket: freeing less than a quarter of the ceiling would make it run on almost every write.
  bufferedShedPercent: [25, 75],
  verifiesPerIpPerMinute: [1, 100_000],
  // What a libuv pool verifies in a second, about; past it the budget no longer protects the pool.
  verifiesPerSecond: [1, 20_000],
  verifiesKnownPerSecond: [1, 5_000],
  verifiesKnownPerHousePercent: [1, 100],
  verifiesPerIpPerSecondShort: [1, 1_000],
  verifiesPer48PerSecondShort: [1, 10_000],
}

/** WebSocket close codes the relay uses. A uniform refusal is always 1000 with no reason (5.3). */
export const WS_CLOSE = {
  normal: 1000,
  goingAway: 1001,
  unsupported: 1003,
  policy: 1008,
  tooBig: 1009,
} as const

/**
 * Pairs of limits where the first must not pass the second (T8R-7). Each range alone can hold a value that makes the
 * other limit dead or contradicts it: a pending ceiling above the socket ceiling, a house's buffer above the relay's,
 * a key allowed more than its /48, a first ban longer than the longest.
 */
const LIMIT_ORDER: readonly (readonly [keyof RelayLimits, keyof RelayLimits])[] = [
  ['maxPending', 'maxConns'],
  ['connsPerIp4', 'maxConns'],
  ['connsPer48', 'maxConns'],
  ['housesPerIp', 'connsPerIp'],
  ['housesPerIp4', 'connsPerIp4'],
  ['connsPerIp', 'connsPer48'],
  ['pendingPerIp', 'pendingPer48'],
  ['housesPerIp', 'housesPer48'],
  ['pairMissPerIp', 'pairMissPer48'],
  ['verifiesPerIpPerMinute', 'verifiesPer48PerMinute'],
  ['verifiesPerIpPerSecondShort', 'verifiesPer48PerSecondShort'],
  ['verifiesKnownPerSecond', 'verifiesPerSecond'],
  ['routeQueueBytes', 'houseBufferedBytes'],
  ['houseBufferedBytes', 'maxBufferedBytes'],
  ['banBaseMs', 'banMaxMs'],
  ['houseBytesPerHour', 'houseBytesPerDay'],
]

/**
 * The relations among `l` that do not hold, as `[a, b]` (a passes b). The start refuses on any of them, naming both;
 * the tests that inject limits straight into the core are not checked.
 */
export function limitConflicts(l: RelayLimits): (readonly [keyof RelayLimits, keyof RelayLimits])[] {
  return LIMIT_ORDER.filter(([a, b]) => l[a] > l[b])
}

/** Throws on the first relation that does not hold, naming the two variables, never their values. */
export function assertLimitRelations(l: RelayLimits): void {
  const c = limitConflicts(l)[0]
  if (c) throw new Error(`limites em conflito: ${limitEnvName(c[0])} não pode passar de ${limitEnvName(c[1])}`)
}
