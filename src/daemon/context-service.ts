// The context service of tetherd (proposta.md §1 and §3): a map slotId -> ContextGauge in memory and a queue of refreshes run on
// the executor's `context` lane. The loop never touches the disk for it: a query is a map lookup, an event marks a slot and
// queues it, a reply swaps one small object. Refreshes come only from events (end of turn, session change, a launch or a
// binding, a query of data older than STALE_MS, a cold batch); no timer and no watcher per slot. One read in flight at a time,
// coalesced per slot (one pending, one running), a floor of MIN_INTERVAL_MS between two reads of a slot, and a ceiling on the
// queue. A large file is read in slices of `budgetBytes`; the slot goes back to the tail of its queue between slices and its
// gauge is published only when the read is done. At rest: empty queue, nothing scheduled, zero work.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { isContextEngine, type ContextCursor, type ContextExtras, type ContextGauge, type ContextReadReply, type ContextSource } from '../context/gauge.ts'
import type { ContextComposition } from '../context/composition.ts'
import type { SlotState } from './protocol.ts'
import type { SlotEventKind } from './ext-api.ts'
import { baseAgentOf } from '../agents/registry.ts'

/** The kind itself when the service reads it, else the base it was derived from when the service reads that. */
export function contextEngineOf(kind: string): string | undefined {
  if (isContextEngine(kind)) return kind
  const base = baseAgentOf(kind)
  return isContextEngine(base) ? base : undefined
}

export const STALE_MS = 1_000
export const MIN_INTERVAL_MS = 1_000
export const BUDGET_BYTES = 4 * 1024 * 1024
export const MAX_QUEUE = 4_096
/** P9: how long a query of one slot waits for the refresh of stale data before it answers with the cache. */
export const FRESH_WAIT_MS = 1_500
/** Compositions kept: the pads look at one slot each, so a few cover every window; the oldest goes first. */
export const MAX_COMPOSITIONS = 8

/** What the extensions see as `api.context`: memory only, synchronous. */
export interface ContextQuery {
  /** The slot's gauge (an `unknown` one before the first read), undefined for a slot that is not an agent the service reads. Data older than STALE_MS asks for a refresh; the answer is the cache, now. */
  get(slotId: string): ContextGauge | undefined
  /** Several or all gauges. `slots` narrows, `since` keeps entries with a higher `rev`, `limit` caps; `next`, present only when more follow, is the `after` of the next page. Slots never read are queued (cold batch). */
  list(filter?: ContextListFilter): ContextPage
  /** One slot, waiting up to `waitMs` for the refresh when its data is older than STALE_MS; the cache when the wait runs out. Never used for a batch. */
  fresh(slotId: string, waitMs?: number): Promise<ContextGauge | undefined>
  /** The "Contexto" pad's extras of the slot's last read (memory only; never part of the tool's answer). */
  extras(slotId: string): ContextExtras | undefined
  /**
   * The composition a soul/hands slot measured on its last turn, for the "Contexto" pad only: kept for the last few slots asked
   * and read again on the `context` lane only when the slot's last `context` line moved. undefined for other engines or before
   * the first measured turn.
   */
  composition(slotId: string): Promise<ContextComposition | undefined>
}

/**
 * `after`: the `next` of the previous page, an opaque cursor; the page starts past it. The order is the order slots were first
 * seen (with `slots`, the caller's order), so a cursor survives the removal of the slot it points at.
 */
export interface ContextListFilter { slots?: readonly string[]; since?: number; limit?: number; after?: string }
export interface ContextPage { rev: number; items: ContextGauge[]; next?: string }

/** Why a read was queued, in priority order: a direct query passes an event, an event passes a cold batch. */
export type ContextReason = 'query' | 'event' | 'cold'
const PRIO: Record<ContextReason, number> = { query: 0, event: 1, cold: 2 }

