// The device's half of a family of the screen afar (src/remote/afar/kinds.ts says what a family is). The app's renderer runs
// here as it runs on the PC and asks `window.tether` for things; a family turns the asks that are its own into the lines it
// has, and what the house tells back into the events the renderer knows. An ask with no line never gets here (./api.ts).
import type { Event as DaemonEvent, Reply } from '../../../../src/daemon/protocol.ts'
import type { AFAR_EVT } from '../../../../src/remote/afar/index.ts'
import type { OpName } from '../../../../src/remote/scopes.ts'
import type { TetherApi } from '../../../../app/shared/api.ts'

export type AfarEvtName = (typeof AFAR_EVT)[keyof typeof AFAR_EVT]['name']
export type OkBody = Omit<Extract<Reply, { t: 'ok' }>, 't' | 'id'>
export type AskBody = Readonly<Record<string, unknown>>

/** The house refused, or could not be reached: `code` is its word (src/remote/projection.ts ERROR_CODES). */
export class Refused extends Error {
  readonly code: string
  /** Why, in the person's words; absent: only that the house refused. */
  readonly words: string | undefined
  constructor(code: string, words?: string) { super(code); this.name = 'Refused'; this.code = code; this.words = words }
}
/** The session is gone, or locked: what asked asks again when it is back. */
export class Away extends Error { constructor() { super('away'); this.name = 'Away' } }

/** What a family may use. */
export interface AfarWire {
  /**
   * One request of a line of a family, or one read of any other line: the body of the answer. Throws Refused or Away. The same
   * read asked while one is on its way is that one, unless the house told something since it left.
   */
  call(op: OpName, body?: AskBody): Promise<Record<string, unknown>>
  /**
   * One act of the person's, of any line of the table: one actId until its answer (sent again when the session falls), with the
   * proof its line asks (this device's biometrics). Resolves once the house did it; throws Refused with the house's word.
   */
  act(op: OpName, body?: AskBody): Promise<Record<string, unknown>>
  /** Something the renderer hears as an event of tetherd. */
  emit(e: DaemonEvent): void
}

export interface DeviceFamily<A extends Partial<TetherApi> = Partial<TetherApi>> {
  /** The requests of the pipe it answers, by type. */
  readonly requests?: Readonly<Record<string, (body: AskBody) => Promise<OkBody>>>
  /** The requests to an extension it answers, by `<extension>/<request>`: the result. */
  readonly ext?: Readonly<Record<string, (args: AskBody) => Promise<unknown>>>
  /** The house's events of its lines, by name. */
  readonly events?: Readonly<Record<string, (body: Record<string, unknown>) => void>>
  /** The methods of `window.tether` it answers. */
  readonly api?: A
  /** The session went or was locked: what is held here may be old, and is read again when asked. */
  lost?(): void
}

/** The most pages one read takes: a house that never ends its list does not hold the screen. */
const PAGES_MAX = 64

/** Every page of a line, one after the other: each names where the one before ended. */
export async function pages(wire: AfarWire, op: OpName, body: AskBody, take: (page: Record<string, unknown>) => string | undefined): Promise<void> {
  let after: string | undefined
  for (let i = 0; i < PAGES_MAX; i++) {
    const page: Record<string, unknown> = await wire.call(op, { ...body, ...(after !== undefined ? { after } : {}) })
    const last = take(page)
    if (page.more !== true || last === undefined || last === after) return
    after = last
  }
}

/**
 * Things of the house held here: read whole once, then kept by its events, so asking again costs the network nothing. An event
 * that comes while the read is on its way wins over the page that carries the same thing: the house tells again whatever
 * changes after either.
 */
export class Mirror<T> {
  readonly #read: (put: (id: string, v: T) => void) => Promise<void>
  #at = new Map<string, T>()
  #ahead: Map<string, T | undefined> | undefined
  #whole = false
  #flight: Promise<void> | undefined
  /** Counts the times it was lost: a read that began before does not fill what came after. */
  #life = 0

  constructor(read: (put: (id: string, v: T) => void) => Promise<void>) { this.#read = read }

  get at(): ReadonlyMap<string, T> { return this.#at }
  get whole(): boolean { return this.#whole }

  async all(): Promise<ReadonlyMap<string, T>> {
    if (this.#whole) return this.#at
    this.#flight ??= this.#fill().finally(() => { this.#flight = undefined })
    await this.#flight
    return this.#at
  }

  async #fill(): Promise<void> {
    for (;;) {
      const life = this.#life
      const next = new Map<string, T>()
      const ahead = this.#ahead = new Map<string, T | undefined>()
      await this.#read((id, v) => { next.set(id, v) })
      if (life !== this.#life) continue
      for (const [id, v] of ahead) if (v === undefined) next.delete(id); else next.set(id, v)
      this.#at = next
      this.#ahead = undefined
      this.#whole = true
      return
    }
  }

  /** The house said how one is now; undefined: it is gone. */
  set(id: string, v: T | undefined): void {
    this.#ahead?.set(id, v)
    if (!this.#whole) return
    if (v === undefined) this.#at.delete(id); else this.#at.set(id, v)
  }

  lost(): void { this.#life++; this.#whole = false; this.#ahead = undefined }
}
