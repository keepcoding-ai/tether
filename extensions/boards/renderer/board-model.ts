// What a board pane holds of its issues: for each stage the loaded summaries (newest first, as the daemon lists them) and how many
// there are in all. The pane keeps only the summaries of its own cut, never all the issues. Pure: no DOM, no requests, no clock.
//
// An event `board-issue` replaces ONE summary: the issue leaves the stage it was in, enters the one it is in now, and the order is
// the daemon's (updated, newest first; the id breaks a tie). A changed issue is the newest, so it lands at the top. The daemon's
// `total` counts what is not loaded too, so the totals follow the stages the event itself names: `from` (the stage the daemon had the
// issue in for this board, none when it is new to the board) and the stage of its summary; whether the card is loaded only decides
// whether a card is moved. An old event (no `from`) falls back to the stage of the card when it is loaded.
import type { Summary } from '../../issues/schema.ts'
import { passes, wordsOf, type Stage } from '../filter-rules.ts'
import type { BoardIssueEvent, IssuesAnswer } from './client.ts'

export interface StageData { issues: Summary[]; total: number }

/** The daemon's order: newest first, the id breaks a tie (extensions/issues/daemon/store.ts `byNewest`). */
export const byNewest = (a: Pick<Summary, 'updated' | 'id'>, b: Pick<Summary, 'updated' | 'id'>): number =>
  (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** The cursor of the daemon's `more`: the position of the last summary loaded. */
export const cursorOf = (s: Pick<Summary, 'updated' | 'id'>): string => `${s.updated}|${s.id}`

/** What an event touched: the stages whose cards or counts changed, and the ids whose card must be redone. */
export interface Touched {
  stages: Set<Stage>
  ids: Set<string>
  /** The ids that came into the cut with this event (the daemon says `from` none and the pane did not hold them): the list's "novas". */
  entered?: Set<string>
}

export class BoardData {
  private readonly by = new Map<Stage, StageData>()
  /** The stages the board lists, in the order a person reads them. */
  stages: Stage[] = []
  /** The revision of the record the reading was made with. */
  rev = 0
  /** A reading has come. */
  loaded = false

  /** The mesa condition of the place, resolved by the pane before each drawing: what it lets out is not shown (the daemon's counts do not know the place). */
  deskPass: ((s: Summary) => boolean) | undefined

  /** The stage's data, or undefined when the board does not list it. */
  stage(s: Stage): StageData | undefined { return this.by.get(s) }

  /** Every issue loaded, whatever the stage. */
  all(): Summary[] { return [...this.by.values()].flatMap((d) => d.issues) }

  /** All the issues the board has in the stages it lists (the daemon's totals). */
  totalAll(): number { let n = 0; for (const d of this.by.values()) n += d.total; return n }

  /** How many are not loaded yet in one stage. */
  left(s: Stage): number { const d = this.by.get(s); return d ? Math.max(0, d.total - d.issues.length) : 0 }

  /** Where the next page of a stage starts: after the last summary loaded. */
  after(s: Stage): string | undefined { const last = this.by.get(s)?.issues.at(-1); return last ? cursorOf(last) : undefined }

  /** A reading: replaces everything, then applies the events that came while it was out (older ones change nothing). */
  read(a: IssuesAnswer, pending: readonly BoardIssueEvent[] = []): void {
    this.by.clear()
    this.stages = []
    for (const p of a.stages) {
      this.stages.push(p.stage)
      this.by.set(p.stage, { issues: [...p.issues].sort(byNewest), total: p.total })
    }
    this.rev = a.rev
    this.loaded = true
    for (const e of pending) this.apply(e)
  }

  /** The next page of a stage. Ids already loaded are not doubled; a page with no `next` ends the stage, and the total is then exact. */
  addMore(stage: Stage, issues: readonly Summary[], next: string | undefined): void {
    const d = this.by.get(stage)
    if (!d) return
    const have = new Set(d.issues.map((s) => s.id))
    for (const s of issues) if (!have.has(s.id)) d.issues.push(s)
    d.issues.sort(byNewest)
    if (next === undefined) d.total = d.issues.length
    else if (d.total <= d.issues.length) d.total = d.issues.length + 1
  }

  /** One event. Returns what it touched, or undefined when it changed nothing (an old summary, an issue that was not here and is not). */
  apply(e: BoardIssueEvent): Touched | undefined {
    const touched: Touched = { stages: new Set(), ids: new Set() }
    const s = e.summary
    let was: Stage | undefined
    let old: Summary | undefined
    for (const [stage, d] of this.by) {
      const at = d.issues.findIndex((x) => x.id === e.id)
      if (at >= 0) { was = stage; old = d.issues[at]; break }
    }
    const from = e.from ?? was
    if (!s) {
      const d = from ? this.by.get(from) : undefined
      if (!d) return undefined
      d.issues = d.issues.filter((x) => x.id !== e.id)
      d.total = Math.max(d.issues.length, d.total - 1)
      touched.stages.add(from!); if (was) touched.ids.add(e.id)
      return touched
    }
    if (old && s.updated < old.updated) return undefined // the reading already holds a newer one
    const into = this.by.get(s.stage)
    if (!into) {
      // The issue is now in a stage this board does not list (the daemon would not have sent it): it only leaves.
      return from ? this.apply({ board: e.board, id: e.id, from }) : undefined
    }
    if (from !== s.stage) {
      const out = from ? this.by.get(from) : undefined
      if (out) {
        out.issues = out.issues.filter((x) => x.id !== e.id)
        out.total = Math.max(out.issues.length, out.total - 1)
        touched.stages.add(from!)
      }
      into.total++ // it is new here, whether it came from another stage or from outside the board
    }
    if (was === s.stage) into.issues = into.issues.filter((x) => x.id !== e.id)
    if (!old && e.from === undefined) touched.entered = new Set([e.id])
    into.issues.push(s)
    into.total = Math.max(into.total, into.issues.length)
    into.issues.sort(byNewest)
    touched.stages.add(s.stage); touched.ids.add(e.id)
    return touched
  }

  /** The loaded summaries of a stage that the typed word leaves in sight, in order. */
  shown(stage: Stage, word: string, now: number): Summary[] {
    const d = this.by.get(stage)
    if (!d) return []
    const seen = this.deskPass ? d.issues.filter(this.deskPass) : d.issues
    if (wordsOf(word).length === 0) return seen
    const f = { text: word }
    return seen.filter((s) => passes(f, s, now))
  }

  /** The loaded summaries of every stage the board lists that the typed word leaves in sight: what the list and the panel look at. */
  shownAll(word: string, now: number): Summary[] { return this.stages.flatMap((s) => this.shown(s, word, now)) }

  /** The daemon's counts of the stages (what the panel's numbers per column say when not everything is loaded). */
  totals(): Partial<Record<Stage, number>> { const out: Partial<Record<Stage, number>> = {}; for (const [s, d] of this.by) out[s] = d.total; return out }

  /** How many cards the word leaves in sight, all stages. */
  /** The mesa condition is on: the daemon's totals count what the place does not know. */
  get byDesk(): boolean { return this.deskPass !== undefined }

  /**
   * The board has nothing to show and nothing more is coming. Without the desk cut it is the daemon's total (none at all). With it the
   * totals count every desk, so it is empty when nothing loaded passes the desk AND each stage is read whole (or reached `cap`):
   * while pages are still coming it is not empty yet, so the words never flash.
   */
  isEmpty(now: number, cap: number): boolean {
    if (!this.byDesk) return this.totalAll() === 0
    if (this.shownAll('', now).length > 0) return false
    return this.stages.every((s) => this.left(s) === 0 || (this.by.get(s)?.issues.length ?? 0) >= cap)
  }

  hits(word: string, now: number): number { return this.stages.reduce((n, s) => n + this.shown(s, word, now).length, 0) }
}
