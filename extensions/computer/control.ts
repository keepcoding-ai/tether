// Who may drive the mouse and the keyboard of this computer now, for every agent of the daemon at once:
//   - the person's switch: 'agent' (default) or 'paused' (every agent's mouse and keyboard actions are refused until resumed);
//   - the person's own hands: the executor's low-level hooks say when the last PHYSICAL input came; for PERSON_IDLE_MS after
//     it the person counts as active and the agent asks her leave (the core's corner card, through the door's `person.ask`):
//     "Liberar" opens a use window for that slot (her hands do not block it until the window ends or its computer session
//     does), "Recusar" refuses, her own text refuses too and reaches the agent (in the refusal, or through `tell` when no
//     action waits for it any more), and no answer within ASK_WAIT_MS refuses while the question stays on her screen (one open
//     question per slot: a new action rejoins it). Without a queue to ask through, the action is refused as before;
//   - a slot whose card the person declined, or answered with text, stays refused: its every gated action (and batch) asks her again, however idle she
//     is, until a "Liberar" (the only thing that clears the mark) or `forget`; `markRefused` is the same mark for the frame's "Parar";
//   - the turn of the cursor between slots: the slot that did a mouse or keyboard action holds the turn for TURN_HOLD_MS,
//     renewed at each action; a ComputerBatch holds it from its start to its end. Another slot waits up to TURN_WAIT_MS and is
//     then refused.
//   - above all of these, a decision only the person can take (the door's `person.deciding`): while one is on her screen, every
//     act on the machine (`actsOnMachine`, ComputerAct and a clipboard write included) is refused, whatever window she opened:
//     an action that waits is refused when it wakes, a batch at its next step, and `settled` says when the last one under way ended.
// Everything is decided on the arrival of an action: no timer of its own (an expired turn is simply not live any more; a
// waiting action sleeps, bounded by its deadline). Reads, ComputerAct (by element, without the cursor) and ComputerWait take
// no turn and obey no switch. The state lives in memory with a cap (the last action of at most LAST_CAP slots; windows and questions per
// live slot, gone with `forget`). Pure apart from the clock.
import type { AskAnswer } from '../../app/shared/ask-rules.ts'
import type { PersonQuestion } from '../../src/daemon/door/types.ts'

export type ComputerControlMode = 'agent' | 'paused'

/** The person counts as active this long after her last physical input. */
export const PERSON_IDLE_MS = 2000
/** A slot holds the turn of the cursor this long after its last mouse or keyboard action. */
export const TURN_HOLD_MS = 3000
/** How long an action of another slot waits for the turn before it is refused. */
export const TURN_WAIT_MS = 10_000
/** How long an action waits for the person's answer before it is refused (the question stays on her screen). */
export const ASK_WAIT_MS = 60_000
/** The button of the question that lets the agent in, and the advanced field that says for how long. */
export const ASK_GRANT = 'grant'
export const ASK_WINDOW_FIELD = 'window'
export type UseWindowChoice = '1m' | '5m' | 'session'
export const USE_WINDOW_DEFAULT: UseWindowChoice = '5m'
const WINDOW_MS: Record<Exclude<UseWindowChoice, 'session'>, number> = { '1m': 60_000, '5m': 5 * 60_000 }

/** What the agent asks the person when her hands are on the mouse or the keyboard (the card draws the agent's identity). */
export const USE_QUESTION: PersonQuestion = {
  title: 'Posso usar a máquina?',
  body: 'Quero usar o mouse e o teclado.',
  actions: [{ id: ASK_GRANT, label: 'Liberar', primary: true, hint: 'Libera por 5 minutos; o prazo muda em Ampliar.' }],
  advanced: {
    options: [{
      id: ASK_WINDOW_FIELD, label: 'Liberar por', type: 'select', value: USE_WINDOW_DEFAULT,
      choices: [{ id: '1m', label: '1 minuto' }, { id: '5m', label: '5 minutos' }, { id: 'session', label: 'até o fim da sessão' }],
    }],
  },
}

