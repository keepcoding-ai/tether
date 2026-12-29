// The portal's half of the digest (src/remote/afar/digest.ts). Each part is a ledger: the rows as a device sees them, each with
// the number of the change that made it so. From the ledger come the whole digest, the event of a tick and what a device missed
// while it was away; changes of one item in a row are its last one, for a row is kept once. The slots are the ones the portal
// already holds; the channels are tetherd's marks, one read for every device, made again only after an event of theirs.
import { randomBytes } from 'node:crypto'
import { ASK_ITEMS_EVENT } from '../../../app/shared/ask-rules.ts'
import {
  DIGEST_EVT, DIGEST_PAGE_CHARS, DIGEST_PARTS, digestAgent, digestRooms, parseMark, roomCalls,
  type DigestAgent, type DigestDesk, type DigestNews, type DigestPage, type DigestPartName, type DigestRoom, type DigestTotals,
} from '../../remote/afar/digest.ts'
import type { AfarOp } from '../../remote/afar/index.ts'
import { rec, said } from '../../remote/clean.ts'
import type { SlotState } from '../../daemon/protocol.ts'
import { CHANNELS_NOTICE_GAP_MS } from '../feeds.ts'
import { ReadError, SharedRead } from '../reads.ts'
import { answer, badRequest, notImplemented, type AfarAnswer, type AfarDue, type AfarFamily, type AfarHouse, type AfarNews } from './kinds.ts'

/** The ids that left a digest, kept to tell who was away. Over it the oldest go, and a mark from before them gets the whole digest. */
const GONE_KEPT = 4096
/** How long an answer waits for tetherd: after it the agents go without the channels, which come by the event. */
export const DIGEST_READ_WAIT_MS = 1_000

/** The events of the channels that move a mark. */
const ROOM_EVENTS = new Set(['line', 'channel', 'poll', 'reaction', 'seen'])

/**
 * The rows of one part, and when each last changed. `placeOf` orders them, the most important first, and names a place among them.
 * The lists of the house (./house.ts, ./talk.ts) are ledgers too: they page by their own order and say only what changed since a mark.
 */
export class Ledger<T> {
  readonly #epoch: string
  readonly #placeOf: (row: T) => string
  readonly #totalsOf: (rows: Iterable<T>) => DigestTotals
  readonly #rows = new Map<string, { n: number; row: T; key: string }>()
  /** The ids that left, the oldest first. */
  readonly #gone = new Map<string, number>()
  #n = 0
  /** A mark before it may have missed an id that left. */
  #floor = 0
  #totals: { n: number; is: DigestTotals } | undefined
  /** The last mark told by an event; undefined while nobody follows. */
  #told: number | undefined

  constructor(epoch: string, placeOf: (row: T) => string = () => '', totalsOf: (rows: Iterable<T>) => DigestTotals = () => ({})) {
    this.#epoch = epoch
    this.#placeOf = placeOf
    this.#totalsOf = totalsOf
  }

