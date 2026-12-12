// The acts of "many at once" and of "change on the row": what goes to the issues, and the way back. The rules are many-rules.ts (pure);
// this runs a plan: ONE request per issue (the board's `act`, which reaches the issues' door under the person's name), at most POOL
// out at the same time, no read at all (the way back of each issue is its own previous value, taken from what the list already holds).
// The note at the foot says what was done and offers "Desfazer": the same requests the other way (tags and owner put back to what each
// issue had, a close taken back by the reopen), and the choice comes back with it. Nothing here decides a stage: only the acts the
// person asked for. No timer, no polling.
import { POOL, failWord, joinPlans, type ActPlan, type PropAct, type Step } from '../many-rules.ts'
import type { FootNote } from './one-flow.ts'

export interface ManyHost {
  client: { act(a: PropAct): Promise<unknown> }
  say(text: string): void
  /** Something the screen draws changed (the foot): drawn if the pane is in sight. */
  changed(): void
  /** The choice that was there comes back with the undo. */
  restore(chosen: ReadonlySet<string>): void
}

const wordOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** Runs `go` over the steps, POOL at a time; returns the ones that went and the first reason of those that did not. */
async function pool(steps: readonly Step[], go: (s: Step) => PropAct, send: (a: PropAct) => Promise<unknown>): Promise<{ done: Step[]; failed: number; why: string }> {
  const done: Step[] = []
  let failed = 0
  let why = ''
  let next = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const s = steps[next++]
      if (!s) return
      try { await send(go(s)); done.push(s) } catch (e) { failed++; why ||= wordOf(e) }
    }
  }
  await Promise.all(Array.from({ length: Math.min(POOL, steps.length) }, () => worker()))
  return { done, failed, why }
}

/** What goes with a plan beyond the owners' acts: `after` runs once they went (it gets the ones that did), `undo` runs when they are taken back. */
export interface RunHook {
  after?(done: readonly Step[]): Promise<void>
  undo?(): Promise<void>
}

export class ManyFlow {
  note: FootNote | undefined
  /** The act the note offers to undo, and the choice it came from. */
  #last: { plan: ActPlan; chosen: ReadonlySet<string>; hook?: RunHook } | undefined
  #busy = false
  #disposed = false
  readonly #host: ManyHost

  constructor(host: ManyHost) { this.#host = host }

  get busy(): boolean { return this.#busy }

  /**
   * Sends the plan. `chosen` is the choice to bring back with the undo; `join` makes this act one with the last (the changes of one
   * opening of the chooser). Resolves with how many issues were changed.
   */
  async run(plan: ActPlan, chosen: ReadonlySet<string>, join = false, hook?: RunHook): Promise<number> {
    this.#busy = true
    this.#host.changed()
    const r = await pool(plan.steps, (s) => s.fwd, (a) => this.#host.client.act(a))
    this.#busy = false
    if (this.#disposed) return r.done.length
    if (r.failed > 0) this.#host.say(failWord(r.failed, plan.steps.length, r.why))
    if (r.done.length === 0 && !(hook && plan.steps.length === 0)) { this.#host.changed(); return 0 }
    let undo = hook?.undo
    if (hook?.after) {
      try { await hook.after(r.done) } catch (e) { undo = undefined; this.#host.say(wordOf(e)) }
      if (this.#disposed) return r.done.length
    }
    // Only what went has a way back.
    const done: ActPlan = { ...plan, steps: r.done, ...(r.failed > 0 ? { text: `${plan.text} (${r.done.length} de ${plan.steps.length} foram)` } : {}) }
    const prev = join ? this.#last : undefined
    const whole = prev ? joinPlans(prev.plan, done) : done
    this.#last = { plan: whole, chosen: prev ? prev.chosen : chosen, ...(undo ? { hook: { undo } } : {}) }
    this.note = { text: whole.text, undo: () => { void this.#undo() } }
    this.#host.changed()
    return r.done.length
  }

  async #undo(): Promise<void> {
    const l = this.#last
    if (!l || this.#busy) return
    this.#busy = true
    const r = await pool(l.plan.steps, (s) => s.back, (a) => this.#host.client.act(a))
    if (l.hook?.undo) { try { await l.hook.undo() } catch (e) { this.#host.say(wordOf(e)) } }
    this.#busy = false
    if (this.#disposed) return
    if (r.failed > 0) this.#host.say(`Não consegui desfazer ${r.failed === l.plan.steps.length ? '' : `${r.failed} de ${l.plan.steps.length}: `}${r.why}`)
    this.#last = undefined
    this.note = undefined
    this.#host.restore(l.chosen)
    this.#host.changed()
  }

  /** The note's "Desfazer" (or Ctrl+Z): true when there was a way back. */
  undo(): boolean {
    const u = this.note?.undo
    if (!u) return false
    u()
    return true
  }

  dismissNote(): void { this.note = undefined; this.#last = undefined }

  dispose(): void { this.#disposed = true; this.note = undefined; this.#last = undefined }
}
