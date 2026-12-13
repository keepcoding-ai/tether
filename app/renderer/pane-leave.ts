// The one way a pane closes and the one way it moves, so nothing typed in it goes away without a question (pane-work.ts
// says what a pane would lose). Pure: the window, dockview, the daemon, the dialogs and the clock all come in as `deps`.
//
// Both have the same shape:
//   prepare   gather every pane that goes -> refuse the pinned ones -> save what saves by itself -> one question
//   commit    check everything again, with no `await` between the check and what it allows -> act
// Nothing is removed, stopped or registered before ALL the panes are prepared. The check runs again before every removal
// and every hook, so also after a hook that waited; if something changed, what is left is prepared again (a hook that
// already ran for an instance does not run for it again). Moving does not wait at all once it starts.
//
// What saves by itself (`mustSave`) is never in the question: if it shows up after saving, it is saved again, and if it
// does not go away nothing else closes or moves ('unsaved').
//
// The question offers to save ("Salvar e fechar") only when every item in it can be saved (`saves`). Saving runs before
// anything is removed; what is still there afterwards keeps every pane where it is ('unsaved' at step 'save'), and what
// shows up new is asked about again.
//
// Requests that meet:
//   - the same one (same panes, close or move, actor and `how`) joins the one in course and gets its result;
//   - any other with a pane in common is refused whole ('busy'): it asks nothing and changes nothing. It does not wait in
//     line, or it would ask again about a pane the person has just answered for.
// So a hook must never wait for a request about the panes it runs for.
//
// Two panes may have the same id (a layout of before): a pane is its instance, never its id. One whose instance is gone
// has closed or left, even while another answers under its id; that other one is never closed, asked about or given a
// draft in its place.
//
// No error of a content or of a hook is reported or logged (its text could quote what was typed): a result names the step
// and the panes.
import { captureWork, readPending, restoreWork, saveWork, suspendWork, UNKNOWN_LABEL, workOf, type PaneWorkDeclaration, type Pending, type PendingItem } from './pane-work.ts'

/**
 * Who asked: only the person is asked back. 'app' is the core moving a pane by itself, with the agent's rules; no extension,
 * door or remote request may name it.
 */
export type LeaveActor = 'person' | 'agent' | 'remote' | 'app'

/** A live pane. */
export interface LeaveView {
  readonly id: string
  readonly title: string
  /** The live content (`PaneShell.content`): another object means another instance. */
  readonly instance: object
  /** Its type's `work`. */
  readonly work: PaneWorkDeclaration | undefined
  /** The pane whose pad it lives in: it closes before its owner, whose removal would take it along. */
  readonly owner?: string | undefined
}

/** Something to do before a pane is removed (leave a page, ask about a terminal and stop it). */
export interface CloseHook {
  readonly id: string
  applies(view: LeaveView): boolean
  /** False = cancelled, an error = failed; both stop the rest. It may wait; they run one at a time. */
  run(view: LeaveView, actor: LeaveActor, how: string): boolean | Promise<boolean>
}

export interface LeaveQuestion {
  kind: 'close' | 'move'
  title: string
  message: string
  guides: ReadonlyArray<{ id: string; title: string; labels: readonly string[] }>
  /** The default, with the focus. */
  cancel: string
  confirm: string
  /** Present only when every item in it can be saved: the choice that saves, then goes on. */
  save?: string
}

/** The person's answer: `true` goes on and loses what is listed, 'save' saves it first, anything else cancels. */
export type LeaveAnswer = boolean | 'save'

export interface LeaveNotice {
  message: string
  ids: readonly string[]
  /** `retry(id)` may still put these panes' drafts (or the panes) back. */
  retry: boolean
}

export interface PaneLeaveDeps {
  /** The live pane with this id now. */
  view(id: string): LeaveView | undefined
  isPinned(id: string): boolean
  /**
   * More than one pane has this id now (a layout of before). Of two, `view` answers for one; the other is never touched.
   * Without it, an instance that shows under the id once a hook took the pane is taken for that pane's new instance.
   */
  repeated?(id: string): boolean
  /** `true` only when the person confirmed the loss; 'save' only when the question offered it. */
  ask(question: LeaveQuestion): Promise<LeaveAnswer>
  notify(notice: LeaveNotice): void
  /** Removes a pane that closes (a move removes through its units). */
  remove(view: LeaveView): void
  /**
   * Reads, while the pane is still there, what closing it registers (reopen, history), without registering anything. The
   * returned function registers it and runs only once the pane has closed.
   */
  closing?(view: LeaveView): () => void
  /** In the order they run: each hook for every pane it applies to, then the next hook. */
  hooks: readonly CloseHook[]
  /** Calls `fn` after `ms`; the returned function cancels it. */
  timer(ms: number, fn: () => void): () => void
}

