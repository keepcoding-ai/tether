// "One by one": the rules of going through what waits for the person in the list, as pure functions (no zod, no DOM, no clock, no
// timer of its own: the clock comes in), so the screen and the tests run the very same code. The state is small and per pane: which
// issues were resolved in this pass, which were skipped, and whether the pass is on or at its end. The count is of ISSUES: an issue
// with several requests is one, opened once, and its requests come one after the other (`asksOf`). Nothing here touches an issue;
// the acts are the person's, through the issues' door, and the 5 s hold of the acts the issue cannot undo is the `Hold` at the end.
import type { Summary } from '../issues/schema.ts'

/** How long an approval or a return waits, with "Desfazer", before it is sent to the issue (the issue cannot take it back). */
export const HOLD_MS = 5000

/** What a row says of whether it waits for the person: the same as the summary's `withYou`, unless the issue is closed or resting. */
export const waitsForYou = (s: Pick<Summary, 'stage' | 'rest' | 'withYou'>): boolean => s.stage !== 'closed' && s.rest === undefined && s.withYou > 0

/** The ids that wait for the person, in the order given (the list's order, each issue once). */
export function waitingIds(ordered: readonly Pick<Summary, 'id' | 'stage' | 'rest' | 'withYou'>[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const s of ordered) {
    if (seen.has(s.id)) continue
    seen.add(s.id)
    if (waitsForYou(s)) out.push(s.id)
  }
  return out
}

// ---- the requests of one issue --------------------------------------------------------------------

/** A request of an issue: a question to answer or a delivery to approve or return. */
export interface Ask { kind: 'q' | 'd'; id: string; text: string; detail?: string; suggestion?: string; options: string[]; description?: string; passlist?: AskCheck[] }

/** One check of a delivery's passlist, as the screen shows it. */
export interface AskCheck { id: string; text: string; passed: boolean }

/** The part of the issue's document that holds the requests. */
export interface AskDoc {
  summary: { to: string }
  questions: readonly { id: string; text: string; detail?: string | undefined; suggestion?: string | undefined; options?: readonly string[] | undefined; state: string }[]
  deliverables: readonly { id: string; text: string; description?: string | undefined; passlist?: readonly { id: string; text: string; passed?: unknown }[] | undefined; state: string }[]
}

/** The requests that still wait for the person, in the order of the pad (questions, then deliveries), minus those already answered here. */
export function asksOf(doc: AskDoc, handled: ReadonlySet<string> = new Set()): Ask[] {
  const out: Ask[] = []
  for (const q of doc.questions) {
    if (q.state !== 'open' || handled.has(q.id)) continue
    out.push({ kind: 'q', id: q.id, text: q.text, options: [...(q.options ?? [])], ...(q.detail ? { detail: q.detail } : {}), ...(q.suggestion ? { suggestion: q.suggestion } : {}) })
  }
  // A delivery waits for her only when the issue is for her (the summary's `withYou` counts it the same way).
  if (doc.summary.to === 'user') {
    for (const d of doc.deliverables) {
      if (d.state === 'delivered' && !handled.has(d.id)) out.push({ kind: 'd', id: d.id, text: d.text, options: [], ...(d.description ? { description: d.description } : {}),
        ...(d.passlist?.length ? { passlist: d.passlist.map((c) => ({ id: c.id, text: c.text, passed: Boolean(c.passed) })) } : {}) })
    }
  }
  return out
}

/** What "take" does with the typed words: an answer is the words or, with none, the suggestion; no words and no suggestion is nothing yet. */
export const answerOf = (typed: string, suggestion: string | undefined): string | undefined => {
  const t = typed.trim()
  return t !== '' ? t : suggestion
}

/** "pergunta 2 de 3" for the request being shown: `total` is the count when the issue was opened. */
export function askCount(total: number, left: number): { at: number; of: number } {
  const of = Math.max(total, left)
  return { at: of - left + 1, of }
}

// ---- the pass -------------------------------------------------------------------------------------

export interface OneState {
  /** The pass is running: the next one opens by itself. */
  on: boolean
  /** The pass reached its end: the line says how many were resolved and skipped. */
  end: boolean
  /** Resolved in this pass (the issue's every request), and the word of how. */
  done: string[]
  how: Record<string, string>
  /** Left for later: marked as seen, and offered again at the end. */
  skip: string[]
}

export const IDLE: OneState = { on: false, end: false, done: [], how: {}, skip: [] }

/** Starts, or starts again: a pass that ended with nothing skipped begins clean; one with only skipped ones left offers them again. */
export function begin(prev: OneState | undefined, waiting: readonly string[]): OneState {
  let s = !prev || (prev.end && !waiting.some((x) => prev.skip.includes(x))) ? IDLE : prev
  if (waiting.length > 0 && waiting.every((x) => s.skip.includes(x))) s = { ...s, skip: [] }
  return { ...s, on: true, end: false }
}

/** The first that waits and was neither resolved nor skipped, in the list's order (undefined: the pass is at its end). */
export const nextOf = (s: OneState, waiting: readonly string[]): string | undefined => waiting.find((x) => !s.skip.includes(x) && !s.done.includes(x))

