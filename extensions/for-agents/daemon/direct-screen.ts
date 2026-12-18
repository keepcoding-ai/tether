// What the Direto makes of a screen that asks something, with no I/O: which question it is (`AskIdentity`), when to read again
// while output comes (`OutputPace`), and when a screen nobody knows is put in front of the person as it is (`UnknownWatch`, the
// safety net). One of each per slot (direct.ts); the clock is injected.
import { randomBytes } from 'node:crypto'
import type { SlotState } from '../../../src/daemon/protocol.ts'
import { slotIsLive } from '../../../app/shared/agent-info.ts'
import { VIEW_KEYS, type Detected, type DetectedCard, type ScreenText, type ScreenView } from '../conductor-api.ts'

export interface DirectClock {
  now(): number
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}
export const realClock: DirectClock = {
  now: () => Date.now(),
  set: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t },
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}

// ---- which question is on the screen ---------------------------------------------------------------------------------------------

/** What moves on a screen by itself: spinners, elapsed times, token counts. */
const VOLATILE: readonly [RegExp, string][] = [
  [/^(\s*)[·✢✳✶✻✽*⠀-⣿◐◑◒◓](?=\s)/, '$1·'],
  [/(?:\b\d+(?:[.,]\d+)?\s?(?:h|min|ms|m|s)\b\s?)+/g, '#'],
  [/[↑↓]?\s?\b\d[\d.,]*\s?[kKmM]?\s+tokens?\b/g, '#'],
]
export const steadyRow = (row: string): string => VOLATILE.reduce((r, [re, to]) => r.replace(re, to), row).trimEnd()

const asks = (seen: Detected): seen is Extract<Detected, { card: DetectedCard }> => 'card' in seen

/**
 * The words that make a question the one it is; undefined when nothing is asked. A closed list is its title, text and options,
 * wherever its cursor is (and whatever runs under it); a view is every row it shows, the marked one included, but for what moves by itself.
 */
export function contentOf(seen: Detected, view?: ScreenView): string | undefined {
  const shown = asks(seen) ? seen.card.view : view
  if (shown) return JSON.stringify(['view', ...shown.rows.map(steadyRow)])
  if (!asks(seen)) return undefined
  const { title, text, options } = seen.card
  return JSON.stringify([seen.state, title, text.replace(/^(\s*)[❯›>](?=\s)/gm, '$1 '), options.map((o) => [o.id, o.label])])
}

/** How long an answered question may take to leave the screen; the same one there after that is asked again. */
export const ANSWERED_MS = 1500

/**
 * Names the question on the screen: the same name while it stays, another when its content changes, when it left and came back,
 * or when it is still there well after its answer was typed. Names are never repeated, not even by the next daemon.
 */
export class AskIdentity {
  private readonly salt = randomBytes(4).toString('hex')
  private n = 0
  private content?: string
  private answeredAt?: number

  see(content: string | undefined, now: number): string | undefined {
    if (content === undefined) { this.content = undefined; this.answeredAt = undefined; return undefined }
    if (content !== this.content || (this.answeredAt !== undefined && now - this.answeredAt >= ANSWERED_MS)) {
      this.n++
      this.content = content
      this.answeredAt = undefined
    }
    return `${this.salt}-${this.n}`
  }

  /** An answer was typed to the question seen last. */
  answered(now: number): void { this.answeredAt = now }
  /** The question seen last has its answer on the way: a second one would fall on what comes after it. */
  get settling(): boolean { return this.answeredAt !== undefined }
}

// ---- when to read again --------------------------------------------------------------------------------------------------------------

/** The screen is read this long after its output stopped... */
export const SETTLE_MS = 150
/** ...and, while it does not stop, this often... */
export const FLOW_MS = 500
/** ...or this often when the read has to rebuild the whole terminal (more chats with output than terminals kept). */
export const REBUILD_MS = 5000

/** Turns the output of a screen into readings. With no output there is no timer. */
export class OutputPace {
  private timer: unknown = undefined
  private first = 0
  private last = 0
  private ranAt = Number.NEGATIVE_INFINITY
  private readonly clock: DirectClock
  private readonly run: () => void
  private readonly costly: () => boolean

  constructor(clock: DirectClock, run: () => void, costly: () => boolean = () => false) {
    this.clock = clock
    this.run = run
    this.costly = costly
  }

  output(): void {
    this.last = this.clock.now()
    if (this.timer !== undefined) return
    this.first = this.last
    this.timer = this.clock.set(this.fire, SETTLE_MS)
  }