interface LeaveRequest {
  actor: LeaveActor
  /** What sets this request apart from another about the same panes (the destination, 'keep' or 'stop'). */
  how?: string
  /** Why it cannot happen now (the destination is gone or asleep): the caller's own code. Read again on every check. */
  refusal?(): string | undefined
}

export interface CloseRequest extends LeaveRequest {
  /** Every pane that goes (the group's, the pad's, the desk's). Read again on every check: a desk may get another one. */
  panes(): readonly string[]
}

/**
 * Panes that leave and come back in one operation: a tab, an owner with the panes of its pad, a whole frame. `ids` must
 * name every pane `remove` takes away. The three run in the same synchronous stretch.
 */
export interface MoveUnit {
  readonly ids: readonly string[]
  remove(): void
  /** Builds them in the destination. After an error, a pane found alive counts as moved: leave no half-built one behind. */
  add(): void
  /** Builds the `missing` ones back where they were; also how `retry` tries again, later. */
  back(missing: readonly string[]): void
}

export interface MoveRequest extends LeaveRequest {
  /** What moves, read again on every check; a pane is in one unit only. */
  units(): readonly MoveUnit[]
}

/**
 * Why it stopped: 'unsaved' (not saved, or something would be lost and the actor is not the person), 'changed' (it kept
 * changing), 'refused' (the request's `refusal`), 'no-pane' (none left to act on), 'failed' (see `step`).
 */
export type LeaveReason = 'pinned' | 'busy' | 'unsaved' | 'cancelled' | 'changed' | 'refused' | 'no-pane' | 'failed'

export type LeaveStep = 'prepare' | 'ask' | 'save' | 'hook' | 'capture' | 'leaving' | 'remove' | 'register' | 'add' | 'restore'

interface Stop {
  reason: LeaveReason
  /** The panes behind the reason. */
  at: readonly string[]
  step?: LeaveStep
  /** What `refusal` said. */
  refusal?: string
  /** The reason in Portuguese, without what was typed. */
  message: string
}

/** Every pane is counted on its own, in one of `done`, `kept`, `gone` and `missing`. */
export interface LeaveResult {
  /** Nothing stopped it. Some may have closed or moved even when it is false. */
  ok: boolean
  stop?: Stop
  /** Closed, or in the destination. */
  done: readonly string[]
  /** Still open where they were (a failed move may have built them again there). */
  kept: readonly string[]
  /** Went away by another path meanwhile. */
  gone: readonly string[]
  /** Neither in the destination nor back in the origin: `retry` tries to build them again. */
  missing: readonly string[]
  /** Their draft is still in memory, waiting for `retry` (besides being in one of the lists above). */
  held: readonly string[]
}

/** 'occupied': the pane has something else pending now, which the draft would overwrite. */
export type RetryResult = 'restored' | 'occupied' | 'failed' | 'none'

/** How long the panes have to save, all together. */
export const SETTLE_MS = 5_000

/** How many times in a row it prepares again with nothing decided in between, before giving up. */
const MAX_ROUNDS = 10

/** What a pane would lose, in one list: its content's items (or the item for 'unknown') and its held drafts. */
interface Seat {
  view: LeaveView
  pending: Pending
  items: readonly PendingItem[]
}

interface Deadline { late: boolean; expired: Promise<void>; cancel(): void }

/** A pane or a draft kept in memory until it is back. */
interface Held {
  n: number
  id: string
  title: string
  draft: { readonly value: unknown } | undefined
  back: (missing: readonly string[]) => void
  delivering: boolean
  /** What the instance had pending when it did not take the draft: the same still there is not something new. */
  seen?: { instance: object; items: readonly PendingItem[] }
  /** Another pane with the same id, there once this one was removed: the draft never goes to it. */
  foreign?: object
}

