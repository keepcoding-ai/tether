// What the chooser's sources answer to the typed text, pure (unit-tested): a source's `items(query)` may answer now (an
// array, the cheap ones) or later (a Promise, a request to the daemon). The feed keeps, per source, the last answer that
// arrived and the query it is for:
//  - a late answer of an old query never replaces the new one (it is dropped), and while the new one has not come the
//    last rows stay on screen (no blink);
//  - a source marked `remote` is asked once the person stops typing (QUERY_WAIT_MS), not once per key; the wait is a
//    timer that exists only while a query is waiting, and dispose() clears it;
//  - a source that throws or rejects lists nothing, with the cause in the console (what a failing source already did).
// app/renderer/chooser.ts draws what read() returns; settle() asks it to draw again.
import type { ChooserItem } from './chooser-rules.ts'
import { sourceItemOf, type ChooserScope, type ChooserSourceItem, type ChooserSourceResult } from './chooser-types.ts'

/** The quiet the typing needs before a `remote` source is asked. */
export const QUERY_WAIT_MS = 200

export interface FeedSource {
  /** The rows for the text typed (without the type's prefix). */
  items(query?: string): ChooserSourceResult
  /** Answers by request: wait for the typing to pause before asking. */
  remote?: boolean
}

export interface FeedEntry { scope: Exclude<ChooserScope, 'all'>; source: FeedSource }

export interface FeedOptions {
  /** A late answer arrived for the current query: draw again. */
  settle(): void
  report?(scope: string, query: string, err: unknown): void
  schedule?(fn: () => void, ms: number): unknown
  cancel?(handle: unknown): void
}

interface SourceState {
  shown: ChooserItem[]
  /** The query `shown` answers (undefined: nothing arrived yet). */
  answered: string | undefined
  /** The query asked and not answered yet, or answered. */
  asked: string | undefined
  /** This source answers late (flagged `remote` or seen answering a Promise). */
  late: boolean
  /** The query waiting for the typing to pause, and the timer that will ask it. */
  planned: string | undefined
  timer: unknown
  /** Asks the planned query now. */
  fire: (() => void) | undefined
  /** The answer in flight. */
  pending: Promise<void> | undefined
}

const asItems = (scope: FeedEntry['scope'], rows: readonly ChooserSourceItem[]): ChooserItem[] => rows.map(r => sourceItemOf(scope, r))

export class SourceFeed {
  private readonly states = new Map<FeedSource, SourceState>()
  private disposed = false
  private readonly opts: Required<FeedOptions>

  constructor(opts: FeedOptions) {
    this.opts = {
      report: (scope, query, err) => console.error(`chooser source ${scope} (query "${query}")`, err),
      schedule: (fn, ms) => setTimeout(fn, ms),
      cancel: h => clearTimeout(h as ReturnType<typeof setTimeout>),
      ...opts,
    }
  }

  /** The rows of every source for `query`: the arrived ones now, the late ones as they were until theirs comes. */
  read(entries: readonly FeedEntry[], query: string): ChooserItem[] {
    const out: ChooserItem[] = []
    for (const { scope, source } of entries) {
      let st = this.states.get(source)
      if (!st) this.states.set(source, st = { shown: [], answered: undefined, asked: undefined, late: !!source.remote, planned: undefined, timer: undefined, fire: undefined, pending: undefined })
      if (!st.late) {
        // The cheap way: asked at every draw, as before (the query is passed, a source that ignores it changes nothing).
        let r: ChooserSourceResult
        try { r = source.items(query) } catch (err) { this.opts.report(scope, query, err); continue }
        if (Array.isArray(r)) { out.push(...asItems(scope, r as readonly ChooserSourceItem[])); continue }
        st.late = true
        this.take(scope, st, query, r as Promise<readonly ChooserSourceItem[]>, true)
      } else if (st.asked === query) {
        // The query in flight (or answered) is the one on screen again: a plan for another one is off.
        this.unplan(st)
      } else if (!source.remote) {
        this.unplan(st)
        this.ask(scope, source, st, query, true)
      } else if (st.planned !== query) {
        // Typing in a burst: the plan moves to the newest query; only the last one is asked.
        this.unplan(st)
        st.planned = query
        st.fire = () => { this.unplan(st); this.ask(scope, source, st, query) }
        st.timer = this.opts.schedule(() => { st.timer = undefined; st.fire?.() }, QUERY_WAIT_MS)
      }
      out.push(...st.shown)
    }
    return out
  }

  private unplan(st: SourceState): void {
    if (st.timer !== undefined) this.opts.cancel(st.timer)
    st.timer = undefined
    st.planned = undefined
    st.fire = undefined
  }

  /**
   * Asks now what waits for the typing to pause, and resolves once the answers of these entries are in. Undefined when
   * the rows on screen already answer the typed text.
   */
  flush(entries: readonly FeedEntry[]): Promise<void> | undefined {
    const waiting: Promise<void>[] = []
    for (const { source } of entries) {
      const st = this.states.get(source)
      if (!st) continue
      st.fire?.()
      if (st.pending && st.answered !== st.asked) waiting.push(st.pending)
    }
    return waiting.length ? Promise.all(waiting).then(() => {}) : undefined
  }

  /** `inDraw`: called while the chooser is drawing, so an answer already in hand needs no new draw. */
  private ask(scope: FeedEntry['scope'], source: FeedSource, st: SourceState, query: string, inDraw = false): void {
    if (this.disposed) return
    let r: ChooserSourceResult
    try { r = source.items(query) } catch (err) { st.asked = query; this.fail(scope, st, query, err, inDraw); return }
    this.take(scope, st, query, r, inDraw)
  }

  /** Marks `query` as the one in flight; its answer counts only while it still is. */
  private take(scope: FeedEntry['scope'], st: SourceState, query: string, r: ChooserSourceResult, inDraw: boolean): void {
    st.asked = query
    if (Array.isArray(r)) { this.arrive(scope, st, query, r as readonly ChooserSourceItem[], inDraw); return }
    st.pending = (r as Promise<readonly ChooserSourceItem[]>).then(rows => this.arrive(scope, st, query, rows, false), err => this.fail(scope, st, query, err, false))
  }

  private arrive(scope: FeedEntry['scope'], st: SourceState, query: string, rows: readonly ChooserSourceItem[], inDraw: boolean): void {
    if (this.disposed || st.asked !== query) return // an old query's answer: dropped
    st.shown = asItems(scope, rows)
    st.answered = query
    if (!inDraw) this.opts.settle()
  }

  private fail(scope: FeedEntry['scope'], st: SourceState, query: string, err: unknown, inDraw: boolean): void {
    if (this.disposed || st.asked !== query) return
    this.opts.report(scope, query, err)
    st.shown = []
    st.answered = query
    if (!inDraw) this.opts.settle()
  }

  dispose(): void {
    this.disposed = true
    for (const st of this.states.values()) this.unplan(st)
    this.states.clear()
  }
}
