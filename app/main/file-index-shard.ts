// Parallel scoring for Quick Open: the session's list is dealt round-robin into slices, one per shard worker
// (app/main/file-index-shard-worker.ts). Each shard keeps its own search cache for its slice (a query that extends
// an earlier one is filtered from that row) and answers a search with its best `max` paths in VS Code's order.
// The coordinator (FileIndex.searchAsync) merges the shards' tops with the same comparator (SearchCache.sortResults →
// compareItemsByFuzzyScore): the best `max` of the union of the slices' best `max` is the best `max` of the whole list.
// A search goes in two rounds: `count` (each shard filters its slice and counts its label tiers, labelTierMarks) and
// `search` with the floor of the summed counts (tierFloor): a slice with few label matches of its own ("readme" in a
// quarter of a big tree) would otherwise score every path-only candidate in full, though the whole list's top N lies
// in the label tiers. The top N of the list sits at that floor or above, so each slice's best `max` above the floor
// still holds its share of it: same answer.
import { Worker } from 'node:worker_threads'
import { type FileEntry, fileEntry, relAccessor } from './file-entry.ts'
import { type LabelTierMarks, labelTierMarks, SearchCache, type TierFloor, tierFloor } from './vscode-raw-search.ts'
import { prepareQuery } from '../shared/vscode-fuzzy-scorer.ts'

/**
 * How a search treats the slice: `fresh` scores with a cache of its own, dropped with the answer (the session cache is
 * left alone, so nothing grows with the keystrokes); `exclude` leaves out the paths under that prefix (in excludeKey form).
 */
export interface TopOptions { fresh?: boolean; exclude?: string }

/** The form paths and exclude prefixes are compared in: the file system's case rule (Linux tells case apart). */
export const excludeKey = (p: string): string => (process.platform === 'linux' ? p : p.toLowerCase())

/** The candidates outside `exclude` (all of them without one). */
export function outside<T extends { rel: string }>(entries: T[], exclude: string | undefined): T[] {
  return exclude ? entries.filter(e => !excludeKey(e.rel).startsWith(exclude)) : entries
}

/** A shard's label tier counts for a query (see labelTierMarks); zero for the query shapes without tiers. */
export interface TierCounts { prefix: number; labels: number }

/** The floor of the shards' summed counts: the lowest tier the whole list's top `max` reaches. */
export function floorOf(counts: readonly TierCounts[], max: number): TierFloor {
  let prefix = 0
  let labels = 0
  for (const c of counts) { prefix += c.prefix; labels += c.labels }
  return tierFloor(prefix, labels, max)
}

/** One slice of the list with its session cache. Pure and synchronous: the unit tests drive it without threads. */
export class Shard {
  private readonly entries: FileEntry[]
  private cache = new SearchCache<FileEntry>()
  /** What `count` filtered, for the `top` of the same search right after it. */
  private counted: { key: string; matched: FileEntry[]; marks: LabelTierMarks | undefined } | undefined

  constructor(rels: readonly string[]) {
    this.entries = rels.map(fileEntry)
  }

  /** The slice stays, what its searches cached goes. */
  rest(): void { this.cache = new SearchCache<FileEntry>(); this.counted = undefined }

  /** The candidates of the slice for the query (cached in the session unless `fresh`). */
  private match(query: string, opts: TopOptions): FileEntry[] {
    const matched = outside((opts.fresh ? new SearchCache<FileEntry>() : this.cache).getResultsFromCache(query, this.entries), opts.exclude)
    if (!opts.fresh) this.cache.put(query, matched)
    return matched
  }

  /** First round: the slice's label tier counts for the query; the candidates wait for the `top` that follows. */
  count(query: string, max: number, opts: TopOptions = {}): TierCounts {
    const matched = this.match(query, opts)
    const marks = labelTierMarks(matched, prepareQuery(query), max, relAccessor)
    this.counted = { key: countKey(query, max, opts), matched, marks }
    return { prefix: marks?.prefix ?? 0, labels: marks?.labels ?? 0 }
  }

  /**
   * The slice's best `max` paths for the query, best first, and how many candidates it had. `floor`: the lowest tier the
   * whole list's top reaches (floorOf over every shard's count), so the candidates below it are not scored.
   */
  top(query: string, max: number, opts: TopOptions = {}, floor: TierFloor = 0): { rels: string[]; matched: number } {
    const counted = this.counted?.key === countKey(query, max, opts) ? this.counted : undefined
    this.counted = undefined
    const matched = counted?.matched ?? this.match(query, opts)
    const cache = opts.fresh ? new SearchCache<FileEntry>() : this.cache
    return { rels: cache.sortResults(matched, query, max, relAccessor, floor, counted?.marks).map(e => e.rel), matched: matched.length }
  }
}

