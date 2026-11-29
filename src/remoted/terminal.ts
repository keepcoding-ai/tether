// Peeking at a terminal from afar, the portal's half (RR6 6.2, fio-spec 19): one observer per pane on the pipe serving every
// device that looks at it, the output of each pane written to each device under a window its acknowledgements move, and
// the person's keys into the pane she looks at, numbered so a reconnection neither repeats nor reorders them. Transport
// and time come in (`deps`): the house gives the session's BIN and EVT, the pipe's attach, and the clock; a test gives fakes.
//
// Memory, the invariant this file exists for. Per stream, the house holds at most
//   - `peekWindowBytes` written and not acknowledged (already sealed, on their way), and
//   - `peekPendingBytesMax` waiting for the window to open, the cost of each piece included (ITEM_COST).
// Past the second ceiling the WHOLE of what waits is dropped and the stream becomes `sync`: it keeps nothing more, and once
// its device has drawn everything written to it, it is given a new screen, i.e. the event `screen` with `reset` and the tail
// of the pane's ring as tetherd has it then, by a new `attach` with `observe` (never `read-screen`), written whole at once
// (the tail fits the window, which is then free). For the house, every stream
// together waits within `peekHousePendingBytesMax`: over it, the stream that holds the most is the one dropped. A device
// that does not draw therefore costs a constant, and a flood costs tetherd one ring per `peekResyncGapMs` per pane.
//
// Order, why a new screen is coherent. Tetherd writes, on the one pipe, the output before the instant T of an attach, the
// attach's answer with the ring at T, then the output after T. The pipe's answer is handled in that order (`PeekPipe.attach`
// calls back as the answer is read, src/daemon/client.ts `ask`). A stream waiting for a screen keeps none of the output it
// is given: everything before the answer is in the ring, and from the answer on it queues what comes. So what the device
// draws after a `reset` is the ring at T and then exactly the output after T: no gap, nothing twice.
//
// Two sources, one flow (RR6 6.4, fio-spec 20). What a stream watches is a KEY: a slot's id, or `proc:<name>` for the record
// of a background process (src/remote/peek.ts procKey). Everything above holds for both, ceilings and closings included;
// they differ in three places only: the pipe messages (`attach`/`detach` for a slot, `proc-attach`/`proc-detach` for a
// process, in `pipePeek`), the line breaks (a log has bare LF, a screen needs CR LF: `crlf`), and the keys, which a process
// does not take (`input` refuses them). A process's record has no ring: its scrollback is the run's output so far.
//
// Nothing of a pane is ever logged or audited here: the log and the audit carry ids, counts and closed words.
import { PEEK_SEQ_MAX, procKey, procNameOf, ringTail, type PeekClosedWhy } from '../remote/peek.ts'
import { LIMITS, type Limits } from './limits.ts'
import { remoteMayObserve } from './reach.ts'

/** What an observer's attach answers, as far as this file reads it (the pipe's `ok` of `attach` with `observe`). */
export interface PeekAttachReply { scrollback?: string; cols?: number; rows?: number; slot?: { status?: string } }

/** The three things the portal does on the pipe for a peek (PIPE_REACH class `observe`). */
export interface PeekPipe {
  /**
   * `attach` with `observe`. `done` MUST run as the answer is read, before any `data` tetherd wrote after it is given to
   * `output` (see "Order" above); an error carries tetherd's code when it has one.
   */
  attach(slotId: string, done: (err: { code?: string } | undefined, reply?: PeekAttachReply) => void): void
  /** `detach`: nobody looks at the pane any more. Its outcome is not waited for. */
  detach(slotId: string): void
  /** `input`: keys into a pane this connection observes. */
  input(slotId: string, data: string): void
}

export interface PeekTimers { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }

