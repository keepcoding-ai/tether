// The screen's client of the efforts daemon: one cache of the summaries and the labels, kept live by the events (`effort`,
// `labels`), and the question of each open decision (a summary carries only the count, so the card's line comes from `read`,
// asked once per change of the effort and one at a time). The cache holds at most MAX_EFFORTS summaries. No timer here.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { Decision, Label, Summary } from '../rules.ts'
import { isOpen } from '../rules.ts'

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
  /** The question of an open decision arrived (the card draws it). */
  | { kind: 'question'; id: string }

interface Asked { updated: string; question: string | undefined }

export class EffortsClient {
  private readonly daemon: EffortsDaemon
  private readonly byId = new Map<string, Summary>()
  private labelList: Label[] = []
  private readonly asked = new Map<string, Asked>()
  private readonly asking = new Set<string>()
  private readonly queue: string[] = []
  private pumping = false
  private readonly listeners = new Set<(c: Change) => void>()
  private subs: IDisposable[] = []
  private touched = new Set<string>()
  private loading: Promise<void> | undefined
  private done = false
  private failure: string | undefined
  private gone = false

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

  /** The first open question of the effort, when it has been read. Asks for it in the background when the effort has an open decision. */
  question(id: string): string | undefined {
    const s = this.byId.get(id)
    if (!s || s.openDecisions === 0) return undefined
    const got = this.asked.get(id)
    if (got && got.updated === s.updated) return got.question
    this.want(id)
    return got?.question
  }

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
    this.gone = true
    for (const s of this.subs) s.dispose()
    this.subs = []
    this.listeners.clear()
  }

  private apply(e: { id: string; summary?: Summary }): void {
    this.touched.add(e.id)
    if (e.summary) this.byId.set(e.id, e.summary)
    else { this.byId.delete(e.id); this.asked.delete(e.id) }
    this.emit({ kind: 'effort', id: e.id })
  }

  private emit(c: Change): void {
    for (const l of [...this.listeners]) l(c)
  }

  private want(id: string): void {
    if (this.asking.has(id)) return
    this.asking.add(id)
    this.queue.push(id)
    void this.pump()
  }

  /** One `read` at a time: a board of many open decisions asks them in turn, never all at once. */
  private async pump(): Promise<void> {
    if (this.pumping) return
    this.pumping = true
    try {
      for (let id = this.queue.shift(); id !== undefined && !this.gone; id = this.queue.shift()) {
        this.asking.delete(id)
        const s = this.byId.get(id)
        if (!s || s.openDecisions === 0) continue
        try {
          const v = await this.daemon.request<{ decisions: Decision[] }>('read', { effort: id })
          this.asked.set(id, { updated: s.updated, question: v.decisions.find(isOpen)?.question })
        } catch {
          // Not read this time: the card shows the count's words; the next change asks again.
          this.asked.set(id, { updated: s.updated, question: undefined })
        }
        this.emit({ kind: 'question', id })
      }
    } finally {
      this.pumping = false
    }
  }
}
