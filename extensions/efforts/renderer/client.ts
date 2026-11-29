// The screen's client of the efforts daemon: one cache of the summaries and the labels, kept live by the events (`effort`,
// `labels`); the question of an open decision rides in the summary. The cache holds at most MAX_EFFORTS summaries. No timer here.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { Label, Summary } from '../rules.ts'

/** What the client needs of the app: `TetherUi.daemon`. */
export interface EffortsDaemon {
  request<T = unknown>(name: string, args?: unknown): Promise<T>
  onEvent<T = unknown>(name: string, listener: (payload: T) => void): IDisposable
}

/** The most summaries kept (pages of 500 until then). */
export const MAX_EFFORTS = 2000
const PAGE = 500

export type Change =
  | { kind: 'all' }
  | { kind: 'effort'; id: string }
  | { kind: 'labels' }

export class EffortsClient {
  private readonly daemon: EffortsDaemon
  private readonly byId = new Map<string, Summary>()
  private labelList: Label[] = []
  private readonly listeners = new Set<(c: Change) => void>()
  private subs: IDisposable[] = []
  private touched = new Set<string>()
  private loading: Promise<void> | undefined
  private done = false
  private failure: string | undefined

  constructor(daemon: EffortsDaemon) { this.daemon = daemon }

  get loaded(): boolean { return this.done }
  /** The words of the last failure to load (the screen shows them with a retry); undefined when fine. */
  get error(): string | undefined { return this.failure }

  list(): Summary[] { return [...this.byId.values()] }
  get(id: string): Summary | undefined { return this.byId.get(id) }
  labels(): readonly Label[] { return this.labelList }
  label(id: string): Label | undefined { return this.labelList.find(l => l.id === id) }
  /** The person's own request (any act of the daemon by its name). */
  request<T = unknown>(name: string, args?: unknown): Promise<T> { return this.daemon.request<T>(name, args) }

  onDidChange(listener: (c: Change) => void): IDisposable {
    this.listeners.add(listener)
    return { dispose: () => { this.listeners.delete(listener) } }
  }

  /** Listens to the daemon's events and reads everything once (again on a retry). */
  start(): void {
    if (this.subs.length > 0) return
    this.subs = [
      this.daemon.onEvent<{ id: string; summary?: Summary }>('effort', e => { this.apply(e) }),
      this.daemon.onEvent<{ labels: Label[] }>('labels', e => { this.labelList = e.labels; this.emit({ kind: 'labels' }) }),
    ]
    void this.load()
  }

  load(): Promise<void> {
    if (this.loading) return this.loading
    this.touched = new Set()
    this.loading = (async () => {
      try {
        const labels = await this.daemon.request<Label[] | { labels: Label[] }>('labels')
        this.labelList = Array.isArray(labels) ? labels : labels.labels
        const fresh = new Map<string, Summary>()
        let cursor: string | undefined
        do {
          const page = await this.daemon.request<{ efforts: Summary[]; next?: string }>('list', { limit: PAGE, ...(cursor ? { cursor } : {}) })
          for (const s of page.efforts) if (fresh.size < MAX_EFFORTS) fresh.set(s.id, s)
          cursor = fresh.size >= MAX_EFFORTS ? undefined : page.next
        } while (cursor)
        // What an event changed while the pages came is newer than the page.
        for (const [id, s] of fresh) if (!this.touched.has(id)) this.byId.set(id, s)
        for (const id of [...this.byId.keys()]) if (!fresh.has(id) && !this.touched.has(id)) this.byId.delete(id)
        this.failure = undefined
        this.done = true
      } catch (e) {
        this.failure = (e as Error).message || 'não foi possível ler os efforts'
      } finally {
        this.loading = undefined
      }
      this.emit({ kind: 'all' })
    })()
    return this.loading
  }

  dispose(): void {
    for (const s of this.subs) s.dispose()
    this.subs = []
    this.listeners.clear()
  }

  private apply(e: { id: string; summary?: Summary }): void {
    this.touched.add(e.id)
    if (e.summary) this.byId.set(e.id, e.summary)
    else this.byId.delete(e.id)
    this.emit({ kind: 'effort', id: e.id })
  }

  private emit(c: Change): void {
    for (const l of [...this.listeners]) l(c)
  }
}