export interface PeekDeps<O extends object> {
  pipe: PeekPipe
  now(): number
  /** One-shot timers (a test gives its own clock). Absent: setTimeout, not holding the process. */
  timers?: PeekTimers
  /** The device of an owner (a session of it). */
  deviceOf(owner: O): string
  /** One BIN frame on a stream of the owner's session. */
  bin(owner: O, stream: number, bytes: Uint8Array): void
  /** The event `peek.terminal.screen`, in the order of the stream's frames. */
  screen(owner: O, e: { stream: number; cols: number; rows: number; reset?: boolean }): void
  /** The event `peek.terminal.closed`. */
  closed(owner: O, e: { stream: number; why: PeekClosedWhy }): void
  /**
   * Why the owner may not be shown a pane now (its session ended, its device lost the scope, it is locked), or undefined.
   * Asked before every write to a stream and at every tick, never only at the open (fio-spec 7.2 rule 6).
   */
  barred(owner: O): PeekClosedWhy | undefined
  /**
   * The house's socket to the relay holds too much (limits.ts `relaySoftBytes`): no stream writes; what the panes write
   * waits under the streams' own ceilings, which turn it into a new screen. `resume` once it drained. Absent: never.
   */
  congested?(): boolean
  /** One audit line: the act, the result, the device and the pane's slot. Never content. */
  audit(act: string, result: string, deviceId: string, slotId: string): void
  log(m: string): void
  limits?: Partial<Limits>
}

export type PeekOpenRefusal = 'unknown-slot' | 'not-running' | 'too-many' | 'timeout' | 'bad-request' | 'failed'
/** `reopened`: the portal already knew this terminal session of this device (a cut and a new session reopening it), so it is no new gesture. */
export type PeekOpenResult = { ok: true; stream: number; cols: number; rows: number; seq: number; reopened: boolean } | { ok: false; why: PeekOpenRefusal }
export type PeekInputResult =
  | { ok: true; seq: number; slotId: string; repeat: boolean }
  | { ok: false; why: 'unknown-stream' }
  | { ok: false; why: 'read-only'; slotId: string }
  | { ok: false; why: 'slow-down'; slotId: string }
  | { ok: false; why: 'out-of-order'; expect: number; slotId: string }

/**
 * What one piece waiting for a stream costs besides its bytes (the object, its place in the queue): counted against the
 * ceilings, so a pane that writes a byte at a time cannot hold more memory than one that writes in blocks.
 */
export const ITEM_COST = 64
/** A slot with no process to watch (src/daemon/protocol.ts SlotStatus). */
const ENDED: ReadonlySet<string> = new Set(['exited', 'error', 'unconfirmed'])
/** Whether a slot's status says its pane has no process any more: the peeks at it end. */
export const slotHasEnded = (status: unknown): boolean => typeof status === 'string' && ENDED.has(status)

/** The portal's pipe client, as far as a peek uses it (src/daemon/client.ts DaemonClient). */
export interface PeekClient {
  ask(body: Record<string, unknown>, done: (err: Error | undefined, reply?: PeekAttachReply) => void): void
  request(body: Record<string, unknown>): Promise<unknown>
  input(slotId: string, data: string): void
}

/**
 * The three messages of a peek on the portal's pipe, each checked by the very rule tetherd refuses by
 * (./reach.ts remoteMayObserve) before it is written: a message outside the rule never leaves.
 */
export function pipePeek(client: PeekClient): PeekPipe {
  return {
    attach(key, done) {
      const proc = procNameOf(key)
      const msg = proc !== undefined ? { t: 'proc-attach', name: proc } : { t: 'attach', slotId: key, observe: true }
      if (!remoteMayObserve(msg)) { done({ code: 'outside-reach' }); return }
      client.ask(msg, (err, reply) => {
        // Tetherd's code for a process it does not know is `unknown-proc`: the same refusal as a pane it does not know.
        const code = err ? ((err as { code?: unknown }).code as string | undefined) : undefined
        if (err) { done({ code: code === 'unknown-proc' ? 'unknown-slot' : code }); return }
        done(undefined, reply)
      })
    },
    detach(key) {
      const proc = procNameOf(key)
      const msg = proc !== undefined ? { t: 'proc-detach', name: proc } : { t: 'detach', slotId: key }
      if (remoteMayObserve(msg)) client.request(msg).catch(() => { /* the pane is gone, or the pipe: nothing is observed either way */ })
    },
    input(slotId, data) {
      if (remoteMayObserve({ t: 'input', slotId, data })) client.input(slotId, data)
    },
  }
}
/** A log's line breaks as a screen takes them: every LF a CR LF (a bare LF would step down and stay in the same column). */
const crlf = (text: string): string => text.replace(/\r?\n/g, '\r\n')
/** The size a process's record is drawn at: wide, for the lines of a log (the device wraps nothing of its own). */
const PROC_COLS = 100
const PROC_ROWS = 30
const SIZE_MAX = 2000
const sizeOr = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= SIZE_MAX ? v : fallback)

