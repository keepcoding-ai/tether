// Every limit of the portal in one place (fio-spec 5.8; plano §2, threat "DoS na casa pelo relay": tickets, limits at the
// relay per house and IP, ceilings at the portal per device). The values that already existed are unchanged; the two
// per-device rates and the strike count are new. Pure: no node:*.
import { ADMIT_TTL_S, ROUTES_PER_HOUSE, SESSIONS_PER_DEVICE } from '../remote/index.ts'
import { FILE_CHUNKS_PER_DEVICE_PER_MIN } from '../remote/files.ts'
import { PEEK_FRAME_MAX_BYTES, PEEK_RING_MAX_BYTES, PEEK_WINDOW_BYTES } from '../remote/peek.ts'

export interface Limits {
  /** Routes the relay may hold open on the house's socket (admissions, pairing and sessions together). */
  routesPerHouse: number
  /** Live sessions of one device, and its pending handshakes: over it the oldest makes room for the new one (house.ts). */
  sessionsPerDevice: number
  /** Every session of the portal, all devices together. */
  sessionsMax: number
  /** Spec 5.8: handshakes per minute per ticketId hint that is no live ticket of an active device. */
  hsPerTicketPerMin: number
  /** Spec 5.8: handshakes pending in total; at it, only a paired device's still enters, in the place of another. */
  hsPendingMax: number
  /** A ticketId that went over its rate stays in H_DENY this long (spec 5.8: 10 minutes). */
  hsRateDenyS: number
  /** Requests in flight per session; above it the request is answered `limit`. */
  inflightMax: number
  /**
   * Frames waiting on one route. A device keeps at most `inflightMax` requests open, plus a handshake frame or a CLOSE:
   * twice that leaves room for an honest burst; more is a relay or device flooding the house's memory, and the route goes.
   */
  routeQueueMax: number
  /**
   * Bytes of the frames waiting on one route (B-3 of the RR2 gate): the frame count alone let a relay hold 32 frames of
   * MAX_INNER on each of 32 routes, 256 MiB. 1 MiB is the relay's own queue per route (fio-spec 5.7); over it the route goes.
   */
  routeQueueBytesMax: number
  /** Bytes waiting on every route of the house together: 8 MiB, the relay's queue of the house socket (5.7). Over it, the route that would pass it goes. */
  houseQueueBytesMax: number
  /**
   * Requests per minute per device, all its sessions together. The app asks for the attention list when it opens and
   * then watches; a person tapping through screens makes a few per second at most. 120 is two per second sustained:
   * far above a person, far below a loop.
   */
  reqPerDevicePerMin: number
  /**
   * Gestures (E-11: what the person's own input does: lock, revoke, and later typing) per minute per device. A gesture
   * is slower than a read and costs the machine more, so the ceiling is a quarter of the requests': one every 2 s.
   */
  gesturesPerDevicePerMin: number
  /**
   * Speeches (channels.say) per minute per device (RR4 4.2a). The channels' rules pace a reaction, a vote change and a poll,
   * never a speech, and a speech reaches every agent of the channel: its own ceiling, which stays when the gestures' grows
   * (typing in a terminal will be a gesture too). Refused with `limit` and `slow-down`; it counts as a strike like the others.
   */
  speechPerDevicePerMin: number
  /**
   * Chunk requests of files (channels.file, channels.upload) per minute per device (RR4 4.3): they are counted here and NOT
   * against `reqPerDevicePerMin`, each as a whole chunk, so this is the device's bytes of files a minute
   * (src/remote/files.ts FILE_BYTES_PER_DEVICE_PER_MIN). Over it, `limit` with `slow-down`, a strike like the others.
   */
  fileChunksPerDevicePerMin: number
  /**
   * Requests refused by the two rates above, within one minute, before the session is closed (CLOSE 0x07). Five is the
   * number of attempts a pairing ticket tolerates (plano §2): enough for a bug or a retry, not for insisting.
   */
  strikesMax: number
  /**
   * admit.renew is exempt from proof (a device without a credential must keep its admission), never from a ceiling: each
   * accepted renewal writes the registry and, once a newer ticket is used, adds a deny entry at the relay for 30 days. At
   * most one per device in this long, counted from the last ticket a renewal issued, used or not: it is on disk.
   */
  renewMinGapS: number
  /** A renewal is accepted only once the ticket in use lived this long (half of ADMIT_TTL): an unused one never makes a repeat wait. */
  renewMinAgeS: number
  /**
   * Tickets of one device still alive that are denied, or will be when its newest one is used, in the registry and in the
   * relay's list. With the two rules above a device reaches at most 30 d / 20 h = 36; a person's device, renewing past half
   * its ticket, holds one or two, and one more for each answer it lost. A renewal that would pass the ceiling is refused:
   * the list never grows because of one device.
   */
  deniedPerDevice: number
  /** keyIds of past admission keys kept per device (E-2), as the registry keeps them. */
  usedKeyIdsPerDevice: number
  /** Live deny entries the handshake rate (hsRateDenyS) may hold at the relay: the hint is unauthenticated. */
  rateDenyMax: number
  /**
   * Room of the relay's list (DENY_MAX) that renewals and the handshake rate never take: a revocation always fits. Budget:
   * 32 devices × deniedPerDevice (512) + rateDenyMax (256) + this (256) = DENY_MAX.
   */
  denyRevokeReserve: number
  /**
   * At most one change of K_T in this long for a full deny list (R_NOTICE 0x02 confirmed as `deny-full`, fio-spec 6.1 E-6):
   * a second one inside the window is only audited, so a list that fills again never turns into a loop of changes.
   */
  ticketRotateEveryS: number
  /**
   * H_DENY frames the house sends, a token bucket: this many a minute, this many at once. The relay's own bucket per house
   * (30 a minute, burst 16, remote/relay/src/limits.ts) refuses what passes it with R_NOTICE 0x02 and counts a violation;
   * five in ten minutes ban the house. Below it with room to spare, even across a portal restart (two full bursts of 8
   * still fit one of 16), so an honest house never bans itself. What waits is joined into frames of up to 256 entries.
   */
  denyFramesPerMin: number
  denyFramesBurst: number
  /**
   * An R_NOTICE 0x02 that is not a full list (the house's own count says so) after an H_DENY: the relay's bucket ran out.
   * The house sends no H_DENY for this long, doubled for each such refusal within ten minutes and capped at the second
   * value; the entries of the frames still in flight wait in the queue. Never more than four refusals in ten minutes.
   */
  denyRateHoldS: number
  denyRateHoldMaxS: number

