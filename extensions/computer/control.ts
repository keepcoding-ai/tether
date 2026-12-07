// Who may drive the mouse and the keyboard of this computer now, for every agent of the daemon at once:
//   - the person's switch: 'agent' (default) or 'paused' (every agent's mouse and keyboard actions are refused until resumed);
//   - the person's own hands: the executor's low-level hooks say when the last PHYSICAL input came; for PERSON_IDLE_MS after
//     it the person counts as active and the actions are refused;
//   - the turn of the cursor between slots: the slot that did a mouse or keyboard action holds the turn for TURN_HOLD_MS,
//     renewed at each action; a ComputerBatch holds it from its start to its end. Another slot waits up to TURN_WAIT_MS and is
//     then refused.
// Everything is decided on the arrival of an action: no timer of its own (an expired turn is simply not live any more; a
// waiting action sleeps, bounded by its deadline). Reads, ComputerAct (by element, without the cursor) and ComputerWait are
// never gated. The state lives in memory with a cap (the last action of at most LAST_CAP slots). Pure apart from the clock.

export type ComputerControlMode = 'agent' | 'paused'

/** The person counts as active this long after her last physical input. */
export const PERSON_IDLE_MS = 2000
/** A slot holds the turn of the cursor this long after its last mouse or keyboard action. */
export const TURN_HOLD_MS = 3000
/** How long an action of another slot waits for the turn before it is refused. */
export const TURN_WAIT_MS = 10_000
/** Slots whose last action is remembered (the least recently active goes first). */
export const LAST_CAP = 256

/** The tools that move the mouse, press keys or change the foreground: they obey the control and take the turn. */
export const GATED_TOOLS: ReadonlySet<string> = new Set([
  'ComputerClick', 'ComputerMove', 'ComputerDrag', 'ComputerMouseDown', 'ComputerMouseUp', 'ComputerScroll',
  'ComputerType', 'ComputerKey', 'ComputerFocus', 'ComputerOpen',
])

export const isGated = (tool: string): boolean => GATED_TOOLS.has(tool)

export type RefusalReason = 'paused' | 'person' | 'turn'

export const REFUSAL_PAUSED = 'the person paused computer use; wait until they resume'
export const REFUSAL_PERSON = 'the person is using the mouse/keyboard; try again in a moment'
export const refusalTurn = (name: string): string => `another agent (${name}) is using the mouse; try again`

/** An action the control did not let through; the message is what the model reads. */
export class ControlRefusal extends Error {
  readonly reason: RefusalReason
  constructor(reason: RefusalReason, message: string) {
    super(message)
    this.name = 'ControlRefusal'
    this.reason = reason
  }
}

/** Who holds the turn of the cursor. `until`: epoch ms when it lapses by itself; null while a ComputerBatch holds it. */
export interface ComputerTurn { slotId: string; name: string; since: number; until: number | null }

/** The last action of one slot. */
export interface ComputerLastAction {
  slotId: string
  name: string
  tool: string
  /** Epoch ms when it ended. */
  at: number
  ms: number
  ok: boolean
  refused?: RefusalReason
  /** A short line: the result or the error. */
  summary: string
}

/** Who flipped the switch: the person (the pad, the frame, the shortcut) or an agent through ComputerControl. */
export type ControlActor = { kind: 'person' } | { kind: 'agent'; slotId: string; name: string }

/** The control as the app sees it (event `state`, request `status`). Times are epoch ms. */
export interface ComputerState {
  control: ComputerControlMode
  pausedAt: number | null
  /** Who paused (while paused) and who resumed last (until the next pause); null when nobody did yet. */
  pausedBy?: ControlActor | null
  resumedBy?: ControlActor | null
  resumedAt?: number | null
  /** `at`: the last physical input known (from the last gated action's check); `hook` as the executor said it. */
  person: { active: boolean; at: number | null; hook: string | null }
  /** Null when nobody holds the turn (or it lapsed). */
  turn: ComputerTurn | null
  /** When this snapshot was taken. */
  now: number
}

export interface ComputerStatus extends ComputerState {
  /** The last action of each slot, most recent first. */
  last: ComputerLastAction[]
}

/** What the person check asks the executor (op `input`). */
export type InputProbe = () => Promise<{ hook: string; idleMs: number | null }>

export interface ComputerControlOptions {
  now?(): number
  sleep?(ms: number): Promise<void>
  /** The name of a slot as the person sees it (the pane's name); default the slotId. */
  nameOf?(slotId: string): string | undefined
  personIdleMs?: number
  holdMs?: number
  waitMs?: number
  lastCap?: number
}

interface Held { slotId: string; name: string; since: number; until: number; batch: number }

