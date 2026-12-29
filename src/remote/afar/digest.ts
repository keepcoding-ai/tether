// The digest of the house: who needs the person, who stopped, who failed, and what is new by channel and by desk, in one request
// whatever the size of the house. A row exists only for what has something to say, so the quiet ones cost nothing. After it, only
// what changed; and a device that was away gives back its marks and gets what changed meanwhile. The portal's half is
// src/remoted/afar/digest.ts; `DigestView` below is the device's, kept here so the rule of the marks is written once.
//
// Every shape is an allow list: ids, names, counts and times, and the first words of the one call a channel waits an answer to. No
// other speech, no path, no member list.
import { arr, ID_RE, int, iso, name64, opt, rec, said } from '../clean.ts'
import { sanitizeDeclaredName } from '../content.ts'
import type { SlotState } from '../../daemon/protocol.ts'
import type { EvtLine, OpRule } from '../scopes.ts'

export const DIGEST_SCOPES = ['regency:read', 'channels'] as const
export const DIGEST_CODES = { 'digest.read': 0x0d00 } as const
/** What it shows of the agents and the desks is what `regency:read` shows already; the questions an agent has for the person, and its waiting for them, go only to a device that holds `attention`, as in `house.asks`; the channels go only to a device that holds `channels`, as in `chats.list`. */
export const DIGEST_LINES = {
  'digest.read': { scope: 'regency:read', presence: 'unlocked', mutates: false, gesture: false, body: ['agents', 'desks', 'rooms'], pipe: ['ext-request'] },
} as const satisfies { readonly [K in keyof typeof DIGEST_CODES]: OpRule }
export const DIGEST_EVT = {
  digest: { code: 0x0d00, name: 'digest.changed', scope: 'regency:read', presence: 'unlocked' },
  digestRooms: { code: 0x0d01, name: 'digest.rooms.changed', scope: 'channels', presence: 'unlocked' },
} as const satisfies Record<string, EvtLine>
export const DIGEST_READS = { 'digest.read': { ext: 'channels', name: 'marks' } } as const

/** The most of one part of an answer or an event, in characters of its JSON: the first screen on a poor network. The rest is asked for by `next`. */
export const DIGEST_PAGE_CHARS = 16 * 1024
/** The most of a call's first line: what a list shows of it. */
export const DIGEST_CALL_MAX = 160

// ---- the rows

export const DIGEST_STATES = ['waiting', 'error', 'stopped'] as const
export type DigestState = (typeof DIGEST_STATES)[number]
export interface DigestAgent {
  id: string
  name: string
  kind: string
  state: DigestState
  since: string
  desk?: string
  /** The questions of its own that wait for the person. */
  asks?: number
  /** Of an `error`: what failed; `interrupted` when it went down with nobody ending it. */
  code?: string
}
export interface DigestDesk { id: string; name: string; waiting?: number; error?: number; stopped?: number }
export interface DigestRoom { id: string; name: string; unread?: number; toMe?: number; asks?: number; owed?: number; why?: string; text?: string; broadcast?: true }
export interface DigestRows { agents: DigestAgent; desks: DigestDesk; rooms: DigestRoom }
export type DigestPartName = keyof DigestRows
export const DIGEST_PARTS = ['agents', 'desks', 'rooms'] as const satisfies readonly DigestPartName[]

const KIND_RE = /^[a-z][a-z0-9-]{0,31}$/
const WHY_RE = /^[a-z][a-z-]{0,31}$/
const some = (v: unknown): number | undefined => int(v, 1)

/** The row of an agent, or undefined for one with nothing to say. `seen`: when it was first seen so, for a slot that gives no time. */
export function digestAgent(slot: SlotState, asks: number, seen: string, home: string | undefined): DigestAgent | undefined {
  if (!ID_RE.test(slot.slotId) || !KIND_RE.test(slot.kind)) return undefined
  // Down with the intent to run: nobody ended it nor put it to sleep.
  const fell = slot.status === 'exited' && slot.want === 'run'
  const state: DigestState | undefined = slot.attention === 'waiting' || asks > 0 ? 'waiting' : slot.status === 'error' || fell ? 'error' : slot.attention === 'done' ? 'stopped' : undefined
  if (!state) return undefined
  const desk = rec(slot.desk).id, code = fell ? 'interrupted' : rec(slot.error).code
  return opt<DigestAgent>({
    id: slot.slotId, name: said(slot.name, 64, home) || said(slot.title, 64, home) || slot.kind, kind: slot.kind, state,
    since: (state === 'error' ? iso(slot.endedAt) : iso(slot.idleSince)) ?? seen,
  }, {
    desk: typeof desk === 'string' && ID_RE.test(desk) ? desk : undefined, asks: some(asks),
    code: state === 'error' ? (typeof code === 'string' && ID_RE.test(code) ? code : 'internal') : undefined,
  })
}

