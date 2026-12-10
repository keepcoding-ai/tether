// The screen's client of the efforts daemon: one cache of the summaries and the labels, kept live by the events (`effort`,
// `labels`); the question of an open decision rides in the summary. The cache holds at most MAX_EFFORTS summaries. No timer here.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { OfflineRetry } from '../../../app/renderer/door/ext-requests.ts'
import type { Label, ScreenSummary } from '../rules.ts'
import { CODE_BATCH, type CodeState } from './code-rules.ts'

/** What the client needs of the app: `TetherUi.daemon`. */
export interface EffortsDaemon {
  request<T = unknown>(name: string, args?: unknown): Promise<T>
  onEvent<T = unknown>(name: string, listener: (payload: T) => void): IDisposable
  /** The core's retry while tetherd is away (`TetherUi.daemon.retrier`); absent, a failed read waits for the person's retry. */
  retrier?(again: () => void): OfflineRetry
}

/** The most summaries kept (pages of 500 until then). */
export const MAX_EFFORTS = 2000
const PAGE = 500

/** The most efforts whose code the client keeps (the oldest answer goes first). */
export const MAX_CODE = 300

export type Change =
  | { kind: 'all' }
  | { kind: 'effort'; id: string }
  | { kind: 'labels' }
  | { kind: 'code' }

export class EffortsClient {
  private readonly daemon: EffortsDaemon
  private readonly byId = new Map<string, ScreenSummary>()
  private labelList: Label[] = []
  private readonly listeners = new Set<(c: Change) => void>()
  private subs: IDisposable[] = []
  private touched = new Set<string>()
  private loading: Promise<void> | undefined
  private done = false
  private failure: string | undefined
  /** The read at start may come before tetherd answers: it is tried again by itself while the failure is the lack of a connection. */
  private retry: OfflineRetry | undefined
  // What git said of the efforts in view (kept by id, small). An effort's event makes its entry stale: the old answer stays on
  // the card until the new one comes, so the sign does not blink.
  private readonly codeById = new Map<string, CodeState[]>()
  private readonly codeStale = new Set<string>()
  private readonly codeAsking = new Set<string>()
  private codeOff = false

  constructor(daemon: EffortsDaemon) { this.daemon = daemon }

  /** What git last said of the effort's repositories; undefined = not asked yet. */
  codeStates(id: string): readonly CodeState[] | undefined { return this.codeById.get(id) }

  /**
   * Asks for the code of the efforts in view that have no answer (or a stale one): one `code_many` for at most CODE_BATCH of
   * them; the rest is asked on the repaint the answer causes. No timer.
   */
  wantCode(ids: readonly string[]): void {
    if (this.codeOff) return
    const need = ids.filter(id => (!this.codeById.has(id) || this.codeStale.has(id)) && !this.codeAsking.has(id)).slice(0, CODE_BATCH)
    if (need.length === 0) return
    for (const id of need) this.codeAsking.add(id)
    void this.daemon.request<{ efforts: { id: string; code: CodeState[] }[] }>('code_many', { efforts: need }).then(r => {
      for (const e of r.efforts) this.keepCode(e.id, e.code.map(s => ({ ...s, subjects: [] })))
      for (const id of need) if (!r.efforts.some(e => e.id === id)) this.keepCode(id, [])
    }, (e: unknown) => {
      if ((e as { code?: string }).code === 'code-off') this.codeOff = true
      for (const id of need) this.keepCode(id, this.codeById.get(id) ?? [])
    }).finally(() => {
      for (const id of need) this.codeAsking.delete(id)
      this.emit({ kind: 'code' })
    })
  }

  /** The code of one effort as git says it now (`fresh`: read again); the cards share the answer. A refusal throws. */
  async readCode(id: string, fresh: boolean): Promise<CodeState[]> {
    const r = await this.daemon.request<{ code: CodeState[] }>('code', { effort: id, ...(fresh ? { fresh: true } : {}) })
    if (this.byId.has(id)) { this.keepCode(id, r.code); this.emit({ kind: 'code' }) }
    return r.code
  }

  private keepCode(id: string, states: CodeState[]): void {
    this.codeStale.delete(id)
    this.codeById.delete(id)
    this.codeById.set(id, states)
    while (this.codeById.size > MAX_CODE) this.codeById.delete(this.codeById.keys().next().value as string)
  }

  get loaded(): boolean { return this.done }
  /** The words of the last failure to load (the screen shows them with a retry); undefined when fine. */
  get error(): string | undefined { return this.failure }

  list(): ScreenSummary[] { return [...this.byId.values()] }
  get(id: string): ScreenSummary | undefined { return this.byId.get(id) }
  labels(): readonly Label[] { return this.labelList }
  label(id: string): Label | undefined { return this.labelList.find(l => l.id === id) }
  /** A retry of a read of this screen while tetherd is away (the core's `retrier`); undefined where the host has none. */
  retrier(again: () => void): OfflineRetry | undefined { return this.daemon.retrier?.(again) }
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
      this.daemon.onEvent<{ id: string; summary?: ScreenSummary }>('effort', e => { this.apply(e) }),
      this.daemon.onEvent<{ labels: Label[] }>('labels', e => { this.labelList = e.labels; this.emit({ kind: 'labels' }) }),
    ]
    this.retry = this.daemon.retrier?.(() => { void this.load() })
    void this.load()
  }

  load(): Promise<void> {
    if (this.loading) return this.loading
    this.touched = new Set()
    this.loading = (async () => {
      try {
        const labels = await this.daemon.request<Label[] | { labels: Label[] }>('labels')
        this.labelList = Array.isArray(labels) ? labels : labels.labels
        const fresh = new Map<string, ScreenSummary>()
        let cursor: string | undefined
        do {
          const page = await this.daemon.request<{ efforts: ScreenSummary[]; next?: string }>('list', { limit: PAGE, ...(cursor ? { cursor } : {}) })
          for (const s of page.efforts) if (fresh.size < MAX_EFFORTS) fresh.set(s.id, s)
          cursor = fresh.size >= MAX_EFFORTS ? undefined : page.next
        } while (cursor)
        // What an event changed while the pages came is newer than the page.
        for (const [id, s] of fresh) if (!this.touched.has(id)) this.byId.set(id, s)
        for (const id of [...this.byId.keys()]) if (!fresh.has(id) && !this.touched.has(id)) this.byId.delete(id)
        this.failure = undefined
        this.done = true
        this.retry?.succeeded()
      } catch (e) {
        this.failure = (e as Error).message || 'não foi possível ler as frentes'
        this.retry?.failed(e)
      } finally {
        this.loading = undefined
      }
      this.emit({ kind: 'all' })
    })()
    return this.loading
  }

  dispose(): void {
    this.retry?.dispose()
    this.retry = undefined
    for (const s of this.subs) s.dispose()
    this.subs = []
    this.listeners.clear()
  }

  private apply(e: { id: string; summary?: ScreenSummary }): void {
    this.touched.add(e.id)
    if (e.summary) { this.byId.set(e.id, e.summary); if (this.codeById.has(e.id)) this.codeStale.add(e.id) }
    else { this.byId.delete(e.id); this.codeById.delete(e.id); this.codeStale.delete(e.id) }
    this.emit({ kind: 'effort', id: e.id })
  }

  private emit(c: Change): void {
    for (const l of [...this.listeners]) l(c)
  }
}