  get(id: string): T | undefined { return this.#rows.get(id)?.row }
  ids(): string[] { return [...this.#rows.keys()] }
  rows(): T[] { return [...this.#rows.values()].map((r) => r.row) }
  get mark(): string { return this.#mark() }

  /** The rows as they are now, all of them: what is not among them is gone. */
  all(now: Iterable<readonly [string, T]>): void {
    const left = new Set(this.#rows.keys())
    for (const [id, row] of now) { left.delete(id); this.set(id, row) }
    for (const id of left) this.set(id, undefined)
  }

  /** The row of an id as it is now, or that it has none. */
  set(id: string, row: T | undefined): void {
    const was = this.#rows.get(id)
    if (!row) {
      if (!was) return
      this.#rows.delete(id)
      this.#gone.set(id, ++this.#n)
      if (this.#gone.size > GONE_KEPT) { const [old, n] = this.#gone.entries().next().value!; this.#gone.delete(old); this.#floor = n }
      return
    }
    const key = JSON.stringify(row)
    if (was?.key === key) return
    this.#gone.delete(id)
    this.#rows.set(id, { n: ++this.#n, row, key })
  }

  /** What a device that holds `at` (a mark or a place) is to be given; whole for one that holds nothing this ledger knows. */
  read(at: unknown): DigestPage<T> {
    const m = parseMark(at)
    if (m && m.epoch === this.#epoch && m.n <= this.#n) {
      if (m.after !== undefined) return { ...this.#page(m.after), tail: true }
      const news = this.#since(m.n)
      if (news) return { mark: this.#mark(), ...news, totals: this.#total() }
    }
    return { ...this.#page(undefined), whole: true }
  }

  /** Its first rows are in, were they none: who was answered without them is told. */
  begin(): void { this.#n++ }

  /** What a device that holds the mark `at` lacks, the oldest change first, up to a page; undefined for a mark this ledger does not know. */
  changes(at: unknown, max: number): { mark: string; rows: T[]; gone: string[]; more?: true } | undefined {
    const m = parseMark(at)
    if (!m || m.epoch !== this.#epoch || m.n > this.#n || m.after !== undefined || m.n < this.#floor) return undefined
    const { rows, gone, upTo } = this.#after(m.n, max)
    return { mark: this.#mark(upTo), rows, gone, ...(upTo < this.#n ? { more: true as const } : {}) }
  }

  /** What changed since the last event, whatever its size: who sends it cuts it in parts. */
  news(): { from: string; mark: string; rows: T[]; gone: string[] } | undefined {
    const from = this.#told ??= this.#n
    if (from === this.#n) return undefined
    this.#told = this.#n
    const { rows, gone } = this.#after(from, Infinity)
    // Were an id that left forgotten already, nobody reaches this mark by the event: each device is told at its next read.
    return { from: this.#mark(from < this.#floor ? this.#n : from), mark: this.#mark(), rows, gone }
  }

  /** Somebody follows from now on: the events begin at what was just read. */
  follow(): void { this.#told ??= this.#n }
  unfollow(): void { this.#told = undefined }

  /** The event that is due, if anything changed since the last one. */
  take(): DigestNews<T> | undefined {
    const from = this.#told ??= this.#n
    if (from === this.#n) return undefined
    this.#told = this.#n
    const news = this.#since(from)
    return { from: this.#mark(from), mark: this.#mark(), ...(news ?? { rows: [], gone: [], more: true as const }), totals: this.#total() }
  }

  #mark(n = this.#n): string { return `${this.#epoch}.${n}` }

  #total(): DigestTotals {
    if (this.#totals?.n !== this.#n) this.#totals = { n: this.#n, is: this.#totalsOf([...this.#rows.values()].map((r) => r.row)) }
    return this.#totals.is
  }

  /** What changed after `n`, or undefined when it is more than a page or no longer known. */
  #since(n: number): { rows: T[]; gone: string[] } | undefined {
    if (n < this.#floor) return undefined
    const { rows, gone, upTo } = this.#after(n, DIGEST_PAGE_CHARS)
    return upTo < this.#n ? undefined : { rows, gone }
  }

  /** The changes after `n` in the order they were made, up to `max` characters and never none; `upTo`: the last change they tell. */
  #after(n: number, max: number): { rows: T[]; gone: string[]; upTo: number } {
    const all: { n: number; size: number; row?: T; id?: string }[] = []
    for (const r of this.#rows.values()) if (r.n > n) all.push({ n: r.n, size: r.key.length + 1, row: r.row })
    for (const [id, at] of this.#gone) if (at > n) all.push({ n: at, size: id.length + 3, id })
    all.sort((a, b) => a.n - b.n)
    const rows: T[] = [], gone: string[] = []
    let size = 0, upTo = n
    for (const c of all) {
      size += c.size
      if (size > max && upTo > n) return { rows, gone, upTo }
      if (c.id !== undefined) gone.push(c.id); else rows.push(c.row!)
      upTo = c.n
    }
    return { rows, gone, upTo: this.#n }
  }

  #page(after: string | undefined): DigestPage<T> {
    const all = [...this.#rows.values()].map((r) => ({ at: this.#placeOf(r.row), r })).sort((a, b) => (a.at < b.at ? -1 : 1))
    const rows: T[] = []
    let size = 0, last = ''
    for (const { at, r } of all) {
      if (after !== undefined && at <= after) continue
      size += r.key.length + 1
      if (rows.length > 0 && size > DIGEST_PAGE_CHARS) return { mark: this.#mark(), rows, totals: this.#total(), next: `${this.#mark()}/${last}` }
      rows.push(r.row)
      last = at
    }
    return { mark: this.#mark(), rows, totals: this.#total() }
  }
}

const RANK = { waiting: 0, error: 1, stopped: 2 } as const
const digits = (n: number): string => String(Math.max(0, Math.min(n, 9e14))).padStart(15, '0')
/** Who waits longest first; of the others, the latest first. */
const agentPlace = (a: DigestAgent): string => { const at = Date.parse(a.since) || 0; return `${RANK[a.state]}${digits(a.state === 'waiting' ? at : 9e14 - at)}:${a.id}` }
const deskPlace = (d: DigestDesk): string => `${d.waiting ? 0 : d.error ? 1 : 2}${digits(9e14 - (d.waiting ?? d.error ?? d.stopped ?? 0))}:${d.id}`
const roomPlace = (r: DigestRoom): string => `${roomCalls(r) ? 0 : 1}${digits(9e14 - ((r.toMe ?? 0) + (r.asks ?? 0) + (r.owed ?? 0) || (r.unread ?? 0)))}:${r.id}`

function agentTotals(rows: Iterable<DigestAgent>): DigestTotals {
  const out = { waiting: 0, error: 0, stopped: 0 }
  for (const r of rows) out[r.state]++
  return out
}
function roomTotals(rows: Iterable<DigestRoom>): DigestTotals {
  const out = { rooms: 0, calls: 0 }
  for (const r of rows) { out.rooms++; if (roomCalls(r)) out.calls++ }
  return out
}

export function digestFamily(h: AfarHouse, o: { waitMs?: number } = {}): AfarFamily {
  const waitMs = o.waitMs ?? DIGEST_READ_WAIT_MS
  /** The agents and the desks as one kind of device sees them. Each has an epoch of its own: a mark of one says nothing of the other. */
  const seenBy = (withAsks: boolean) => {
    const epoch = randomBytes(4).toString('hex')
    return {
      withAsks,
      agents: new Ledger<DigestAgent>(epoch, agentPlace, agentTotals),
      desks: new Ledger<DigestDesk>(epoch, deskPlace, (rows) => ({ desks: [...rows].length })),
      /** Each desk with a row: its name and the agents that make it, by id. */
      byDesk: new Map<string, { name: string; agents: Set<string> }>(),
      deskOf: new Map<string, string>(),
    }
  }
  /** Who may read the questions to the person (`house.asks`), and who may not: to that one an agent with only a question has nothing to say. */
  const views = [seenBy(true), seenBy(false)] as const
  const mayAsks = (scopes: readonly string[]): boolean => scopes.includes('attention')
  const rooms = new Ledger<DigestRoom>(randomBytes(4).toString('hex'), roomPlace, roomTotals)
  const ledgers = [...views.flatMap((v) => [v.agents, v.desks]), rooms]

  // ---- the agents and the desks, from the slots and the questions they ask the person
  /** The slots not looked at since they changed; undefined: none was yet. */
  let changed: Set<string> | undefined
  let asks: Map<string, number> | undefined
  let asksFlight: Promise<void> | undefined
  let asksAt = -Infinity

  const setAsks = (payload: unknown): void => {
    const now = new Map<string, number>()
    const items = rec(payload).items
    for (const v of Array.isArray(items) ? items : []) {
      const i = rec(v)
      if (i.kind === 'question' && typeof i.slotId === 'string') now.set(i.slotId, (now.get(i.slotId) ?? 0) + 1)
    }
    for (const id of new Set([...(asks?.keys() ?? []), ...now.keys()])) if (asks?.get(id) !== now.get(id)) changed?.add(id)
    asks = now
  }
  const readAsks = (): Promise<void> | undefined => {
    if (asks || !h.reads) return undefined
    return (asksFlight ??= h.reads.read('house.asks', {}).then((r) => { if (!asks) setAsks(r) }).catch((e: Error) => h.log(`digest asks: ${e.message}`)).finally(() => { asksFlight = undefined; asksAt = h.now() }))
  }

  /** The rows of what changed in the slots, and of the desks they are in. */
  const lookAtSlots = (): void => {
    if (changed?.size === 0) return
    const at = new Map<string, SlotState>()
    for (const s of h.slots()) at.set(s.slotId, s)
    for (const v of views) lookFor(v, changed ?? at.keys(), at)
    changed = new Set()
  }
  const lookFor = ({ withAsks, agents, desks, byDesk, deskOf }: (typeof views)[number], ids: Iterable<string>, at: ReadonlyMap<string, SlotState>): void => {
    const touched = new Set<string>()
    for (const id of ids) {
      const s = at.get(id), was = agents.get(id)
      const row = s && digestAgent(s, withAsks ? asks?.get(id) ?? 0 : 0, new Date(h.now()).toISOString(), h.home)
      // A slot that gives no time keeps the one it was first seen with, while it stays so.
      const kept = row && was?.state === row.state && !(row.state === 'error' ? s.endedAt : s.idleSince) ? { ...row, since: was.since } : row
      agents.set(id, kept)
      const before = deskOf.get(id), desk = kept?.desk
      if (before !== undefined && before !== desk) { byDesk.get(before)?.agents.delete(id); deskOf.delete(id); touched.add(before) }
      if (desk === undefined) continue
      const d = byDesk.get(desk) ?? { name: '', agents: new Set<string>() }
      d.name = said(rec(s!.desk).name, 64, h.home)
      d.agents.add(id)
      byDesk.set(desk, d)
      deskOf.set(id, desk)
      touched.add(desk)
    }
    for (const id of touched) {
      const d = byDesk.get(id)
      if (!d || d.agents.size === 0) { byDesk.delete(id); desks.set(id, undefined); continue }
      const n = agentTotals([...d.agents].flatMap((a) => agents.get(a) ?? []))
      desks.set(id, { id, name: d.name, ...Object.fromEntries(Object.entries(n).filter(([, v]) => v > 0)) })
    }
  }

  // ---- the channels
  const marks = h.reads && new SharedRead(() => h.reads!.read('digest.read', {}), { now: () => h.now() })
  /** The marks may have moved since they were last read. */
  let roomsOld = true
  let roomsKnown = false
  /** The channels are off in this house. */
  let roomsOff = false
  let roomsAt = -Infinity
  let taken: unknown
  let roomsFlight: Promise<void> | undefined
  const readRooms = (): Promise<void> | undefined => {
    if (!marks || !roomsOld) return roomsFlight
    roomsOld = false
    roomsAt = h.now()
    const flight = marks.get().then((got) => {
      roomsOff = false
      if (got === taken) return
      taken = got
      const now = new Map(digestRooms(got).map((r) => [r.id, r]))
      for (const id of rooms.ids()) if (!now.has(id)) rooms.set(id, undefined)
      for (const [id, r] of now) rooms.set(id, r)
      if (!roomsKnown) { roomsKnown = true; rooms.begin() }
    }, (e: unknown) => {
      if (e instanceof ReadError && e.why === 'refused' && e.code === 'unknown-request') { roomsOff = true; return }
      // Asked again at a later tick: what is known of them stands meanwhile.
      roomsOld = true
      h.log(`digest rooms: ${(e as Error).message}`)
    }).finally(() => { if (roomsFlight === flight) roomsFlight = undefined })
    return (roomsFlight = flight)
  }

  /** Waits for what is on its way, no longer than `waitMs`: a slow tetherd never holds the agents back. */
  const inTime = async (...jobs: (Promise<void> | undefined)[]): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>((r) => { timer = setTimeout(r, waitMs) })
    await Promise.race([Promise.all(jobs), late])
    clearTimeout(timer)
  }

  return {
    async serve(op: AfarOp, body, _barred, scopes): Promise<AfarAnswer> {
      if (op !== 'digest.read') return notImplemented()
      if (DIGEST_PARTS.some((p) => body[p] !== undefined && typeof body[p] !== 'string')) return badRequest()
      const every = DIGEST_PARTS.every((p) => body[p] === undefined)
      const wants = (p: DigestPartName): boolean => every || body[p] !== undefined
      const channels = wants('rooms') && scopes.includes('channels') && marks !== undefined
      // Asked alone, the channels hold nobody back: the answer comes when they do (tetherd's own time for a read ends it).
      if (channels && !wants('agents') && !wants('desks')) await readRooms()
      else await inTime(readAsks(), channels ? readRooms() : undefined)
      lookAtSlots()
      const src: Partial<Record<DigestPartName | 'queues', unknown>> = h.queues ? { queues: true } : {}
      const view = views[mayAsks(scopes) ? 0 : 1]
      for (const p of ['agents', 'desks'] as const) if (wants(p)) src[p] = view[p].read(body[p])
      if (channels && !roomsOff) src.rooms = roomsKnown ? rooms.read(body.rooms) : { late: true }
      for (const l of ledgers) l.follow()
      return answer(op, src as never, { follow: [DIGEST_EVT.digest.name, DIGEST_EVT.digestRooms.name] })
    },

    news(n: AfarNews): void {
      if (n.t === 'slot') { changed?.add(n.slotId); return }
      if (n.t !== 'ext-event') return
      if (n.ext === 'core' && n.name === ASK_ITEMS_EVENT) setAsks(n.payload)
      else if (n.ext === 'channels' && ROOM_EVENTS.has(n.name)) { roomsOld = true; marks?.invalidate() }
    },

    take(nowMs, followed): AfarDue[] {
      if (!followed(DIGEST_EVT.digest.name)) { for (const l of ledgers) l.unfollow(); return [] }
      if (nowMs - asksAt >= CHANNELS_NOTICE_GAP_MS) void readAsks()
      if (nowMs - roomsAt >= CHANNELS_NOTICE_GAP_MS) void readRooms()
      lookAtSlots()
      const due: AfarDue[] = []
      for (const v of views) {
        const a = v.agents.take(), d = v.desks.take()
        if (a || d) due.push({ line: DIGEST_EVT.digest, src: { ...(a ? { agents: a } : {}), ...(d ? { desks: d } : {}) }, only: (scopes) => mayAsks(scopes) === v.withAsks })
      }
      const r = rooms.take()
      if (r) due.push({ line: DIGEST_EVT.digestRooms, src: { rooms: r } })
      return due
    },
  }
}