interface Op {
  kind: 'close' | 'move'
  actor: LeaveActor
  how: string
  signature: string
  /** The panes no other request may touch meanwhile. */
  claimed: Set<string>
  promise: Promise<LeaveResult>
  request: CloseRequest | MoveRequest
  units: readonly MoveUnit[]
  done: Set<string>
  missing: Set<string>
  /** What may be lost of each instance: nothing, or what the person accepted. */
  accepted: Map<object, readonly PendingItem[]>
  /** The panes that still had something to save (`mustSave`) when last looked at, after saving. */
  owing: readonly string[]
  /** How many times there were any since a pane last closed or moved; an answer does not start it over. */
  resaves: number
  /** The hooks that already ran for each instance. */
  ran: Map<object, Set<CloseHook>>
  /** Of whoever is not the person: one for the whole request, since the other side waits only so long. */
  deadline: Deadline | undefined
  holds: Held[]
}

export class PaneLeave {
  private readonly deps: PaneLeaveDeps
  private readonly ops = new Set<Op>()
  private readonly held = new Set<Held>()
  private count = 0

  constructor(deps: PaneLeaveDeps) { this.deps = deps }

  close(request: CloseRequest): Promise<LeaveResult> { return this.enter('close', request) }

  move(request: MoveRequest): Promise<LeaveResult> { return this.enter('move', request) }

  /** The panes with a draft (or the pane itself) still to put back. */
  waiting(): ReadonlyArray<{ id: string; title: string }> {
    return [...new Map([...this.held].filter(h => !h.delivering).map(h => [h.id, { id: h.id, title: h.title }])).values()]
  }

  /** Tries again to put back the oldest thing held of a pane, building the pane again if it is not there. */
  retry(id: string): RetryResult {
    const held = [...this.held].find(h => h.id === id && !h.delivering)
    if (!held) return 'none'
    try {
      if (!this.deps.view(id)) held.back([id])
      const view = this.ours(held)
      if (!view) return 'failed'
      const items = contentItems(readPending(view.work, view.instance))
      const unchanged = held.seen?.instance === view.instance && sameItems(items, held.seen.items) && !items.some(isUnknown)
      if (held.draft && items.length > 0 && !unchanged) return 'occupied'
      return this.deliver(held) ? 'restored' : 'failed'
    } catch { return 'failed' }
  }

  // ---------- requests that meet ----------

  private enter(kind: Op['kind'], request: CloseRequest | MoveRequest): Promise<LeaveResult> {
    const { actor, how = '' } = request
    const op: Op = {
      kind, actor, how, signature: '', claimed: new Set(), promise: undefined as unknown as Promise<LeaveResult>, request,
      units: [], done: new Set(), missing: new Set(), accepted: new Map(), owing: [], resaves: 0, ran: new Map(), deadline: undefined, holds: [],
    }
    let ids: readonly string[]
    try { ids = this.scope(op) } catch { return Promise.resolve(this.finish(op, stopOf(op, 'failed', [], { step: 'prepare' }))) }
    op.claimed = new Set(ids)
    op.signature = JSON.stringify([kind, actor, how, [...op.claimed].sort()])
    const others = [...this.ops]
    const twin = others.find(o => o.signature === op.signature)
    if (twin) return twin.promise
    const taken = ids.filter(id => others.some(o => o.claimed.has(id)))
    if (taken.length > 0) return Promise.resolve(this.finish(op, this.busy(others, taken)))
    this.ops.add(op)
    // Starts in a microtask: whatever it calls finds the request already in `ops`, with its promise.
    op.promise = Promise.resolve().then(() => this.run(op))
      .catch(() => stopOf(op, 'failed', [], { step: 'prepare' }))
      .then(stop => {
        this.ops.delete(op) // first: whatever fails from here on, its panes are free
        quietly(() => op.deadline?.cancel())
        return this.finish(op, stop)
      })
    return op.promise
  }

  /** `taken` are in `others`' hands: what is in course and with which panes, by what their tabs already show. */
  private busy(others: readonly Op[], taken: readonly string[]): Stop {
    const kinds = new Set(others.filter(o => taken.some(id => o.claimed.has(id))).map(o => o.kind))
    const what = kinds.size > 1 ? 'Outro fechamento ou outra mudança de lugar' : kinds.has('move') ? 'Outra mudança de lugar' : 'Outro fechamento'
    const names = taken.slice(0, 3).map(id => {
      try {
        const title = this.deps.view(id)?.title.trim()
        if (title) return `“${title}”`
      } catch { /* the generic one */ }
      return 'guia sem título'
    })
    const more = taken.length > names.length ? ` e mais ${taken.length - names.length}` : ''
    return { reason: 'busy', at: taken, message: `${what} já está em andamento com: ${names.join(', ')}${more}.` }
  }