export interface ContextRunner {
  run(op: 'contextRead', args: [engine: string, slotId: string, home: string, cursor: ContextCursor | null, budgetBytes: number]): Promise<ContextReadReply>
}

export interface ContextServiceOptions {
  exec: ContextRunner
  home: string
  log?: (msg: string) => void
  now?: () => number
  staleMs?: number
  minIntervalMs?: number
  budgetBytes?: number
  maxQueue?: number
  /** The lane's composition read (the executor's `contextComposition`); without it no composition is known. */
  compose?: (engine: string, slotId: string, home: string, line: { offset: number; length: number }) => Promise<ContextComposition | null>
  /**
   * The engine that reads an agent kind (`claude` for an agent derived from Claude, src/agents/derived.ts), undefined for a kind
   * the service does not read. Default: the kind itself when it is an engine, else its base (src/agents/registry.ts baseAgentOf).
   */
  engineOf?: (kind: string) => string | undefined
  /** Tests: told about every slice sent to the lane (slot, why, bytes read, whether the read is done). */
  onRead?: (ev: { slotId: string; reason: ContextReason; bytes: number; done: boolean }) => void
}

export interface ContextStats {
  /** Slices sent to the lane. */
  slices: number
  /** Reads finished (gauges published). */
  reads: number
  /** Triggers that found the slot already queued or running. */
  coalesced: number
  /** Triggers refused by the queue's ceiling. */
  dropped: number
  /** The largest slice, in bytes. */
  maxSliceBytes: number
  /** Composition reads sent to the lane. */
  compositions: number
  queued: number
}

interface Entry {
  slotId: string
  /** Order of first sight: the pagination cursor. */
  seq: number
  engine: string
  gauge: ContextGauge | undefined
  extras: ContextExtras | undefined
  cursor: ContextCursor | null
  /** Epoch ms of the last finished read. */
  readAt: number | undefined
  /** Epoch ms when the last read started (the floor counts from it). */
  startedAt: number | undefined
  /** Priority of the queue it waits in, undefined when not queued. */
  queued: number | undefined
  running: boolean
  /** Triggered again while running: one more read after this one. */
  again: ContextReason | undefined
  /** Between two slices of one read: the floor does not apply. */
  continuing: boolean
  /** Baseline of the last state seen, to see transitions. */
  busy: boolean
  sessionId: string | undefined
}

const SOURCE: Record<string, ContextSource> = { claude: 'statusline', codex: 'rollout', soul: 'events:context-state', hands: 'events:context-state' }

export class ContextService implements ContextQuery, IDisposable {
  private readonly o: Required<Omit<ContextServiceOptions, 'onRead' | 'log' | 'now' | 'compose'>> & Pick<ContextServiceOptions, 'onRead' | 'compose'>
  private readonly log: (msg: string) => void
  private readonly now: () => number
  private readonly entries = new Map<string, Entry>()
  private readonly queues: string[][] = [[], [], []]
  private queuedCount = 0
  private running = false
  private timer: NodeJS.Timeout | undefined
  private pumpSoon = false
  private disposed = false
  private rev = 0
  private seq = 0
  /** Queries of one slot waiting for its read to finish (P9); each holds its own timer, none exists at rest. */
  private readonly waiters = new Map<string, Set<() => void>>()
  private readonly s: ContextStats = { slices: 0, reads: 0, coalesced: 0, dropped: 0, maxSliceBytes: 0, compositions: 0, queued: 0 }
  /** slotId -> the composition of its last `context` line (key = the line's place); insertion order is recency. */
  private readonly compositions = new Map<string, { key: string; value: ContextComposition | undefined }>()
  private readonly composing = new Map<string, { key: string; job: Promise<ContextComposition | undefined> }>()

