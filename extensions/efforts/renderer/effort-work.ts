// What one effort pane would lose if it went away (app/renderer/pane-work.ts has the contract): what is typed in its fields,
// what is in progress, and the channel beside it. Every instance has its own: nothing here is kept by effort.
//
// Each section says what is typed in it and not saved as parts, and takes a part back where it was. A part that has no place
// (the effort is still loading, the decision was answered, the attachment is gone, its place has something else written, or
// what it was written over changed) is never dropped: it waits here, still pending and captured, and the pane shows it. Pure.
import { captureWork, pendingOf, restoreWork, suspendWork, type PaneWork, type Pending, type PendingItem } from '../../../app/renderer/pane-work.ts'
import { WorkLog } from '../../channels/renderer/channel-work.ts'

/** Something typed and not saved. */
export interface Part {
  /** Which field, the same in the rebuilt pane where that can be; never what is typed, a name or a path. */
  field: string
  /** As in `PendingItem`. */
  label: string
  /** What the person reads of it while it waits for its place. */
  text: string
  /** What its section needs to put it back: what was typed, and what it was typed over. */
  value: unknown
}

export interface WorkSection {
  /** What is typed now and differs from its original, without what is being sent. */
  parts(): Part[]
  /**
   * Puts a part of its own back, without taking the focus; false = it has no place now, and nothing changed. Never over what
   * is written there; and only `byHand` (the person asked) where what it was typed over is now something else.
   */
  put(part: Part, byHand: boolean): boolean
}

/** Something that waits for its place, as the pane shows it. */
export interface WaitingRow {
  id: string
  label: string
  /** undefined: what it says is not the effort's to read (the channel's draft). */
  text: string | undefined
  /** The person asks to put it back; false = there is no place now. */
  putBack(): boolean
  discard(): void
}

/** All that one pane gives to the one that takes its place (the channel's apart). Its own class, so nothing else is taken for it. */
class FieldsDraft {
  readonly parts: readonly Part[]
  constructor(parts: readonly Part[]) { this.parts = parts }
}

interface Waiting { n: number; part: Part; tried: boolean }

/**
 * How long one `settle` waits, for every save it waits for. It must be shorter than the core's `SETTLE_MS`
 * (app/renderer/pane-leave.ts): past that one the pane stays open with no question.
 */
export const BLUR_SETTLE_LIMIT = 2_000

export class EffortWork implements PaneWork {
  private readonly log = new WorkLog()
  /** The saves of `saveField` in progress; none of these promises fails. */
  private readonly saves = new Set<Promise<void>>()
  /** Ends each `settle` that still waits. */
  private readonly waits = new Set<() => void>()
  private readonly sections: WorkSection[] = []
  private waiting: Waiting[] = []
  private count = 0
  private readonly taken = new WeakSet<object>()
  private suspended = 0
  private ready = false
  private over = false
  private readonly changed: () => void

  /** `changed`: what waits for its place may be other now. */
  constructor(changed: () => void) { this.changed = changed }

  add(section: WorkSection): void { this.sections.push(section) }

  /**
   * Runs an operation, in progress until it ends (and so is each of its steps, with nothing seen as over in between). What a
   * refusal gives back goes back inside `operation`: after `run` there is a moment with neither of the two pending.
   */
  async run<T>(kind: string, label: string, operation: () => Promise<T>): Promise<T> {
    const done = this.log.begin(kind, label)
    try { return await operation() } finally { done() }
  }

  /**
   * As `run`, for what a form sends: the form has taken the answer (its text is its own again, or it closed) before the
   * operation ends. The form must get this very promise and call `then` on it at once: what waits for a promise runs in
   * order, and the operation is the last to wait for it. Through an `async` function it would be another promise, later.
   * Never answers once the pane is gone: nothing of its form closes or takes the focus.
   */
  runForm(kind: string, label: string, operation: () => Promise<string | undefined>): Promise<string | undefined> {
    let resolve: (refusal: string | undefined) => void
    let reject: (error: unknown) => void
    const answer = new Promise<string | undefined>((yes, no) => { resolve = yes; reject = no })
    void this.run(kind, label, async () => {
      try {
        const refusal = await operation()
        if (this.over) return
        resolve(refusal)
      } catch (e) {
        if (this.over) return
        reject(e)
      }
      await answer.then(() => {}, () => {})
    })
    return answer
  }

