// The resume's proof that a turn started after its notice: only the agent's own reports count (Claude's hook file, the soul's
// `turn` events), never a turn the tether marked by itself nor the Enter / quiet heuristic. It proves that a turn started, not
// why it started. One watch per attempt, one timer each; the daemon feeds it and ends it when the run, the entry or the batch
// changes.

/** How long a resume waits, from before the delivery, for the agent to report a turn. */
export const PAUSE_RESUME_TURN_MS = 15_000

export class TurnStartWatch {
  /** The process run being watched (the slot's `spawnedAt`): a report of any other does not count. */
  readonly run: string | undefined
  /** True: a turn started after the delivery. False: ended without that. Never rejects. */
  readonly result: Promise<boolean>
  private resolve!: (started: boolean) => void
  private readonly timer: ReturnType<typeof setTimeout>
  private over = false
  // The delivery's instants are known only once its receipt comes, after a fast agent may have reported. The newest report of
  // each kind is enough to judge then, so nothing grows with the reports.
  private lastStart: number | undefined
  private lastDone: number | undefined
  private delivery: { from: number; at: number; idle: boolean } | undefined

  /** Created before the delivery, so a quick start is not missed. */
  constructor(run: string | undefined, waitMs: number) {
    this.run = run
    this.result = new Promise((resolve) => { this.resolve = resolve })
    this.timer = setTimeout(() => this.end(), waitMs)
    this.timer.unref()
  }

  get ended(): boolean { return this.over }

  /** The agent itself reported a turn's start or end, at `ts` (ISO), in the watched run. */
  report(kind: 'start' | 'done', ts: string): void {
    const at = Date.parse(ts)
    if (this.over || Number.isNaN(at)) return
    if (kind === 'start') this.lastStart = Math.max(at, this.lastStart ?? at)
    else this.lastDone = Math.max(at, this.lastDone ?? at)
    this.judge()
  }

  /**
   * The notice went inside: `from` (ISO) is the instant right before the delivery, `at` its receipt's. `idle`: just before, the
   * turn was idle, with no background agent and no wake awaited, so a later `done` can only end a turn that began since.
   */
  delivered(from: string, at: string, idle: boolean): void {
    if (this.over) return
    this.delivery = { from: Date.parse(from), at: Date.parse(at), idle }
    this.judge()
  }

  /** Ends the wait without a proof; nothing after the end changes the result. */
  end(): void { this.finish(false) }

  private judge(): void {
    const d = this.delivery
    if (!d) return
    if (this.lastStart !== undefined && this.lastStart >= d.from) this.finish(true)
    // The hook's file keeps only its last report: a short turn may leave just its `done`. A start seen from before the delivery
    // means the slot was not idle after all, and the `done` is that turn's.
    else if (d.idle && this.lastStart === undefined && this.lastDone !== undefined && this.lastDone > d.at) this.finish(true)
  }

  private finish(started: boolean): void {
    if (this.over) return
    this.over = true
    clearTimeout(this.timer)
    this.resolve(started)
  }
}