  /** The panes of the request now, each once. */
  private scope(op: Op): readonly string[] {
    if (op.kind === 'close') return [...new Set((op.request as CloseRequest).panes())]
    op.units = (op.request as MoveRequest).units()
    const ids = op.units.flatMap(u => [...u.ids])
    // A unit's removal would take a pane whose draft another unit answers for.
    if (new Set(ids).size !== ids.length) throw new Error('pane leave: a pane in two units')
    return ids
  }

  // ---------- prepare ----------

  private async run(op: Op): Promise<Stop | undefined> {
    let rounds = 0
    let progress = 0
    while (rounds++ < MAX_ROUNDS && op.resaves < MAX_ROUNDS) {
      const before = this.survey(op)
      if (!Array.isArray(before)) return before
      if (before.length === 0) return op.done.size > 0 ? undefined : stopOf(op, 'no-pane', [...op.claimed])
      const unsaved = await this.settle(op, before)
      if (unsaved.length > 0) return stopOf(op, 'unsaved', unsaved)
      const now = this.survey(op)
      if (!Array.isArray(now)) return now
      if (owes(op, now)) continue // saves again, before any question
      if (!sameInstances(before, now)) continue // one that has just come in has not saved yet
      if (now.some(s => !covered(op, s))) {
        const losing = now.filter(s => s.items.length > 0)
        const labels = labelsOf(losing)
        if (op.actor !== 'person') return stopOf(op, 'unsaved', losing.map(s => s.view.id), { labels })
        const question = questionOf(op.kind, losing)
        let answer: LeaveAnswer
        try { answer = await this.deps.ask(question) } catch { return stopOf(op, 'failed', losing.map(s => s.view.id), { step: 'ask' }) }
        if (answer === 'save' && question.save !== undefined) {
          const unsaved = await this.save(op, losing)
          if (unsaved) return unsaved
          continue // what is left (or new) is read again, and asked about if it must be
        }
        if (answer !== true) return stopOf(op, 'cancelled', losing.map(s => s.view.id))
        rounds = 0
      }
      for (const s of now) op.accepted.set(s.view.instance, s.items)
      // No `await` from here to the commit's first check and what it allows: both commits start synchronously.
      const end = op.kind === 'close' ? await this.commitClose(op, now) : this.commitMove(op, now)
      if (end !== 'again') return end
      if (op.done.size > progress) { progress = op.done.size; rounds = 0; op.resaves = 0 }
    }
    if (op.owing.length > 0) return stopOf(op, 'unsaved', op.owing)
    return stopOf(op, 'changed', [...op.claimed].filter(id => !op.done.has(id)))
  }

  /** Every pane still to go and what it would lose, read now; or why the request stops here. */
  private survey(op: Op): Seat[] | Stop {
    const ids = this.scope(op).filter(id => !op.done.has(id)) // one closed and opened again meanwhile is another pane
    const others = [...this.ops].filter(o => o !== op)
    const taken = ids.filter(id => others.some(o => o.claimed.has(id)))
    if (taken.length > 0) return this.busy(others, taken)
    for (const id of ids) op.claimed.add(id)
    const views = ids.map(id => this.deps.view(id)).filter(v => v !== undefined)
    const pinned = views.filter(v => this.deps.isPinned(v.id)).map(v => v.id)
    if (pinned.length > 0) return stopOf(op, 'pinned', pinned)
    const refusal = op.request.refusal?.()
    if (refusal !== undefined) return stopOf(op, 'refused', [], { refusal })
    return views.map(view => {
      const pending = readPending(view.work, view.instance)
      const items = contentItems(pending)
      // Moving asks only about what cannot be given back (and saves what must be saved); closing a pane also drops the
      // drafts held for it.
      if (op.kind === 'move') return { view, pending, items: items.filter(i => !i.movable || i.mustSave) }
      const drafts = [...this.held].filter(h => h.id === view.id && h.draft)
      return { view, pending, items: [...items, ...drafts.map(h => ({ id: `held:${h.n}`, label: 'rascunho guardado que ainda não voltou', movable: true }))] }
    })
  }

