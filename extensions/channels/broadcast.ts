// The broadcast's pure parts (P8b): the target of one message (parse and resolve), and the round it opens (the mechanical state of
// each target and the counters). The roles (who may speak, who sees which line) are in rules.ts; the daemon keeps the open rounds
// (daemon/rounds.ts) and moves them from the events it already gets. Nothing here reads a clock, a disk or a reply's text: a reply
// is stored and delivered as written, never classified.
import { TARGET_STATES, type AgentId, type BroadcastTarget, type TargetFrom, type TargetState, type Who } from './rules.ts'

/** A round with no reply closes by itself after this (the one clock of the polls rings for it). */
export const ROUND_TIMEOUT_DEFAULT_MS = 10 * 60_000
/** The replies of one member a round keeps the seqs of (an open round's summary reads them). */
export const ROUND_REPLIES_KEPT = 5
/** The default and the largest page of `channels_round`. */
export const ROUND_PAGE = 50
export const ROUND_PAGE_MAX = 200

/**
 * One target's state in a round, only forward: `queued` (not received: in the core's queue, or its process does not run), `delivered`
 * (the core handed it to the pane), `read` (its text reached the pane, or the agent read the channel past it), `thinking` (a turn
 * started after it was delivered), `replied` (it replied, or voted on the round's poll).
 */
export type RoundState = 'queued' | 'delivered' | 'read' | 'thinking' | 'replied'
export const ROUND_STATES: readonly RoundState[] = ['queued', 'delivered', 'read', 'thinking', 'replied']
const rank = (s: RoundState): number => ROUND_STATES.indexOf(s)

/**
 * The waves of a target whose process did not run when the round opened (it was suspended or hibernated): `waking` (the tether
 * started it to deliver the round's line and has not put it back yet) and `back` (put back to sleep as it was, "voltou a
 * dormir"). Beside the delivery state, never instead of it: a target may be `back` and `replied`.
 */
export type RoundWake = 'waking' | 'back'
export const ROUND_WAKE_STATES: readonly RoundWake[] = ['waking', 'back']

export type RoundClosedBy = 'timeout' | 'owner' | 'poll' | 'channel-closed'

export interface RoundMember {
  name: string
  state: RoundState
  /** When it reached its state (ISO). */
  at?: string
  /** The seqs of its replies (at most ROUND_REPLIES_KEPT, the first ones). */
  replies?: number[]
  /** How it slept when the round found it: the state the waves put it back in. Absent: it ran. */
  prev?: 'suspended' | 'asleep'
  /** The tether woke it for this round (only a target with `prev`). */
  woke?: true
  /** Where the waves stand with it (RoundWake). `waking` on disk is what a restart puts back. */
  wake?: RoundWake
  /** Why it still waits for its wave: `with-user` (the person holds the pane; it is not woken). */
  why?: 'with-user'
}

/** How many targets reached each level or passed it (`delivered` counts the ones read too, and so on): moved one step at a time, never recounted. */
export interface RoundCounts { targets: number; delivered: number; read: number; thinking: number; replied: number }

/** The record of one owner's message (or poll) in a broadcast: `<home>/channels/<id>/rounds/<seq>.json`, never in the index. */
export interface Round {
  seq: number
  kind: 'message' | 'poll'
  author: Who
  mode: 'closed' | 'open'
  quick?: true
  openedAt: string
  closesAt: string
  closed?: { at: string; by: RoundClosedBy }
  members: Record<AgentId, RoundMember>
  counts: RoundCounts
}

export function newRound(input: { seq: number; kind: Round['kind']; author: Who; mode?: Round['mode']; quick?: boolean; openedAt: string; closesAt: string; targets: ReadonlyArray<{ id: AgentId; name: string }> }): Round {
  const members: Record<AgentId, RoundMember> = {}
  for (const t of input.targets) members[t.id] = { name: t.name, state: 'queued' }
  return {
    seq: input.seq, kind: input.kind, author: input.author, mode: input.mode ?? 'closed', ...(input.quick ? { quick: true as const } : {}),
    openedAt: input.openedAt, closesAt: input.closesAt, members,
    counts: { targets: Object.keys(members).length, delivered: 0, read: 0, thinking: 0, replied: 0 },
  }
}