/** Slots whose last action is remembered (the least recently active goes first). */
export const LAST_CAP = 256

/** The tools that move the mouse, press keys or change the foreground: they obey the control and take the turn. */
export const GATED_TOOLS: ReadonlySet<string> = new Set([
  'ComputerClick', 'ComputerMove', 'ComputerDrag', 'ComputerMouseDown', 'ComputerMouseUp', 'ComputerScroll',
  'ComputerType', 'ComputerKey', 'ComputerFocus', 'ComputerOpen',
])

export const isGated = (tool: string): boolean => GATED_TOOLS.has(tool)

/** The tools that change nothing on the machine. What is not here acts, so a tool added later is refused until someone lists it. */
export const READING_TOOLS: ReadonlySet<string> = new Set([
  'ComputerScreenshot', 'ComputerZoom', 'ComputerDisplays', 'ComputerCursor', 'ComputerWait', 'ComputerElements', 'ComputerWindows',
  'ComputerControl', 'ComputerLog', 'ComputerSession',
])

/** Whether a call (a batch: ask of each of its steps) does something to the machine, with or without the mouse and the keyboard. */
export const actsOnMachine = (tool: string, args: Readonly<Record<string, unknown>>): boolean =>
  !READING_TOOLS.has(tool) && !(tool === 'ComputerClipboard' && args.mode === 'read')

export type RefusalReason = 'paused' | 'person' | 'turn' | 'deciding'

export const REFUSAL_PAUSED = 'the person paused computer use; wait until they resume'
export const REFUSAL_PERSON = 'the person is using the mouse/keyboard; try again in a moment'
export const REFUSAL_DECLINED = 'the person declined; talk to them before trying again'
/** She wrote instead of choosing: nothing was granted, and the text is what the agent must read. */
export const refusalReplied = (text: string): string => `the person did not grant it and wrote to you instead; follow what they say before trying again. Their text:\n${text}`
export const REFUSAL_NO_ANSWER = 'no answer: the question stays on the person\'s screen; try again later'
export const REFUSAL_DECIDING = 'the person is deciding whether to install an extension; only they can answer it. Wait until they finish'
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
  /** Asks the person on behalf of a slot (the door's `person.ask`); absent or rejecting, her hands refuse as before. */
  ask?(slotId: string, question: PersonQuestion): Promise<AskAnswer>
  /** Hands an agent a text of the person that no waiting action is left to carry (she wrote after ASK_WAIT_MS). */
  tell?(slotId: string, text: string, askId: string): void
  /** The slot's active computer session now (sessions.ts `current`): a use window ends with the session it was used in. */
  sessionOf?(slotId: string): string | undefined
  askWaitMs?: number
  /** A decision only the person can take is on her screen now (the door's `person.deciding`). Default: never. */
  deciding?(): boolean
}

/** A slot the person let in: until `until`, or until the session it is bound to is no longer the slot's active one. */
interface UseWindow { until: number; session: string | undefined }

interface Held { slotId: string; name: string; since: number; until: number; batch: number }

/** A slot's open question and how many of its actions wait for the answer now. */
interface Asking { answer: Promise<AskAnswer | undefined>; waiting: number }

const TIMED_OUT: unique symbol = Symbol('timed out')

type Listener<T> = (v: T) => void