  /**
   * As `run`, for the save that a field begins by itself when it is left: the only kind that `settle` waits for. `operation`
   * must also give a refused text back, so that it is never neither in progress nor in its place.
   */
  saveField(kind: string, label: string, operation: () => Promise<void>): Promise<void> {
    const saving = this.run(kind, label, operation)
    const end = (): void => { this.saves.delete(done) }
    const done: Promise<void> = saving.then(end, end)
    this.saves.add(done)
    return saving
  }

  /** Losing the focus must not save now: the pane is about to leave, or has left. Read by each field when its blur comes. */
  get blurOff(): boolean { return this.over || this.suspended > 0 }

  /** The pane was disposed: an operation that ends now touches nothing. */
  get ended(): boolean { return this.over }

  end(): void {
    this.over = true
    for (const stop of this.waits) stop()
  }

  /** Keeps a part whose place has just gone. */
  keep(part: Part): void {
    if (this.over) return
    this.waiting.push({ n: ++this.count, part, tried: true })
    this.changed()
  }

  /**
   * The pane was painted: with the effort (`here`), each part that has not tried its place yet does it now; without one, the
   * sections are hidden and take nothing.
   */
  painted(here: boolean): void {
    this.ready = here
    if (!here) return
    const before = this.waiting.filter(w => !w.tried)
    if (before.length === 0) return
    for (const w of before) { w.tried = true; this.putBack(w, false) }
    this.changed()
  }

  private putBack(w: Waiting, byHand: boolean): boolean {
    let placed = false
    try { placed = this.sections.some(s => s.put(w.part, byHand)) } catch { /* it still waits */ }
    if (placed) this.waiting = this.waiting.filter(x => x !== w)
    return placed
  }

  /** What is not back in its place. */
  rows(): WaitingRow[] {
    return this.waiting.map(w => ({
      id: `left:${w.n}`, label: w.part.label, text: w.part.text,
      putBack: () => { const placed = this.ready && this.putBack(w, true); if (placed) this.changed(); return placed },
      discard: () => { this.waiting = this.waiting.filter(x => x !== w); this.changed() },
    }))
  }

  private parts(): Part[] { return this.sections.flatMap(s => s.parts()) }

  // ---------- PaneWork ----------

  pending(): PendingItem[] {
    return [
      ...this.log.operations(),
      ...this.parts().flatMap(p => this.log.field(p.field, JSON.stringify(p.value), p.label)),
      ...this.waiting.map(w => ({ id: `left:${w.n}`, label: w.part.label, movable: true })),
    ]
  }

  /**
   * Waits for the saves that fields have begun by themselves (`saveField`), up to `BLUR_SETTLE_LIMIT` in all; it starts,
   * repeats and cancels nothing. Always true: what was refused and what has no answer yet are still pending, and go in the
   * question.
   */
  async settle(): Promise<boolean> {
    if (this.over || this.saves.size === 0) return true
    let stopped = false
    let stop = (): void => {}
    const limit = new Promise<void>(resolve => { stop = () => { stopped = true; resolve() } })
    const timer = setTimeout(stop, BLUR_SETTLE_LIMIT)
    this.waits.add(stop)
    try {
      while (!stopped && this.saves.size > 0) await Promise.race([Promise.all(this.saves), limit])
      return true
    } finally {
      clearTimeout(timer)
      this.waits.delete(stop)
    }
  }

