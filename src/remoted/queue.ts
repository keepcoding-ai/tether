// The order and the pace of a paired device's requests: what waits, what starts next and how many run at once. A request is
// ordered here, never refused for coming in a burst; the refusals left are an act that does not fit the memory (`full`) and one
// that waited ACT_EXPIRY_MS (`late`): it never starts, however soon its slot frees.
// The caller keeps the gate, the bodies and the answers; this file knows an op only by its line of the table (classOf, laneOf).
//
// Lanes: each has its own slots, so a slow act of one path never holds another path. Inside a lane: the class first, then
// the device with the fewest running there, then its op with the fewest running, then the op started longest ago, then the
// oldest. One op of one session is FIFO (two speeches keep their order), and so is
// what waits in another's line (IN_LINE_OF).
//
// Progress: an op that loops loses every tie to one that did not start since, and never holds the whole read lane; one read
// slot goes in turn to the classes below the first one waiting; what is not an act and still waits after READ_EXPIRY_MS
// leaves in silence, an act after ACT_EXPIRY_MS with an answer. So every wait ends, by a start or by its expiry.
//
// A slow device: the answers of its reads leave one after the other, by their real size, within the network window of the
// session (#answer); an act's and a refusal never wait. One that waits holds no slot of the lane, only its session.
//
// Cost: a start looks at the (session, op) pairs that have something waiting, never at the items. Memory goes with what
// waits, runs or is unconfirmed: a device or a session with none of it has no entry here. Pure: no node:*, no timer.
import { isAppActOp } from '../remote/app-acts.ts'
import { isCreateSlotOp } from '../remote/create.ts'
import type { OpLine } from '../remote/scopes.ts'
import { PIPE_ACTS_MAX } from './acts.ts'
import { LIMITS } from './limits.ts'
import { extWriteOf, PIPE_REACH, type PipeType } from './reach.ts'
import { PIPE_WRITES_MAX } from './writes.ts'

/** What of a line of the table this file reads. */
export type QueueLine = Pick<OpLine, 'scope' | 'presence' | 'mutates' | 'gesture' | 'pipe'> & { readonly name: string }

/** First to last. */
export const CLASS = { act: 0, attention: 1, screen: 2, rest: 3 } as const
export type QueueClass = (typeof CLASS)[keyof typeof CLASS]
/** The classes that expire in silence and are dropped over the memory ceiling, the first dropped first. Never an act. */
const DROPPED_FIRST = [CLASS.rest, CLASS.screen, CLASS.attention] as const

/** What tells the person that something waits for her, and the file she is sending. `digest.read`: a line still to come. */
const ATTENTION_OPS: ReadonlySet<string> = new Set(['house.asks', 'direct.card', 'channels.upload', 'digest.read'])
/** Lists and catalogs: an app that opens asks for all of them, and none is the thing the person tapped. */
const REST_OPS: ReadonlySet<string> = new Set([
  'channels.marks', 'regency.tree', 'procs.list', 'create.options', 'device.list', 'chats.catalog', 'chats.list',
  'issues.list', 'boards.list', 'efforts.list', 'notes.list',
  'house.slots', 'house.desks', 'house.names', 'house.objects', 'house.pause', 'house.habits', 'house.extensions', 'house.profiles',
  'house.procs', 'house.labels',
  'talk.list', 'talk.marks',
  'items.issues', 'items.desk-owners', 'items.boards', 'items.board.folders', 'items.efforts', 'items.labels', 'items.efforts.code',
])
const TYPING = 'peek.terminal.input'
/** Ops that wait in the line of another: a close of a Direto never passes the open asked before it, nor the reverse. */
const IN_LINE_OF: Readonly<Record<string, string>> = { 'direct.close': 'direct.open' }

/**
 * The class of a request. An op nobody listed still has one: a gesture is an act, a line that changes state by itself (a
 * "seen" mark) is rest, a read is of the screen. A hidden session's reads are rest: nobody is looking at them.
 */
export function classOf(line: QueueLine, o: { hidden?: boolean } = {}): QueueClass {
  if (line.gesture || line.presence === 'per-act' || line.scope === 'session' || line.name === TYPING) return CLASS.act
  if (o.hidden && !line.mutates) return CLASS.rest
  if (line.name.startsWith('attention.') || ATTENTION_OPS.has(line.name)) return CLASS.attention
  return line.mutates || REST_OPS.has(line.name) ? CLASS.rest : CLASS.screen
}

/**
 * `now` never waits; `write`, `act` and `app` are the three write paths to tetherd (HouseDeps `writes`, `acts`, `appActs`);
 * `read` is everything else, with the adaptive window.
 */
