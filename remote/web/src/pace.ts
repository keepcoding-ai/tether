// The pace of this device's requests, below what a house of before takes from one device (120 requests and 30
// gestures in a sliding minute, all its sessions together; 16 at once a session; 6 handshakes a minute per ticket). Over those the
// house refuses, and closes the session of a device that insists: so nothing leaves here that would pass them.
//   - Three ranks: what the person does (and who needs her), what the screen in front of her reads, and the rest. The rest has a small share of its own
//     and never takes the last requests of the minute: those are always there for the other two.
//   - The house counts per device, so the count is kept in the browser's storage: a reload, another tab and a new session go on
//     from it. Without storage it is this page's alone.
//   - A house that puts the requests in a line of its own, by what matters, says so in its digest (`queues`): then nothing is counted
//     here, only how many are on their way. Until it says so, and again after a refusal for the limit, it is taken for one of before.
// Keys typed and chunks of files have limits of their own at the house: they do not come here (./live.ts).
// Pure: the clock, the timer and the storage are given.

export const PACE = {
  /** A little over the house's minute: what left in one minute may arrive in less. */
  windowMs: 62_000,
  /** Requests a minute: all of them; the reads (the acts of the person keep the difference). */
  all: 100, reads: 90,
  /** The rest: at most this many a minute, and none once the minute has this many of any rank. */
  rest: 25, restUnder: 70,
  gestures: 26,
  inFlight: 8, restInFlight: 2,
  /** With a house that queues; under the 16 at once of a session, with room for the keys and the chunks. */
  queuedInFlight: 12, queuedRestInFlight: 6,
  /** Handshakes a minute. */
  dials: 5,
  /** After a refusal for the limit nothing leaves for this long, doubled while it goes on. */
  holdMs: 10_000, holdMaxMs: 60_000,
  /** After the house closed the session for the limit: its minute is over by then. */
  closedMs: 65_000,
} as const

export type Rank = 'act' | 'screen' | 'rest'
const RANKS: readonly Rank[] = ['act', 'screen', 'rest']

/** The part of `localStorage` this uses. */
export interface PaceStore { getItem(key: string): string | null; setItem(key: string, value: string): void }
export interface PaceDeps { store?: PaceStore | undefined; now?: () => number; setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (t: unknown) => void }

/** The instants of the last minute: requests, of those the rest's, gestures, handshakes; and until when the house said to wait. */
interface Book { all: number[]; rest: number[]; gestures: number[]; dials: number[]; until: number }
const LISTS = ['all', 'rest', 'gestures', 'dials'] as const

interface Turn { rank: Rank; gesture: boolean; alive(): boolean; go(taken: boolean): void }

export class Pace {
  readonly #key: string
  readonly #store: PaceStore | undefined
  readonly #now: () => number
  readonly #setTimer: (fn: () => void, ms: number) => unknown
  readonly #clearTimer: (t: unknown) => void
  #book: Book = { all: [], rest: [], gestures: [], dials: [], until: 0 }
  readonly #waiting: Turn[] = []
  #flying = 0
  #restFlying = 0
  #heldUntil = 0
  #holdMs: number = PACE.holdMs
  /** The last answer was a refusal for the limit: one request at a time until one passes. */
  #refused = false
  /** The house keeps the line itself. */
  #queued = false
  #timer: unknown

  constructor(house: string, d: PaceDeps = {}) {
    this.#key = `tether.remote.v1.${house}.pace`
    this.#store = d.store
    this.#now = d.now ?? Date.now
    this.#setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.#clearTimer = d.clearTimer ?? ((t) => { clearTimeout(t as ReturnType<typeof setTimeout>) })
  }

  /** Waits for its turn. False: `alive` is over, and it does not go. Each true is ended by `done`. */
  turn(o: { rank: Rank; gesture?: boolean; alive?: () => boolean }): Promise<boolean> {
    return new Promise((go) => {
      this.#waiting.push({ rank: o.rank, gesture: o.gesture === true, alive: o.alive ?? (() => true), go })
      this.wake()
    })
  }