/** The rows of the channels with something new, from the marks of tetherd (extensions/channels/daemon/marks.ts), all of them. */
export function digestRooms(marks: unknown): DigestRoom[] {
  return arr(rec(marks).channels, Infinity).flatMap((v): DigestRoom[] => {
    const m = rec(v), id = m.channel
    const row = { unread: some(m.unread), toMe: some(m.toMe), asks: some(m.asks), owed: some(m.owed) }
    if (typeof id !== 'string' || !ID_RE.test(id) || Object.values(row).every((n) => n === undefined)) return []
    const { why, text } = rec(m.firstCall)
    const call = typeof why === 'string' && WHY_RE.test(why) ? why : undefined
    return [opt<DigestRoom>({ id, name: name64(m.name) }, { ...row, why: call, text: call && typeof text === 'string' ? sanitizeDeclaredName(text).slice(0, DIGEST_CALL_MAX) || undefined : undefined, broadcast: m.kind === 'broadcast' ? true : undefined })]
  })
}
/** A channel that calls the person, and not only has news. */
export const roomCalls = (r: DigestRoom): boolean => (r.toMe ?? 0) + (r.asks ?? 0) + (r.owed ?? 0) > 0

// ---- the parts of an answer and of an event

export type DigestTotals = Readonly<Record<string, number>>
export interface DigestPage<T> {
  mark: string
  rows: readonly T[]
  totals: DigestTotals
  /** It replaces what the device had. */
  whole?: true
  /** It adds to it, and is not newer than the mark the device holds. */
  tail?: true
  gone?: readonly string[]
  next?: string
}
/** The part could not be read in time: the device keeps what it has. */
export interface DigestLate { late: true }
export interface DigestNews<T> { from: string; mark: string; rows: readonly T[]; gone: readonly string[]; totals: DigestTotals; more?: true }
/** `queues`: the house takes the requests of a paired device in a line by what matters and refuses none for being too many; the device then holds none back (remote/web/src/pace.ts). */
export type DigestAnswer = { readonly [K in DigestPartName]?: DigestPage<DigestRows[K]> | DigestLate } & { readonly queues?: true }
export type DigestEvent = { readonly [K in DigestPartName]?: DigestNews<DigestRows[K]> }

export const DIGEST_RESULTS = {
  'digest.read': (s: DigestAnswer) => opt<{ -readonly [K in keyof DigestAnswer]?: DigestAnswer[K] }>({}, { agents: s.agents, desks: s.desks, rooms: s.rooms, queues: s.queues }),
} as const
export const DIGEST_EVENTS = {
  'digest.changed': (s: DigestEvent) => opt<{ agents?: DigestEvent['agents']; desks?: DigestEvent['desks'] }>({}, { agents: s.agents, desks: s.desks }),
  'digest.rooms.changed': (s: DigestEvent) => ({ rooms: s.rooms }),
} as const

// ---- the marks: `<epoch>.<n>`, and `<epoch>.<n>/<place>` for the page after a place

const MARK_RE = /^([a-z0-9]{8})\.(\d{1,15})(?:\/([\w.:-]{1,100}))?$/
export interface DigestMark { epoch: string; n: number; after?: string }
export function parseMark(v: unknown): DigestMark | undefined {
  const m = typeof v === 'string' ? MARK_RE.exec(v) : null
  return m ? { epoch: m[1]!, n: Number(m[2]), ...(m[3] !== undefined ? { after: m[3] } : {}) } : undefined
}