  capture(): FieldsDraft | undefined {
    const parts = [...this.parts(), ...this.waiting.map(w => w.part)]
    return parts.length === 0 ? undefined : new FieldsDraft(parts)
  }

  /** All or nothing: over something pending here the draft stays with who has it. */
  restore(draft: unknown): boolean {
    if (!(draft instanceof FieldsDraft) || this.over) return false
    if (this.taken.has(draft)) return true
    if (this.pending().length > 0) return false
    this.taken.add(draft)
    this.waiting = draft.parts.map(part => ({ n: ++this.count, part, tried: false }))
    if (this.ready) this.painted(true)
    else this.changed()
    return true
  }

  leaving(): () => void {
    this.suspended++
    let undone = false
    return () => { if (!undone) { undone = true; this.suspended-- } }
  }
}

/** A channel's drafts: the view's, then the ones that were still waiting for it. */
class ChannelDrafts {
  readonly drafts: readonly unknown[]
  constructor(drafts: readonly unknown[]) { this.drafts = drafts }
}

const CHANNEL_LABEL = 'rascunho do canal'

/**
 * The place of one channel's view in the pane, there before the view and after it: it holds that channel's draft while there
 * is no view (the effort still loads, channels is off, the effort has another channel now) or the view does not take it.
 */
export class ChannelSeat implements PaneWork {
  readonly channelId: string
  private view: PaneWork | undefined
  private waiting: Array<{ n: number; draft: unknown }> = []
  private count = 0
  private readonly taken = new WeakSet<object>()
  private readonly changed: () => void

  constructor(channelId: string, changed: () => void) {
    this.channelId = channelId
    this.changed = changed
  }

  /** The view is here: it takes the draft that waits for it. */
  attach(view: PaneWork): void {
    this.view = view
    this.place()
  }

  /** The view is about to go while the pane stays (the effort has another channel): what it has waits here. */
  detach(): void {
    const view = this.view
    this.view = undefined
    let draft: ReturnType<typeof captureWork>
    try { draft = captureWork(view, pendingOf(view)) } catch { /* it has something and cannot give it: gone with it, as before */ }
    if (draft) this.hold([draft.value])
  }

  private hold(drafts: readonly unknown[]): void {
    for (const draft of drafts) this.waiting.push({ n: ++this.count, draft })
    this.changed()
  }

  private place(): void {
    if (this.waiting.length === 0) return
    this.waiting = this.waiting.filter(w => !restoreWork(this.view, w.draft))
    this.changed()
  }

  rows(): WaitingRow[] {
    return this.waiting.map(w => ({
      id: `${this.channelId}:${w.n}`, label: CHANNEL_LABEL, text: undefined,
      putBack: () => {
        if (!restoreWork(this.view, w.draft)) return false
        this.waiting = this.waiting.filter(x => x !== w)
        this.changed()
        return true
      },
      discard: () => { this.waiting = this.waiting.filter(x => x !== w); this.changed() },
    }))
  }

  pending(): Pending {
    const view = this.view ? pendingOf(this.view) : []
    if (view === 'unknown') return view
    return [...view, ...this.waiting.map(w => ({ id: `left:${w.n}`, label: CHANNEL_LABEL, movable: true }))]
  }

  /** The view's own, when it has one. */
  async settle(): Promise<boolean> { return typeof this.view?.settle !== 'function' || await this.view.settle() === true }

  capture(): ChannelDrafts | undefined {
    const view = captureWork(this.view, pendingOf(this.view))
    const drafts = [...(view ? [view.value] : []), ...this.waiting.map(w => w.draft)]
    return drafts.length === 0 ? undefined : new ChannelDrafts(drafts)
  }

  restore(draft: unknown): boolean {
    if (!(draft instanceof ChannelDrafts)) return false
    if (this.taken.has(draft)) return true
    if (this.pending().length > 0) return false
    this.taken.add(draft)
    this.hold(draft.drafts)
    this.place()
    return true
  }

  leaving(): () => void { return suspendWork(this.view) }
}
