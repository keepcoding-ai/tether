// The sessions index: counts by state, desk, creator, kind and age, the order by last activity, and the ones that call the
// person, kept up to date one session at a time. The menu's summary is read from it in a fixed-size object; the box's pages
// (milestone 4) read the order and the facet counts from it. Pure: no node imports, no timers, no I/O.
//
// Cost (n = sessions): upsert and remove are O(log n) comparisons plus a small chunk shift (the orders are chunked sorted
// lists, chunks of at most CHUNK_MAX entries); nothing scans or re-sorts. `summary()` is O(constant): it reads the maintained
// counters and the head of three ordered lists (at most CALLING_MAX + RECENT_MAX + CALLING_MAX entries), whatever n is.
//
// Age buckets depend on the clock, but no session carries a timer: the index keeps a histogram of sessions per LOCAL DAY of
// last activity. The buckets (today, 7 days, 30 days, older) are summed from that histogram at read time, from at most 30
// day keys against `now`, so they are exact at any moment and midnight needs no event. The summary version also bumps when
// a read sees that the day changed and the buckets moved.
import {
  AGE_BUCKETS, AGE_MONTH_DAYS, AGE_WEEK_DAYS, CREATOR_BUCKETS, KIND_CLASSES, SESSION_STATES,
  callReasonOf, creatorBucketOf, deskBucketOf, isLiveState, kindClassOf, kindOf, lastActivityOf, localDayOf, personTouchOf, sessionStateOf,
  type AgeBucket, type CreatorBucket, type KindClass, type SessionStateId,
} from './sessions-vocab.ts'
import type { SlotState } from './protocol.ts'

/** The menu shows at most 12 lines: up to CALLING_MAX calling + RECENT_MAX recent + the loose line, the rest is chrome. */
export const CALLING_MAX = 5
export const RECENT_MAX = 6
const NAME_MAX = 80
const ASK_MAX = 160
const CHUNK_MAX = 256

// --- the public shapes ---------------------------------------------------------------------

export interface CallingItem {
  slotId: string
  name?: string
  /** The conversation's first line, for a session with no name. */
  start?: string
  deskName?: string
  /** `asked`: it waits for an answer; `finished`: it ended its turn. */
  reason: 'asked' | 'finished'
  /** What it asks, when the daemon carries it (passed to `upsert`). */
  ask?: string
  /** Since when it calls (epoch ms): when its turn ended, else its last activity. */
  since: number
}

export interface RecentItem {
  slotId: string
  name?: string
  start?: string
  state: SessionStateId
  deskName?: string
  /** When the person last touched it (epoch ms). */
  at: number
}

/** The menu's summary. Fixed size: every collection is a record of constant keys or capped (calling <= CALLING_MAX, recent <= RECENT_MAX). */
export interface SessionsSummary {
  /** Bumps only when the content below changes. */
  v: number
  total: number
  live: number
  byState: Record<SessionStateId, number>
  byCreator: Record<CreatorBucket, number>
  byKind: Record<KindClass, number>
  byAge: Record<AgeBucket, number>
  /** Working-set memory of the live sessions, MB. */
  memoryMB: number
  /** Live sessions in no desk (and not in the drawer): how many and how much they weigh. */
  loose: { count: number; memoryMB: number }
  /** The oldest calls first, at most CALLING_MAX; the full count is `byState.calling`. */
  calling: CallingItem[]
  /** The sessions the person touched last, most recent first, at most RECENT_MAX, none of the `calling` shown and never an ended one (asleep, suspended and interrupted may appear: the person can go back to them). */
  recent: RecentItem[]
}

export interface DeskCount { key: string; name?: string; count: number }
/** The box's facet counts (their size follows the number of desks and agent kinds, not the number of sessions). */
export interface SessionsFacets {
  byState: Record<SessionStateId, number>
  byDesk: DeskCount[]
  byCreator: Record<CreatorBucket, number>
  byKind: Record<string, number>
  byAge: Record<AgeBucket, number>
}

export interface SessionsIndexOptions {
  /** The clock (epoch ms); tests inject theirs. */
  now?: () => number
}

// --- a chunked sorted list: insert/remove without scanning or re-sorting everything ------------

interface Key { id: string; k: number }