/** Whether what changed from `from` to `to` brings a device that holds `mine` up to `to`: nothing between the two is missing. */
export function reaches(mine: unknown, from: unknown, to: unknown): boolean {
  const m = parseMark(mine), f = parseMark(from), t = parseMark(to)
  return m !== undefined && f !== undefined && t !== undefined && m.epoch === f.epoch && m.epoch === t.epoch && f.n <= m.n && m.n <= t.n
}
/** Whether a device that holds `mine` already has what was so at `to`. */
export function holds(mine: unknown, to: unknown): boolean {
  const m = parseMark(mine), t = parseMark(to)
  return m !== undefined && t !== undefined && m.epoch === t.epoch && t.n <= m.n
}

// ---- the device's half

/** One part as a device holds it. */
class PartView<T extends { id: string }> {
  readonly rows = new Map<string, T>()
  totals: DigestTotals = {}
  mark: string | undefined
  /** There are more rows than these, less important; asked for with it. */
  next: string | undefined
  /** When an event last told each id: a page made before that says nothing newer of it. */
  readonly #told = new Map<string, number>()
  /** The newest mark an event spoke of, taken or not. */
  #heard: DigestMark | undefined

  /** Whether the part must be asked again: something newer than the answer was heard of while it was on its way. */
  answer(p: DigestPage<T> | DigestLate): boolean {
    if ('late' in p) return false
    const at = parseMark(p.mark)
    if (!at) return false
    const mine = parseMark(this.mark)
    if (p.tail) {
      // A page of a digest this device no longer holds.
      if (!mine || mine.epoch !== at.epoch) return false
      for (const r of p.rows) if ((this.#told.get(r.id) ?? 0) <= at.n) this.rows.set(r.id, r)
      this.next = p.next
      if (at.n >= mine.n) this.totals = p.totals
      return false
    }
    if (mine && mine.epoch === at.epoch && mine.n > at.n) return false
    if (p.whole) { this.rows.clear(); this.#told.clear(); this.next = p.next }
    this.#put(p.rows, p.gone ?? [], at.n)
    this.totals = p.totals
    this.mark = p.mark
    return this.#heard !== undefined && this.#heard.epoch === at.epoch && this.#heard.n > at.n
  }

  event(e: DigestNews<T>): 'done' | 'old' | 'ask' {
    const to = parseMark(e.mark), mine = parseMark(this.mark)
    if (!to) return 'old'
    this.#heard = to
    if (mine && mine.epoch === to.epoch && to.n <= mine.n) return 'old'
    if (e.more || !reaches(this.mark, e.from, e.mark)) return 'ask'
    this.#put(e.rows, e.gone, to.n)
    this.totals = e.totals
    this.mark = e.mark
    return 'done'
  }

  #put(rows: readonly T[], gone: readonly string[], n: number): void {
    for (const id of gone) { this.rows.delete(id); this.#told.set(id, n) }
    for (const r of rows) { this.rows.set(r.id, r); this.#told.set(r.id, n) }
  }
}

/** The digest as a device keeps it, through answers, events and time away. It asks nothing: it says what to ask. */
export class DigestView {
  readonly agents = new PartView<DigestAgent>()
  readonly desks = new PartView<DigestDesk>()
  readonly rooms = new PartView<DigestRoom>()

  /** The body of the `digest.read` that brings this view up to date: whole at first, only what changed after. */
  ask(): Partial<Record<DigestPartName, string>> {
    // A part with no mark goes as an empty text, which is no mark: it comes whole, beside the others.
    return DIGEST_PARTS.every((p) => this[p].mark === undefined) ? {} : Object.fromEntries(DIGEST_PARTS.map((p) => [p, this[p].mark ?? '']))
  }
  /** The body that brings the next page of a part, or undefined when it is all here. */
  more(p: DigestPartName): Partial<Record<DigestPartName, string>> | undefined { const next = this[p].next; return next === undefined ? undefined : { [p]: next } }
  /** Takes an answer; true: ask again, something newer was heard of meanwhile. */
  answer(a: DigestAnswer): boolean {
    let again = false
    for (const p of DIGEST_PARTS) { const got = a[p]; if (got) again = (this[p] as PartView<{ id: string }>).answer(got) || again }
    return again
  }
  /** Takes an event; true: ask, for something was missed. */
  event(e: DigestEvent): boolean {
    let ask = false
    for (const p of DIGEST_PARTS) { const got = e[p]; if (got) ask = (this[p] as PartView<{ id: string }>).event(got) === 'ask' || ask }
    return ask
  }
}