export class ComputerControl {
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly nameOf: (slotId: string) => string
  private readonly personIdleMs: number
  private readonly holdMs: number
  private readonly waitMs: number
  private readonly lastCap: number
  private readonly askFn: ComputerControlOptions['ask']
  private readonly tell: ComputerControlOptions['tell']
  private readonly sessionOf: (slotId: string) => string | undefined
  private readonly askWaitMs: number
  private readonly deciding: () => boolean
  /** The acts on the machine under way, and who waits for the last one to end. */
  private acting = 0
  private idle: Array<() => void> = []
  /** No sleep given: the answer's wait uses its own timer, cleared when the answer comes first. */
  private readonly realClock: boolean
  private readonly windows = new Map<string, UseWindow>()
  /** Per slot, its one open question: resolves with the answer, or undefined when the queue would not ask. */
  private readonly asking = new Map<string, Asking>()
  /** Slots the person refused (declined card, answered with text, or stopped from the frame): they ask again until a "Liberar". */
  private readonly refused = new Set<string>()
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
    this.askFn = o.ask
    this.tell = o.tell
    const sessionOf = o.sessionOf
    this.sessionOf = slotId => { try { return sessionOf?.(slotId) } catch { return undefined } }
    this.askWaitMs = o.askWaitMs ?? ASK_WAIT_MS
    this.realClock = o.sleep === undefined
    this.deciding = o.deciding ?? (() => false)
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

  /** Throws while a decision only the person can take is on her screen. */
  refuseWhileDeciding(): void { if (this.deciding()) throw new ControlRefusal('deciding', REFUSAL_DECIDING) }

  /**
   * Runs one act on the machine (after `admit`, when it is a gated one), counted from this very check to its end: what a
   * decision that opens meanwhile waits for. Refused when one is open.
   */
  async act<T>(run: () => Promise<T>): Promise<T> {
    this.refuseWhileDeciding()
    this.acting++
    try { return await run() } finally {
      if (--this.acting === 0) for (const done of this.idle.splice(0)) done()
    }
  }

  /** A decision opened: the actions waiting for the turn wake to their refusal; resolves when no act is under way. */
  settled(): Promise<void> {
    this.wakeWaiting()
    return this.acting === 0 ? Promise.resolve() : new Promise(r => { this.idle.push(r) })
  }