  // ---- peeking at a terminal (RR6 6.2, fio-spec 19; src/remoted/terminal.ts) ----------------------------------------
  /**
   * Terminals one device peeks at, all its sessions together. A phone shows one; two leave room for a second tab or the
   * moment of a reconnection. Over it, the open is refused (`too-many`).
   */
  peekPerDevice: number
  /** Terminals peeked at by every device of the house together: each one is an observer's work at tetherd and memory here. */
  peekPerHouse: number
  /** How long output waits to leave with what follows it (one frame per burst, not one per write of the PTY). */
  peekFlushMs: number
  /** Bytes written on one stream and not acknowledged by the device (the wire's PEEK_WINDOW_BYTES): the house writes no more until an acknowledgement. */
  peekWindowBytes: number
  /** The most one BIN frame carries (the wire's PEEK_FRAME_MAX_BYTES). */
  peekFrameBytes: number
  /**
   * The HARD ceiling of what waits at the house for one stream's window to open, the cost of each piece included. Over it
   * the whole of it is dropped and the stream waits for a new screen: memory per stream never passes this plus the window.
   */
  peekPendingBytesMax: number
  /** The same ceiling for every stream of the house together; over it, the stream that holds the most is the one dropped. */
  peekHousePendingBytesMax: number
  /** The tail of the pane's ring a screen starts from (the wire's PEEK_RING_MAX_BYTES; never above `peekPendingBytesMax`). */
  peekRingBytes: number
  /**
   * A pane's ring is asked of tetherd again at most this often for streams that were dropped (a first screen never waits):
   * each asking makes tetherd join and write up to its whole ring, so a flood with a slow device costs it one ring per gap.
   */
  peekResyncGapMs: number
  /** A stream with bytes written and no acknowledgement for this long is closed (`stalled`): nobody is drawing it. */
  peekStallMs: number
  /** How long tetherd may take to answer an observer's attach before the open fails (`timeout`). */
  peekAttachTimeoutMs: number
  /** Acknowledgements of one stream in a second; over it the stream is closed (`protocol`): an honest device sends a handful. */
  peekAcksPerSec: number
  /**
   * Messages of keys (peek.terminal.input) per minute per device, counted here and NOT against the requests' nor the
   * gestures' rate: the screen joins the keys of 100 ms into one message, so a person typing sends ten a second at most.
   * Over it, `limit` with `slow-down`, a strike like the others.
   */
  typingPerDevicePerMin: number
  /** Bytes of keys per minute per device: a long paste, never a file. Over it, `limit` with `slow-down`. */
  typingBytesPerDevicePerMin: number
  /** Terminal sessions of one device whose count of keys is remembered across a reconnection, and for how long without use. */
  typingLanesPerDevice: number
  typingLaneTtlMs: number
  /** While keys keep coming, the audit says how many bytes of them a terminal session took at most this often (and when it ends). */
  typingAuditEveryMs: number
  /**
   * Backpressure on the ONE socket to the relay, by its `bufferedAmount` (every device's frames share it, so no step names a
   * device and none closes the link). At or over `relaySoftBytes`, what can be remade is held and coalesced: the terminals'
   * streams wait (their own ceilings turn what waited into a new screen) and the `*.changed` events wait in their feeds (the
   * last state goes once the queue drains). At or over `relayHardBytes`, the house also stops producing the photos of a tab
   * (`peek.browser.shot` and `.part` answer `limit` with `slow-down`; the screen takes the next one). Answers, closes and
   * denials always go, in their order.
   */
  relaySoftBytes: number
  relayHardBytes: number