/**
 * Moves `agent` forward to `to` (never back; a closed round never moves) and the counters with it, one per level crossed.
 * Whether it moved.
 */
export function advance(round: Round, agent: AgentId, to: RoundState, at: string): boolean {
  if (round.closed) return false
  const m = Object.hasOwn(round.members, agent) ? round.members[agent]! : undefined
  if (!m || rank(to) <= rank(m.state)) return false
  for (let r = rank(m.state) + 1; r <= rank(to); r++) round.counts[ROUND_STATES[r] as Exclude<RoundState, 'queued'>]++
  m.state = to
  m.at = at
  return true
}

/** Keeps the seq of a reply of `agent` (the first ROUND_REPLIES_KEPT). */
export function noteReply(round: Round, agent: AgentId, seq: number): void {
  const m = Object.hasOwn(round.members, agent) ? round.members[agent]! : undefined
  if (!m) return
  const list = (m.replies ??= [])
  if (list.length < ROUND_REPLIES_KEPT && !list.includes(seq)) list.push(seq)
}

/** `not-replied`: every target that did not reply (the inverted view). */
export type RoundFilter = RoundState | RoundWake | 'not-replied'
/** Every value of RoundFilter. */
export const ROUND_FILTERS: readonly RoundFilter[] = [...ROUND_STATES, ...ROUND_WAKE_STATES, 'not-replied']

export interface RoundPage { items: Array<{ id: AgentId } & RoundMember>; next?: string; total: number }

/**
 * A page of the round's targets in the order they were resolved, those of `state` only when given. `cursor`: the `next` of the
 * page before (the id to start at). `total`: how many pass the filter.
 */
export function roundPage(round: Round, opts: { state?: RoundFilter; cursor?: string; limit?: number } = {}): RoundPage {
  const limit = Math.min(Math.max(1, opts.limit ?? ROUND_PAGE), ROUND_PAGE_MAX)
  const passes = (m: RoundMember): boolean => opts.state === undefined
    || (opts.state === 'not-replied' ? m.state !== 'replied' : opts.state === 'waking' || opts.state === 'back' ? m.wake === opts.state : m.state === opts.state)
  const items: RoundPage['items'] = []
  let total = 0
  let next: string | undefined
  let started = opts.cursor === undefined
  for (const [id, m] of Object.entries(round.members)) {
    if (!started && id === opts.cursor) started = true
    if (!passes(m)) continue
    total++
    if (!started) continue
    if (items.length < limit) items.push({ id, ...m })
    else next ??= id
  }
  return { items, ...(next !== undefined ? { next } : {}), total }
}

/** The ids of the round's targets that replied, or that did not. */
export function repliedOf(round: Round, replied: boolean): AgentId[] {
  return Object.entries(round.members).filter(([, m]) => (m.state === 'replied') === replied).map(([id]) => id)
}

/** The ids of the round's targets the message reached: every state but `queued`. */
export function receivedOf(round: Round): AgentId[] {
  return Object.entries(round.members).filter(([, m]) => m.state !== 'queued').map(([id]) => id)
}

// ---- the target ----

/** What a target filter reads of one agent: its id, its pane's name, its desk and its state. One enumeration per message. */
export interface AgentFacts { id: AgentId; name: string; desk?: { id: string; name: string }; state?: TargetState }

const strings = (v: unknown): string[] | undefined =>
  Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x !== '') ? [...new Set(v as string[])] : undefined
const ints = (v: unknown): number[] | undefined =>
  Array.isArray(v) && v.length > 0 && v.every((x) => Number.isInteger(x) && (x as number) >= 1) ? [...new Set(v as number[])] : undefined