class ChunkedList<T> {
  private chunks: T[][] = []
  size = 0
  private readonly cmp: (a: T, b: T) => number
  constructor(cmp: (a: T, b: T) => number) { this.cmp = cmp }

  insert(x: T): void {
    if (!this.chunks.length) { this.chunks.push([x]); this.size = 1; return }
    const ci = this.chunkFor(x)
    const c = this.chunks[ci]!
    c.splice(this.lowerBound(c, x), 0, x)
    this.size++
    if (c.length > CHUNK_MAX) this.chunks.splice(ci + 1, 0, c.splice(c.length >> 1))
  }

  remove(x: T): boolean {
    if (!this.chunks.length) return false
    const ci = this.chunkFor(x)
    const c = this.chunks[ci]!
    const i = this.lowerBound(c, x)
    if (i >= c.length || this.cmp(c[i]!, x) !== 0) return false
    c.splice(i, 1)
    this.size--
    if (!c.length) this.chunks.splice(ci, 1)
    return true
  }

  /** The first `n` entries in order. */
  take(n: number): T[] { return this.page(0, n) }

  /** `limit` entries from position `offset` (skips whole chunks: O(n / CHUNK_MAX)). */
  page(offset: number, limit: number): T[] {
    const out: T[] = []
    let skip = Math.max(0, offset)
    for (const c of this.chunks) {
      if (skip >= c.length) { skip -= c.length; continue }
      for (let i = skip; i < c.length && out.length < limit; i++) out.push(c[i]!)
      skip = 0
      if (out.length >= limit) break
    }
    return out
  }

  private chunkFor(x: T): number {
    let lo = 0
    let hi = this.chunks.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      const c = this.chunks[mid]!
      if (this.cmp(c[c.length - 1]!, x) >= 0) hi = mid
      else lo = mid + 1
    }
    return lo
  }

  private lowerBound(c: T[], x: T): number {
    let lo = 0
    let hi = c.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (this.cmp(c[mid]!, x) < 0) lo = mid + 1
      else hi = mid
    }
    return lo
  }
}

const byKeyDesc = (a: Key, b: Key): number => (b.k - a.k) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
const byKeyAsc = (a: Key, b: Key): number => (a.k - b.k) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

// --- the index -----------------------------------------------------------------------------

interface Entry {
  id: string
  state: SessionStateId
  creator: CreatorBucket
  kind: string
  kindClass: KindClass
  deskKey: string
  deskName?: string
  day: number
  mem: number
  loose: boolean
  name?: string
  start?: string
  reason?: 'asked' | 'finished'
  ask?: string
  /** The keys sitting in the ordered lists (replaced only when the number changes). */
  activity: Key
  touch?: Key
  call?: Key
}

const clip = (s: string | undefined, n: number): string | undefined => (s === undefined || s === '' ? undefined : s.length > n ? s.slice(0, n) : s)
const zeroed = <K extends string>(keys: readonly K[]): Record<K, number> => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>

export class SessionsIndex {
  private readonly clock: () => number
  private readonly entries = new Map<string, Entry>()
  private readonly byActivity = new ChunkedList<Key>(byKeyDesc)
  private readonly byTouch = new ChunkedList<Key>(byKeyDesc)
  private readonly byCall = new ChunkedList<Key>(byKeyAsc)
  private readonly states = zeroed(SESSION_STATES)
  private readonly creators = zeroed(CREATOR_BUCKETS)
  private readonly kindClasses = zeroed(KIND_CLASSES)
  private readonly kinds = new Map<string, number>()
  private readonly desks = new Map<string, DeskCount>()
  private readonly days = new Map<number, number>()
  private mem = 0
  private looseCount = 0
  private looseMem = 0

  private dirty = true
  private lastDay = Number.NaN
  private lastJson = ''
  private version = 0
  private cached: SessionsSummary | undefined

  constructor(opts: SessionsIndexOptions = {}) { this.clock = opts.now ?? Date.now }

  get size(): number { return this.entries.size }
  has(slotId: string): boolean { return this.entries.has(slotId) }