  // ---- the proofs of presence (src/remoted/uv.ts, src/remoted/codes.ts) ----------------------------------------------
  /**
   * Wrong proofs in a row of one way (the lock, the code) of one device before that way waits `uvWaitMs`, doubled by each
   * further wrong one up to `uvWaitMaxMs`. The other way and the other devices never wait by it.
   */
  uvWrongMax: number
  uvWaitMs: number
  uvWaitMaxMs: number
  /**
   * Wrong codes of one device within `codeWrongWindowMs` at which the person is warned on the machine. Nothing stops by it:
   * at one guess per `uvWaitMaxMs`, with three codes in a million good at any time, a paired device has about one chance in
   * a thousand a day, so what ends a guesser is the revocation the warning asks for.
   */
  codeGuessWarn: number
  codeWrongWindowMs: number
  /** Wrong codes of the window kept on the disk, every device together; past it the oldest go. */
  codeWrongKept: number
}

export const LIMITS: Readonly<Limits> = Object.freeze({
  routesPerHouse: ROUTES_PER_HOUSE,
  sessionsPerDevice: SESSIONS_PER_DEVICE,
  sessionsMax: 32,
  hsPerTicketPerMin: 6,
  hsPendingMax: 32,
  hsRateDenyS: 600,
  inflightMax: 16,
  routeQueueMax: 2 * 16,
  routeQueueBytesMax: 1024 * 1024,
  houseQueueBytesMax: 8 * 1024 * 1024,
  reqPerDevicePerMin: 120,
  gesturesPerDevicePerMin: 30,
  speechPerDevicePerMin: 30,
  fileChunksPerDevicePerMin: FILE_CHUNKS_PER_DEVICE_PER_MIN,
  strikesMax: 5,
  renewMinGapS: 20 * 3600,
  renewMinAgeS: ADMIT_TTL_S / 2,
  deniedPerDevice: 16,
  usedKeyIdsPerDevice: 64,
  rateDenyMax: 256,
  denyRevokeReserve: 256,
  ticketRotateEveryS: 3600,
  denyFramesPerMin: 20,
  denyFramesBurst: 8,
  denyRateHoldS: 60,
  denyRateHoldMaxS: 600,
  peekPerDevice: 2,
  peekPerHouse: 8,
  peekFlushMs: 50,
  peekWindowBytes: PEEK_WINDOW_BYTES,
  peekFrameBytes: PEEK_FRAME_MAX_BYTES,
  peekPendingBytesMax: 256 * 1024,
  peekHousePendingBytesMax: 1024 * 1024,
  peekRingBytes: PEEK_RING_MAX_BYTES,
  peekResyncGapMs: 2_000,
  peekStallMs: 30_000,
  peekAttachTimeoutMs: 10_000,
  peekAcksPerSec: 64,
  typingPerDevicePerMin: 600,
  typingBytesPerDevicePerMin: 256 * 1024,
  typingLanesPerDevice: 4,
  typingLaneTtlMs: 15 * 60_000,
  typingAuditEveryMs: 10_000,
  relaySoftBytes: 1024 * 1024,
  relayHardBytes: 4 * 1024 * 1024,
  uvWrongMax: 5,
  uvWaitMs: 30_000,
  uvWaitMaxMs: 5 * 60_000,
  codeGuessWarn: 10,
  codeWrongWindowMs: 24 * 3600_000,
  codeWrongKept: 200,
})

