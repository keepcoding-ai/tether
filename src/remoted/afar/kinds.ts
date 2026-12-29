// The portal's half of a family of the screen afar (src/remote/afar/kinds.ts says what a family is). The gate already ran when
// a family is asked: the line exists, the device holds its scope, the presence allows it, the body has only the line's keys.
// A family checks the values, asks tetherd by the paths of ./../acts.ts, ./../reads.ts and ./../writes.ts (each checks the
// reach again), and answers with what the projector of the line takes. It builds no body and holds no session.
import { AFAR_EVT, type AfarOp } from '../../remote/afar/index.ts'
import { PAGE_CHARS, type ListSource, type ListStep } from '../../remote/afar/kinds.ts'
import type { ErrorCode, ResultSource } from '../../remote/projection.ts'
import { RES_STATUS, type ResStatus } from '../../remote/index.ts'
import type { SlotState } from '../../daemon/protocol.ts'
import { ActError, type PipeActs } from '../acts.ts'
import { ReadError, type PipeReads } from '../reads.ts'
import { WriteError, type PipeWrites } from '../writes.ts'

export type AfarEvtLine = (typeof AFAR_EVT)[keyof typeof AFAR_EVT]
export type AfarEvtName = AfarEvtLine['name']

/** What a family may use of the portal. */
export interface AfarHouse {
  readonly acts?: PipeActs | undefined
  readonly reads?: PipeReads | undefined
  readonly writes?: PipeWrites | undefined
  /** Every slot as the pipe last gave it. */
  slots(): Iterable<SlotState>
  /** The extensions tetherd activated, those the catalog of the remote names. */
  readonly extensions: readonly string[]
  /** The person's home folder, to leave it out of the texts. */
  readonly home: string | undefined
  /** The portal takes a paired device's requests in a line and refuses none for their number: the device is told, and stops counting. */
  readonly queues?: boolean
  now(): number
  log(msg: string): void
}

/** An answer: what the line's projector takes, or a refusal. `follow`: the events the session gets from now on. */
export type AfarAnswer =
  | { ok: true; src: unknown; follow?: readonly AfarEvtName[]; target?: string }
  | { ok: false; status: ResStatus; code: ErrorCode; target?: string }

/** One event that is due, for every session that follows it. */
export interface AfarDue {
  line: AfarEvtLine
  src: unknown
  /** Of an event told in more than one way: whether a device of these scopes gets this one. The scope of the line is asked besides. */
  only?(scopes: readonly string[]): boolean
}

/** Something tetherd said, as the portal's client gives it. */
export type AfarNews =
  | { t: 'slot'; slotId: string }
  | { t: 'desks'; map: unknown }
  | { t: 'object'; ext: string; kind: string; id: string; key: string; value?: unknown }
  | { t: 'pause'; batch: unknown }
  | { t: 'proc'; name: string; proc?: unknown }
  | { t: 'ext-event'; ext: string; name: string; payload: unknown }

export interface AfarFamily {
  /**
   * One request of a line of this family. `barred` says, right before an act leaves, that the device was shut meanwhile.
   * What it throws of the three paths is answered by `refusal`. `scopes`: what the device holds, for a line that shows more to who may see more.
   * `device`: who asks, for what is counted by device.
   */
  serve(op: AfarOp, body: Record<string, unknown>, barred: () => boolean, scopes: readonly string[], device: string): Promise<AfarAnswer>
  /** Never reads nor sends: it marks what is no longer as last told. */
  news(n: AfarNews): void
  /** At the portal's tick, unless the relay is congested: what is due among the events some session follows. */
  take(nowMs: number, followed: (name: AfarEvtName) => boolean): AfarDue[]
}

export const answer = <K extends AfarOp>(_op: K, src: ResultSource<K>, more: { follow?: readonly AfarEvtName[]; target?: string } = {}): AfarAnswer => ({ ok: true, src, ...more })
export const refused = (status: ResStatus, code: ErrorCode, target?: string): AfarAnswer => ({ ok: false, status, code, ...(target !== undefined ? { target } : {}) })
export const badRequest = (): AfarAnswer => refused(RES_STATUS.badRequest, 'bad-request')
export const notImplemented = (): AfarAnswer => refused(RES_STATUS.failed, 'not-implemented')