/** How many issues are still to come: the number "faltam N". */
export const leftOf = (s: OneState, waiting: readonly string[]): number => waiting.filter((x) => !s.skip.includes(x) && !s.done.includes(x)).length

export const skipOne = (s: OneState, id: string): OneState => (s.skip.includes(id) ? s : { ...s, skip: [...s.skip, id] })

export const resolvedOne = (s: OneState, id: string, how: string): OneState =>
  ({ ...s, done: s.done.includes(id) ? s.done : [...s.done, id], how: { ...s.how, [id]: how }, skip: s.skip.filter((x) => x !== id) })

/** Esc, or "Parar": the pass stops where it is; starting again goes on from there (the state stays). */
export const stopPass = (s: OneState): OneState => ({ ...s, on: false })

/** The pass is over: nothing more to open. */
export const endPass = (s: OneState): OneState => ({ ...s, on: false, end: true })

/** The way back of the last one: it is no longer resolved, and the pass is on with it. */
export function undoneOne(s: OneState, id: string): OneState {
  const how = { ...s.how }
  delete how[id]
  return { ...s, on: true, end: false, done: s.done.filter((x) => x !== id), how, skip: s.skip.filter((x) => x !== id) }
}

/** The skipped ones that still wait (what "Voltar às puladas" goes back to). */
export const skippedLeft = (s: OneState, waiting: readonly string[]): string[] => s.skip.filter((x) => waiting.includes(x))

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** What the quiet line says of the pass. */
export interface PassLine { text: string; dim?: string; back?: string }

/** "Faltam 5" (and how many were resolved and skipped) while it runs; at its end, how many of each, with the way back to the skipped. */
export function passLine(s: OneState, waiting: readonly string[]): PassLine | undefined {
  const sk = skippedLeft(s, waiting).length
  if (s.on) {
    const n = leftOf(s, waiting)
    const dim = [s.done.length > 0 ? plural(s.done.length, 'resolvida', 'resolvidas') : '', s.skip.length > 0 ? plural(s.skip.length, 'pulada', 'puladas') : ''].filter(Boolean).join(', ')
    return { text: n === 1 ? 'Falta 1' : `Faltam ${n}`, ...(dim ? { dim } : {}) }
  }
  if (s.end) {
    const text = [s.done.length > 0 || sk === 0 ? plural(s.done.length, 'resolvida', 'resolvidas') : '', sk > 0 ? plural(sk, 'pulada', 'puladas') : ''].filter(Boolean).join(', ')
    return { text, ...(sk > 0 ? { back: sk === 1 ? 'Voltar à pulada' : 'Voltar às puladas' } : {}) }
  }
  return undefined
}

/** The line that offers the pass: "6 esperam você", with "Uma por uma" (one alone: "Resolver"). */
export const offerLine = (n: number): { text: string; act: string } => ({ text: `${n} ${n === 1 ? 'espera' : 'esperam'} você`, act: n === 1 ? 'Resolver' : 'Uma por uma' })

/** Whether the offer shows: something waits, the pass is not running, and the pass did not end with only skipped ones left. */
export const offers = (s: OneState, waiting: readonly string[]): boolean => waiting.length > 0 && !s.on && !(s.end && waiting.every((x) => s.skip.includes(x)))

// ---- the hold -------------------------------------------------------------------------------------

/** The clock of the hold: the only timer of the mode, set when an act is held and cleared when it leaves (sent, undone, disposed). */
export interface HoldTimers { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }

/**
 * An act the issue cannot undo (approve, return) waits `HOLD_MS` with "Desfazer" before it is sent. One at a time: a new act sends the
 * one before it at once, so there is one timer at most, alive only while an act waits. Undone, it never reaches the issue; disposed
 * (the pane closed), it is sent, not lost.
 */
export class Hold<T> {
  #pending: T | undefined
  #handle: unknown
  #has = false
  readonly #send: (act: T) => void
  readonly #timers: HoldTimers
  readonly #ms: number

  constructor(send: (act: T) => void, timers: HoldTimers, ms: number = HOLD_MS) { this.#send = send; this.#timers = timers; this.#ms = ms }

  get pending(): T | undefined { return this.#has ? this.#pending : undefined }
  /** A timer is alive (the tests prove it is only while an act waits). */
  get armed(): boolean { return this.#handle !== undefined }

  /** Holds `act`; the one held before is sent first. */
  start(act: T): void {
    this.flush()
    this.#pending = act
    this.#has = true
    this.#handle = this.#timers.set(() => { this.#handle = undefined; this.flush() }, this.#ms)
  }

  /** "Desfazer": the held act is given back and never sent. */
  undo(): T | undefined {
    if (!this.#has) return undefined
    const act = this.#pending
    this.#drop()
    return act
  }

  /** Sends the held act now (if any). */
  flush(): void {
    if (!this.#has) return
    const act = this.#pending as T
    this.#drop()
    this.#send(act)
  }

  dispose(): void { this.flush() }

  #drop(): void {
    if (this.#handle !== undefined) { this.#timers.clear(this.#handle); this.#handle = undefined }
    this.#pending = undefined
    this.#has = false
  }
}