export type Lane = 'now' | 'write' | 'act' | 'app' | 'read'
type PacedLane = Exclude<Lane, 'now'>
const PACED: readonly PacedLane[] = ['write', 'act', 'app', 'read']

/**
 * The lane of a line, by the path its handler takes: the pair of EXT_WRITES, or a pipe type of the class `op`. A gesture
 * that takes neither (a peek, whose streams have ceilings of their own; a push key; a revocation) is served at once. A chunk
 * of an upload is written to the disk here and is sent by the hundred: paced with the reads.
 */
export function laneOf(line: QueueLine): Lane {
  if (line.scope === 'session' || line.name === TYPING) return 'now'
  if (!line.mutates || line.name === 'channels.upload') return 'read'
  if (isAppActOp(line.name) || isCreateSlotOp(line.name)) return 'app'
  if (extWriteOf(line.name)) return 'write'
  return line.pipe.some((t) => PIPE_REACH[t as PipeType] === 'op') ? 'act' : 'now'
}

// ---- the numbers -----------------------------------------------------------------------------------------------------

/** What is not an act waits this long at most: REQUEST_MS of remote/web/src/live.ts, when the app gave the answer up. */
export const READ_EXPIRY_MS = 15_000
/** An act waits this long at most, from when it was first asked: whoever asked has given it up, and must not see it happen later. */
export const ACT_EXPIRY_MS = 45_000
export const READ_WINDOW = { min: 2, max: 16, start: 8 } as const
/** Bytes sent on a session and not confirmed by it, over which its reads and their answers wait: half of what the relay queues for a device before cutting it. */
export const NET_WINDOW_BYTES = 512 * 1024
/** Unconfirmed bytes from which a confirmation is asked for: before the window closes, so a healthy link never stops. */
const ACK_ASK_BYTES = NET_WINDOW_BYTES / 2
/**
 * What a running read counts against the network window before its size is known; its answer then leaves by the real one. It
 * bounds what a session keeps waiting here: a read starts only while what waits and this for each one running fit the window,
 * so at most NET_WINDOW_BYTES / ANSWER_BYTES = 16 bodies of READ_BODY_MAX (3.5 MiB; joined reads share one), for READ_EXPIRY_MS.
 */
const ANSWER_BYTES = 32 * 1024
const CHUNK_ANSWER_BYTES = 224 * 1024
const CHUNK_OPS: ReadonlySet<string> = new Set(['channels.file', 'peek.browser.shot', 'peek.browser.part'])
/** What one waiting item, and one more waiter on it, cost besides their bodies. */
export const ITEM_OVERHEAD = 512
const WAITER_OVERHEAD = 128
/** A tick of the caller this late means the event loop is behind. */
const LAG_MS = 200
/** A read is slow over twice its op's recent best plus this (a kept answer comes in no time, the same one asked again does not). */
const SLOW_SLACK_MS = 100

// ---- the queue -------------------------------------------------------------------------------------------------------

export type DropWhy = 'expired' | 'memory' | 'ended'
export type Outcome<T> =
  /** `joined`: another request's execution answered this one. */
  | { t: 'served'; value: T; joined: boolean }
  | { t: 'failed'; error: unknown; joined: boolean }
  /** It never ran and gets no answer. */
  | { t: 'dropped'; why: DropWhy }
  /** An act that waited ACT_EXPIRY_MS: it never ran, never will here, and is answered. */
  | { t: 'late'; joined: boolean }

export interface QueueRequest<T> {
  line: QueueLine
  /** The session: its identity, not looked into. */
  owner: object
  device: string
  hidden?: boolean
  /** Bytes of the body, held while it waits. */
  bytes: number
  /** Equal waiting reads of the session (this op, this key) run once. Absent: never shared. */
  share?: string
  /** The actId: the device's second request with it joins the first, waiting or running. */
  act?: string
  /** The bytes its answer takes on the wire; 0: a refusal, which never waits. Absent: the estimate of its op. Asked of reads only. */
  size?(value: T): number
  /** Runs it. An act's outcome must be in the caller's own memory of actIds by the time this settles: the key is let go then. */
  serve(): T | Promise<T>
  /** Called once, unless `enqueue` said `full` or `clash`. An act's slot is held until what it returns settles (the answer leaving). */
  done(o: Outcome<T>): void | Promise<void>
}

/**
 * `dropped`: the memory was over its ceiling and this very read was the one to go (`done` was called). `full`: an act, and
 * only acts are left over the ceiling. `clash`: this actId is another op's.
 */
export type Enqueued = 'running' | 'queued' | 'joined' | 'dropped' | 'full' | 'clash'

