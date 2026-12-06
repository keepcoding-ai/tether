// One lifecycle for what agents leave behind (browser tabs, computer use sessions, background processes):
//   active  → in use;
//   closed  → the agent (or the person) will come back to it: kept, the agent still sees it and can reopen it;
//   deleted → the agent threw it away: kept in the person's reserve, out of every agent's sight and reach; she restores it or
//             empties the reserve now;
//   expired → closed or deleted for `resources.retentionDays` (one setting for every resource, default 30) and purged.
// Agents manage the lifecycle; the person only looks at the reserve. Expiry never scans everything at every tick: each owner
// keeps an ExpiryQueue (a min-heap by the time its resource entered its state) and runs it at start and on a coarse timer.
// Pure (the renderer's bundle imports it).

/** settings.json key (core settings, section "Recursos dos agentes"). */
export const RETENTION_KEY = 'resources.retentionDays'
export const RETENTION_DEFAULT_DAYS = 30
export const RETENTION_MIN_DAYS = 1
export const RETENTION_MAX_DAYS = 3650
export const DAY_MS = 24 * 60 * 60 * 1000
/** How often the owners of resources look for expired ones (besides at start): coarse, the retention counts in days. */
export const PURGE_EVERY_MS = 60 * 60 * 1000

export type LifeState = 'active' | 'closed' | 'deleted'

/** What the person's interface shows of one kind of resource. `reserved` = deleted, waiting for expiry or "empty now". */
export interface ResourceCounts { active: number; closed: number; reserved: number }

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The retention as the person set it, a whole number of days within the bounds; anything else is the default. */
export function retentionDaysOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return RETENTION_DEFAULT_DAYS
  return Math.min(RETENTION_MAX_DAYS, Math.max(RETENTION_MIN_DAYS, Math.round(value)))
}

/** The retention read from settings.json's values tree (dotted keys already expanded, settings-file.ts). */
export function retentionDaysIn(tree: unknown): number {
  const resources = isObject(tree) ? tree.resources : undefined
  return retentionDaysOf(isObject(resources) ? resources.retentionDays : undefined)
}

export const retentionMsOf = (days: number): number => retentionDaysOf(days) * DAY_MS

/** Whether a resource that entered its closed or deleted state at `since` is past the retention at `now`. */
export const isExpired = (since: number, now: number, retentionMs: number): boolean => now - since >= retentionMs

/**
 * The old browser setting (`extensions.browser.closedHistory`: 1d, 7d, 30d, never) moved into the shared retention, once, by
 * main at start: the old key goes either way. A choice longer than the default carries over ('never' becomes the longest
 * retention); a shorter one does not: the new setting governs processes and computer use sessions too, which the person never
 * chose to expire in a day or a week. A retention already set wins. Pure: the values tree in, the new tree out.
 */
export function migrateRetention(tree: Record<string, unknown>): { tree: Record<string, unknown>; moved?: string } {
  const ext = tree.extensions
  const browser = isObject(ext) ? ext.browser : undefined
  if (!isObject(ext) || !isObject(browser) || !('closedHistory' in browser)) return { tree }
  const old = browser.closedHistory
  const { closedHistory: _old, ...restBrowser } = browser
  const extOut = { ...ext, browser: restBrowser }
  let out: Record<string, unknown> = { ...tree, extensions: extOut }
  const days = old === 'never' ? RETENTION_MAX_DAYS : old === '30d' ? 30 : undefined
  const resources = isObject(tree.resources) ? tree.resources : {}
  if (days !== undefined && days > RETENTION_DEFAULT_DAYS && resources.retentionDays === undefined) {
    out = { ...out, resources: { ...resources, retentionDays: days } }
  }
  return { tree: out, moved: `extensions.browser.closedHistory → ${RETENTION_KEY}` }
}

/**
 * The resources waiting to expire, by the time each entered its closed or deleted state: a binary min-heap with lazy
 * invalidation (a key set again or deleted leaves its old node behind, skipped when it comes up). `due` costs the expired ones
 * plus a log factor, never the whole set: thousands of resources cost nothing on a tick where none expires.
 */
export class ExpiryQueue<K> {
  private heap: { key: K; at: number }[] = []
  private readonly current = new Map<K, number>()

  get size(): number { return this.current.size }

  /** `key` entered its state at `at` (replaces an earlier time). */
  set(key: K, at: number): void {
    this.current.set(key, at)
    this.push({ key, at })
    // Many stale nodes (keys set again or gone): rebuild from the live ones, so the heap stays within twice the set.
    if (this.heap.length > 64 && this.heap.length > this.current.size * 2) this.rebuild()
  }

  /** `key` is active again, or gone. */
  delete(key: K): void { this.current.delete(key) }

  has(key: K): boolean { return this.current.has(key) }

  /** The oldest time waiting, or undefined. */
  oldest(): number | undefined {
    this.dropStale()
    return this.heap[0]?.at
  }

  /** Takes out and returns every key whose time is at or before `cutoff` (oldest first). */
  due(cutoff: number): K[] {
    const out: K[] = []
    for (;;) {
      this.dropStale()
      const top = this.heap[0]
      if (!top || top.at > cutoff) return out
      this.pop()
      this.current.delete(top.key)
      out.push(top.key)
    }
  }

  private dropStale(): void {
    while (this.heap.length && this.current.get(this.heap[0]!.key) !== this.heap[0]!.at) this.pop()
  }

  private rebuild(): void {
    this.heap = []
    for (const [key, at] of this.current) this.push({ key, at })
  }

  private push(n: { key: K; at: number }): void {
    const h = this.heap
    h.push(n)
    let i = h.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (h[p]!.at <= h[i]!.at) break
      ;[h[p], h[i]] = [h[i]!, h[p]!]
      i = p
    }
  }

  private pop(): void {
    const h = this.heap
    const last = h.pop()
    if (!h.length || !last) return
    h[0] = last
    let i = 0
    for (;;) {
      const l = 2 * i + 1, r = l + 1
      let m = i
      if (l < h.length && h[l]!.at < h[m]!.at) m = l
      if (r < h.length && h[r]!.at < h[m]!.at) m = r
      if (m === i) return
      ;[h[m], h[i]] = [h[i]!, h[m]!]
      i = m
    }
  }
}

// ---- the texts every agent reads (tool descriptions and instructions say the same thing) ----

/** When to close and when to delete, in the words the agents' tools use. */
export const LIFECYCLE_RULE = 'Close what you or the person will come back to (it stays where you can see it and open it again); delete what nobody needs any more (it leaves your sight and goes to the person\'s reserve, where she can restore it). Closed and deleted things are purged by the tether after the retention the person set (30 days unless she changed it).'