  private readonly fire = (): void => {
    this.timer = undefined
    const now = this.clock.now()
    const due = Math.max(Math.min(this.last + SETTLE_MS, this.first + FLOW_MS), this.costly() ? this.ranAt + REBUILD_MS : 0)
    if (now < due) { this.timer = this.clock.set(this.fire, due - now); return }
    this.ranAt = now
    this.run()
  }

  dispose(): void {
    if (this.timer !== undefined) this.clock.clear(this.timer)
    this.timer = undefined
  }
}

// ---- a screen nobody knows ---------------------------------------------------------------------------------------------------------------

/** How long the screen has to stay unknown before it is shown, and how long a session has from its start (or the end of a turn). */
export const UNKNOWN_MS = 1000
export const START_MS = 5000
/** A pane smaller than this lays its rows out in ways nobody reads right. */
export const UNKNOWN_MIN_COLS = 40
export const UNKNOWN_MIN_ROWS = 10
/** The rows shown when the conductor does not say which ones differ. */
export const UNKNOWN_ROWS = 24
/** A conductor region with fewer rows than this (with something on them) is replaced by the last rows of the screen. */
export const UNKNOWN_REGION_MIN = 6

/** The rows to show: the conductor's region, else the last ones with something on them. */
export function viewOfUnknown(region: readonly string[] | undefined, shown: Pick<ScreenText, 'screen' | 'rowText'>): ScreenView {
  // A region of a few rows (a lone footer) is not the screen: the last rows of the screen contain it and give the context.
  if (region && region.filter((r) => r.trim() !== '').length < UNKNOWN_REGION_MIN) region = undefined
  const all = (region ?? shown.rowText ?? shown.screen).map((r) => r.trimEnd())
  let end = all.length
  while (end > 0 && all[end - 1] === '') end--
  let start = Math.max(0, end - (region ? UNKNOWN_ROWS * 2 : UNKNOWN_ROWS))
  while (start < end && all[start] === '') start++
  return { rows: all.slice(start, end), keys: [] }
}

/**
 * The safety net: a screen that is neither the conversation nor a question known is shown as it is. Never on one reading: it has to
 * stay so for `UNKNOWN_MS` at one size, and never in a turn (but when the agent itself said it waits), on a blank screen, in a pane
 * too small, in the first seconds of a session, or when no live process is there.
 */
export class UnknownWatch {
  private since?: number
  private size = ''
  private heldUntil = 0

  /** Something the person submitted was typed just now: the agent may be closing or redrawing, so an unknown screen waits `START_MS`. */
  hold(now: number): void { this.heldUntil = now + START_MS }

  /** `show` now, look again in `waitMs`, or nothing (`no`). */
  see(now: number, seen: Detected, slot: SlotState | undefined, shown: ScreenText | undefined): 'show' | 'no' | { waitMs: number } {
    const off = seen.state !== 'unknown' || !slot || !slotIsLive(slot) || slot.status === 'starting' || !shown
      || (slot.turn === 'busy' && slot.attention !== 'waiting' && slot.attentionFor?.value !== 'waiting')
      || shown.cols < UNKNOWN_MIN_COLS || shown.rows < UNKNOWN_MIN_ROWS || shown.screen.every((r) => r.trim() === '')
    if (off) { this.since = undefined; if (!slot || !slotIsLive(slot)) this.heldUntil = 0; return 'no' }
    const size = `${shown.cols}x${shown.rows}`
    if (this.since === undefined || size !== this.size) { this.since = now; this.size = size }
    const started = slot.turn === 'busy' || !slot.idleSince ? Number.NaN : Date.parse(slot.idleSince)
    const due = Math.max(this.since + UNKNOWN_MS, Number.isNaN(started) ? 0 : started + START_MS, this.heldUntil)
    return now >= due ? 'show' : { waitMs: due - now }
  }
}

// ---- the keys the person sends ----------------------------------------------------------------------------------------------------------------

export const KEYS_TEXT_MAX = 200
const DIGIT = /^[0-9]$/

/** What `direct.keys` types: a key of the contract's, a digit, or a short text of one line. Undefined: none of them. */
export function keyInput(key: unknown, text: unknown): { key: (typeof VIEW_KEYS)[number] } | { text: string } | undefined {
  if ((key === undefined) === (text === undefined)) return undefined
  if (text !== undefined) {
    return typeof text === 'string' && text !== '' && text.length <= KEYS_TEXT_MAX && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text) ? { text } : undefined
  }
  if (typeof key !== 'string') return undefined
  if (DIGIT.test(key)) return { text: key }
  return (VIEW_KEYS as readonly string[]).includes(key) ? { key: key as (typeof VIEW_KEYS)[number] } : undefined
}
