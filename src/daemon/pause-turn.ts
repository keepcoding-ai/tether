// The resume's proof that a turn started after its notice: only the agent's own reports count (Claude's hook file, the soul's
// `turn` events), never a turn the tether marked by itself nor the Enter / quiet heuristic. It proves that a turn started, not
// why it started. One watch per attempt, one timer each; the daemon feeds it and ends it when the run, the entry or the batch
// changes. After an end without a proof it has no timer and may still be fed (the daemon keeps it or drops it): then only a
// start dated in the wait proves it. A `done` counts only if it reached the daemon before the end of the wait: once that is
// over, a turn may have been started by what the tether does not see (another MCP channel, a remote control, a key typed
// just before the notice).

/** How long a resume waits, from before the delivery, for the agent to report a turn. */
export const PAUSE_RESUME_TURN_MS = 15_000

/** How long after that a delivery still under way may take to say whether the notice went. */
export const PAUSE_RESUME_RECEIPT_MS = 5_000

export class TurnStartWatch {
  /** The process run being watched (the slot's `spawnedAt`): a report of any other does not count. */
  readonly run: string | undefined
  /** True: a turn started after the delivery. False: ended without that. Never rejects. */
  readonly result: Promise<boolean>
  private resolve!: (started: boolean) => void
  private readonly timer: ReturnType<typeof setTimeout>
  /** The end of the wait (ms epoch): a turn that started later is not the notice's. */
  private readonly until: number
  private over = false
  // The delivery's instants are known only once its receipt comes, after a fast agent may have reported. The newest report of
  // each kind is enough to judge then, so nothing grows with the reports.
  private lastStart: number | undefined
  private lastDone: number | undefined
  private delivery: { from: number; at: number; idle: boolean } | undefined
  private sent = 0
  private disturbed = false

  /** Created before the delivery, so a quick start is not missed. */
  constructor(run: string | undefined, waitMs: number) {
    this.run = run
    this.until = Date.now() + waitMs
    this.result = new Promise((resolve) => { this.resolve = resolve })
    this.timer = setTimeout(() => this.end(), waitMs)
    this.timer.unref()
  }

  get ended(): boolean { return this.over }

  /** The agent itself reported a turn's start or end, at `ts` (ISO), in the watched run. */
  report(kind: 'start' | 'done', ts: string): void {
    const at = Date.parse(ts)
    if (Number.isNaN(at)) return
    if (kind === 'start') this.lastStart = Math.max(at, this.lastStart ?? at)
    else if (!this.over && Date.now() <= this.until) this.lastDone = Math.max(at, this.lastDone ?? at)
    this.judge()
  }

  /**
   * The notice went inside: `from` (ISO) is the instant right before the delivery, `at` its receipt's. `idle`: just before, the
   * turn was idle, with no background agent and no wake awaited, so a later `done` can only end a turn that began since.
   */
  delivered(from: string, at: string, idle: boolean): void {
    this.delivery = { from: Date.parse(from), at: Date.parse(at), idle }
    this.judge()
  }

  /** Something went inside to the agent. The first is taken as the notice itself: one more is another cause. */
  sentInside(): void { if (++this.sent > 1) this.disturb() }

  /** Something else may have started a turn (or the run ended): nothing proves the attempt after the end of the wait. */
  disturb(): void { this.disturbed = true }

  /** Ends the wait without a proof; nothing after the end changes the result. */
  end(): void { this.finish(false) }

  /** The reports prove a turn that started after the delivery and within the wait. */
  get proved(): boolean {
    const d = this.delivery
    if (!d || (this.over && this.disturbed)) return false
    if (this.lastStart !== undefined) return this.lastStart >= d.from && this.lastStart <= this.until
    // The hook's file keeps only its last report: a short turn may leave just its `done`. A start seen from before the delivery
    // means the slot was not idle after all, and the `done` is that turn's. Only a `done` that came within the wait is kept.
    return d.idle && this.lastDone !== undefined && this.lastDone > d.at
  }

  /** Nothing that comes later can prove it: never told, disturbed, or a start was reported that is not the notice's. */
  get lost(): boolean {
    return !this.proved && (!this.delivery || this.disturbed || this.lastStart !== undefined)
  }

  private judge(): void { if (!this.over && this.proved) this.finish(true) }

  private finish(started: boolean): void {
    if (this.over) return
    this.over = true
    clearTimeout(this.timer)
    this.resolve(started)
  }
}