  constructor(opts: ContextServiceOptions) {
    this.o = {
      exec: opts.exec,
      home: opts.home,
      staleMs: opts.staleMs ?? STALE_MS,
      minIntervalMs: opts.minIntervalMs ?? MIN_INTERVAL_MS,
      budgetBytes: opts.budgetBytes ?? BUDGET_BYTES,
      maxQueue: opts.maxQueue ?? MAX_QUEUE,
      engineOf: opts.engineOf ?? contextEngineOf,
      onRead: opts.onRead,
      compose: opts.compose,
    }
    this.log = opts.log ?? (() => {})
    this.now = opts.now ?? Date.now
  }

  // ---------- queries (memory only) ----------

  get(slotId: string): ContextGauge | undefined {
    const e = this.entries.get(slotId)
    if (!e) return undefined
    if (e.readAt === undefined || this.now() - e.readAt > this.o.staleMs) this.request(e, 'query')
    return e.gauge ?? this.placeholder(e)
  }

  list(filter: ContextListFilter = {}): ContextPage {
    const limit = filter.limit ?? Infinity
    const since = filter.since ?? -1
    const after = filter.after === undefined ? -1 : Number(filter.after)
    const items: ContextGauge[] = []
    let last = after
    let more = false
    // `pos` is the cursor: the entry's seq, or its index in `slots`. The scan stops at the first entry that would not fit the
    // page (it only tells that a next page exists) and so queues no cold read past the page.
    const pick = (e: Entry | undefined, pos: number): boolean => {
      if (pos <= after || !e) return true
      const g = e.gauge ?? this.placeholder(e)
      const shown = g.rev > since
      if (shown && items.length >= limit) { more = true; return false }
      if (!e.gauge && e.readAt === undefined && !e.running && e.queued === undefined) this.request(e, 'cold') // one read per cold slot: a batch during it adds none
      if (shown) items.push(g)
      last = pos
      return true
    }
    if (filter.slots) { for (let i = 0; i < filter.slots.length; i++) if (!pick(this.entries.get(filter.slots[i]!), i)) break }
    else for (const e of this.entries.values()) if (!pick(e, e.seq)) break
    return { rev: this.rev, items, ...(more ? { next: String(last) } : {}) }
  }

  fresh(slotId: string, waitMs: number = FRESH_WAIT_MS): Promise<ContextGauge | undefined> {
    const e = this.entries.get(slotId)
    if (!e) return Promise.resolve(undefined)
    const current = (): ContextGauge | undefined => { const x = this.entries.get(slotId); return x ? x.gauge ?? this.placeholder(x) : undefined }
    if (e.readAt !== undefined && this.now() - e.readAt <= this.o.staleMs) return Promise.resolve(current())
    this.request(e, 'query')
    if (!e.running && e.queued === undefined) return Promise.resolve(current()) // refused by the ceiling: nothing to wait for
    return new Promise((resolve) => {
      let set = this.waiters.get(slotId)
      if (!set) { set = new Set(); this.waiters.set(slotId, set) }
      const done = (): void => { clearTimeout(timer); set!.delete(done); if (set!.size === 0 && this.waiters.get(slotId) === set) this.waiters.delete(slotId); resolve(current()) }
      const timer = setTimeout(done, waitMs)
      timer.unref()
      set.add(done)
    })
  }

  extras(slotId: string): ContextExtras | undefined {
    return this.entries.get(slotId)?.extras
  }

  composition(slotId: string): Promise<ContextComposition | undefined> {
    const e = this.entries.get(slotId)
    const line = e?.cursor?.turnLine
    const compose = this.o.compose
    if (!e || !line || !compose || (e.engine !== 'soul' && e.engine !== 'hands')) return Promise.resolve(undefined)
    const key = `${e.cursor!.path ?? ''}|${line.offset}|${line.length}`
    const hit = this.compositions.get(slotId)
    if (hit && hit.key === key) {
      this.compositions.delete(slotId)
      this.compositions.set(slotId, hit) // recency
      return Promise.resolve(hit.value)
    }
    const pending = this.composing.get(slotId)
    if (pending && pending.key === key) return pending.job
    this.s.compositions++
    const job = compose(e.engine, slotId, this.o.home, { ...line }).then(
      (v) => v ?? undefined,
      (err: Error) => { this.log(`context: composition of ${slotId} failed: ${err.message}`); return undefined },
    ).then((value) => {
      if (this.composing.get(slotId)?.job === job) this.composing.delete(slotId)
      if (!this.disposed && this.entries.get(slotId) === e) {
        this.compositions.delete(slotId)
        this.compositions.set(slotId, { key, value })
        while (this.compositions.size > MAX_COMPOSITIONS) this.compositions.delete(this.compositions.keys().next().value as string)
      }
      return value
    })
    this.composing.set(slotId, { key, job })
    return job
  }