type Item = { k: 'data'; b: Uint8Array; off: number } | { k: 'screen'; cols: number; rows: number; reset: boolean }

/** The keys of one terminal session of one device (the open's actId names it), kept across streams so a reconnection goes on counting. */
interface Lane {
  deviceId: string
  term: string
  slotId: string
  /** The number of the last keys taken (0: none yet). */
  last: number
  atMs: number
  /** Bytes of keys taken and not yet said to the audit, and since when. */
  typed: number
  typedSinceMs: number
}

interface Watch<O extends object> {
  slotId: string
  viewers: Set<Viewer<O>>
  /** The pane's size as tetherd last said it. */
  cols: number
  rows: number
  /** An attach is at tetherd and not answered. */
  syncing: boolean
  token: number
  /** When the ring was last asked. */
  syncedMs: number
  timer: unknown
  /** No viewer is left: the detach went, and an answer still to come is for nobody. */
  dead: boolean
  /** Tetherd already dropped its observers of this key (a forgotten process): no detach is owed. */
  released?: boolean
}

interface Viewer<O extends object> {
  owner: O
  deviceId: string
  stream: number
  slotId: string
  watch: Watch<O>
  lane: Lane
  /** `sync`: waiting for a screen, keeping nothing; `live`: queueing what the pane writes. */
  state: 'sync' | 'live'
  /** No screen was ever given: the open is not answered yet. */
  fresh: boolean
  /** The open's answer is not written yet: nothing of the stream goes before it. */
  held: boolean
  bornMs: number
  opened: ((r: PeekOpenResult) => void) | undefined
  queue: Item[]
  /** What `queue` costs (bytes not yet written and ITEM_COST per piece). */
  pending: number
  /** Totals of bytes written on the stream and acknowledged by the device. */
  sent: number
  acked: number
  /** When the device last drew something, or the bytes in flight began. */
  progressMs: number
  ackWindowMs: number
  acks: number
}

const defaultTimers: PeekTimers = {
  set: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t },
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}

export class TerminalPeek<O extends object> {
  readonly #d: PeekDeps<O>
  readonly #lim: Limits
  readonly #timers: PeekTimers
  readonly #watches = new Map<string, Watch<O>>()
  readonly #viewers = new Set<Viewer<O>>()
  readonly #byOwner = new Map<O, Map<number, Viewer<O>>>()
  /** The next stream number of each session: a stream's number means something only inside its session. */
  readonly #nextStream = new WeakMap<O, number>()
  readonly #lanes = new Map<string, Lane>()
  /** Bytes of keys each device typed in the running minute. */
  readonly #typed = new Map<string, { fromMs: number; bytes: number }>()
  readonly #encoder = new TextEncoder()
  /** What every queue costs together. */
  #pending = 0
  #flushTimer: unknown
  #wakeTimer: unknown
  #wakeAt = Infinity

  constructor(deps: PeekDeps<O>) {
    this.#d = deps
    this.#lim = { ...LIMITS, ...deps.limits }
    this.#timers = deps.timers ?? defaultTimers
  }

  // ---- what a test and the status read ------------------------------------------------------------------------------