type Listener<T> = (v: T) => void

export class ComputerControl {
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly nameOf: (slotId: string) => string
  private readonly personIdleMs: number
  private readonly holdMs: number
  private readonly waitMs: number
  private readonly lastCap: number
  private mode: ComputerControlMode = 'agent'
  private pausedAt: number | null = null
  private pausedBy: ControlActor | null = null
  private resumedBy: ControlActor | null = null
  private resumedAt: number | null = null
  private personAt: number | null = null
  private hook: string | null = null
  private held: Held | undefined
  private readonly last = new Map<string, ComputerLastAction>()
  private readonly stateListeners: Array<Listener<ComputerState>> = []
  private readonly actionListeners: Array<Listener<ComputerLastAction>> = []
  /** Resolved (and replaced) at every change: what a waiting action wakes on besides its own deadline. */
  private wake: { promise: Promise<void>; resolve: () => void } | undefined

  constructor(o: ComputerControlOptions = {}) {
    this.now = o.now ?? Date.now
    this.sleep = o.sleep ?? (ms => new Promise(r => setTimeout(r, ms)))
    const nameOf = o.nameOf
    this.nameOf = slotId => { try { return nameOf?.(slotId) || slotId } catch { return slotId } }
    this.personIdleMs = o.personIdleMs ?? PERSON_IDLE_MS
    this.holdMs = o.holdMs ?? TURN_HOLD_MS
    this.waitMs = o.waitMs ?? TURN_WAIT_MS
    this.lastCap = Math.max(1, o.lastCap ?? LAST_CAP)
  }

  get control(): ComputerControlMode { return this.mode }

  /** The name of a slot as the person sees it. */
  name(slotId: string): string { return this.nameOf(slotId) }

  private actor(slotId: string | undefined): ControlActor {
    return slotId === undefined ? { kind: 'person' } : { kind: 'agent', slotId, name: this.nameOf(slotId) }
  }

  /** Every agent's mouse and keyboard actions are refused from now on. `bySlot`: the agent that paused (absent: the person). False when it was paused already. */
  pause(bySlot?: string): boolean {
    if (this.mode === 'paused') return false
    this.mode = 'paused'
    this.pausedAt = this.now()
    this.pausedBy = this.actor(bySlot)
    this.resumedBy = null
    this.resumedAt = null
    this.changed()
    return true
  }

  /** `bySlot`: the agent that resumed (absent: the person). False when it was not paused. */
  resume(bySlot?: string): boolean {
    if (this.mode === 'agent') return false
    this.mode = 'agent'
    this.pausedAt = null
    this.pausedBy = null
    this.resumedBy = this.actor(bySlot)
    this.resumedAt = this.now()
    this.changed()
    return true
  }

  /** The person is active now: her last physical input is less than PERSON_IDLE_MS old. */
  personActive(): boolean { return this.personAt !== null && this.now() - this.personAt < this.personIdleMs }

  /**
   * Lets a gated action of `slotId` through, or throws ControlRefusal: paused → refused at once; the turn held by another
   * slot → waits for it (up to waitMs, then refused); the person active (asked through `probe`) → refused. On success the
   * slot holds the turn (call `done` when the action ends). A probe that fails counts as "no hands seen".
   */
  async admit(slotId: string, probe?: InputProbe): Promise<void> {
    const deadline = this.now() + this.waitMs
    for (;;) {
      await this.waitTurn(slotId, deadline)
      if (probe) {
        const r = await probe().catch(() => undefined)
        if (r) this.notePerson(r.hook, r.idleMs)
      }
      if (this.mode === 'paused') throw new ControlRefusal('paused', REFUSAL_PAUSED)
      if (this.personActive()) throw new ControlRefusal('person', REFUSAL_PERSON)
      // The probe was asynchronous: another slot may have taken the turn meanwhile.
      if (this.freeFor(slotId)) { this.take(slotId); return }
    }
  }

  /** The gated action of `slotId` ended: its hold runs TURN_HOLD_MS from now. */
  done(slotId: string): void {
    const h = this.held
    if (!h || h.slotId !== slotId || h.batch > 0) return
    h.until = this.now() + this.holdMs
    this.changed()
  }

  /** A ComputerBatch of `slotId` with gated actions starts: it takes the turn (waiting like `admit`) and holds it to `endBatch`. */
  async beginBatch(slotId: string): Promise<void> {
    await this.waitTurn(slotId, this.now() + this.waitMs)
    if (this.mode === 'paused') throw new ControlRefusal('paused', REFUSAL_PAUSED)
    this.take(slotId)
    this.held!.batch++
    this.changed()
  }