  private wake(slotId: string): void {
    const set = this.waiters.get(slotId)
    if (!set) return
    this.waiters.delete(slotId)
    for (const done of [...set]) done()
  }

  stats(): ContextStats { return { ...this.s, queued: this.queuedCount } }

  // ---------- events (constant work: mark and queue) ----------

  /** Every state the daemon broadcasts. The first state of a slot only records the baseline (no read at rest). */
  noteState(state: SlotState): void {
    if (this.disposed) return
    const engine = this.o.engineOf(state.kind)
    if (engine === undefined) { if (this.entries.has(state.slotId)) this.forget(state.slotId); return }
    const busy = state.turn === 'busy'
    const sessionId = state.binding?.sessionId
    let e = this.entries.get(state.slotId)
    if (!e || e.engine !== engine) {
      if (e) this.forget(state.slotId)
      e = { slotId: state.slotId, seq: this.seq++, engine, gauge: undefined, extras: undefined, cursor: null, readAt: undefined, startedAt: undefined, queued: undefined, running: false, again: undefined, continuing: false, busy, sessionId }
      this.entries.set(state.slotId, e)
      return
    }
    const turnEnded = e.busy && !busy
    const sessionChanged = sessionId !== undefined && sessionId !== e.sessionId
    e.busy = busy
    e.sessionId = sessionId
    if (turnEnded || sessionChanged) this.request(e, 'event')
  }

  /** The daemon's slot lifecycle: a launch or a binding refreshes, a removal forgets entry and cursor. */
  noteSlot(kind: SlotEventKind, state: SlotState): void {
    if (this.disposed) return
    if (kind === 'removed') { this.forget(state.slotId); this.wake(state.slotId); return }
    if (kind !== 'spawned' && kind !== 'bound') return
    this.noteState(state)
    const e = this.entries.get(state.slotId)
    if (e) this.request(e, 'event')
  }

  private forget(slotId: string): void {
    this.entries.delete(slotId)
    this.compositions.delete(slotId)
    this.composing.delete(slotId)
  }

  dispose(): void {
    this.disposed = true
    this.compositions.clear()
    this.composing.clear()
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    this.entries.clear()
    for (const q of this.queues) q.length = 0
    this.queuedCount = 0
    for (const id of [...this.waiters.keys()]) this.wake(id)
  }

  // ---------- the queue ----------

  private placeholder(e: Entry): ContextGauge {
    return { slotId: e.slotId, engine: e.engine, freshness: 'unknown', source: SOURCE[e.engine] ?? 'statusline', rev: 0 }
  }

  private request(e: Entry, reason: ContextReason): void {
    const prio = PRIO[reason]
    if (e.running) {
      this.s.coalesced++
      if (e.again === undefined || PRIO[e.again] > prio) e.again = reason
      return
    }
    if (e.queued !== undefined) {
      this.s.coalesced++
      if (prio < e.queued) { e.queued = prio; this.queues[prio]!.push(e.slotId) } // the old position is skipped when reached
      return
    }
    if (!e.continuing && this.queuedCount >= this.o.maxQueue) { this.s.dropped++; return } // a read under way always gets its next slice
    e.queued = prio
    this.queues[prio]!.push(e.slotId)
    this.queuedCount++
    this.schedule()
  }