  /**
   * Lets a gated action of `slotId` through, or throws ControlRefusal: paused → refused at once; the turn held by another
   * slot → waits for it (up to waitMs, then refused); the person active (asked through `probe`) and no use window of this
   * slot open → asks her (up to askWaitMs; declined or unanswered → refused). On success the slot holds the turn (call `done`
   * when the action ends). A probe that fails counts as "no hands seen".
   */
  async admit(slotId: string, probe?: InputProbe): Promise<void> {
    let deadline = this.now() + this.waitMs
    for (;;) {
      await this.waitTurn(slotId, deadline)
      if (probe) {
        const r = await probe().catch(() => undefined)
        if (r) this.notePerson(r.hook, r.idleMs)
        this.refuseWhileDeciding() // before her card: there is nothing to ask of her now
      }
      if (this.mode === 'paused') throw new ControlRefusal('paused', REFUSAL_PAUSED)
      if (this.refused.has(slotId) || (this.personActive() && !this.windowOpen(slotId))) {
        await this.askPerson(slotId)
        // Let in: the turn is looked at afresh, with a fresh wait.
        deadline = this.now() + this.waitMs
        continue
      }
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
    let deadline = this.now() + this.waitMs
    for (;;) {
      await this.waitTurn(slotId, deadline)
      if (this.mode === 'paused') throw new ControlRefusal('paused', REFUSAL_PAUSED)
      if (this.refused.has(slotId)) {
        await this.askPerson(slotId)
        deadline = this.now() + this.waitMs
        continue
      }
      if (this.freeFor(slotId)) break
    }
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
    this.windows.delete(slotId)
    this.asking.delete(slotId)
    this.refused.delete(slotId)
    if (this.held?.slotId === slotId) { this.held = undefined; this.changed() }
  }

  /** The person refused this slot (declined its card, answered it with text, or stopped it from the frame): it asks again until a "Liberar". */
  markRefused(slotId: string): void {
    this.refused.add(slotId)
    this.windows.delete(slotId)
  }

  isRefused(slotId: string): boolean { return this.refused.has(slotId) }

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

  /** Whether `slotId` has a use window open now (the person let it in). */
  hasWindow(slotId: string): boolean { return this.windowOpen(slotId) }

  // ---- inside ----

  private windowOpen(slotId: string): boolean {
    const w = this.windows.get(slotId)
    if (!w) return false
    const cur = this.sessionOf(slotId)
    if (this.now() >= w.until || (w.session !== undefined && cur !== w.session)) { this.windows.delete(slotId); return false }
    if (w.session === undefined) w.session = cur
    return true
  }

  private grant(slotId: string, choice: unknown): void {
    const c: UseWindowChoice = choice === '1m' || choice === '5m' || choice === 'session' ? choice : USE_WINDOW_DEFAULT
    const until = c === 'session' ? Number.POSITIVE_INFINITY : this.now() + WINDOW_MS[c]
    this.refused.delete(slotId)
    this.windows.set(slotId, { until, session: this.sessionOf(slotId) })
  }

  /** Asks the person (or rejoins the slot's open question) and returns when she let it in; throws ControlRefusal otherwise. */
  private async askPerson(slotId: string): Promise<void> {
    const ask = this.askFn
    if (!ask) throw new ControlRefusal('person', REFUSAL_PERSON)
    let open = this.asking.get(slotId)
    if (!open) {
      let raw: Promise<AskAnswer>
      try { raw = ask(slotId, USE_QUESTION) } catch (e) { raw = Promise.reject(e as Error) }
      const q: Asking = { waiting: 0, answer: raw.then(a => a, () => undefined).then(a => {
        // A late answer still counts (the question never expires), unless the slot was forgotten meanwhile.
        if (this.asking.get(slotId) !== q) return a
        this.asking.delete(slotId)
        if (a?.outcome === 'answered' && a.actionId === ASK_GRANT) this.grant(slotId, a.values?.[ASK_WINDOW_FIELD])
        else if (a?.outcome === 'declined') this.markRefused(slotId)
        else if (a?.outcome === 'replied') {
          this.markRefused(slotId)
          if (q.waiting === 0) this.tell?.(slotId, refusalReplied(a.text ?? ''), a.id)
        }
        return a
      }) }
      this.asking.set(slotId, q)
      open = q
    }
    const question = open
    question.waiting++
    const a = await this.within(question.answer, this.askWaitMs).finally(() => { question.waiting-- })
    // Before the check below: this refusal is the only one that carries her text.
    if (a !== TIMED_OUT && a?.outcome === 'replied') throw new ControlRefusal('person', refusalReplied(a.text ?? ''))
    this.refuseWhileDeciding() // whatever she answered (a "Liberar" keeps its window for later)
    if (a === TIMED_OUT) throw new ControlRefusal('person', REFUSAL_NO_ANSWER)
    if (a === undefined) throw new ControlRefusal('person', REFUSAL_PERSON)
    if (a.outcome === 'answered' && a.actionId === ASK_GRANT) return
    if (a.outcome === 'declined') throw new ControlRefusal('person', REFUSAL_DECLINED)
    throw new ControlRefusal('person', REFUSAL_PERSON)
  }

  private async within<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
    if (!this.realClock) return Promise.race([p, this.sleep(ms).then((): typeof TIMED_OUT => TIMED_OUT)])
    let timer: ReturnType<typeof setTimeout> | undefined
    try { return await Promise.race([p, new Promise<typeof TIMED_OUT>(r => { timer = setTimeout(() => r(TIMED_OUT), ms) })]) }
    finally { clearTimeout(timer) }
  }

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
      this.refuseWhileDeciding()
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

  private wakeWaiting(): void {
    const w = this.wake
    this.wake = undefined
    w?.resolve()
  }

  private changed(): void {
    this.wakeWaiting()
    if (this.stateListeners.length === 0) return
    const s = this.state()
    for (const l of this.stateListeners) l(s)
  }
}

function subscribe<T>(list: Array<Listener<T>>, l: Listener<T>): { dispose(): void } {
  list.push(l)
  return { dispose: () => { const i = list.indexOf(l); if (i >= 0) list.splice(i, 1) } }
}