/** One entry of `from`, checked. */
function parseFrom(raw: unknown): TargetFrom | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const f = raw as Record<string, unknown>
  if (!Number.isInteger(f.seq) || (f.seq as number) < 1) return undefined
  for (const k of Object.keys(f)) if (!['seq', 'options', 'replied', 'notReplied', 'received'].includes(k)) return undefined
  const from: TargetFrom = { seq: f.seq as number }
  if (f.options !== undefined) { const v = ints(f.options); if (!v) return undefined; from.options = v }
  for (const k of ['replied', 'notReplied', 'received'] as const) {
    if (f[k] === undefined) continue
    if (typeof f[k] !== 'boolean') return undefined
    if (f[k]) from[k] = true
  }
  return from
}

/**
 * The target as the verb or the request brought it, checked; 'bad-request' when any part is wrong. The default states are not
 * written here (`withDefaultStates`).
 */
export function parseTarget(raw: unknown): BroadcastTarget | 'bad-request' {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return 'bad-request'
  const r = raw as Record<string, unknown>
  for (const k of Object.keys(r)) if (!['desks', 'states', 'names', 'from', 'except', 'plus'].includes(k)) return 'bad-request'
  const out: BroadcastTarget = {}
  for (const k of ['desks', 'names', 'except', 'plus'] as const) {
    if (r[k] === undefined) continue
    const v = strings(r[k])
    if (!v) return 'bad-request'
    out[k] = v
  }
  if (r.states !== undefined) {
    const v = strings(r.states)
    if (!v || v.some((s) => !TARGET_STATES.includes(s as TargetState))) return 'bad-request'
    out.states = v as TargetState[]
  }
  if (Array.isArray(r.from)) {
    const list = r.from.map(parseFrom)
    if (list.length === 0 || list.some((f) => f === undefined)) return 'bad-request'
    out.from = list as TargetFrom[]
  } else if (r.from !== undefined) {
    const f = parseFrom(r.from)
    if (!f) return 'bad-request'
    out.from = f
  }
  return out
}

/** Whether the target is only the agents of `plus`: no filter brings anyone. */
const plusAlone = (spec: BroadcastTarget): boolean =>
  spec.plus !== undefined && !spec.desks && !spec.states && !spec.names && !spec.from

/**
 * `spec` with its default states written in, so that a hibernated agent is reached only when asked for: with `names` (naming is
 * asking) or only `plus`, none is written; with `from`, live and suspended; otherwise live. Applying it again changes nothing.
 */
export function withDefaultStates(spec: BroadcastTarget): BroadcastTarget {
  if (spec.states || spec.names || plusAlone(spec)) return spec
  return { ...spec, states: spec.from ? ['live', 'suspended'] : ['live'] }
}

/**
 * The agents `spec` reaches among `agents`, in their order: ((desks AND states AND names AND from) OR plus) minus except, any
 * entry of a kind will do. Absent states are the default ones (`withDefaultStates`). `from`: the agents of all the earlier
 * rounds the spec names, together (the caller resolved them); without it a spec with `from` reaches only its `plus`.
 */
export function resolveTarget(spec: BroadcastTarget, agents: readonly AgentFacts[], from?: ReadonlySet<AgentId>): AgentId[] {
  const full = withDefaultStates(spec)
  const setOf = (list: readonly string[] | undefined): ReadonlySet<string> | undefined => (list ? new Set(list) : undefined)
  const desks = setOf(full.desks)
  const names = setOf(full.names)
  const states = setOf(full.states)
  const except = setOf(full.except)
  const plus = setOf(full.plus)
  const filters = !plusAlone(full)
  const named = (set: ReadonlySet<string> | undefined, a: AgentFacts): boolean => set !== undefined && (set.has(a.id) || set.has(a.name))
  return agents.filter((a) => {
    if (named(except, a)) return false
    if (named(plus, a)) return true
    if (!filters) return false
    if (desks && !(a.desk && (desks.has(a.desk.id) || desks.has(a.desk.name)))) return false
    if (names && !named(names, a)) return false
    if (states && !(a.state && states.has(a.state))) return false
    if (full.from && !from?.has(a.id)) return false
    return true
  }).map((a) => a.id)
}
