// The portal's reads of tetherd's extensions (step 3.4a; PIPE_REACH class `ext-read`): the ONE place of src/remoted/ that
// sends `ext-request`, and it sends only a pair of EXT_READS (src/remoted/gate.ts), chosen by the op the gate already let
// through. The device never names an extension or a request; the arguments are built by the house from the strict body
// of the op's line, never copied whole. What tetherd answers goes back as unknown JSON, to the op's projector.
//
// Ceilings: at most `max` reads in flight for the whole portal (all devices), each answered within `timeoutMs` of being
// sent; a read over the first waits its turn (Slots), one over the second is given up (tetherd may still answer it; the
// answer is dropped).
import { EXT_READS, type ExtReadOp } from './gate.ts'

/** Reads in flight through the pipe, every device together. */
export const PIPE_READS_MAX = 8
/** How long a read may take before the device is answered `failed`. */
export const PIPE_READ_TIMEOUT_MS = 10_000

/**
 * A few places taken at once, the rest in line: first come, first served, a freed place going straight to the oldest that
 * waits. The line has no ceiling of its own: the house starts at most 16 reads at a time (./queue.ts READ_WINDOW), so no more
 * than that ever wait here. A wait has an end: `false` after `waitMs` with no place.
 */
export class Slots {
  readonly #max: number
  #taken = 0
  readonly #line: (() => void)[] = []

  constructor(max: number) { this.#max = max }

  /** A place now, without waiting. While anyone waits every place is taken, so nobody is passed. */
  tryTake(): boolean {
    if (this.#taken >= this.#max) return false
    this.#taken++
    return true
  }

  /** A place in turn. True: it is the caller's until `free`. */
  take(waitMs: number): Promise<boolean> {
    if (this.tryTake()) return Promise.resolve(true)
    return new Promise((resolve) => {
      const mine = (): void => { clearTimeout(timer); resolve(true) }
      const timer = setTimeout(() => { this.#line.splice(this.#line.indexOf(mine), 1); resolve(false) }, waitMs)
      this.#line.push(mine)
    })
  }

  free(): void {
    const next = this.#line.shift()
    if (next) next()
    else this.#taken--
  }
}

/** Why a read did not come back: over the ceiling, too slow, tetherd refused it with a code (`unknown-channel`…), or the pipe failed. */
export class ReadError extends Error {
  readonly why: 'limit' | 'timeout' | 'refused' | 'failed'
  readonly code: string | undefined
  constructor(why: ReadError['why'], code?: string) {
    super(code ? `${why}: ${code}` : why)
    this.why = why
    this.code = code
  }
}

/** The pipe request this module sends: exactly an `ext-request` (a DaemonClient's `request` fits). */
export type ExtRequestFn = (body: { t: 'ext-request'; ext: string; name: string; args: Record<string, unknown> }) => Promise<{ result?: unknown }>

export interface PipeReads {
  /** The answer of the pair of `op`, or a ReadError. */
  read(op: ExtReadOp, args: Record<string, unknown>): Promise<unknown>
}

/** How long a shared answer serves before it is asked again even without a notice (the person's "seen" sends none). */
export const SHARED_READ_TTL_MS = 2_000

/**
 * One read that serves every device (RR3 gate M-1: `channels.marks` takes no argument, so its answer is the same for all):
 * at most ONE request at tetherd at a time, and its answer kept for `ttlMs`, until `invalidate` (a `channels` event of
 * tetherd). A request that starts after an invalidation never joins the read started before it (that answer may predate the
 * change); it waits for that read to settle and asks again, so tetherd still sees one at a time. Memory: one answer.
 */
export class SharedRead<T> {
  readonly #fetch: () => Promise<T>
  readonly #ttlMs: number
  readonly #now: () => number
  #gen = 0
  #cache: { gen: number; at: number; value: T } | undefined
  #flight: { gen: number; value: Promise<T> } | undefined
  /** The last read sent, settled or not: the next one goes after it. */
  #last: Promise<unknown> = Promise.resolve()

  constructor(fetch: () => Promise<T>, o: { ttlMs?: number; now?: () => number } = {}) {
    this.#fetch = fetch
    this.#ttlMs = o.ttlMs ?? SHARED_READ_TTL_MS
    this.#now = o.now ?? Date.now
  }

  get(): Promise<T> {
    const gen = this.#gen
    const c = this.#cache
    if (c && c.gen === gen && this.#now() - c.at < this.#ttlMs) return Promise.resolve(c.value)
    if (this.#flight?.gen === gen) return this.#flight.value
    const settle = (): void => { if (this.#flight === flight) this.#flight = undefined }
    const value = this.#last.then(() => this.#ask(gen), () => this.#ask(gen))
    const flight = { gen, value }
    this.#flight = flight
    this.#last = value
    value.then(settle, settle)
    return value
  }

  async #ask(gen: number): Promise<T> {
    const at = this.#now()
    const value = await this.#fetch()
    if (this.#gen === gen) this.#cache = { gen, at, value }
    return value
  }

  /** What it served may have changed: the next `get` asks tetherd again. */
  invalidate(): void {
    this.#gen++
    this.#cache = undefined
  }
}

export function pipeReads(request: ExtRequestFn, o: { max?: number; timeoutMs?: number } = {}): PipeReads {
  const max = o.max ?? PIPE_READS_MAX
  const timeoutMs = o.timeoutMs ?? PIPE_READ_TIMEOUT_MS
  const slots = new Slots(max)
  return {
    async read(op, args) {
      const pair = Object.hasOwn(EXT_READS, op) ? EXT_READS[op] : undefined
      if (!pair) throw new ReadError('refused', 'no-pair')
      if (!slots.tryTake() && !(await slots.take(timeoutMs))) throw new ReadError('timeout')
      let timer: ReturnType<typeof setTimeout> | undefined
      // The slot is held until tetherd answers, not until the device is: a read given up still costs tetherd until then.
      const asked = request({ t: 'ext-request', ext: pair.ext, name: pair.name, args })
      const release = (): void => { slots.free() }
      asked.then(release, release)
      try {
        const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ReadError('timeout')), timeoutMs) })
        const reply = await Promise.race([asked, late])
        return reply.result
      } catch (e) {
        if (e instanceof ReadError) throw e
        const code = (e as { code?: unknown }).code
        throw typeof code === 'string' ? new ReadError('refused', code) : new ReadError('failed')
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