  /** The answer came (or never will). `refused`: the house said it was one too many. */
  done(rank: Rank, refused: boolean): void {
    this.#flying--
    if (rank === 'rest') this.#restFlying--
    if (refused) {
      this.#queued = false
      // Those that were together with it are refused with it: one wait for all.
      if (this.#heldUntil <= this.#now()) {
        this.#heldUntil = this.#now() + this.#holdMs
        this.#holdMs = Math.min(PACE.holdMaxMs, this.#holdMs * 2)
      }
      this.#refused = true
    } else if (this.#heldUntil <= this.#now()) { this.#refused = false; this.#holdMs = PACE.holdMs }
    this.wake()
  }

  get queues(): boolean { return this.#queued }

  /** Whether the house itself puts the requests in line. */
  queued(on: boolean): void {
    if (on === this.#queued) return
    this.#queued = on
    this.wake()
  }

  /** Looks at who waits again: a session ended, an answer came, time passed. */
  wake(): void {
    if (this.#timer !== undefined) { this.#clearTimer(this.#timer); this.#timer = undefined }
    for (let i = this.#waiting.length - 1; i >= 0; i--) if (!this.#waiting[i]!.alive()) this.#waiting.splice(i, 1)[0]!.go(false)
    while (this.#waiting.length > 0) {
      const now = this.#now(), book = this.#read(now)
      let next: Turn | undefined, soonest = Infinity
      for (const rank of RANKS) {
        // The rest goes only when nobody else waits.
        if (rank === 'rest' && this.#waiting.some((t) => t.rank !== 'rest')) break
        for (const t of this.#waiting) {
          if (t.rank !== rank) continue
          const wait = this.#wait(t, book, now)
          if (wait <= 0) { next = t; break }
          soonest = Math.min(soonest, wait)
        }
        if (next) break
      }
      if (!next) {
        if (soonest < Infinity) this.#timer = this.#setTimer(() => { this.#timer = undefined; this.wake() }, soonest)
        return
      }
      this.#waiting.splice(this.#waiting.indexOf(next), 1)
      book.all.push(now)
      if (next.rank === 'rest') { book.rest.push(now); this.#restFlying++ }
      if (next.gesture) book.gestures.push(now)
      this.#flying++
      this.#write(book)
      next.go(true)
    }
  }

  /** How long until a handshake may leave: the house's own word (`closed`), and the handshakes of the last minute. */
  dialWait(): number {
    const now = this.#now(), book = this.#read(now)
    return Math.max(0, book.until - now, room(book.dials, PACE.dials, now))
  }

  /** The house said to wait (`closed`), and it is not over. */
  get closedFor(): number { return Math.max(0, this.#read(this.#now()).until - this.#now()) }

  /** A handshake leaves now. */
  dialled(): void { const now = this.#now(), book = this.#read(now); book.dials.push(now); this.#write(book) }

  /** The house closed the session for the limit. */
  closed(): void { const now = this.#now(), book = this.#read(now); book.until = now + PACE.closedMs; this.#write(book) }

  /** Milliseconds until `t` may go; Infinity: once an answer comes. */
  #wait(t: Turn, book: Book, now: number): number {
    const q = this.#queued
    if (this.#flying >= (this.#refused ? 1 : q ? PACE.queuedInFlight : PACE.inFlight) || (t.rank === 'rest' && this.#restFlying >= (q ? PACE.queuedRestInFlight : PACE.restInFlight))) return Infinity
    if (q) return this.#heldUntil - now
    return Math.max(
      this.#heldUntil - now,
      room(book.all, t.rank === 'act' ? PACE.all : t.rank === 'screen' ? PACE.reads : PACE.restUnder, now),
      t.rank === 'rest' ? room(book.rest, PACE.rest, now) : 0,
      t.gesture ? room(book.gestures, PACE.gestures, now) : 0,
    )
  }

  #read(now: number): Book {
    try {
      const v = JSON.parse(this.#store?.getItem(this.#key) ?? 'null') as Partial<Record<keyof Book, unknown>> | null
      if (v !== null && typeof v === 'object') {
        for (const l of LISTS) this.#book[l] = Array.isArray(v[l]) ? (v[l] as unknown[]).filter((n): n is number => typeof n === 'number') : []
        this.#book.until = typeof v.until === 'number' ? v.until : 0
      }
    } catch { /* no storage, or not ours: what this page holds */ }
    // An instant ahead of now is of a clock that was put back.
    for (const l of LISTS) this.#book[l] = this.#book[l].filter((at) => at <= now && now - at < PACE.windowMs)
    if (this.#book.until > now + PACE.closedMs) this.#book.until = 0
    return this.#book
  }

  #write(book: Book): void {
    this.#book = book
    try { this.#store?.setItem(this.#key, JSON.stringify(book)) } catch { /* this page's alone */ }
  }
}

/** Milliseconds until one more fits in `max` a minute; 0: now. */
function room(list: readonly number[], max: number, now: number): number {
  return list.length < max ? 0 : Math.max(1, list[list.length - max]! + PACE.windowMs - now)
}

const paces = new Map<string, Pace>()
/** The pace of this page with a house. */
export function paceOf(house: string): Pace {
  let p = paces.get(house)
  if (!p) {
    let store: PaceStore | undefined
    try { store = globalThis.localStorage } catch { /* storage is off */ }
    paces.set(house, p = new Pace(house, { store }))
  }
  return p
}