  /** Saves what saves by itself, all at once; the panes that did not save in time. */
  private async settle(op: Op, seats: readonly Seat[]): Promise<string[]> {
    const owed = seats.flatMap(s => {
      const work = workOf(s.view.work, s.view.instance)
      return typeof work?.settle === 'function' ? [{ id: s.view.id, work }] : []
    })
    if (owed.length === 0) return []
    const deadline = op.deadline ?? this.startDeadline()
    if (op.actor !== 'person') op.deadline = deadline
    const safe = new Set<string>()
    if (!deadline.late) {
      const all = Promise.all(owed.map(async ({ id, work }) => {
        try { if (await work.settle!() === true) safe.add(id) } catch { /* not saved */ }
      }))
      await Promise.race([all, deadline.expired])
    }
    if (!op.deadline) deadline.cancel()
    return owed.filter(o => !safe.has(o.id)).map(o => o.id)
  }

  /**
   * Saves, at the person's choice, what the question listed, all at once and within `SETTLE_MS`. A pane fails when its
   * `save` does not say true in time or when an item that was listed is still pending in the same instance; then nothing
   * closes or moves. An instance replaced meanwhile is read again by the next round.
   */
  private async save(op: Op, losing: readonly Seat[]): Promise<Stop | undefined> {
    const deadline = this.startDeadline()
    const saved = new Set<string>()
    await Promise.race([
      Promise.all(losing.map(async ({ view }) => { if (await saveWork(workOf(view.work, view.instance))) saved.add(view.id) })),
      deadline.expired,
    ])
    deadline.cancel()
    const failed = losing.filter(({ view, items }) => {
      if (!this.isOpen(view)) return false
      if (!saved.has(view.id)) return true
      let now: readonly PendingItem[]
      try { now = contentItems(readPending(view.work, view.instance)) } catch { return true }
      return items.some(i => now.some(n => n.id === i.id))
    })
    if (failed.length === 0) return undefined
    return stopOf(op, 'unsaved', failed.map(s => s.view.id), { step: 'save', labels: labelsOf(failed) })
  }

  private startDeadline(): Deadline {
    let expire = (): void => {}
    const deadline: Deadline = { late: false, expired: new Promise(resolve => { expire = resolve }), cancel: () => {} }
    deadline.cancel = this.deps.timer(SETTLE_MS, () => { deadline.late = true; expire() })
    return deadline
  }

  /** Synchronous: whether `left` is still exactly what was prepared. */
  private recheck(op: Op, left: readonly Seat[]): Stop | 'again' | undefined {
    const now = this.survey(op)
    if (!Array.isArray(now)) return now
    if (owes(op, now)) return 'again'
    return sameInstances(left, now) && now.every(s => sameItems(s.items, op.accepted.get(s.view.instance) ?? [])) ? undefined : 'again'
  }

  /** The same instance is still open (when it cannot be told, it is: suspending its saving must be undone). */
  private isOpen(view: LeaveView): boolean {
    try { return this.deps.view(view.id)?.instance === view.instance } catch { return true }
  }

  // ---------- close ----------

  /**
   * One step at a time, each right after a synchronous check of everything left. The hooks run in their order; a pane goes
   * as soon as its own have all run (its process has stopped, its page has agreed), and the panes with none go last. An
   * owner waits for the panes of its pad.
   */
  private async commitClose(op: Op, seats: readonly Seat[]): Promise<Stop | 'again' | undefined> {
    for (;;) {
      const left = seats.filter(s => !op.done.has(s.view.id))
      if (left.length === 0) return undefined
      const changed = this.recheck(op, left)
      if (changed) return changed
      const due = this.deps.hooks.flatMap(hook => left
        .filter(s => !op.ran.get(s.view.instance)?.has(hook) && hook.applies(s.view))
        .map(seat => ({ hook, seat })))
      const free = left.filter(s => !left.some(o => o !== s && o.view.owner === s.view.id))
      const ready = free.find(s => op.ran.has(s.view.instance) && !due.some(d => d.seat === s))
      const next = due[0]
      if (ready || !next) {
        const stop = this.closeOne(op, ready ?? free[0] ?? left[0]!, left)
        if (stop) return stop
        continue
      }
      const { hook, seat: { view } } = next
      const register = this.deps.closing?.(view) // its hook may take the pane away (a slot forgotten in the daemon)
      const twin = this.repeated(view.id)
      let answer: boolean | 'failed'
      try { answer = await hook.run(view, op.actor, op.how) === true } catch { answer = 'failed' }
      // Under a repeated id, what shows once the hook took the pane is the other one; else it is this pane's new instance.
      const stays = twin ? this.isOpen(view) : this.deps.view(view.id) !== undefined
      const registered = answer === false || stays || this.closed(op, view.id, register)
      if (answer === 'failed') return stopOf(op, 'failed', [view.id], { step: 'hook' })
      if (!answer) return stopOf(op, 'cancelled', [view.id])
      if (!registered) return stopOf(op, 'failed', [view.id], { step: 'register' })
      op.ran.set(view.instance, (op.ran.get(view.instance) ?? new Set()).add(hook))
    }
  }