  /** Add or update a session. `extra.ask`: what a calling session asks, when the caller knows it. */
  upsert(slot: SlotState, extra?: { ask?: string }): void {
    const id = slot.slotId
    const old = this.entries.get(id)
    if (old) this.uncount(old)
    const state = sessionStateOf(slot)
    const deskKey = deskBucketOf(slot)
    const live = isLiveState(state)
    const activityAt = Math.min(lastActivityOf(slot), this.clock())
    // The menu's Recentes lists only what the person can go back to: an ended session never sits in `byTouch` (the preview's
    // `recentEligible`: everything but ended/archived), so the head of the list is the answer, with no skipping at read time.
    const touchAt = state === 'ended' ? undefined : personTouchOf(slot)
    const reason = callReasonOf(slot)
    const e: Entry = {
      id, state, deskKey,
      creator: creatorBucketOf(slot),
      kind: kindOf(slot),
      kindClass: kindClassOf(slot),
      deskName: clip(slot.desk?.name, NAME_MAX),
      day: activityAt > 0 ? localDayOf(activityAt) : Number.NEGATIVE_INFINITY,
      mem: live ? slot.memoryMB ?? 0 : 0,
      loose: live && deskKey === 'none',
      name: clip(slot.name ?? slot.title, NAME_MAX),
      start: clip(slot.conversationStart, NAME_MAX),
      reason,
      ask: reason ? clip(extra?.ask, ASK_MAX) : undefined,
      activity: old && old.activity.k === activityAt ? old.activity : { id, k: activityAt },
      touch: touchAt === undefined ? undefined : old?.touch && old.touch.k === touchAt ? old.touch : { id, k: touchAt },
      call: undefined,
    }
    if (reason) {
      const since = slot.idleSince ? Date.parse(slot.idleSince) : NaN
      const k = Number.isFinite(since) ? since : activityAt
      e.call = old?.call && old.call.k === k ? old.call : { id, k }
    }
    if (old) this.unlist(old, e)
    this.entries.set(id, e)
    this.relist(old, e)
    this.count(e)
    this.dirty = true
  }

  remove(slotId: string): void {
    const old = this.entries.get(slotId)
    if (!old) return
    this.uncount(old)
    this.byActivity.remove(old.activity)
    if (old.touch) this.byTouch.remove(old.touch)
    if (old.call) this.byCall.remove(old.call)
    this.entries.delete(slotId)
    this.dirty = true
  }

  /** The ids by last activity, most recent first (ties by id): the box's order. `offset`/`limit` page it. */
  order(offset = 0, limit = this.entries.size): string[] {
    return this.byActivity.page(offset, limit).map((k) => k.id)
  }

  /** Every session that calls the person, oldest call first, with what it asks. */
  callingAll(): CallingItem[] { return this.byCall.page(0, this.byCall.size).map((k) => this.callingItem(this.entries.get(k.id)!, k.k)) }

  /** The state a session is in now, or undefined for an unknown id. */
  stateOf(slotId: string): SessionStateId | undefined { return this.entries.get(slotId)?.state }

  facets(): SessionsFacets {
    const byKind: Record<string, number> = {}
    for (const [k, n] of this.kinds) byKind[k] = n
    return {
      byState: { ...this.states },
      byDesk: [...this.desks.values()].map((d) => ({ ...d })).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
      byCreator: { ...this.creators },
      byKind,
      byAge: this.ageCounts(localDayOf(this.clock())),
    }
  }

  /**
   * The menu's summary. O(constant) in the number of sessions. The same object is returned until its content changes.
   * Read `summary().v` (or call this) after a burst of upserts: the version bumps once per burst that changed the content,
   * and not at all when the burst left the summary as it was.
   */
  summary(): SessionsSummary {
    const today = localDayOf(this.clock())
    if (!this.dirty && today === this.lastDay && this.cached) return this.cached
    const body = this.build(today)
    const json = JSON.stringify(body)
    if (json !== this.lastJson || !this.cached) {
      this.lastJson = json
      this.version++
      this.cached = { v: this.version, ...body }
    }
    this.dirty = false
    this.lastDay = today
    return this.cached
  }

  /** The summary version (reconciles pending changes first). */
  get summaryVersion(): number { return this.summary().v }

  /** A canonical dump for tests: everything the index maintains, independent of the order the changes came in. */
  dump(): unknown {
    const s = this.summary()
    const { v: _v, ...summary } = s
    return {
      size: this.entries.size,
      order: this.order(),
      calling: this.callingAll(),
      touch: this.byTouch.page(0, this.byTouch.size).map((k) => `${k.id}@${k.k}`),
      facets: this.facets(),
      summary,
    }
  }