  endBatch(slotId: string): void {
    const h = this.held
    if (!h || h.slotId !== slotId || h.batch === 0) return
    h.batch--
    if (h.batch === 0) h.until = this.now() + this.holdMs
    this.changed()
  }

  /** The last action of a slot (and the event `action`). */
  noteAction(a: Omit<ComputerLastAction, 'name'>): ComputerLastAction {
    const full: ComputerLastAction = { ...a, name: this.nameOf(a.slotId) }
    this.last.delete(a.slotId)
    this.last.set(a.slotId, full)
    while (this.last.size > this.lastCap) this.last.delete(this.last.keys().next().value as string)
    for (const l of this.actionListeners) l(full)
    return full
  }

  /** The slot's run is over: its last action goes and its turn, if it held one, is free. */
  forget(slotId: string): void {
    this.last.delete(slotId)
    if (this.held?.slotId === slotId) { this.held = undefined; this.changed() }
  }

  /** The person stopped the slot's session: its turn, if it held one, goes back now (its last action stays). */
  yieldTurn(slotId: string): void {
    if (this.held?.slotId === slotId) { this.held = undefined; this.changed() }
  }

  state(): ComputerState {
    const t = this.now()
    const h = this.live(t)
    return {
      control: this.mode,
      pausedAt: this.pausedAt,
      pausedBy: this.pausedBy,
      resumedBy: this.resumedBy,
      resumedAt: this.resumedAt,
      person: { active: this.personActive(), at: this.personAt, hook: this.hook },
      turn: h ? { slotId: h.slotId, name: h.name, since: h.since, until: h.batch > 0 ? null : h.until } : null,
      now: t,
    }
  }

  status(): ComputerStatus {
    return { ...this.state(), last: [...this.last.values()].reverse() }
  }

  lastOf(slotId: string): ComputerLastAction | undefined { return this.last.get(slotId) }

  onState(l: Listener<ComputerState>): { dispose(): void } { return subscribe(this.stateListeners, l) }
  onAction(l: Listener<ComputerLastAction>): { dispose(): void } { return subscribe(this.actionListeners, l) }

  // ---- inside ----

  private notePerson(hook: string, idleMs: number | null): void {
    this.hook = hook
    if (typeof idleMs === 'number' && Number.isFinite(idleMs) && idleMs >= 0) this.personAt = this.now() - idleMs
  }

  /** The turn as it stands at `t`: a lapsed hold is no hold. */
  private live(t: number): Held | undefined {
    const h = this.held
    if (!h) return undefined
    if (h.batch === 0 && t >= h.until) { this.held = undefined; return undefined }
    return h
  }

  private freeFor(slotId: string): boolean {
    const h = this.live(this.now())
    return !h || h.slotId === slotId
  }

  private take(slotId: string): void {
    const t = this.now()
    const h = this.live(t)
    if (h && h.slotId === slotId) { if (h.batch === 0) h.until = t + this.holdMs }
    else this.held = { slotId, name: this.nameOf(slotId), since: t, until: t + this.holdMs, batch: 0 }
    this.changed()
  }

  /** Waits until the turn is free for `slotId`; throws when paused meanwhile or at the deadline. */
  private async waitTurn(slotId: string, deadline: number): Promise<void> {
    // The sleep toward a wake time is reused while that time stands (the holder's every action wakes the waiter).
    let pending: { until: number; done: Promise<void> } | undefined
    for (;;) {
      if (this.mode === 'paused') throw new ControlRefusal('paused', REFUSAL_PAUSED)
      const t = this.now()
      const h = this.live(t)
      if (!h || h.slotId === slotId) return
      if (t >= deadline) throw new ControlRefusal('turn', refusalTurn(h.name))
      const until = h.batch > 0 ? deadline : Math.min(deadline, h.until)
      if (!pending || pending.until !== until) {
        const p: { until: number; done: Promise<void> } = { until, done: this.sleep(Math.max(1, until - t)).then(() => { if (pending === p) pending = undefined }) }
        pending = p
      }
      await Promise.race([pending.done, this.nextChange()])
    }
  }

  private nextChange(): Promise<void> {
    if (!this.wake) {
      let resolve!: () => void
      const promise = new Promise<void>(r => { resolve = r })
      this.wake = { promise, resolve }
    }
    return this.wake.promise
  }

  private changed(): void {
    const w = this.wake
    this.wake = undefined
    w?.resolve()
    if (this.stateListeners.length === 0) return
    const s = this.state()
    for (const l of this.stateListeners) l(s)
  }
}

function subscribe<T>(list: Array<Listener<T>>, l: Listener<T>): { dispose(): void } {
  list.push(l)
  return { dispose: () => { const i = list.indexOf(l); if (i >= 0) list.splice(i, 1) } }
}