function countKey(query: string, max: number, opts: TopOptions): string {
  return JSON.stringify([query, max, opts.fresh ?? false, opts.exclude ?? null])
}

/** `n` slices of `list`, dealt round-robin: matches cluster in folders, so contiguous cuts would leave one shard with most of the work. */
export function slices<T>(list: readonly T[], n: number): T[][] {
  const out: T[][] = Array.from({ length: Math.min(n, list.length) }, () => [])
  for (let i = 0; i < list.length; i++) out[i % out.length]!.push(list[i]!)
  return out
}

export type ShardRequest =
  | { op: 'load'; sid: number; rels: string[] }
  | { op: 'drop'; sid: number }
  | { op: 'rest'; sid?: number }
  | { op: 'count'; job: number; sid: number; query: string; max: number; seq: number; opts?: TopOptions }
  | { op: 'search'; job: number; sid: number; query: string; max: number; seq: number; opts?: TopOptions; floor?: TierFloor }
export type ShardReply = { job: number; rels?: string[]; counts?: TierCounts; stale?: true }

export const STALE = Symbol('stale')

/** The shard workers. `latest` is shared memory holding the newest search's sequence number: a shard skips a job older than it. */
export class ShardPool {
  broken = false
  private workers: Worker[] = []
  private readonly latest = new Int32Array(new SharedArrayBuffer(4))
  private nextJob = 1
  private readonly waiting = new Map<number, (r: ShardReply) => void>()
  private readonly path: string
  private readonly size: number

  constructor(path: string, size: number) {
    this.path = path
    this.size = size
  }

  /** Starts the workers (the box opening warms them up before the first search needs them). */
  warm(): void {
    if (this.workers.length || this.broken) return
    for (let i = 0; i < this.size; i++) {
      const w = new Worker(this.path, { workerData: { latest: this.latest.buffer } })
      w.on('message', (r: ShardReply) => { const f = this.waiting.get(r.job); this.waiting.delete(r.job); f?.(r) })
      w.on('error', () => this.fail())
      w.on('exit', () => this.fail())
      w.unref()
      this.workers.push(w)
    }
  }

  private fail(): void {
    this.broken = true
    for (const f of this.waiting.values()) f({ job: 0, stale: true })
    this.waiting.clear()
    const ws = this.workers
    this.workers = []
    for (const w of ws) void w.terminate()
  }

  /** The newest search's sequence number (jobs with a smaller one are skipped). */
  setLatest(seq: number): void { Atomics.store(this.latest, 0, seq) }

  load(sid: number, rels: readonly string[]): void {
    this.warm()
    slices(rels, this.workers.length).forEach((chunk, i) => this.workers[i]?.postMessage({ op: 'load', sid, rels: chunk } satisfies ShardRequest))
  }

  drop(sid: number): void {
    for (const w of this.workers) w.postMessage({ op: 'drop', sid } satisfies ShardRequest)
  }

  /** Every list held (or only `sid`'s) stays, without its search cache. */
  rest(sid?: number): void {
    for (const w of this.workers) w.postMessage({ op: 'rest', ...(sid ? { sid } : {}) } satisfies ShardRequest)
  }

  private ask(req: (job: number) => ShardRequest): Promise<ShardReply[]> {
    return Promise.all(this.workers.map(w => new Promise<ShardReply>(resolve => {
      const job = this.nextJob++
      this.waiting.set(job, resolve)
      w.postMessage(req(job))
    })))
  }

  /**
   * Every shard's top, concatenated; STALE when a newer search arrived (or a shard went away) before they all answered.
   * Two rounds: the shards' tier counts, then their tops above the floor of the sum (see the top of this file).
   */
  async search(sid: number, query: string, max: number, seq: number, opts?: TopOptions): Promise<string[] | typeof STALE> {
    const o = opts ? { opts } : {}
    const counted = await this.ask(job => ({ op: 'count', job, sid, query, max, seq, ...o }))
    const counts: TierCounts[] = []
    for (const r of counted) { if (r.stale || !r.counts) return STALE; counts.push(r.counts) }
    const floor = floorOf(counts, max)
    const replies = await this.ask(job => ({ op: 'search', job, sid, query, max, seq, ...o, ...(floor ? { floor } : {}) }))
    const out: string[] = []
    for (const r of replies) { if (r.stale || !r.rels) return STALE; out.push(...r.rels) }
    return out
  }

  dispose(): void {
    this.broken = true
    this.fail()
  }
}