export interface QueueOptions {
  now(): number
  slots?: Partial<Record<'write' | 'act' | 'app', number>>
  /** Asked before each start: whether the lane's path takes one more now. When it turns true with nothing finishing here, the next tick sees it. */
  room?(lane: PacedLane): boolean
  /** The relay's socket is full: only the attention's reads start, with the least window. Acts always go. */
  congested?(): boolean
  /** Of what waits, every device together; one device may hold a quarter of it. */
  maxBytes?: number
}

interface Waiter<T> { req: QueueRequest<T>; own: Own<T>; at: number }
interface Item<T> {
  seq: number
  /** When it was first asked, whoever of its waiters is left. */
  at: number
  lane: Lane
  cls: QueueClass
  dev: Device<T> | undefined
  waiters: Waiter<T>[]
  /** Bytes charged to the device for it: the bodies while it waits, the late waiters while it runs. */
  cost: number
  bucket?: Bucket<T>
  /** It holds the slot of the classes below. */
  low: boolean
  startedMs: number
  running: boolean
}
/** What waits of one op of one session, in one class. */
interface Bucket<T> { own: Own<T>; pair: Pair; lane: PacedLane; cls: QueueClass; key: string; read: boolean; answer: number; items: Set<Item<T>> }
interface Pair { op: string; queued: number; running: number; lastStart: number }
interface Own<T> { owner: object; dev: Device<T>; buckets: Map<string, Bucket<T>>; shares: Map<string, Item<T>>; items: Set<Item<T>>; running: number
  /** Against its network window: the estimates of its running reads, the bytes of `replies`, and those of the answer leaving now. */
  answers: number; waiting: number; leaving: number
  /** By class, then by age. */
  replies: Reply<T>[] }
/** The answer of a read until it leaves: one for each that joined it, each a whole copy on the wire. The request's body is not kept. */
interface Reply<T> { req: Pick<QueueRequest<T>, 'done'>; o: Outcome<T>; at: number; cls: QueueClass; bytes: number }
interface Device<T> {
  id: string
  cost: number
  owns: number
  pairs: Map<string, Pair>
  running: Record<PacedLane, number>
  /** What may be dropped of it, by class, oldest first. */
  loose: Record<QueueClass, Set<Item<T>>>
}
interface LaneState<T> { running: number; notActs: number; low: number; turn: number; waiting: number; ready: Record<QueueClass, Set<Bucket<T>>> }
interface Net { unconfirmed: number; asking: boolean; mark?: { bytes: number; upTo: number } }

const byClass = <V>(of: () => V): Record<QueueClass, V> => ({ 0: of(), 1: of(), 2: of(), 3: of() })
const waiterCost = <T>(w: Waiter<T>): number => WAITER_OVERHEAD + w.req.bytes
const answerOf = (op: string): number => (CHUNK_OPS.has(op) ? CHUNK_ANSWER_BYTES : ANSWER_BYTES)
const first = <V>(s: ReadonlySet<V>): V | undefined => { for (const v of s) return v; return undefined }

export class RequestQueue<T> {
  readonly #o: QueueOptions
  readonly #slots: Record<'write' | 'act' | 'app', number>
  readonly #maxBytes: number
  readonly #lanes: Record<PacedLane, LaneState<T>>
  readonly #devices = new Map<string, Device<T>>()
  readonly #owns = new Map<object, Own<T>>()
  readonly #nets = new Map<object, Net>()
  readonly #ended = new WeakSet<object>()
  /** By device and actId, from the arrival to the outcome. */
  readonly #acts = new Map<string, Item<T>>()
  /** The recent best time of each op's reads: bounded by the table. */
  readonly #best = new Map<string, number>()
  #window: number = READ_WINDOW.start
  #round = { reads: 0, slow: 0 }
  #cost = 0
  #seq = 0
  #nowRunning = 0
  #pumping = false
  #again = false

  constructor(o: QueueOptions) {
    this.#o = o
    this.#slots = { write: o.slots?.write ?? PIPE_WRITES_MAX, act: o.slots?.act ?? PIPE_ACTS_MAX, app: o.slots?.app ?? PIPE_WRITES_MAX }
    this.#maxBytes = o.maxBytes ?? LIMITS.houseQueueBytesMax
    const lane = (): LaneState<T> => ({ running: 0, notActs: 0, low: 0, turn: 0, waiting: 0, ready: byClass(() => new Set()) })
    this.#lanes = { write: lane(), act: lane(), app: lane(), read: lane() }
  }