  /** Synchronous. */
  private closeOne(op: Op, { view }: Seat, left: readonly Seat[]): Stop | undefined {
    const register = this.deps.closing?.(view)
    let undo: () => void
    try { undo = suspendWork(workOf(view.work, view.instance)) } catch { return stopOf(op, 'failed', [view.id], { step: 'leaving' }) }
    let failed = false
    try { this.deps.remove(view) } catch { failed = true }
    if (this.isOpen(view)) {
      quietly(undo)
      return stopOf(op, 'failed', [view.id], { step: 'remove' })
    }
    const registered = this.closed(op, view.id, register)
    // What its removal took along was prepared too, and counts as closed.
    for (const s of left) if (!op.done.has(s.view.id) && !this.deps.view(s.view.id)) this.closed(op, s.view.id, undefined)
    if (failed) return stopOf(op, 'failed', [view.id], { step: 'remove' })
    return registered ? undefined : stopOf(op, 'failed', [view.id], { step: 'register' })
  }

  /** The pane has closed: false when registering it failed (it has closed all the same). */
  private closed(op: Op, id: string, register: (() => void) | undefined): boolean {
    op.done.add(id)
    for (const h of this.held) if (h.id === id) this.held.delete(h)
    try { register?.(); return true } catch { return false }
  }

  // ---------- move ----------

  /** Synchronous from end to end, so no draft is older than its removal. */
  private commitMove(op: Op, seats: readonly Seat[]): Stop | 'again' | undefined {
    for (;;) {
      const left = seats.filter(s => !op.done.has(s.view.id))
      if (left.length === 0) return undefined
      const changed = this.recheck(op, left)
      if (changed) return changed
      const unit = op.units.find(u => u.ids.some(id => left.some(s => s.view.id === id)))
      if (!unit) return 'again'
      const stop = this.moveUnit(op, unit, left.filter(s => unit.ids.includes(s.view.id)))
      // A unit that took a pane it does not name: it was not captured, so it is told, never silent.
      const taken = left.filter(s => !unit.ids.includes(s.view.id) && !this.deps.view(s.view.id)).map(s => s.view.id)
      for (const id of taken) op.missing.add(id)
      if (stop) return stop
      if (taken.length > 0) return stopOf(op, 'failed', taken, { step: 'remove' })
    }
  }

