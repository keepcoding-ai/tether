// The device's half of a family of the screen afar (src/remote/afar/kinds.ts says what a family is). The app's renderer runs
// here as it runs on the PC and asks `window.tether` for things; a family turns the asks that are its own into the lines it
// has, and what the house tells back into the events the renderer knows. An ask with no line never gets here (./api.ts).
import type { Event as DaemonEvent, Reply } from '../../../../src/daemon/protocol.ts'
import type { AFAR_EVT } from '../../../../src/remote/afar/index.ts'
import { holds, reaches } from '../../../../src/remote/afar/digest.ts'
import type { ListStep } from '../../../../src/remote/afar/kinds.ts'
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

/** What a list holds here, and the mark of the house it is as of; no mark: this house gives none. */
export interface Held<T> { at: Map<string, T>; mark?: string | undefined }

/**
 * Things of the house held here: read whole once, then kept by its events, so asking again costs the network nothing. After a
 * time away what was held is brought up to date by its mark, where the house gives one. An event that comes while a read is on its
 * way wins over the page that carries the same thing, unless the mark says the page already had it.
 */
export class Mirror<T> {
  readonly #read: (h: Held<T>) => Promise<void>
  #held: Held<T> = { at: new Map() }
  #ahead: ((h: Held<T>) => void)[] | undefined
  #whole = false
  #flight: Promise<void> | undefined
  /** Counts the times it was lost: a read that began before does not fill what came after. */
  #life = 0

  /** `read` makes of what was held what the house has now. */
  constructor(read: (h: Held<T>) => Promise<void>) { this.#read = read }

  get at(): ReadonlyMap<string, T> { return this.#held.at }
  get whole(): boolean { return this.#whole }

  async all(): Promise<ReadonlyMap<string, T>> {
    if (this.#whole) return this.#held.at
    this.#flight ??= this.#fill().finally(() => { this.#flight = undefined })
    await this.#flight
    return this.#held.at
  }

  async #fill(): Promise<void> {
    for (;;) {
      const life = this.#life
      // A copy: a read cut half way leaves what was held as it was, with its own mark.
      const next: Held<T> = { at: new Map(this.#held.at), mark: this.#held.mark }
      const ahead: ((h: Held<T>) => void)[] = this.#ahead = []
      await this.#read(next)
      if (life !== this.#life) continue
      for (const change of ahead) change(next)
      this.#held = next
      this.#ahead = undefined
      this.#whole = true
      return
    }
  }

  /** Changes what is held, now or as soon as the read on its way ends. `step`: the event that says so. */
  tell(change: (at: Map<string, T>) => void, step: ListStep = {}): void {
    const take = (h: Held<T>): void => {
      if (step.mark !== undefined && holds(h.mark, step.mark)) return
      change(h.at)
      if (!step.more && reaches(h.mark, step.from, step.mark)) h.mark = step.mark
    }
    this.#ahead?.push(take)
    if (this.#whole) take(this.#held)
  }

  /** The same for what a house that gives marks says by them already: only one of before needs it. */
  tellOld(change: (at: Map<string, T>) => void): void {
    const take = (h: Held<T>): void => { if (h.mark === undefined) change(h.at) }
    this.#ahead?.push(take)
    if (this.#whole) take(this.#held)
  }

  /** The house said how one is now; undefined: it is gone. */
  set(id: string, v: T | undefined): void { this.tell((at) => { if (v === undefined) at.delete(id); else at.set(id, v) }) }

  /** What is held may be old. It stays, with its mark, for the next read to start from. */
  lost(): void { this.#life++; this.#whole = false; this.#ahead = undefined }
}

/** One thing alone, read whole each time, under the id ''. */
export const single = <T>(read: () => Promise<T>): Mirror<T> => new Mirror<T>(async (h) => { h.at = new Map([['', await read()]]) })

/**
 * A list of the house: whole by its pages, or what changed since the mark held (src/remote/afar/kinds.ts ListSource). `also` takes
 * what else a page brings, before the next is asked; `end`: this is the last of what changed. False from it: what is held does not
 * fit what came, and the whole is read.
 */
export function listed<T>(wire: AfarWire, op: OpName, name: string, idOf: (r: T) => string, o: { body?: AskBody; also?(page: Record<string, unknown>, h: Held<T>, end: boolean): boolean | void } = {}): Mirror<T> {
  return new Mirror<T>(async (h) => {
    let since = h.mark, after: string | undefined, first = true
    for (let i = 0; i < PAGES_MAX; i++) {
      let page: Record<string, unknown>
      try { page = await wire.call(op, { ...o.body, ...(since !== undefined ? { since } : after !== undefined ? { after } : {}) }) } catch (e) {
        // The house went back to a version that knows no marks.
        if (since === undefined || !(e instanceof Refused) || e.code !== 'bad-request') throw e
        since = undefined
        continue
      }
      const rows = page[name] as T[]
      if (since !== undefined && Array.isArray(page.gone)) {
        const end = page.more !== true || page.mark === since
        for (const id of page.gone as string[]) h.at.delete(id)
        for (const r of rows) h.at.set(idOf(r), r)
        h.mark = since = page.mark as string
        if (o.also?.(page, h, end) === false) { since = undefined; continue }
        if (end) return
        continue
      }
      if (first) { h.at.clear(); h.mark = page.mark as string | undefined; first = false; since = undefined }
      for (const r of rows) h.at.set(idOf(r), r)
      o.also?.(page, h, false)
      const last = rows.length > 0 ? idOf(rows[rows.length - 1]!) : undefined
      if (page.more !== true || last === undefined || last === after) return
      after = last
    }
  })
}