  /** The read window now, what waits and runs by lane, and what the memory holds (diagnostics and tests). */
  stats(): { window: number; bytes: number; devices: number; sessions: number; queued: Record<PacedLane, number>; running: Record<Lane, number> } {
    const l = this.#lanes
    return {
      window: this.#window, bytes: this.#cost, devices: this.#devices.size, sessions: Math.max(this.#owns.size, this.#nets.size),
      queued: { write: l.write.waiting, act: l.act.waiting, app: l.app.waiting, read: l.read.waiting },
      running: { now: this.#nowRunning, write: l.write.running, act: l.act.running, app: l.app.running, read: l.read.running },
    }
  }

  enqueue(req: QueueRequest<T>): Enqueued {
    if (this.#ended.has(req.owner)) { this.#tell(req, { t: 'dropped', why: 'ended' }); return 'dropped' }
    const lane = laneOf(req.line)
    const cls = classOf(req.line, { hidden: req.hidden === true })
    const actKey = req.act === undefined ? undefined : `${req.device}\n${req.act}`
    const twin = actKey === undefined ? undefined : this.#acts.get(actKey)
    if (twin && twin.waiters[0]!.req.line.name !== req.line.name) return 'clash'
    const own = this.#ownOf(req)
    const waiter: Waiter<T> = { req, own, at: this.#o.now() }
    const shareKey = req.share === undefined || req.line.mutates ? undefined : `${req.line.name}\n${req.share}`
    // Only a WAITING read is joined: one already running may have read before a write this session made since.
    const same = twin ?? (shareKey === undefined ? undefined : own.shares.get(shareKey))
    if (same) return this.#join(same, waiter, cls)

    const item: Item<T> = { seq: ++this.#seq, at: waiter.at, lane, cls, dev: undefined, waiters: [waiter], cost: 0, low: false, startedMs: 0, running: false }
    if (lane === 'now') {
      if (actKey !== undefined) this.#acts.set(actKey, item)
      this.#nowRunning++
      this.#serve(item)
      return 'running'
    }
    item.dev = own.dev
    this.#place(item, own)
    own.items.add(item)
    this.#charge(item, req.bytes + ITEM_OVERHEAD)
    if (actKey !== undefined) this.#acts.set(actKey, item)
    if (shareKey !== undefined) own.shares.set(shareKey, item)
    if (!this.#fit(own.dev) && item.bucket) { this.#remove(item); return 'full' }
    this.#pump()
    return item.running ? 'running' : item.bucket ? 'queued' : 'dropped'
  }

  #join(item: Item<T>, w: Waiter<T>, cls: QueueClass): Enqueued {
    item.waiters.push(w)
    if (item.dev) this.#charge(item, waiterCost(w))
    if (item.running) {
      // Nothing of a running item can be dropped: over the ceiling, this one waiter is what does not fit.
      if (!item.dev || this.#fit(item.dev)) return 'joined'
      item.waiters.pop()
      this.#charge(item, -waiterCost(w))
      this.#tidy(w.own)
      return 'full'
    }
    w.own.items.add(item)
    // Asked again by a session now on the screen: it waits as what it is now.
    if (cls < item.cls) { const own = item.bucket!.own; this.#unplace(item); item.cls = cls; this.#place(item, own) }
    const fits = this.#fit(w.own.dev)
    if (!item.bucket) return 'dropped'
    if (fits) { this.#pump(); return item.bucket || item.running ? 'joined' : 'dropped' }
    item.waiters.pop()
    this.#charge(item, -waiterCost(w))
    if (!item.waiters.some((x) => x.own === w.own)) w.own.items.delete(item)
    this.#tidy(w.own)
    return 'full'
  }

  /** The session is over: what waits of it goes, acts too (nobody proved they may still run). What runs finishes. */
  endSession(owner: object): void {
    this.#ended.add(owner)
    this.#nets.delete(owner)
    const own = this.#owns.get(owner)
    if (!own) return
    own.waiting = 0
    for (const r of own.replies.splice(0)) this.#tell(r.req, { t: 'dropped', why: 'ended' })
    for (const item of [...own.items]) {
      // A `done` called here may have changed what comes next.
      if (!item.bucket) continue
      const kept = item.waiters.filter((w) => w.own !== own)
      // The device asked for the same act again on another session: it is that one's now, in its place by age.
      if (kept.length === 0) this.#drop(item, 'ended')
      else this.#leave(item, item.waiters.filter((w) => w.own === own), kept, 'ended')
    }
    this.#tidy(own)
    this.#pump()
  }

  /** Time passes: what waited too long goes, and what may start now starts. `lateMs`: how late this tick came. */
  tick(nowMs: number, lateMs = 0): void {
    if (lateMs >= LAG_MS) this.#shrink()
    this.#expire(nowMs)
    for (const own of [...this.#owns.values()]) this.#answer(own)
    this.#pump()
  }

  // ---- the network window of a session ---------------------------------------------------------------------------------

  /** Bytes sealed for the session, of answers and events alike. */
  sent(owner: object, bytes: number): void {
    if (this.#ended.has(owner)) return
    const net = this.#nets.get(owner)
    if (net) net.unconfirmed += bytes
    else this.#nets.set(owner, { unconfirmed: bytes, asking: false })
  }

  /** The sessions that want a confirmation and wait for none: `asked`, then Session.ping, for each. */
  wantsAck(): object[] {
    const out: object[] = []
    for (const [owner, net] of this.#nets) if (!net.asking && net.unconfirmed >= ACK_ASK_BYTES) out.push(owner)
    return out
  }

  /** A confirmation is being asked for. `upTo`: Session.sent, read right before the ping; all that was `sent` is below it. */
  asked(owner: object, upTo: number): void {
    const net = this.#nets.get(owner)
    if (!net) return
    net.asking = true
    net.mark ??= { bytes: net.unconfirmed, upTo }
  }

  /**
   * The peer said what it received (Session.peerRecvNext). Short of the mark it confirms nothing, and the session wants a
   * confirmation again: that was the answer to a heartbeat sent before the mark.
   */
  acked(owner: object, peerRecvNext: number = Infinity): void {
    const net = this.#nets.get(owner)
    if (!net) return
    net.asking = false
    if (!net.mark || peerRecvNext < net.mark.upTo) return
    net.unconfirmed -= net.mark.bytes
    delete net.mark
    if (net.unconfirmed <= 0) this.#nets.delete(owner)
    const own = this.#owns.get(owner)
    if (own) { this.#stale(own, this.#o.now()); this.#answer(own) }
    this.#pump()
  }

  // ---- what waits ------------------------------------------------------------------------------------------------------

  #ownOf(req: QueueRequest<T>): Own<T> {
    let own = this.#owns.get(req.owner)
    if (own) return own
    let dev = this.#devices.get(req.device)
    if (!dev) {
      dev = { id: req.device, cost: 0, owns: 0, pairs: new Map(), running: { write: 0, act: 0, app: 0, read: 0 }, loose: byClass(() => new Set()) }
      this.#devices.set(req.device, dev)
    }
    dev.owns++
    own = { owner: req.owner, dev, buckets: new Map(), shares: new Map(), items: new Set(), running: 0, answers: 0, waiting: 0, leaving: 0, replies: [] }
    this.#owns.set(req.owner, own)
    return own
  }

  /** Forgets a session, and its device, that holds nothing. */
  #tidy(own: Own<T>): void {
    if (own.items.size > 0 || own.running > 0 || own.replies.length > 0 || own.leaving > 0 || this.#owns.get(own.owner) !== own) return
    this.#owns.delete(own.owner)
    if (--own.dev.owns === 0) this.#devices.delete(own.dev.id)
  }

  #place(item: Item<T>, own: Own<T>): void {
    const { line } = item.waiters[0]!.req
    const lane = this.#lanes[item.lane as PacedLane]
    const op = IN_LINE_OF[line.name] ?? line.name
    const key = `${item.cls}${op}`
    let b = own.buckets.get(key)
    if (!b) {
      let pair = own.dev.pairs.get(op)
      if (!pair) own.dev.pairs.set(op, pair = { op, queued: 0, running: 0, lastStart: 0 })
      b = { own, pair, lane: item.lane as PacedLane, cls: item.cls, key, read: !line.mutates, answer: answerOf(line.name), items: new Set() }
      own.buckets.set(key, b)
      lane.ready[item.cls].add(b)
    }
    // By age: only an item that changed bucket is ever older than what is there.
    const younger = b.items.size > 0 && item.seq < this.#seq ? [...b.items].filter((i) => i.seq > item.seq) : []
    for (const i of younger) b.items.delete(i)
    b.items.add(item)
    for (const i of younger) b.items.add(i)
    b.pair.queued++
    lane.waiting++
    item.bucket = b
    if (item.cls !== CLASS.act) own.dev.loose[item.cls].add(item)
  }

  #unplace(item: Item<T>): void {
    const b = item.bucket!
    delete item.bucket
    b.items.delete(item)
    b.pair.queued--
    this.#lanes[b.lane].waiting--
    b.own.dev.loose[item.cls].delete(item)
    if (b.items.size === 0) { b.own.buckets.delete(b.key); this.#lanes[b.lane].ready[b.cls].delete(b) }
    this.#tidyPair(b.own.dev, b.pair)
  }

  #tidyPair(dev: Device<T>, pair: Pair): void {
    if (pair.queued === 0 && pair.running === 0 && dev.pairs.get(pair.op) === pair) dev.pairs.delete(pair.op)
  }

  #charge(item: Item<T>, cost: number): void { item.cost += cost; item.dev!.cost += cost; this.#cost += cost }

  /** It no longer waits: out of every index but the actIds', its bytes given back. */
  #lift(item: Item<T>): void {
    this.#unplace(item)
    this.#charge(item, -item.cost)
    const w = item.waiters[0]!
    if (w.req.share !== undefined) {
      const key = `${w.req.line.name}\n${w.req.share}`
      if (w.own.shares.get(key) === item) w.own.shares.delete(key)
    }
    for (const x of item.waiters) x.own.items.delete(item)
  }

  #forgetAct(item: Item<T>): void {
    const { device, act } = item.waiters[0]!.req
    if (act !== undefined && this.#acts.get(`${device}\n${act}`) === item) this.#acts.delete(`${device}\n${act}`)
  }

  #remove(item: Item<T>): void {
    this.#lift(item)
    this.#forgetAct(item)
    for (const w of item.waiters) this.#tidy(w.own)
  }

  #drop(item: Item<T>, why: DropWhy): void {
    this.#remove(item)
    for (const w of item.waiters) this.#tell(w.req, { t: 'dropped', why })
  }

  #tell(req: Pick<QueueRequest<T>, 'done'>, o: Outcome<T>): void | Promise<void> {
    // A caller's fault must not cost the others their slot.
    try {
      const leaving = req.done(o)
      return leaving instanceof Promise ? leaving.catch(() => {}) : undefined
    } catch { return undefined }
  }

  /** Drops what may be dropped until the device and the house fit. False: only acts are left and they do not. */
  #fit(dev: Device<T>): boolean {
    for (const cls of DROPPED_FIRST) {
      while (dev.cost > this.#maxBytes / 4) { const i = first(dev.loose[cls]); if (!i) break; this.#drop(i, 'memory') }
    }
    for (const cls of DROPPED_FIRST) {
      while (this.#cost > this.#maxBytes) {
        let oldest: Item<T> | undefined
        for (const d of this.#devices.values()) { const i = first(d.loose[cls]); if (i && (!oldest || i.seq < oldest.seq)) oldest = i }
        if (!oldest) break
        this.#drop(oldest, 'memory')
      }
    }
    return dev.cost <= this.#maxBytes / 4 && this.#cost <= this.#maxBytes
  }

  /** The answers that still wait and whose page gave them up: bytes for nobody on a slow link. */
  #stale(own: Own<T>, nowMs: number): void {
    const old = own.replies.filter((r) => nowMs - r.at >= READ_EXPIRY_MS)
    if (old.length === 0) return
    own.replies = own.replies.filter((r) => nowMs - r.at < READ_EXPIRY_MS)
    for (const r of old) { own.waiting -= r.bytes; this.#tell(r.req, { t: 'dropped', why: 'expired' }) }
    this.#tidy(own)
  }

  #expire(nowMs: number): void {
    for (const own of [...this.#owns.values()]) {
      this.#stale(own, nowMs)
      // A bucket is in the order of age: its first item is the one asked longest ago.
      for (const b of [...own.buckets.values()]) if (b.cls === CLASS.act) for (let i = first(b.items); i && !this.#age(i, nowMs); i = first(b.items)) { /* the next */ }
    }
    for (const dev of [...this.#devices.values()]) {
      for (const cls of DROPPED_FIRST) {
        for (let i = first(dev.loose[cls]); i && nowMs - i.waiters[0]!.at >= READ_EXPIRY_MS; i = first(dev.loose[cls])) this.#age(i, nowMs)
      }
    }
  }

  /** The waiters that gave up go; one that joined later keeps the item, unless it is an act: that one goes whole. False: it is gone. */
  #age(item: Item<T>, nowMs: number): boolean {
    if (item.cls === CLASS.act) {
      if (nowMs - item.at < ACT_EXPIRY_MS) return true
      this.#remove(item)
      for (const [i, w] of item.waiters.entries()) void this.#tell(w.req, { t: 'late', joined: i > 0 })
      return false
    }
    if (nowMs - item.waiters[0]!.at < READ_EXPIRY_MS) return true
    const keep = item.waiters.findIndex((w) => nowMs - w.at < READ_EXPIRY_MS)
    if (keep < 0) { this.#drop(item, 'expired'); return false }
    this.#leave(item, item.waiters.slice(0, keep), item.waiters.slice(keep), 'expired')
    return true
  }

  /** Some of an item's waiters go and it stays, for the others: in the place of the first of them, by its own age. */
  #leave(item: Item<T>, gone: Waiter<T>[], kept: Waiter<T>[], why: DropWhy): void {
    this.#unplace(item)
    // What stays pays for one item and for each more on it, whoever came first.
    this.#charge(item, kept[0]!.req.bytes + ITEM_OVERHEAD + kept.slice(1).reduce((n, w) => n + waiterCost(w), 0) - item.cost)
    item.waiters = kept
    for (const w of gone) if (!kept.some((k) => k.own === w.own)) w.own.items.delete(item)
    this.#place(item, kept[0]!.own)
    for (const w of gone) { this.#tidy(w.own); this.#tell(w.req, { t: 'dropped', why }) }
  }

  // ---- what starts -----------------------------------------------------------------------------------------------------

  #pump(): void {
    // A start may call back into the queue: the loop below takes what that brought.
    if (this.#pumping) { this.#again = true; return }
    this.#pumping = true
    try {
      do {
        this.#again = false
        const congested = this.#o.congested?.() ?? false
        for (const name of PACED) while (this.#startOne(name, congested)) { /* one more */ }
      } while (this.#again)
    } finally { this.#pumping = false }
  }

  #startOne(name: PacedLane, congested: boolean): boolean {
    const lane = this.#lanes[name]
    if (lane.waiting === 0) return false
    const max = name === 'read' ? (congested ? READ_WINDOW.min : this.#window) : this.#slots[name]
    if (lane.running >= max) return false
    const pick = name === 'read' ? this.#pickRead(lane, max, congested) : this.#pickAct(name, lane, max)
    if (!pick || !(this.#o.room?.(name) ?? true)) return false
    const item = first(pick.bucket.items)!
    if (!this.#age(item, this.#o.now())) return true
    this.#start(item, pick.low)
    return true
  }

  /** The acts first; what is not one never takes the last slot, so an act always finds one that a mark does not hold. */
  #pickAct(name: PacedLane, lane: LaneState<T>, max: number): { bucket: Bucket<T>; low: boolean } | undefined {
    const act = this.#pick(name, lane.ready[CLASS.act], max)
    if (act) return { bucket: act, low: false }
    if (lane.notActs >= Math.max(1, max - 1)) return undefined
    for (const cls of [CLASS.attention, CLASS.screen, CLASS.rest]) {
      const bucket = this.#pick(name, lane.ready[cls], max)
      if (bucket) return { bucket, low: false }
    }
    return undefined
  }

  #pickRead(lane: LaneState<T>, max: number, congested: boolean): { bucket: Bucket<T>; low: boolean } | undefined {
    const last = congested ? CLASS.attention : CLASS.rest
    // One op of one device leaves a slot free: whatever comes meanwhile finds it.
    const perOp = Math.max(1, max - 1)
    const found: Bucket<T>[] = []
    for (let cls: number = CLASS.act; cls <= last; cls++) {
      const b = this.#pick('read', lane.ready[cls as QueueClass], perOp)
      if (b) found.push(b)
    }
    const top = found[0]
    if (!top) return undefined
    if (found.length === 1 || lane.low > 0) return { bucket: top, low: false }
    // The slot of the classes below, in turn.
    const below = found.slice(1)
    const bucket = below.find((b) => b.cls > lane.turn) ?? below[0]!
    lane.turn = bucket.cls
    return { bucket, low: true }
  }

  #pick(lane: PacedLane, ready: ReadonlySet<Bucket<T>>, perOp: number): Bucket<T> | undefined {
    let best: Bucket<T> | undefined
    for (const b of ready) {
      if (b.pair.running >= perOp || (b.read && this.#held(b.own, b.answer))) continue
      if (!best || this.#before(lane, b, best)) best = b
    }
    return best
  }

  #before(lane: PacedLane, a: Bucket<T>, b: Bucket<T>): boolean {
    const d = a.own.dev.running[lane] - b.own.dev.running[lane] || a.pair.running - b.pair.running || a.pair.lastStart - b.pair.lastStart
    return d !== 0 ? d < 0 : first(a.items)!.seq < first(b.items)!.seq
  }

  /** `more` bytes do not fit the session's network window with what is out: not confirmed, and `coming`. With nothing out, all fits. */
  #full(own: Own<T>, coming: number, more: number): boolean {
    const out = (this.#nets.get(own.owner)?.unconfirmed ?? 0) + coming
    return out > 0 && out + more > NET_WINDOW_BYTES
  }

  /** No read of the session starts: what it has on its way, what waits to leave and what its running reads will add fill the window. */
  #held(own: Own<T>, answer: number): boolean { return this.#full(own, own.answers + own.waiting + own.leaving, answer) }

  /** The bytes the network window sees of an answer; 0: it leaves at once (an act's, a refusal, a session that ended). */
  #sizeOf(item: Item<T>, w: Waiter<T>, o: Outcome<T>): number {
    const { line, size } = w.req
    if (item.lane !== 'read' || item.cls === CLASS.act || line.mutates || o.t !== 'served' || this.#ended.has(w.own.owner)) return 0
    return size ? size(o.value) : answerOf(line.name)
  }

  #reply(own: Own<T>, r: Reply<T>): void {
    const before = own.replies.findLastIndex((x) => x.cls < r.cls || (x.cls === r.cls && x.at <= r.at))
    own.replies.splice(before + 1, 0, r)
    own.waiting += r.bytes
  }

  /** The answers of the session's reads leave one after the other, within its network window, the first in order never passed by a smaller one. */
  #answer(own: Own<T>): void {
    while (own.leaving === 0) {
      const r = own.replies[0]
      if (!r || this.#full(own, 0, r.bytes) || (r.cls > CLASS.attention && this.#o.congested?.())) break
      own.replies.shift()
      own.waiting -= r.bytes
      const leaving = this.#tell(r.req, r.o)
      if (!leaving) continue
      own.leaving = r.bytes
      void leaving.then(() => {
        own.leaving = 0
        this.#answer(own)
        this.#pump()
      })
    }
    this.#tidy(own)
  }

  #start(item: Item<T>, low: boolean): void {
    const b = item.bucket!
    const lane = this.#lanes[b.lane]
    const { own, pair } = b
    own.running++
    pair.running++
    pair.lastStart = ++this.#seq
    own.dev.running[b.lane]++
    lane.running++
    if (item.cls !== CLASS.act) lane.notActs++
    if (low) { item.low = true; lane.low++ }
    if (b.read) own.answers += b.answer
    this.#lift(item)
    this.#serve(item, () => {
      own.running--
      pair.running--
      own.dev.running[b.lane]--
      lane.running--
      if (item.cls !== CLASS.act) lane.notActs--
      if (item.low) lane.low--
      if (b.read) own.answers -= b.answer
      this.#tidyPair(own.dev, pair)
      this.#tidy(own)
      for (const w of item.waiters) if (w.own !== own) this.#tidy(w.own)
      this.#pump()
    })
  }

  #serve(item: Item<T>, release: () => void = () => { this.#nowRunning--; for (const w of item.waiters) this.#tidy(w.own) }): void {
    item.running = true
    item.startedMs = this.#o.now()
    const settle = (of: (joined: boolean) => Outcome<T>): void => {
      this.#forgetAct(item)
      if (item.dev) this.#charge(item, -item.cost)
      if (item.lane === 'read') this.#measure(item.waiters[0]!.req.line.name, this.#o.now() - item.startedMs)
      const leaving: Promise<void>[] = []
      for (const [i, w] of item.waiters.entries()) {
        const o = of(i > 0)
        const bytes = this.#sizeOf(item, w, o)
        if (bytes > 0) { this.#reply(w.own, { req: { done: w.req.done }, o, at: w.at, cls: item.cls, bytes }); continue }
        const p = this.#tell(w.req, o)
        if (p) leaving.push(p)
      }
      for (const own of new Set(item.waiters.map((w) => w.own))) this.#answer(own)
      if (leaving.length === 0) release()
      else void Promise.all(leaving).then(release)
    }
    let run: T | Promise<T>
    try { run = item.waiters[0]!.req.serve() } catch (e) { run = Promise.reject(e) }
    void Promise.resolve(run).then(
      (value) => settle((joined) => ({ t: 'served', value, joined })),
      (error: unknown) => settle((joined) => ({ t: 'failed', error, joined })),
    )
  }

  // ---- the read window -------------------------------------------------------------------------------------------------

  /**
   * One round is a window of reads. More than half of them slow, by each op's own recent best, halves the window; a good
   * round with reads still waiting adds one. The best drifts up towards what is measured, so a machine that is now slower
   * is not held at the least window for good.
   */
  #measure(op: string, ms: number): void {
    const best = this.#best.get(op) ?? ms
    this.#best.set(op, ms <= best ? ms : best + (ms - best) / 32)
    this.#round.reads++
    if (ms > 2 * best + SLOW_SLACK_MS) this.#round.slow++
    if (this.#round.reads < this.#window) return
    if (this.#round.slow * 2 > this.#round.reads) return this.#shrink()
    if (this.#lanes.read.waiting > 0) this.#window = Math.min(READ_WINDOW.max, this.#window + 1)
    this.#round = { reads: 0, slow: 0 }
  }

  #shrink(): void {
    this.#window = Math.max(READ_WINDOW.min, this.#window >> 1)
    this.#round = { reads: 0, slow: 0 }
  }
}
