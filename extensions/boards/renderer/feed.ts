// What keeps one board pane in step with the daemon, with no DOM: whether the pane is in sight, whether the daemon is told to
// watch the board, the reading of the issues and the events laid over it. The costs are these:
//   - out of sight the pane sends `unwatch` and marks itself old; events stop coming, nothing is drawn, nothing is kept up to date;
//   - back in sight it sends `watch` and asks `issues` ONCE, and tells the pane to draw ONCE (`all`);
//   - an event that comes while a reading is out waits and is laid over the reading (an older one changes nothing);
//   - a record that changes (name, filter) while the pane is out of sight only marks it old: the reading at the next sight sees it.
// No timer here: the only waiting is the core's retry while tetherd is away.
import type { OfflineRetry } from '../../../app/renderer/door/ext-requests.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { Stage } from '../filter-rules.ts'
import { BoardData, type Touched } from './board-model.ts'
import { BoardRequestError, type BoardIssueEvent, type BoardView, type IssuesAnswer, type MoreAnswer } from './client.ts'
import type { ReadState } from './pane-rules.ts'

/** What the feed needs of the client. */
export interface FeedClient {
  issues(id: string, per?: number): Promise<IssuesAnswer>
  more(id: string, stage: Stage, after: string, per?: number): Promise<MoreAnswer>
  watch(id: string, owner?: object): Promise<void>
  unwatch(id: string, owner?: object): Promise<void>
  retrier(again: () => void): OfflineRetry | undefined
  /** Runs the listener at every connection to tetherd (the core's `onConnected`). */
  onConnected?(fn: () => void): IDisposable
}

/** What the pane draws next: everything, some stages, the notice, or the header (the record). */
export type FeedChange =
  | { kind: 'all' }
  | { kind: 'stages'; touched: Touched }
  | { kind: 'state' }
  | { kind: 'head' }

/** How many cards a column asks for when "mais" is pressed. */
export const MORE_PER = 40
/** The list and the panel need the whole cut (a sort and a count over a part would lie): they read, and fill, by pages this big... */
export const WIDE_PER = 200
/** ...up to this many loaded in one stage (the column's number still comes from the daemon's total). */
export const WIDE_MAX = 2000

export interface FeedOptions {
  id: string
  client: FeedClient
  /** The board's record as the client holds it now. */
  record(): BoardView | undefined
  /** The board is seen as a list or a panel: they need every issue of the cut, not a page of each column. */
  wide?(): boolean
  /** Called only while the pane is in sight. */
  change(c: FeedChange): void
  /** Says where the work went wrong (the pane may show it); never throws. */
  log?(msg: string): void
}

const sigOf = (b: BoardView | undefined): string => (b ? JSON.stringify(b.filter) : '')

export class BoardFeed {
  readonly data = new BoardData()
  state: ReadState = { status: 'loading', offline: false, has: false }
  /** The pane is in sight now. */
  visible = false
  /** The daemon was told to watch the board and has not been told to stop. */
  watching = false
  /** What is on screen is old: the pane left sight (or never was in it) since the last reading. */
  stale = true
  /** How many readings were asked and how many drew: the tests count these. */
  reads = 0
  draws = 0
  private readonly o: FeedOptions
  private seq = 0
  private reading = false
  private pending: BoardIssueEvent[] = []
  private readSig = ''
  private retry: OfflineRetry | undefined
  private more = new Set<Stage>()
  private disposed = false
  private readonly connectedSub: IDisposable | undefined

  constructor(o: FeedOptions) {
    this.o = o
    this.connectedSub = o.client.onConnected?.(() => { this.reconnected() })
  }

  /** tetherd is connected (at start, or again): the client watches again for every board held, and a pane in sight reads again. */
  private reconnected(): void {
    if (!this.visible || this.disposed) return
    this.startWatch()
    this.read()
  }

  // ---- sight -----------------------------------------------------------------------------

  setVisible(visible: boolean): void {
    if (visible === this.visible || this.disposed) return
    this.visible = visible
    if (visible) {
      this.startWatch()
      this.read()
    } else {
      this.seq++ // a reading that comes now is for nobody
      this.reading = false
      this.pending = []
      this.more.clear()
      this.retry?.dispose()
      this.retry = undefined
      this.stopWatch()
      this.stale = true
    }
  }

  private startWatch(): void {
    if (this.watching) return
    this.watching = true
    this.o.client.watch(this.o.id, this).catch((e: unknown) => { this.failed(e, 'watch') })
  }

  private stopWatch(): void {
    if (!this.watching) return
    this.watching = false
    this.o.client.unwatch(this.o.id, this).catch(() => { /* the connection that held the watch is gone with it */ })
  }

  // ---- reading ---------------------------------------------------------------------------