  private moveUnit(op: Op, unit: MoveUnit, seats: readonly Seat[]): Stop | undefined {
    const ids = seats.map(s => s.view.id)
    const failed = (step: LeaveStep, at = ids): Stop => stopOf(op, 'failed', at, { step })
    const leaving: Array<{ view: LeaveView; held: Held; undo: () => void }> = []
    const undoAll = (): void => { for (const l of leaving) quietly(l.undo) }

    const drafts: Array<Held['draft']> = []
    try {
      // Read again here, not from the check: what is movable may have changed since, and it all goes in the draft.
      for (const { view } of seats) drafts.push(captureWork(workOf(view.work, view.instance), readPending(view.work, view.instance)))
    } catch { return failed('capture') }
    for (const [i, { view }] of seats.entries()) {
      try {
        const undo = suspendWork(workOf(view.work, view.instance))
        leaving.push({ view, undo, held: { n: ++this.count, id: view.id, title: view.title, draft: drafts[i], back: missing => unit.back(missing), delivering: true } })
      } catch { undoAll(); return failed('leaving', [view.id]) }
    }
    // Held before the removal: from here on, whatever fails, each draft is either in its instance or in memory.
    for (const { held } of leaving) { this.held.add(held); op.holds.push(held) }

    let error: LeaveStep | undefined
    try { unit.remove() } catch { error = 'remove' }
    const out = leaving.filter(({ view, held, undo }) => {
      if (!this.isOpen(view)) {
        try { held.foreign = this.deps.view(view.id)?.instance } catch { /* none to keep apart */ }
        return true
      }
      error = 'remove'
      quietly(undo)
      this.held.delete(held)
      return false
    })
    const removed = error === undefined
    if (removed) { try { unit.add() } catch { error = 'add' } }
    const absent = out.filter(({ held }) => !this.ours(held)).map(({ view }) => view.id)
    if (removed) for (const { view } of out) if (!absent.includes(view.id)) op.done.add(view.id)
    if (absent.length > 0) {
      error ??= 'add'
      try { unit.back(absent) } catch { /* what did not come back is found below */ }
    }
    const undelivered: string[] = []
    for (const { view, held } of out) {
      held.delivering = false
      if (!this.ours(held)) op.missing.add(view.id)
      else if (!this.deliver(held)) undelivered.push(view.id)
    }
    if (error) return failed(error)
    return undelivered.length > 0 ? failed('restore', undelivered) : undefined
  }

  /** Gives a draft to the live pane; it leaves the memory only once given back. A pane with no draft only had to be there. */
  private deliver(held: Held): boolean {
    if (!this.held.has(held)) return true
    const view = this.ours(held)
    if (!view || held.delivering) return false
    if (held.draft) {
      held.delivering = true
      const restored = restoreWork(workOf(view.work, view.instance), held.draft.value)
      held.delivering = false
      if (!restored) {
        held.seen = { instance: view.instance, items: contentItems(readPending(view.work, view.instance)) }
        return false
      }
    }
    this.held.delete(held)
    return true
  }

  private repeated(id: string): boolean {
    try { return this.deps.repeated?.(id) === true } catch { return false }
  }

  /** The live pane a held draft belongs to: never another one with the same id that was there when it left. */
  private ours(held: Held): LeaveView | undefined {
    const view = this.deps.view(held.id)
    return view && view.instance !== held.foreign ? view : undefined
  }

  // ---------- the result ----------

  private finish(op: Op, stop: Stop | undefined): LeaveResult {
    for (const h of op.holds) h.delivering = false
    const held = op.holds.filter(h => this.held.has(h) && h.draft).map(h => h.id)
    const rest = [...op.claimed].filter(id => !op.done.has(id) && !op.missing.has(id))
    const isLive = (id: string): boolean => { try { return this.deps.view(id) !== undefined } catch { return true } }
    const kept = rest.filter(isLive)
    const missing = [...op.missing]
    const tell = (message: string, ids: readonly string[], retry: boolean): void => {
      try { this.deps.notify({ message, ids, retry }) } catch { /* a notice that fails changes nothing that happened */ }
    }
    // What is not where it should be is told whoever asked. The rest only to the person: the others read the result.
    if (missing.length > 0) tell('Não deu para abrir a guia de novo. Tente outra vez.', missing, missing.some(id => op.holds.some(h => h.id === id && this.held.has(h))))
    const undelivered = held.filter(id => !op.missing.has(id))
    if (undelivered.length > 0) tell('O que você escreveu ainda não voltou para a guia. Está guardado: tente de novo.', undelivered, true)
    const quiet = stop?.step === 'restore' || stop?.reason === 'cancelled' || stop?.reason === 'refused' || stop?.reason === 'no-pane'
    if (stop && !quiet && op.actor === 'person') tell(stop.message, stop.at, false)
    return { ok: !stop, ...(stop ? { stop } : {}), done: [...op.done], kept, gone: rest.filter(id => !kept.includes(id)), missing, held }
  }
}

// ---------- items ----------

const UNKNOWN_ID = 'unknown'

/** 'unknown' as an item of its own; the prefix keeps the content's ids apart from it and from the held drafts'. */
function contentItems(pending: Pending): PendingItem[] {
  if (pending === 'unknown') return [{ id: UNKNOWN_ID, label: UNKNOWN_LABEL, movable: false }]
  return pending.map(i => ({ ...i, id: `content:${i.id}` }))
}