  /** Streams open now, every device together. */
  get streams(): number { return this.#viewers.size }
  /** Bytes waiting at the house for every stream's window (the pieces' cost included). */
  get pendingBytes(): number { return this.#pending }
  /** The panes the portal observes on the pipe now. */
  get watching(): string[] { return [...this.#watches.keys()] }
  /** Bytes waiting for one stream, and bytes written on it and not acknowledged; undefined for a stream that is not open. */
  load(owner: O, stream: number): { pending: number; inFlight: number; state: 'sync' | 'live' } | undefined {
    const v = this.#byOwner.get(owner)?.get(stream)
    return v ? { pending: v.pending, inFlight: v.sent - v.acked, state: v.state } : undefined
  }

  // ---- the device's three requests ----------------------------------------------------------------------------------

  /**
   * `peek.terminal.open`. `term` is the terminal session's id (the request's actId, hex): opening the same one again
   * replaces its stream and keeps the count of its keys. Resolves when tetherd answered the observer's attach (the first
   * screen is queued, and goes once `start` says the answer was written), or with the refusal.
   */
  open(owner: O, slotId: string, term: string): Promise<PeekOpenResult> {
    const deviceId = this.#d.deviceOf(owner)
    const known = this.#lanes.get(laneKey(deviceId, term))
    // A terminal session is of one pane: its id on another pane is a malformed request, never that pane's keys.
    if (known && known.slotId !== slotId) return Promise.resolve({ ok: false, why: 'bad-request' })
    for (const v of this.#of(deviceId)) if (v.lane.term === term) this.#end(v, 'replaced', true)
    if (this.#of(deviceId).length >= this.#lim.peekPerDevice || this.#viewers.size >= this.#lim.peekPerHouse) return Promise.resolve({ ok: false, why: 'too-many' })
    const now = this.#d.now()
    const lane = known ?? this.#newLane(deviceId, term, slotId, now)
    lane.atMs = now
    let w = this.#watches.get(slotId)
    if (!w) {
      const proc = procNameOf(slotId) !== undefined
      w = { slotId, viewers: new Set(), cols: proc ? PROC_COLS : 80, rows: proc ? PROC_ROWS : 24, syncing: false, token: 0, syncedMs: -Infinity, timer: undefined, dead: false }
      this.#watches.set(slotId, w)
    }
    const stream = this.#nextStream.get(owner) ?? 1
    this.#nextStream.set(owner, stream + 1)
    const v: Viewer<O> = {
      owner, deviceId, stream, slotId, watch: w, lane, state: 'sync', fresh: true, held: true, bornMs: now, opened: undefined,
      queue: [], pending: 0, sent: 0, acked: 0, progressMs: now, ackWindowMs: now, acks: 0,
    }
    this.#viewers.add(v)
    w.viewers.add(v)
    let mine = this.#byOwner.get(owner)
    if (!mine) { mine = new Map(); this.#byOwner.set(owner, mine) }
    mine.set(stream, v)
    const watch = w
    // Known before this open: the terminal session was held by this device already (the lane lives typingLaneTtlMs past its
    // last use), so this open only resumes what the device was looking at. The portal's own memory decides, never the device.
    const reopened = known !== undefined
    return new Promise<PeekOpenResult>((resolve) => { v.opened = resolve; this.#sync(watch) }).then((r) => (r.ok ? { ...r, reopened } : r))
  }

  /** The open's answer was written to the device: the stream's screen and output may follow it. */
  start(owner: O, stream: number): void {
    const v = this.#byOwner.get(owner)?.get(stream)
    if (!v || !v.held) return
    v.held = false
    this.#flushOne(v, this.#d.now())
  }

  /** `peek.terminal.close`: the device stops looking. The pane's slot, or undefined when the stream was not open (closing twice is nothing). */
  close(owner: O, stream: number): string | undefined {
    const v = this.#byOwner.get(owner)?.get(stream)
    if (!v) return undefined
    this.#end(v, undefined, false)
    return v.slotId
  }

  /**
   * `peek.terminal.input`: the keys numbered `seq` of the stream's terminal session, `bytes` of UTF-8. A number already
   * taken types nothing and answers as taken (the device resent it after a cut); a number that is not the next one is
   * refused with the one expected. The caller already passed the gate of this very message (scope and elevation window).
   */
  input(owner: O, stream: number, seq: number, data: string, bytes: number): PeekInputResult {
    const v = this.#byOwner.get(owner)?.get(stream)
    if (!v || v.fresh) return { ok: false, why: 'unknown-stream' }
    // A process's record takes no keys, whatever the device's scopes: nothing here reaches the pipe.
    if (procNameOf(v.slotId) !== undefined) return { ok: false, why: 'read-only', slotId: v.slotId }
    const bar = this.#d.barred(v.owner)
    if (bar) { this.#end(v, bar, true); return { ok: false, why: 'unknown-stream' } }
    const lane = v.lane
    const slotId = v.slotId
    if (seq <= lane.last) return { ok: true, seq: lane.last, slotId, repeat: true }
    if (seq !== lane.last + 1 || seq > PEEK_SEQ_MAX) return { ok: false, why: 'out-of-order', expect: lane.last + 1, slotId }
    const now = this.#d.now()
    let spent = this.#typed.get(v.deviceId)
    if (!spent || now - spent.fromMs >= 60_000) { spent = { fromMs: now, bytes: 0 }; this.#typed.set(v.deviceId, spent) }
    if (spent.bytes + bytes > this.#lim.typingBytesPerDevicePerMin) return { ok: false, why: 'slow-down', slotId }
    spent.bytes += bytes
    this.#d.pipe.input(slotId, data)
    lane.last = seq
    lane.atMs = now
    if (lane.typed === 0) lane.typedSinceMs = now
    lane.typed += bytes
    return { ok: true, seq, slotId, repeat: false }
  }

  /**
   * A device's BIN on a stream: the total of bytes it drew. False for a stream that is not open (a frame that crossed the
   * stream's close: dropped). An acknowledgement of more than was written, or a flood of them, closes the stream.
   */
  ack(owner: O, stream: number, total: number): boolean {
    const v = this.#byOwner.get(owner)?.get(stream)
    if (!v) return false
    const now = this.#d.now()
    if (now - v.ackWindowMs >= 1_000) { v.ackWindowMs = now; v.acks = 0 }
    if (++v.acks > this.#lim.peekAcksPerSec) { this.#end(v, 'protocol', true); return true }
    const delta = (total - v.acked) >>> 0
    if (delta === 0) return true
    if (delta > v.sent - v.acked) { this.#end(v, 'protocol', true); return true }
    v.acked += delta
    v.progressMs = now
    if (v.state === 'sync') this.#sync(v.watch)
    if (v.queue.length > 0) this.#arm()
    return true
  }

  // ---- what the pipe says -------------------------------------------------------------------------------------------

  /** A `data` of tetherd for a pane the portal observes. */
  output(slotId: string, text: string): void {
    const w = this.#watches.get(slotId)
    if (!w || text === '') return
    if (procNameOf(slotId) !== undefined) text = crlf(text)
    let bytes: Uint8Array | undefined
    for (const v of [...w.viewers]) {
      // A stream waiting for a screen keeps nothing: the ring it will be given has this output.
      if (v.state !== 'live') continue
      bytes ??= this.#encoder.encode(text)
      this.#push(v, { k: 'data', b: bytes, off: 0 }, bytes.length + ITEM_COST)
    }
    if (!bytes) return
    this.#capHouse()
    this.#arm()
  }

  /** A `resized` of tetherd: the pane changed size. It goes to each stream in the order of its output. */
  resized(slotId: string, cols: number, rows: number): void {
    const w = this.#watches.get(slotId)
    if (!w) return
    w.cols = sizeOr(cols, w.cols)
    w.rows = sizeOr(rows, w.rows)
    for (const v of [...w.viewers]) {
      if (v.state !== 'live') continue
      const last = v.queue.at(-1)
      // Sizes in a row with no output between them are one: only the last is drawn.
      if (last?.k === 'screen') { last.cols = w.cols; last.rows = w.rows }
      else this.#push(v, { k: 'screen', cols: w.cols, rows: w.rows, reset: false }, ITEM_COST)
    }
    this.#arm()
  }

  /** The pane's process ended, or the pane was forgotten: nobody peeks at it any more. */
  slotEnded(slotId: string): void {
    const w = this.#watches.get(slotId)
    if (!w) return
    for (const v of [...w.viewers]) this.#end(v, 'ended', true)
  }

  /**
   * A background process was forgotten at tetherd (`proc-removed`): its record is gone, so every stream of it ends `ended`,
   * the terminal sessions of it are forgotten, and no `proc-detach` is sent (tetherd dropped its observers with the name).
   */
  procRemoved(name: string): void {
    const key = procKey(name)
    const w = this.#watches.get(key)
    if (w) {
      w.released = true
      for (const v of [...w.viewers]) this.#end(v, 'ended', true)
    }
    for (const [k, lane] of this.#lanes) if (lane.slotId === key) { this.#typedAudit(lane); this.#lanes.delete(k) }
  }

  // ---- what the house says ------------------------------------------------------------------------------------------

  /** A session ended (its route closed, its device was revoked, the link fell): its streams go, with no word to it. */
  closeOwner(owner: O): void {
    const mine = this.#byOwner.get(owner)
    if (!mine) return
    for (const v of [...mine.values()]) this.#end(v, 'gone', false)
  }

  /** Every stream of a device is closed and told why (the person locked it). */
  closeDevice(deviceId: string, why: PeekClosedWhy): void {
    for (const v of this.#of(deviceId)) this.#end(v, why, true)
  }

  /** The device was revoked or forgotten: its streams go and nothing of it is remembered. */
  forgetDevice(deviceId: string): void {
    for (const v of this.#of(deviceId)) this.#end(v, 'gone', false)
    for (const [key, lane] of this.#lanes) if (lane.deviceId === deviceId) { this.#typedAudit(lane); this.#lanes.delete(key) }
    this.#typed.delete(deviceId)
  }

  /** The portal leaves: every stream goes and every pane is let go at tetherd. */
  shutdown(): void {
    for (const v of [...this.#viewers]) this.#end(v, 'gone', false)
    if (this.#flushTimer !== undefined) { this.#timers.clear(this.#flushTimer); this.#flushTimer = undefined }
    if (this.#wakeTimer !== undefined) { this.#timers.clear(this.#wakeTimer); this.#wakeTimer = undefined; this.#wakeAt = Infinity }
  }

  /**
   * The house's clock: a stream whose owner may no longer see goes (a quiet pane writes nothing, so the check at each write
   * is not enough), a stream nobody draws goes, a pane waiting for its device asks for its screen, the bytes of keys are
   * said to the audit, and what is remembered of a terminal session nobody uses is forgotten.
   */
  tick(now: number = this.#d.now()): void {
    for (const v of [...this.#viewers]) {
      if (v.opened) continue // its attach has a deadline of its own
      const bar = this.#d.barred(v.owner)
      if (bar) this.#end(v, bar, true)
      else if (v.sent > v.acked && now - v.progressMs >= this.#lim.peekStallMs) this.#end(v, 'stalled', true)
      else if (v.held && now - v.bornMs >= 2 * this.#lim.peekAttachTimeoutMs) this.#end(v, 'gone', false)
    }
    for (const w of [...this.#watches.values()]) this.#sync(w)
    const live = new Set<Lane>()
    for (const v of this.#viewers) live.add(v.lane)
    for (const [key, lane] of this.#lanes) {
      if (lane.typed > 0 && now - lane.typedSinceMs >= this.#lim.typingAuditEveryMs) this.#typedAudit(lane)
      if (!live.has(lane) && now - lane.atMs >= this.#lim.typingLaneTtlMs) { this.#typedAudit(lane); this.#lanes.delete(key) }
    }
    for (const [deviceId, spent] of this.#typed) if (now - spent.fromMs >= 60_000) this.#typed.delete(deviceId)
  }

  // ---- inside -------------------------------------------------------------------------------------------------------

  #of(deviceId: string): Viewer<O>[] {
    const out: Viewer<O>[] = []
    for (const v of this.#viewers) if (v.deviceId === deviceId) out.push(v)
    return out
  }

  #newLane(deviceId: string, term: string, slotId: string, now: number): Lane {
    const mine = [...this.#lanes.entries()].filter(([, l]) => l.deviceId === deviceId)
    if (mine.length >= this.#lim.typingLanesPerDevice) {
      // The oldest one no stream uses goes: a device never holds more than its few.
      const live = new Set<Lane>()
      for (const v of this.#viewers) live.add(v.lane)
      const oldest = mine.filter(([, l]) => !live.has(l)).sort((a, b) => a[1].atMs - b[1].atMs)[0]
      if (oldest) { this.#typedAudit(oldest[1]); this.#lanes.delete(oldest[0]) }
    }
    const lane: Lane = { deviceId, term, slotId, last: 0, atMs: now, typed: 0, typedSinceMs: now }
    this.#lanes.set(laneKey(deviceId, term), lane)
    return lane
  }

  /** How many bytes of keys a terminal session took since the last line: the count, never the keys. */
  #typedAudit(lane: Lane): void {
    if (lane.typed === 0) return
    this.#d.audit('peek.terminal.typed', `bytes:${lane.typed}`, lane.deviceId, lane.slotId)
    lane.typed = 0
  }

  /**
   * A stream may take a new screen: it never had one, or its device drew everything written to it. The whole window is then
   * free and the ring's tail fits it (`#ringMax`), so a new screen is written whole, at once: the device never gets half
   * of one, however fast the pane goes on writing behind it.
   */
  #ready(v: Viewer<O>): boolean {
    return v.fresh || v.sent === v.acked
  }

  /** The ring's tail of a screen: within the window (written at once) and within what a stream may hold waiting, its screen included. */
  get #ringMax(): number {
    return Math.max(1, Math.min(this.#lim.peekRingBytes, this.#lim.peekWindowBytes, this.#lim.peekPendingBytesMax - 2 * ITEM_COST))
  }

  /** Asks tetherd for the pane's ring when a stream is ready for a screen: one attach per pane at a time, paced for the dropped ones. */
  #sync(w: Watch<O>): void {
    if (w.dead || w.syncing) return
    let want = false
    let fresh = false
    for (const v of w.viewers) if (v.state === 'sync' && this.#ready(v)) { want = true; fresh ||= v.fresh }
    if (!want) return
    const now = this.#d.now()
    const due = fresh ? now : w.syncedMs + this.#lim.peekResyncGapMs
    if (due > now) { this.#wake(due); return }
    w.syncing = true
    w.syncedMs = now
    const token = ++w.token
    w.timer = this.#timers.set(() => this.#synced(w, token, { code: 'timeout' }), this.#lim.peekAttachTimeoutMs)
    this.#d.pipe.attach(w.slotId, (err, reply) => this.#synced(w, token, err, reply))
  }

  /** The attach's answer, in the order of the pipe: the ring becomes the screen of every stream that waited and is ready. */
  #synced(w: Watch<O>, token: number, err: { code?: string } | undefined, reply?: PeekAttachReply): void {
    if (!w.syncing || w.token !== token) return
    w.syncing = false
    this.#timers.clear(w.timer)
    w.timer = undefined
    if (w.dead) return
    const status = reply?.slot?.status
    const refusal: PeekOpenRefusal | undefined = err
      ? (err.code === 'unknown-slot' ? 'unknown-slot' : err.code === 'timeout' ? 'timeout' : 'failed')
      : !reply || slotHasEnded(status) ? 'not-running' : undefined
    if (refusal) {
      // The pane is not there to be watched (or tetherd does not answer for it): every stream of it ends, the new ones
      // by their open's answer, the others by the event.
      const ended = refusal === 'unknown-slot' || refusal === 'not-running'
      for (const v of [...w.viewers]) this.#end(v, ended ? 'ended' : 'gone', true, refusal)
      return
    }
    w.cols = sizeOr(reply!.cols, w.cols)
    w.rows = sizeOr(reply!.rows, w.rows)
    let ring: Uint8Array | undefined
    const now = this.#d.now()
    for (const v of [...w.viewers]) {
      if (v.state !== 'sync' || !this.#ready(v)) continue
      const scrollback = typeof reply!.scrollback === 'string' ? reply!.scrollback : ''
      ring ??= ringTail(procNameOf(w.slotId) !== undefined ? crlf(scrollback) : scrollback, this.#ringMax)
      v.state = 'live'
      this.#push(v, { k: 'screen', cols: w.cols, rows: w.rows, reset: true }, ITEM_COST)
      if (ring.length > 0) this.#push(v, { k: 'data', b: ring, off: 0 }, ring.length + ITEM_COST)
      if (v.fresh) {
        // The first screen waits for the open's answer to be written (`start`).
        v.fresh = false
        const opened = v.opened
        v.opened = undefined
        opened?.({ ok: true, stream: v.stream, cols: w.cols, rows: w.rows, seq: v.lane.last, reopened: false })
      } else this.#flushOne(v, now) // a remade screen leaves whole now, before the pane's next output can crowd it out
    }
    this.#capHouse()
    this.#arm()
  }

  #push(v: Viewer<O>, item: Item, cost: number): void {
    v.queue.push(item)
    v.pending += cost
    this.#pending += cost
    if (v.pending > this.#lim.peekPendingBytesMax) this.#drop(v)
  }

  #took(v: Viewer<O>, cost: number): void {
    v.pending -= cost
    this.#pending -= cost
  }

  /** The stream's device does not draw as fast as the pane writes: what waited is dropped whole, and a new screen is owed. */
  #drop(v: Viewer<O>): void {
    this.#took(v, v.pending)
    v.queue = []
    v.state = 'sync'
    this.#d.log(`peek: a stream of ${v.slotId} over its ceiling, dropped; a new screen follows when its device draws`)
    this.#sync(v.watch)
  }

  /** The house's ceiling: the stream that holds the most is dropped until every queue together fits. */
  #capHouse(): void {
    while (this.#pending > this.#lim.peekHousePendingBytesMax) {
      let worst: Viewer<O> | undefined
      for (const v of this.#viewers) if (v.pending > (worst?.pending ?? 0)) worst = v
      if (!worst) return
      this.#drop(worst)
    }
  }

  #arm(): void {
    if (this.#flushTimer !== undefined) return
    this.#flushTimer = this.#timers.set(() => { this.#flushTimer = undefined; this.#flush() }, this.#lim.peekFlushMs)
  }

  #wake(at: number): void {
    if (this.#wakeTimer !== undefined) {
      if (this.#wakeAt <= at) return
      this.#timers.clear(this.#wakeTimer)
    }
    this.#wakeAt = at
    this.#wakeTimer = this.#timers.set(() => {
      this.#wakeTimer = undefined
      this.#wakeAt = Infinity
      for (const w of [...this.#watches.values()]) this.#sync(w)
    }, Math.max(0, at - this.#d.now()))
  }

  /** What gathered since the last flush leaves, each stream as far as its window allows. */
  #flush(): void {
    const now = this.#d.now()
    for (const v of [...this.#viewers]) this.#flushOne(v, now)
  }

  /** The house's socket drained (`congested` turned false): what waited leaves now, not at the pane's next write. */
  resume(): void { this.#flush() }

  #flushOne(v: Viewer<O>, now: number): void {
    if (v.held || v.queue.length === 0 || !this.#viewers.has(v)) return
    if (this.#d.congested?.()) return
    const bar = this.#d.barred(v.owner)
    if (bar) { this.#end(v, bar, true); return }
    while (v.queue.length > 0) {
      const head = v.queue[0]!
      if (head.k === 'screen') {
        v.queue.shift()
        this.#took(v, ITEM_COST)
        this.#d.screen(v.owner, { stream: v.stream, cols: head.cols, rows: head.rows, ...(head.reset ? { reset: true } : {}) })
        continue
      }
      const room = Math.min(this.#lim.peekFrameBytes, this.#lim.peekWindowBytes - (v.sent - v.acked))
      if (room <= 0) return
      const frame = this.#frame(v, room)
      if (v.sent === v.acked) v.progressMs = now
      v.sent += frame.length
      this.#d.bin(v.owner, v.stream, frame)
    }
  }

  /** The next frame of a stream: up to `room` bytes of the output at the head of its queue, in order. */
  #frame(v: Viewer<O>, room: number): Uint8Array {
    const parts: Uint8Array[] = []
    let n = 0
    while (n < room && v.queue.length > 0) {
      const it = v.queue[0]!
      if (it.k !== 'data') break
      const take = Math.min(room - n, it.b.length - it.off)
      parts.push(it.b.subarray(it.off, it.off + take))
      it.off += take
      n += take
      this.#took(v, take)
      if (it.off >= it.b.length) { v.queue.shift(); this.#took(v, ITEM_COST) }
    }
    if (parts.length === 1) return parts[0]!
    const out = new Uint8Array(n)
    let at = 0
    for (const p of parts) { out.set(p, at); at += p.length }
    return out
  }

  /**
   * A stream ends. `why` undefined: the device closed it itself. `tell`: the device hears the event. A stream whose open is
   * not answered yet ends by that answer (`refusal`), with no event. The last stream of a pane lets the pane go at tetherd.
   */
  #end(v: Viewer<O>, why: PeekClosedWhy | undefined, tell: boolean, refusal: PeekOpenRefusal = 'failed'): void {
    if (!this.#viewers.delete(v)) return
    const mine = this.#byOwner.get(v.owner)
    mine?.delete(v.stream)
    if (mine?.size === 0) this.#byOwner.delete(v.owner)
    this.#took(v, v.pending)
    v.queue = []
    const w = v.watch
    w.viewers.delete(v)
    const opened = v.opened
    v.opened = undefined
    if (opened) opened({ ok: false, why: refusal })
    else {
      if (tell && why) this.#d.closed(v.owner, { stream: v.stream, why })
      this.#typedAudit(v.lane)
      if (why) this.#d.audit('peek.terminal.end', why, v.deviceId, v.slotId)
    }
    if (w.viewers.size > 0) return
    w.dead = true
    if (this.#watches.get(w.slotId) === w) this.#watches.delete(w.slotId)
    if (w.timer !== undefined) { this.#timers.clear(w.timer); w.timer = undefined }
    // After the attach on the pipe, whatever its answer: tetherd is left with no observer of this pane (unless it already let go: a forgotten process).
    if (!w.released) this.#d.pipe.detach(w.slotId)
  }
}

const laneKey = (deviceId: string, term: string): string => `${deviceId}:${term}`