/**
 * What a path of the portal refused, as the device is told it; anything else is a fault and goes on. A pipe that failed is
 * `unsure`; ../house.ts knows whether the act had left, and says `failed` of one that had not, or of a read.
 */
export function refusal(e: unknown): AfarAnswer {
  if (!(e instanceof ActError || e instanceof ReadError || e instanceof WriteError)) throw e
  if (e.why === 'limit') return refused(RES_STATUS.limit, 'busy')
  if (e.why === 'timeout') return refused(RES_STATUS.failed, 'timeout')
  if (e.why === 'refused' && (e.code === 'unknown-slot' || e.code === 'unknown-desk')) return refused(RES_STATUS.notFound, e.code as ErrorCode)
  if (e.why === 'refused' && e.code === 'unknown-request') return refused(RES_STATUS.failed, 'extension-off')
  return refused(RES_STATUS.failed, e.why === 'failed' ? 'unsure' : 'failed')
}

/** A family with no line of its own yet. */
export const emptyFamily = (): AfarFamily => ({ serve: async () => notImplemented(), news: () => {}, take: () => [] })

/**
 * Many things told by what changed. Each has a key made of what a device sees of it; `take` gives the marked ones whose key
 * is not the one last told, so a change that no device could see sends nothing. The cost goes with what was marked, never with
 * how many there are.
 */
export class Changes<T> {
  readonly #told = new Map<string, string>()
  readonly #marked = new Set<string>()

  mark(id: string): void { this.#marked.add(id) }

  /**
   * Somebody read the things as they are now. What is marked was read before it was told: were it to go back to what was
   * last told, nobody would tell that reader; so what was told of it is forgotten, and the next `take` tells it whatever it is.
   */
  read(): void { for (const id of this.#marked) this.#told.delete(id) }

  /** Nobody follows: nothing is kept, and who comes next reads first. */
  forget(): void { this.#told.clear(); this.#marked.clear() }

  /** The marked things that are not as last told, and those that are gone. */
  take(at: (id: string) => T | undefined): { changed: T[]; gone: string[] } {
    const changed: T[] = [], gone: string[] = []
    for (const id of this.#marked) {
      const now = at(id)
      if (now === undefined) { gone.push(id); this.#told.delete(id); continue }
      const key = JSON.stringify(now)
      if (this.#told.get(id) === key) continue
      this.#told.set(id, key)
      changed.push(now)
    }
    this.#marked.clear()
    return { changed, gone }
  }

  /** Something is marked: `take` has work. */
  get pending(): boolean { return this.#marked.size > 0 }
}

/** What a read of a list is answered with: what changed since the mark it names, or the rows all, for the projector to page. */
export function listAnswer<T>(l: { rows(): T[]; readonly mark: string; changes(at: unknown, max: number): ({ mark: string; rows: T[]; gone: string[]; more?: true }) | undefined }, body: Record<string, unknown>): ListSource & { rows: T[] } {
  const got = body.since === undefined ? undefined : l.changes(body.since, PAGE_CHARS)
  return got ? { rows: got.rows, news: got } : { rows: l.rows(), mark: l.mark, after: body.since === undefined ? body.after as string | undefined : undefined }
}

/** The events of one change of a list, each a part of it: only the last one brings a device to the mark. */
export const steps = <S extends object>(srcs: readonly S[], n: { from: string; mark: string }): (S & ListStep)[] => srcs.map((s, i) => ({ ...s, from: n.from, mark: n.mark, ...(i < srcs.length - 1 ? { more: true as const } : {}) }))

/** `rows` in parts that each fit an event of the screen afar. */
export function parts<T>(rows: readonly T[], max: number): T[][] {
  const out: T[][] = []
  let size = Infinity
  for (const row of rows) {
    const n = JSON.stringify(row).length + 1
    if (size + n > max) { out.push([]); size = 0 }
    out[out.length - 1]!.push(row)
    size += n
  }
  return out
}