function isUnknown(item: PendingItem): boolean { return item.id === UNKNOWN_ID }

/** One entry per item, repeated ones included, so a second item with the same id is still something new. */
function keysOf(items: readonly PendingItem[]): string[] {
  return items.map(i => JSON.stringify([i.id, i.label, i.movable, i.mustSave === true, i.saves === true])).sort()
}

/** Whether something here must still be saved. It stops the round, so such an item never gets to be asked about or accepted. */
function owes(op: Op, seats: readonly Seat[]): boolean {
  op.owing = seats.filter(s => s.items.some(i => i.mustSave)).map(s => s.view.id)
  if (op.owing.length > 0) op.resaves++
  return op.owing.length > 0
}

function sameItems(a: readonly PendingItem[], b: readonly PendingItem[]): boolean {
  return JSON.stringify(keysOf(a)) === JSON.stringify(keysOf(b))
}

/** Nothing in it goes beyond what was accepted for this same instance (less than that is fine). */
function covered(op: Op, seat: Seat): boolean {
  const accepted = keysOf(op.accepted.get(seat.view.instance) ?? [])
  return keysOf(seat.items).every(key => {
    const i = accepted.indexOf(key)
    if (i !== -1) accepted.splice(i, 1)
    return i !== -1
  })
}

function sameInstances(a: readonly Seat[], b: readonly Seat[]): boolean {
  const instances = new Map(a.map(s => [s.view.id, s.view.instance]))
  return a.length === b.length && b.every(s => instances.get(s.view.id) === s.view.instance)
}

function labelsOf(seats: readonly Seat[]): string[] {
  return [...new Set(seats.flatMap(s => s.items.map(i => i.label)))]
}

function quietly(fn: () => void): void {
  try { fn() } catch { /* the failure that led here is the one reported */ }
}

// ---------- what the person reads ----------

function questionOf(kind: Op['kind'], losing: readonly Seat[]): LeaveQuestion {
  const guides = losing.map(s => ({ id: s.view.id, title: s.view.title, labels: labelsOf([s]) }))
  const saves = losing.every(s => s.items.every(i => i.saves === true))
  return kind === 'close'
    ? { kind, title: 'Fechar sem salvar?', message: 'Ao fechar, isto pode se perder:', guides, cancel: 'Cancelar', confirm: 'Descartar e fechar', ...(saves ? { save: 'Salvar e fechar' } : {}) }
    : { kind, title: 'Mover mesmo assim?', message: 'Ao mover, isto pode se perder:', guides, cancel: 'Cancelar', confirm: 'Mover mesmo assim', ...(saves ? { save: 'Salvar e mover' } : {}) }
}

/** 'busy' has its own (`PaneLeave.busy`). */
type PlainReason = Exclude<LeaveReason, 'busy'>

function stopOf(op: Op, reason: PlainReason,at: readonly string[], more: { step?: LeaveStep; refusal?: string; labels?: readonly string[] } = {}): Stop {
  const { labels, ...rest } = more
  return { reason, at, ...rest, message: messageOf(op, reason, labels, more.step) }
}

function messageOf(op: Op, reason: PlainReason, labels: readonly string[] | undefined, step?: LeaveStep): string {
  const close = op.kind === 'close'
  switch (reason) {
    case 'pinned': return close ? 'Há uma guia fixa aqui. Ela não pode ser fechada.' : 'Há uma guia fixa aqui. Ela não pode ser movida.'
    case 'unsaved': return labels && step === 'save'
      ? `Não deu para salvar: ${labels.join(', ')}. ${close ? 'A guia continua aberta.' : 'A guia continua onde estava.'}`
      : labels
      ? `Isto pode se perder: ${labels.join(', ')}. Decida no computador.`
      : `Não deu para salvar. ${close ? 'Nada mais foi fechado.' : 'Nada mais foi movido.'}`
    case 'cancelled': return close ? 'O fechamento foi cancelado.' : 'A mudança de lugar foi cancelada.'
    case 'changed': return 'O conteúdo não parou de mudar. Tente de novo.'
    case 'refused': return close ? 'Não dá para fechar agora.' : 'Não dá para mover para este lugar agora.'
    case 'no-pane': return 'Esta guia não está mais aberta.'
    case 'failed': return close ? 'Não deu para fechar tudo. O resto continua aberto.' : 'Não deu para concluir a mudança de lugar.'
  }
}
