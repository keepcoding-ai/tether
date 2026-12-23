// Quick Open (Ctrl+P), main-process side: the search over the index worker (app/main/file-index-worker.ts), served on the
// bus `ext:quick-open:*` (extensions/quick-open/main.ts). Searches are coalesced: a request replaces the one in flight,
// which resolves with null at once (the box already shows a newer query); the worker drops the replaced work. A root
// without a pane is the person's notes folder. Every failure (the worker that does not load or dies, an error in it)
// answers the search with the reason, which the box shows: never a reply that silently stays away. Opening files is the
// core's (app/main/file-open-main.ts).
import { statSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import { captureThrown } from '../../app/shared/fault-sink.ts'
import { failedResult, type ProjectRef, type QuickOpenItem, type QuickOpenResult } from '../../app/shared/quick-open.ts'
import { MAX_RESULTS } from '../../app/main/file-index.ts'
import type { WorkerNote, WorkerRequest, WorkerSearch } from '../../app/main/file-index-worker.ts'
import { resolvePastedFiles } from '../../app/main/file-index-path.ts'
import { userNotesDir } from '../../app/main/note-files.ts'

function isDir(p: string): boolean {
  try { return statSync(p).isDirectory() } catch { return false }
}

type Answer = QuickOpenResult | null

/** Rows of the other projects' list: it comes below the active project's, so a short list serves and keeps the scoring cheap. */
export const OTHERS_MAX = 100

/** How long the other projects' lists are kept after the box closes. */
export const OTHERS_IDLE_MS = 10 * 60_000

/** One index thread, started by the first request, and the search it runs (a newer one takes its place). */
class IndexWorker {
  private worker: Worker | undefined
  private readonly workerPath: string
  private readonly repo: string
  private nextId = 1
  private inFlight: { id: number; root: string; resolve: (r: Answer) => void } | undefined

  constructor(workerPath: string, repo: string) {
    this.workerPath = workerPath
    this.repo = repo
  }

  get running(): boolean { return this.worker !== undefined }

  private ensure(): Worker {
    if (this.worker) return this.worker
    const w = new Worker(this.workerPath, { workerData: { repo: this.repo } })
    w.on('message', (msg: { id: number; result?: QuickOpenResult; error?: string; stale?: true }) => {
      if (!this.inFlight || msg.id !== this.inFlight.id) return
      const done = this.inFlight
      this.inFlight = undefined
      if (msg.stale) { done.resolve(null); return }
      if (msg.error) console.error(`quick open: ${msg.error}`)
      done.resolve(msg.result ?? failedResult(done.root, msg.error ?? 'o índice não respondeu'))
    })
    w.on('error', err => {
      console.error('quick open: o índice parou', err)
      captureThrown('error', 'ext:quick-open', err)
      if (this.worker === w) this.reset(`o índice de arquivos parou: ${err.message}`)
    })
    w.on('exit', code => { if (this.worker === w) this.reset(`o índice de arquivos saiu (código ${code})`) })
    w.unref()
    this.worker = w
    return w
  }

  /** The worker is gone: the search it was running answers with why; the next one starts a new worker. */
  private reset(why: string): void {
    this.worker = undefined
    const done = this.inFlight
    this.inFlight = undefined
    done?.resolve(failedResult(done.root, why))
  }

  /** Sends the search at once; the one it replaces (still in flight) resolves with null. */
  search(req: WorkerSearch): Promise<Answer> {
    return new Promise(resolve => {
      this.cancel()
      const id = this.nextId++
      this.inFlight = { id, root: req.root, resolve }
      try {
        this.ensure().postMessage({ id, ...req } satisfies WorkerRequest)
      } catch (err) {
        console.error('quick open: o índice não abriu', err)
        this.inFlight = undefined
        resolve(failedResult(req.root, `o índice de arquivos não abriu: ${(err as Error).message}`))
      }
    })
  }

  /** A request without an answer. A worker that cannot start is reported by the search that follows. */
  note(req: WorkerNote): void {
    try { this.ensure().postMessage(req satisfies WorkerRequest) } catch { /* see search */ }
  }

  /** The search still waiting is moot: it resolves with null. */
  cancel(): void {
    this.inFlight?.resolve(null)
    this.inFlight = undefined
  }

  stop(): void {
    this.cancel()
    const w = this.worker
    this.worker = undefined
    void w?.terminate()
  }
}

export class QuickOpenService {
  private readonly active: IndexWorker
  /** The other projects have a thread of their own: listing and scoring them never delays the active root's answer. */
  private readonly others: IndexWorker
  private readonly othersIdleMs: number
  private othersIdle: ReturnType<typeof setTimeout> | undefined
  /** The root the open box reads (its search session); undefined while the box is closed. */
  private sessionRoot: string | undefined

  constructor(workerPath: string, repo: string, opts: { othersIdleMs?: number } = {}) {
    this.active = new IndexWorker(workerPath, repo)
    this.others = new IndexWorker(workerPath, repo)
    this.othersIdleMs = opts.othersIdleMs ?? OTHERS_IDLE_MS
  }

  /** The root a search runs in: the pane's opening folder when it is a folder, else the person's notes folder. */
  rootFor(paneCwd: unknown): string {
    return typeof paneCwd === 'string' && paneCwd.trim() !== '' && isDir(paneCwd) ? paneCwd : userNotesDir()
  }

  search(paneCwd: unknown, query: string, recent: string[], projects: ProjectRef[] = []): Promise<QuickOpenResult | null> {
    const root = this.rootFor(paneCwd)
    // The pasted-path check (one fs call per folder) runs beside the worker's search and never delays it.
    const direct = resolvePastedFiles(root, projects, query)
    return this.active.search({ op: 'search', root, query, recent, max: MAX_RESULTS }).then(async r => {
      if (!r || r.error !== undefined) return r
      const items = await direct
      if (items.length === 0) return r
      // In the normal list already (same file in the ranked rows): it moves to the front without the label.
      const same = (a: string, b: string): boolean => (process.platform === 'linux' ? a === b : a.toLowerCase() === b.toLowerCase())
      const listed = new Set<QuickOpenItem>()
      const rows = items.map(item => {
        const hit = item.project ? undefined : r.files.find(f => same(f.path, item.path))
        if (hit) listed.add(hit)
        return hit ?? item
      })
      return { ...r, direct: rows, files: listed.size ? r.files.filter(f => !listed.has(f)) : r.files }
    })
  }

  /** The files of the other projects, ranked together; null when a newer call replaced this one. Independent of search(). */
  searchOthers(paneCwd: unknown, query: string, projects: ProjectRef[]): Promise<QuickOpenResult | null> {
    const answer = this.others.search({ op: 'others', root: this.rootFor(paneCwd), query, projects, max: OTHERS_MAX })
    if (this.sessionRoot === undefined) this.restOthers() // it may have started the thread with the box closed
    return answer
  }

  /**
   * The box opened: a new search session, the root is listed now (VS Code lists when its Quick Open opens), and the
   * other projects' lists are brought up to date in the background.
   */
  refresh(paneCwd: unknown, projects: ProjectRef[] = []): void {
    const root = this.rootFor(paneCwd)
    this.sessionRoot = root
    clearTimeout(this.othersIdle)
    this.active.note({ op: 'refresh', root })
    if (projects.length > 0) this.others.note({ op: 'others-open', root, projects })
  }

  /**
   * The box closed: the session's list and cache are dropped (VS Code's clearCache); a search still waiting is moot.
   * The other projects' lists stay for the next openings, until the box has been closed for `othersIdleMs`.
   */
  end(): void {
    const root = this.sessionRoot
    this.sessionRoot = undefined
    this.active.cancel()
    this.others.cancel()
    if (root !== undefined && this.active.running) this.active.note({ op: 'close', root })
    if (this.others.running) this.others.note({ op: 'others-close' })
    this.restOthers()
  }

  /** (Re)starts the countdown that ends the other projects' thread, and with it their lists. */
  private restOthers(): void {
    clearTimeout(this.othersIdle)
    this.othersIdle = setTimeout(() => this.others.stop(), this.othersIdleMs)
    this.othersIdle.unref()
  }

  dispose(): void {
    clearTimeout(this.othersIdle)
    this.active.stop()
    this.others.stop()
  }
}
