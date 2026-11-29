// The single vocabulary of session states, and the small derived facts the counts need (creator, kind, desk, age).
// Pure and free of node imports (type-only imports are erased): the daemon's index and the app's menu and box import the
// same words, so the menu, the box and any other place that counts always agree.
import type { SlotState } from './protocol.ts'

/** The states, in the order the screens list them. "Alive" = calling + working + idle; the rest are stopped. */
export const SESSION_STATES = ['calling', 'working', 'idle', 'asleep', 'suspended', 'interrupted', 'ended'] as const
export type SessionStateId = (typeof SESSION_STATES)[number]

/** The screen words (Portuguese), one per state. */
export const SESSION_STATE_LABEL: Record<SessionStateId, string> = {
  calling: 'Chama você',
  working: 'Trabalhando',
  idle: 'Ociosa',
  asleep: 'Dormindo',
  suspended: 'Suspensa',
  interrupted: 'Interrompida',
  ended: 'Encerrada',
}

export const isLiveState = (s: SessionStateId): boolean => s === 'calling' || s === 'working' || s === 'idle'

/**
 * The state of a session, from the slot's state. Precedence, first match wins:
 *  1. `want: 'asleep'`     -> asleep (Dormindo). The person's or agent's intent wins even while the process is still going down;
 *                             only an explicit start wakes it. Never confused with `ended`.
 *  2. `want: 'suspended'`  -> suspended (Suspensa): stopped to save resources, comes back on use.
 *  3. a process runs (`status` running or starting; `want: 'ended'` with a process still up is a stop that waits, so the process
 *     wins and the session reads as alive until it dies):
 *       attention present (the agent finished or asks) -> calling (Chama você); beats working, because a finished main turn
 *                                                         with background subagents still holds `turn: 'busy'`;
 *       turn busy                                      -> working (Trabalhando, subagents included);
 *       otherwise                                      -> idle (Ociosa).
 *  4. no process and `want: 'run'` (a fall, a restart, `queued` for a batch resume, a start that failed) -> interrupted (Interrompida).
 *  5. anything else with no process (exited, error, unconfirmed, a slot from before `want` existed) -> ended (Encerrada).
 */
export function sessionStateOf(slot: SlotState): SessionStateId {
  if (slot.want === 'asleep') return 'asleep'
  if (slot.want === 'suspended') return 'suspended'
  if (slot.status === 'running' || slot.status === 'starting') {
    if (slot.attention) return 'calling'
    if (slot.turn === 'busy') return 'working'
    return 'idle'
  }
  if (slot.want === 'run') return 'interrupted'
  return 'ended'
}

/** Why a session calls the person: it asked (waiting) or it finished (done). Undefined when it is not calling. */
export function callReasonOf(slot: SlotState): 'asked' | 'finished' | undefined {
  if (sessionStateOf(slot) !== 'calling') return undefined
  return slot.attention === 'waiting' ? 'asked' : 'finished'
}

// --- creator, kind, desk -------------------------------------------------------------------

export type CreatorBucket = 'person' | 'agent' | 'unrecorded'
export const CREATOR_BUCKETS: readonly CreatorBucket[] = ['person', 'agent', 'unrecorded']
export const CREATOR_LABEL: Record<CreatorBucket, string> = { person: 'Você', agent: 'Agente', unrecorded: 'Não registrado' }

/** Who created it: the person, an agent, or not recorded (a slot from before the field). */
export function creatorBucketOf(slot: SlotState): CreatorBucket {
  const k = slot.creator?.kind
  return k === 'person' || k === 'agent' ? k : 'unrecorded'
}

/** The kind as the box filters it: the agent type ('claude', 'soul', ...) or 'shell'. */
export const kindOf = (slot: SlotState): string => slot.kind
export type KindClass = 'agent' | 'shell'
export const KIND_CLASSES: readonly KindClass[] = ['agent', 'shell']
export const kindClassOf = (slot: SlotState): KindClass => (slot.kind === 'shell' ? 'shell' : 'agent')

/** Where the session's pane is: `desk:<id>`, `drawer`, `none` (map known, in no desk) or `unknown` (the daemon has no desk map yet). */
export type DeskBucket = string
export const DESK_DRAWER = 'drawer'
export const DESK_NONE = 'none'
export const DESK_UNKNOWN = 'unknown'
export function deskBucketOf(slot: SlotState): DeskBucket {
  if (slot.desk) return `desk:${slot.desk.id}`
  if (slot.inDrawer) return DESK_DRAWER
  if (slot.noDesk) return DESK_NONE
  return DESK_UNKNOWN
}

// --- age -------------------------------------------------------------------------------------

/** Age by last activity, as the preview names it: today, the 6 days before (7 dias), the 23 before those (30 dias), older. */
export type AgeBucket = 'today' | 'week' | 'month' | 'older'
export const AGE_BUCKETS: readonly AgeBucket[] = ['today', 'week', 'month', 'older']
export const AGE_LABEL: Record<AgeBucket, string> = { today: 'hoje', week: '7 dias', month: '30 dias', older: 'mais antigas' }
/** Where each bucket starts, in whole local days before today: today = day 0, week = 1..6, month = 7..29, older = 30+. */
export const AGE_WEEK_DAYS = 6
export const AGE_MONTH_DAYS = 29

const DAY_MS = 86_400_000

/** The local calendar day of an instant, as a whole number (days since 1970-01-01 of the LOCAL date). Stable across DST. */
export function localDayOf(ms: number): number {
  const d = new Date(ms)
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS)
}

/** The bucket of a local day number relative to today's. Days in the future count as today. */
export function ageBucketOfDay(day: number, today: number): AgeBucket {
  const back = today - day
  if (back <= 0) return 'today'
  if (back <= AGE_WEEK_DAYS) return 'week'
  if (back <= AGE_MONTH_DAYS) return 'month'
  return 'older'
}

/** The bucket of an instant of last activity; `undefined` (no activity known) reads as older. */
export function ageBucketOf(activityMs: number | undefined, nowMs: number): AgeBucket {
  if (activityMs === undefined || !Number.isFinite(activityMs) || activityMs <= 0) return 'older'
  return ageBucketOfDay(localDayOf(activityMs), localDayOf(nowMs))
}

/**
 * The last activity of a session (epoch ms; 0 when nothing is known): the latest of what the person did, when the turn began
 * or ended, when the session ended, and when it was created.
 */
export function lastActivityOf(slot: SlotState): number {
  let best = 0
  for (const iso of [slot.lastPersonInputAt, slot.busySince, slot.idleSince, slot.endedAt, slot.createdAt]) {
    if (!iso) continue
    const t = Date.parse(iso)
    if (t > best) best = t
  }
  return best
}

/** When the person last touched the session (epoch ms): the last typed input, else its creation when the person created it; undefined otherwise. */
export function personTouchOf(slot: SlotState): number | undefined {
  if (slot.lastPersonInputAt) {
    const t = Date.parse(slot.lastPersonInputAt)
    if (Number.isFinite(t)) return t
  }
  if (slot.creator?.kind === 'person' && slot.createdAt) {
    const t = Date.parse(slot.createdAt)
    if (Number.isFinite(t)) return t
  }
  return undefined
}