const WINDOW_MS = 60_000

/** `limit`: refuse this request (answer 0x07 and audit); `close`: the device insisted, end the session. */
export type LimitVerdict = 'ok' | 'limit' | 'close'

/**
 * The per-device rate of one minute, sliding. Memory is bounded by the limits themselves (never more than the ceiling of
 * instants per list), so a device cannot grow it. A refused request does not count against the window (the device
 * recovers when it stops) but is a strike; the strikes also slide over a minute.
 */
type LimiterLimits = Pick<Limits, 'reqPerDevicePerMin' | 'gesturesPerDevicePerMin' | 'strikesMax'> & Partial<Pick<Limits, 'speechPerDevicePerMin' | 'fileChunksPerDevicePerMin' | 'typingPerDevicePerMin'>>

export class DeviceLimiter {
  readonly #lim: LimiterLimits
  readonly #reqs: number[] = []
  readonly #gestures: number[] = []
  readonly #speech: number[] = []
  readonly #files: number[] = []
  readonly #typing: number[] = []
  readonly #strikes: number[] = []

  constructor(lim: LimiterLimits = LIMITS) { this.#lim = lim }

  /** Every request, before it is looked at. */
  request(nowMs: number): LimitVerdict { return this.#take(this.#reqs, this.#lim.reqPerDevicePerMin, nowMs) }

  /** A request the gate let through whose line is a gesture. */
  gesture(nowMs: number): LimitVerdict { return this.#take(this.#gestures, this.#lim.gesturesPerDevicePerMin, nowMs) }

  /** A new speech (not a repeat of an act already done), once the body is checked. */
  speech(nowMs: number): LimitVerdict { return this.#take(this.#speech, this.#lim.speechPerDevicePerMin ?? LIMITS.speechPerDevicePerMin, nowMs) }

  /** A chunk request of a file (in place of `request`): the device's bytes of files a minute, by whole chunks. */
  fileChunk(nowMs: number): LimitVerdict { return this.#take(this.#files, this.#lim.fileChunksPerDevicePerMin ?? LIMITS.fileChunksPerDevicePerMin, nowMs) }

  /** A message of keys into a terminal (in place of `request` and of `gesture`): the device's own rate of typing. */
  typing(nowMs: number): LimitVerdict { return this.#take(this.#typing, this.#lim.typingPerDevicePerMin ?? LIMITS.typingPerDevicePerMin, nowMs) }

  #take(list: number[], max: number, nowMs: number): LimitVerdict {
    prune(list, nowMs)
    if (list.length < max) { list.push(nowMs); return 'ok' }
    prune(this.#strikes, nowMs)
    if (this.#strikes.length < this.#lim.strikesMax) this.#strikes.push(nowMs)
    return this.#strikes.length >= this.#lim.strikesMax ? 'close' : 'limit'
  }
}

function prune(list: number[], nowMs: number): void {
  let n = 0
  while (n < list.length && nowMs - list[n]! >= WINDOW_MS) n++
  if (n) list.splice(0, n)
}