  /** Reads the issues of the board again (the filter changed, or the person asked). Only while in sight. */
  reload(): void { if (this.visible && !this.disposed) this.read() }

  private read(): void {
    const seq = ++this.seq
    this.reading = true
    this.pending = []
    this.reads++
    this.readSig = sigOf(this.o.record())
    if (this.state.status !== 'gone') this.state = { ...this.state, status: this.data.loaded ? 'ready' : 'loading' }
    const wide = this.o.wide?.() === true
    this.o.client.issues(this.o.id, wide ? WIDE_PER : undefined).then((a) => {
      if (seq !== this.seq || !this.visible || this.disposed) return
      this.reading = false
      this.retry?.succeeded()
      this.state = { status: 'ready', offline: false, has: true }
      const pending = this.pending
      this.pending = []
      this.data.read(a, pending)
      this.stale = false
      this.draws++
      this.o.change({ kind: 'all' })
      this.widen()
    }, (e: unknown) => {
      if (seq !== this.seq || !this.visible || this.disposed) return
      this.reading = false
      this.failed(e, 'issues')
    })
  }

  private failed(e: unknown, act: string): void {
    if (this.disposed) return
    const err = e instanceof BoardRequestError ? e : undefined
    if (err?.code === 'no-board') { this.state = { ...this.state, status: 'gone' }; this.report(); return }
    if (err?.offline) {
      this.retry ??= this.o.client.retrier(() => { if (this.visible && !this.disposed) { this.watching = false; this.startWatch(); this.read() } })
      const retried = this.retry?.failed(err.raw) ?? true
      this.state = { ...this.state, offline: retried }
      if (!retried) this.state = { ...this.state, status: 'failed', error: err.message }
    } else {
      this.state = { ...this.state, status: 'failed', error: err?.message ?? (e instanceof Error ? e.message : String(e)) }
      this.o.log?.(`quadro ${this.o.id}: ${act}: ${this.state.error}`)
    }
    this.report()
  }

  private report(): void { if (this.visible) this.o.change({ kind: 'state' }) }

  // ---- what the daemon tells -------------------------------------------------------------

  /** The event `board-issue` of this board. Out of sight there is none (the watch is off); one that still comes is dropped. */
  heard(e: BoardIssueEvent): void {
    if (!this.visible || !this.watching || this.disposed) return
    if (this.reading) { this.pending.push(e); return }
    const touched = this.data.apply(e)
    if (touched) this.o.change({ kind: 'stages', touched })
  }

  /** The record changed (or is gone). A new filter asks for a new reading when in sight; otherwise the pane is only marked old. */
  recordChanged(b: BoardView | undefined): void {
    if (this.disposed) return
    if (!b) { this.state = { ...this.state, status: 'gone' }; this.report(); return }
    if (this.state.status === 'gone') this.state = { ...this.state, status: this.data.loaded ? 'ready' : 'loading' }
    if (!this.visible) { this.stale = true; return }
    if (sigOf(b) !== this.readSig) this.read()
    this.o.change({ kind: 'head' })
  }

  /** In sight and seen wide (a list, a panel): the stages not loaded whole go on loading, one page after another. */
  widen(): void {
    if (!this.visible || this.disposed || this.o.wide?.() !== true) return
    for (const s of this.data.stages) if (this.data.left(s) > 0 && (this.data.stage(s)?.issues.length ?? 0) < WIDE_MAX) this.loadMore(s, WIDE_PER)
  }

  /** "mais": the next page of a stage. One at a time per stage. */
  loadMore(stage: Stage, per: number = MORE_PER): void {
    if (!this.visible || this.more.has(stage) || this.disposed) return
    const after = this.data.after(stage)
    if (!after) return
    const seq = this.seq
    this.more.add(stage)
    this.o.client.more(this.o.id, stage, after, per).then((m) => {
      this.more.delete(stage)
      if (seq !== this.seq || !this.visible || this.disposed) return
      this.data.addMore(stage, m.issues, m.next)
      this.o.change({ kind: 'stages', touched: { stages: new Set([stage]), ids: new Set(m.issues.map((s) => s.id)) } })
      if (per === WIDE_PER) this.widen()
    }, (e: unknown) => {
      this.more.delete(stage)
      if (seq === this.seq) this.failed(e, 'more')
    })
  }

  loadingMore(stage: Stage): boolean { return this.more.has(stage) }

  /** Reads again now (the notice's "Tentar de novo"). */
  retryNow(): void {
    if (!this.visible || this.disposed) return
    this.watching = false
    this.startWatch()
    this.read()
  }

  dispose(): void {
    if (this.disposed) return
    this.stopWatch()
    this.disposed = true
    this.connectedSub?.dispose()
    this.seq++
    this.retry?.dispose()
    this.retry = undefined
  }
}