  // --- internals -------------------------------------------------------------------------

  private callingItem(e: Entry, since: number): CallingItem {
    const item: CallingItem = { slotId: e.id, reason: e.reason!, since }
    if (e.name) item.name = e.name
    if (e.start) item.start = e.start
    if (e.deskName) item.deskName = e.deskName
    if (e.ask) item.ask = e.ask
    return item
  }

  private build(today: number): Omit<SessionsSummary, 'v'> {
    const calling = this.byCall.take(CALLING_MAX).map((k) => this.callingItem(this.entries.get(k.id)!, k.k))
    const shown = new Set(calling.map((c) => c.slotId))
    const recent: RecentItem[] = []
    // At most CALLING_MAX entries of the head can be skipped, so this reads at most RECENT_MAX + CALLING_MAX keys.
    for (const k of this.byTouch.take(RECENT_MAX + CALLING_MAX)) {
      if (shown.has(k.id)) continue
      const e = this.entries.get(k.id)!
      const r: RecentItem = { slotId: e.id, state: e.state, at: k.k }
      if (e.name) r.name = e.name
      if (e.start) r.start = e.start
      if (e.deskName) r.deskName = e.deskName
      recent.push(r)
      if (recent.length >= RECENT_MAX) break
    }
    const s = this.states
    return {
      total: this.entries.size,
      live: s.calling + s.working + s.idle,
      byState: { ...s },
      byCreator: { ...this.creators },
      byKind: { ...this.kindClasses },
      byAge: this.ageCounts(today),
      memoryMB: this.mem,
      loose: { count: this.looseCount, memoryMB: this.looseMem },
      calling,
      recent,
    }
  }

  /** The age buckets from the per-day histogram: at most 30 lookups. */
  private ageCounts(today: number): Record<AgeBucket, number> {
    const at = (d: number): number => this.days.get(d) ?? 0
    // Activity is clamped to the clock at upsert, so no day is after today (unless the clock itself went back).
    const todayN = at(today)
    let week = 0
    for (let b = 1; b <= AGE_WEEK_DAYS; b++) week += at(today - b)
    let month = 0
    for (let b = AGE_WEEK_DAYS + 1; b <= AGE_MONTH_DAYS; b++) month += at(today - b)
    return { today: todayN, week, month, older: this.entries.size - todayN - week - month }
  }

  private count(e: Entry): void { this.bump(e, 1) }
  private uncount(e: Entry): void { this.bump(e, -1) }

  private bump(e: Entry, by: 1 | -1): void {
    this.states[e.state] += by
    this.creators[e.creator] += by
    this.kindClasses[e.kindClass] += by
    this.adjust(this.kinds, e.kind, by)
    this.adjust(this.days, e.day, by)
    const d = this.desks.get(e.deskKey)
    if (d) {
      d.count += by
      if (e.deskName) d.name = e.deskName
      if (d.count <= 0) this.desks.delete(e.deskKey)
    } else if (by > 0) this.desks.set(e.deskKey, { key: e.deskKey, ...(e.deskName ? { name: e.deskName } : {}), count: 1 })
    this.mem += by * e.mem
    if (e.loose) { this.looseCount += by; this.looseMem += by * e.mem }
  }

  private adjust<K>(m: Map<K, number>, k: K, by: number): void {
    const n = (m.get(k) ?? 0) + by
    if (n <= 0) m.delete(k)
    else m.set(k, n)
  }

  /** Take the old keys out of the lists when they are replaced by a different key object. */
  private unlist(old: Entry, next: Entry): void {
    if (old.activity !== next.activity) this.byActivity.remove(old.activity)
    if (old.touch && old.touch !== next.touch) this.byTouch.remove(old.touch)
    if (old.call && old.call !== next.call) this.byCall.remove(old.call)
  }

  private relist(old: Entry | undefined, next: Entry): void {
    if (!old || old.activity !== next.activity) this.byActivity.insert(next.activity)
    if (next.touch && (!old || old.touch !== next.touch)) this.byTouch.insert(next.touch)
    if (next.call && (!old || old.call !== next.call)) this.byCall.insert(next.call)
  }
}
