// Quick Open's name search in the other projects: one list per root (FileIndex, in a worker of its own) and one ranking
// over all of them. Reading every project takes many seconds, so, unlike the active root's session, the lists outlive the
// box: an opening reads again only the old ones, in the background, while the old list keeps answering.
import { join, relative, sep } from 'node:path'
import type { ProjectRef, QuickOpenItem, QuickOpenResult } from '../shared/quick-open.ts'
import type { FileEntry } from './file-entry.ts'
import { FileIndex, type FileIndexOptions, isInside, MAX_FILES, MAX_RESULTS, rankFiles, toItem } from './file-index.ts'
import { searchRoots } from './project-roots.ts'

/** Files kept over all the other roots; the roots that do not fit are not listed. */
export const MAX_OTHER_FILES = 400_000
/** A list older than this is read again when the box opens. */
export const LIST_FRESH_MS = 60_000
/** Listings running at once. */
const MAX_LISTINGS = 2
/** How much more than the maximum is asked of a root that contains the active one, whose files are then taken out. */
const OUTER_FACTOR = 4

const keyOf = (p: string): string => (process.platform === 'linux' ? p : p.toLowerCase())

export interface ProjectIndexOptions extends FileIndexOptions {
  budget?: number
  now?: () => number
  /** Which roots to list (default searchRoots). */
  roots?: typeof searchRoots
}

/** A wanted root: what its last complete listing gave (`listedAt` undefined before the first one). */
interface Listed {
  files: number
  truncated: boolean
  listedAt: number | undefined
  /** The files the listing running now may bring; 0 when none runs. */
  reserved: number
}

export class ProjectIndex {
  private readonly index: FileIndex
  private readonly budget: number
  private readonly perRoot: number
  private readonly now: () => number
  private readonly roots: typeof searchRoots
  private active: string | undefined
  /** The last answer of `roots`, and the part of it the current opening searches. */
  private decided: ProjectRef[] = []
  private wanted: ProjectRef[] = []
  private deciding = false
  private opening = 0
  private readonly lists = new Map<string, Listed>()
  private queue: ProjectRef[] = []
  private running = 0
  /** The budget left a wanted root out. */
  private cut = false

  constructor(opts: ProjectIndexOptions = {}) {
    this.index = new FileIndex({ ...opts, maxRoots: Infinity })
    this.budget = opts.budget ?? MAX_OTHER_FILES
    this.perRoot = Math.min(opts.max ?? MAX_FILES, this.budget)
    this.now = opts.now ?? Date.now
    this.roots = opts.roots ?? searchRoots
  }

  /** The box opened on `active`: the roots are decided and the old lists read again in the background. */
  open(projects: readonly ProjectRef[], active: string): void {
    const opening = ++this.opening
    this.active = active
    // Until the roots are decided, the previous answer serves, without what the active root may already show.
    const known = new Map(projects.map(p => [keyOf(p.path), p]))
    this.wanted = this.decided.flatMap(r => known.get(keyOf(r.path)) ?? []).filter(r => keyOf(r.path) !== keyOf(active) && !isInside(active, r.path))
    this.deciding = true
    this.roots(projects, active).catch((err: unknown) => {
      console.error('quick open: não foi possível decidir as pastas dos outros projetos:', err)
      return this.wanted
    }).then(roots => { if (opening === this.opening) this.want(roots) }, () => { /* never: the failure answered above */ })
  }

  /** The box closed: the lists stay and a listing running goes on; what the searches cached goes. */
  close(): void { this.index.rest() }

  private want(roots: ProjectRef[]): void {
    this.deciding = false
    this.decided = this.wanted = roots
    const keys = new Map(roots.map(r => [keyOf(r.path), r]))
    for (const key of [...this.lists.keys()]) {
      if (keys.has(key)) continue
      this.index.forget(key)
      this.lists.delete(key)
    }
    this.cut = false
    this.queue = roots.filter(r => {
      const l = this.lists.get(keyOf(r.path))
      return !l || (l.reserved === 0 && (l.listedAt === undefined || this.now() - l.listedAt > LIST_FRESH_MS))
    })
    this.pump()
  }

  /** Starts the listings that fit: at most MAX_LISTINGS, a second one only when the budget holds both at their largest. */
  private pump(): void {
    while (this.queue.length > 0 && this.running < MAX_LISTINGS) {
      const root = this.queue[0]!
      const key = keyOf(root.path)
      let held = 0
      for (const [k, l] of this.lists) if (k !== key) held += l.reserved || l.files
      const max = Math.min(this.perRoot, this.budget - held)
      if (max < this.perRoot && this.running > 0) return // the one running tells how much is left
      this.queue.shift()
      if (max <= 0) { this.cut = true; continue }
      void this.read(root, max)
    }
  }

  private async read(root: ProjectRef, max: number): Promise<void> {
    const key = keyOf(root.path)
    const l: Listed = this.lists.get(key) ?? { files: 0, truncated: false, listedAt: undefined, reserved: 0 }
    this.lists.set(key, l)
    l.reserved = max
    this.running++
    // A failure is logged by the index: a root without a list is left out, one with a list keeps it, and both are tried at the next opening.
    const r = await this.index.reread(root.path, max)
    this.running--
    l.reserved = 0
    if (r.error === undefined) { l.files = r.files; l.truncated = r.truncated; l.listedAt = this.now() }
    this.pump()
  }

  /** Tells the shards which search is the newest. Call it as the request arrives. */
  noteLatest(seq: number): void { this.index.noteLatest(seq) }

  /** The best `max` files of all the lists read so far, ranked together; null when a newer search (`seq`) replaced this one. */
  async search(projects: readonly ProjectRef[], active: string, query: string, max: number = MAX_RESULTS, seq = 0): Promise<QuickOpenResult | null> {
    const t0 = performance.now()
    // A worker started by this search (the previous one died) has had no opening yet.
    if (this.active === undefined || keyOf(this.active) !== keyOf(active)) this.open(projects, active)
    const q = query.trim()
    const owner = new Map<FileEntry, ProjectRef>()
    let total = 0
    let truncated = this.cut
    if (q !== '') {
      const roots = this.wanted.filter(r => this.lists.get(keyOf(r.path))?.listedAt !== undefined)
      const tops = await Promise.all(roots.map(async root => {
        const l = this.lists.get(keyOf(root.path))!
        total += l.files
        truncated ||= l.truncated
        // Only a root around the active one is filtered: one inside it is here because the active listing ignores it.
        const outer = isInside(root.path, active)
        const top = await this.index.best(root.path, q, outer ? max * OUTER_FACTOR : max, seq)
        if (!top || !outer) return { root, top }
        const prefix = keyOf(relative(root.path, active) + sep)
        return { root, top: top.filter(f => !keyOf(f.rel).startsWith(prefix)) }
      }))
      for (const { root, top } of tops) {
        if (!top) return null
        for (const f of top) owner.set(f, root)
      }
    }
    const files = owner.size === 0 ? [] : rankFiles([], q, max, undefined, [...owner.keys()]).best.map((m): QuickOpenItem => {
      const project = owner.get(m.entry)!
      return { ...toItem(project.path, m.entry, m), project: { path: project.path, name: project.name } }
    })
    const pending = q !== '' && (this.deciding || this.queue.length > 0 || this.running > 0)
    return { root: active, recent: [], files, total, source: undefined, truncated, pending, listMs: undefined, searchMs: performance.now() - t0 }
  }

  dispose(): void {
    this.opening++
    this.queue = []
    this.index.dispose()
  }
}