  /** The pump runs after the caller's synchronous step: triggers fired in one step coalesce. */
  private schedule(): void {
    if (this.pumpSoon || this.running || this.disposed) return
    this.pumpSoon = true
    queueMicrotask(() => { this.pumpSoon = false; this.pump() })
  }

  private pump(): void {
    if (this.running || this.disposed || this.queuedCount === 0) return
    const now = this.now()
    let wait = Infinity
    for (let p = 0; p < this.queues.length; p++) {
      const q = this.queues[p]!
      for (let i = 0; i < q.length; i++) {
        const e = this.entries.get(q[i]!)
        if (!e || e.queued !== p) { q.splice(i--, 1); continue } // forgotten, or moved to a higher queue
        const left = e.continuing || e.startedAt === undefined ? 0 : e.startedAt + this.o.minIntervalMs - now
        if (left > 0) { wait = Math.min(wait, left); continue }
        q.splice(i, 1)
        this.queuedCount--
        e.queued = undefined
        this.start(e, p)
        return
      }
    }
    // Everything queued is under its floor: one timer for the whole service, until the earliest is due.
    if (wait !== Infinity && !this.timer) {
      this.timer = setTimeout(() => { this.timer = undefined; this.pump() }, wait)
      this.timer.unref()
    }
  }

  private start(e: Entry, prio: number): void {
    const reason = (Object.keys(PRIO) as ContextReason[])[prio]!
    this.running = true
    e.running = true
    if (!e.continuing) e.startedAt = this.now()
    this.s.slices++
    this.o.exec.run('contextRead', [e.engine, e.slotId, this.o.home, e.cursor, this.o.budgetBytes]).then(
      (r) => this.finish(e, reason, r),
      (err: Error) => this.finish(e, reason, undefined, err),
    )
  }

  private finish(e: Entry, reason: ContextReason, r: ContextReadReply | undefined, err?: Error): void {
    this.running = false
    e.running = false
    if (this.disposed) return
    const live = this.entries.get(e.slotId) === e
    if (r) {
      if (r.bytes > this.s.maxSliceBytes) this.s.maxSliceBytes = r.bytes
      this.o.onRead?.({ slotId: e.slotId, reason, bytes: r.bytes, done: r.done })
    }
    if (live) {
      if (!r) {
        this.log(`context: read of ${e.slotId} failed: ${err?.message ?? 'unknown'}`)
        e.cursor = null
        e.continuing = false
        e.readAt = this.now()
      } else if (r.done) {
        e.cursor = r.cursor
        e.continuing = false
        e.readAt = this.now()
        this.s.reads++
        // `rev` rises only when the data changed: a read that found the same numbers keeps it (the pad and `since` see no change).
        const changed = !e.gauge || dataKey(e.gauge, e.extras) !== dataKey(r.gauge, r.extras)
        e.gauge = { ...r.gauge, readAt: new Date(e.readAt).toISOString(), rev: changed || !e.gauge ? ++this.rev : e.gauge.rev }
        e.extras = r.extras
      } else {
        e.cursor = r.cursor
        e.continuing = true
        this.request(e, reason) // the next slice, at the tail of its queue
      }
      if (!e.continuing) this.wake(e.slotId)
      if (!e.continuing && e.again !== undefined) { const again = e.again; e.again = undefined; this.request(e, again) }
    }
    this.pump()
  }
}

/** What a read found, without the service's own stamps (`readAt`, `rev`): equal keys = nothing changed. */
function dataKey(g: ContextGauge, extras: ContextExtras | undefined): string {
  const { readAt: _readAt, rev: _rev, ...data } = g
  return JSON.stringify([data, extras ?? null])
}

/** The `api.context` of a host without a live service (satellites, bare tests): nothing is known. */
export const INERT_CONTEXT: ContextQuery = { get: () => undefined, list: () => ({ rev: 0, items: [] }), fresh: async () => undefined, extras: () => undefined, composition: async () => undefined }
