// The sessions query: one function behind the box's pages and the quick menu's search. A query (view, filters, text, order,
// grouping, row window) returns the total, the group counts, the facet counts and ONLY the rows of the requested window, each
// row a small projection. Pure: no node imports, no I/O, no timers.
//
// Cost (n = sessions in the source, m = sessions the query matches, c = sessions calling the person, p = page size):
//   O(p)             view `all`, no filters, no text, no grouping, order `activity` (descending): the page is read from the
//                    index's order (`index.order(offset, limit)`), the facets and the memory from the index's counters. This is
//                    the unfiltered "Todas" and the plain box scroll.
//   O(c log c)       view `calling` (Chamam você), with or without filters, text, order or grouping: the candidates are the
//                    index's calling list, not the sessions. The facets then count that view only.
//   O(n + m log m)   everything else (any other view, any filter, any text, other orders, any grouping): one pass over the
//                    source that counts the facets and keeps the matching sessions, then one sort of the matches; only the p rows
//                    of the window are projected. The pass allocates nothing per session except the first time a slot object is
//                    searched (its folded text is cached in a WeakMap, re-checked against the fields it was built from).
//                    View `cleanup` adds one more pass first (the newest unnamed session per folder, a map of folders).
//                    View `archived` runs the same pass over the archive the caller loaded (A archived sessions), not the index.
// The fast paths read the index's own clock for the age buckets; give the index and `runQuery` the same clock.
//
// Facet counts ("filter with count"): for each facet, the number of sessions per bucket given the view, the text and every OTHER
// facet's filter, but not its own. So ticking "Ociosa" does not zero the other states: they show what ticking them would add.
// A session that fails exactly one facet counts in that facet only; one that fails none counts in all five.
//
// Order is total: ties are broken by slotId (ascending), so paging never repeats or skips a row while nothing changes.
import {
  AGE_MONTH_DAYS, AGE_WEEK_DAYS, CREATOR_BUCKETS, CREATOR_LABEL, DESK_DRAWER, DESK_NONE, SESSION_STATES, SESSION_STATE_LABEL,
  callReasonOf, creatorBucketOf, deskBucketOf, isLiveState, sessionStateOf, personTouchOf,
  type CreatorBucket, type SessionStateId,
} from './sessions-vocab.ts'
import type { SessionsFacets, SessionsIndex, DeskCount } from './sessions-index.ts'
import type { SlotState } from './protocol.ts'

// --- the vocabulary of a query -----------------------------------------------------------------

/**
 * The ready-made views. `cleanup` (Limpeza) reads the working set like the others and keeps only evident junk, each row with its
 * reasons; `archived` (Arquivadas) reads the archive (`QuerySource.archived`), never the working set. A later milestone adds
 * `paused` here (and in VIEW_LABEL / VIEW_TEST).
 */
export const VIEW_IDS = ['now', 'calling', 'heavy', 'asleep', 'ended', 'loose', 'all', 'cleanup', 'archived'] as const
export type ViewId = (typeof VIEW_IDS)[number]
export const VIEW_LABEL: Record<ViewId, string> = {
  now: 'Agora',
  calling: 'Chamam você',
  heavy: 'Pesando',
  asleep: 'Dormindo',
  ended: 'Encerradas',
  loose: 'Sem mesa',
  all: 'Todas',
  cleanup: 'Limpeza',
  archived: 'Arquivadas',
}
/** What each view selects, from the session's state and desk bucket. */
const VIEW_TEST: Record<ViewId, (state: SessionStateId, desk: string) => boolean> = {
  now: (s) => isLiveState(s), // calling + working + idle
  calling: (s) => s === 'calling',
  heavy: (s) => isLiveState(s), // same set as `now`; its default order is memory, heaviest first
  asleep: (s) => s === 'asleep',
  ended: (s) => s === 'ended',
  loose: (s, d) => isLiveState(s) && d === DESK_NONE, // alive and in no desk (the menu's "Soltas")
  all: () => true,
  // Only ended sessions can be junk: never a live, asleep, suspended or interrupted one. The reasons decide the rest.
  cleanup: (s) => s === 'ended',
  archived: () => true,
}

export const ORDER_IDS = ['activity', 'name', 'created', 'state', 'memory'] as const
export type OrderId = (typeof ORDER_IDS)[number]
export const ORDER_LABEL: Record<OrderId, string> = { activity: 'Última atividade', name: 'Nome', created: 'Criação', state: 'Estado', memory: 'Memória' }
/** The direction each order has when `dir` is not given: newest, heaviest and most urgent first; names A to Z. */
const ORDER_DEFAULT_DIR: Record<OrderId, 'asc' | 'desc'> = { activity: 'desc', name: 'asc', created: 'desc', state: 'asc', memory: 'desc' }
/** The order a view asks for when the query names none. */
export const VIEW_DEFAULT_ORDER: Record<ViewId, OrderId> = { now: 'activity', calling: 'activity', heavy: 'memory', asleep: 'activity', ended: 'activity', loose: 'activity', all: 'activity', cleanup: 'activity', archived: 'activity' }

export const GROUP_IDS = ['none', 'desk', 'state', 'creator'] as const
export type GroupId = (typeof GROUP_IDS)[number]
export const GROUP_LABEL: Record<GroupId, string> = { none: 'Nada', desk: 'Mesa', state: 'Estado', creator: 'De quem' }

/** The label of a desk bucket: the desk's name, "Gaveta", "Sem mesa", or "Mesa desconhecida" (the daemon has no desk map yet). */
export function deskLabel(key: string, name?: string): string {
  if (key === DESK_DRAWER) return 'Gaveta'
  if (key === DESK_NONE) return 'Sem mesa'
  return name || (key.startsWith('desk:') ? key.slice(5) : 'Mesa desconhecida')
}

/** Allowed bucket ids per facet. AND across facets, OR inside one; absent or empty = no filter on that facet. */
export interface SessionsFilters {
  state?: readonly SessionStateId[]
  /** Desk buckets: `desk:<id>`, `drawer`, `none`, `unknown`. */
  desk?: readonly string[]
  creator?: readonly CreatorBucket[]
  /** The agent type (`claude`, `soul`, `codex`, ...) or `shell`: the slot's `kind`. */
  kind?: readonly string[]
  age?: readonly ('today' | 'week' | 'month' | 'older')[]
}

export interface SessionsQuery {
  view?: ViewId
  filters?: SessionsFilters
  /** Search text: every term (split on spaces) must be in the name, title, conversation start, folder, desk name or agent kind; case and accents ignored. */
  text?: string
  order?: OrderId
  /** Overrides the order's default direction. Ties still break by slotId ascending. */
  dir?: 'asc' | 'desc'
  group?: GroupId
  offset?: number
  limit?: number
}

// --- the cleanup reasons ------------------------------------------------------------------------

/**
 * Why a stopped session is evident junk (view `cleanup`), from what the daemon knows today:
 *  - no-conversation: nothing was ever submitted to it (`hadConversation` false; absent on old slots = not known, not junk);
 *  - short-lived:     it ended less than a minute after it was created (`endedAt - createdAt`, the last run's end);
 *  - shell:           an ended plain shell (no session to resume);
 *  - old:             it ended more than CLEANUP_OLD_DAYS days ago;
 *  - duplicate:       it has no name and no title, and a more recent ended session with no name in the same folder exists.
 */
export const CLEANUP_REASONS = ['no-conversation', 'short-lived', 'shell', 'old', 'duplicate'] as const
export type CleanupReasonId = (typeof CLEANUP_REASONS)[number]
export const CLEANUP_LABEL: Record<CleanupReasonId, string> = {
  'no-conversation': 'Nunca teve conversa',
  'short-lived': 'Durou menos de um minuto',
  shell: 'Shell encerrado',
  old: 'Encerrada há mais de 30 dias',
  duplicate: 'Repetida sem nome na mesma pasta',
}
export const CLEANUP_SHORT_MS = 60_000
export const CLEANUP_OLD_DAYS = 30

const unnamed = (s: SlotState): boolean => !s.name && !s.title
const folderOf = (s: SlotState): string => s.folder ?? s.cwd

/** The cleanup reasons of one session, in CLEANUP_REASONS order; [] when it is not junk. `newest`: per folder, the most recent ended unnamed session. */
export function cleanupReasonsOf(s: SlotState, now: number, newest?: ReadonlyMap<string, string>): CleanupReasonId[] {
  if (sessionStateOf(s) !== 'ended') return []
  const out: CleanupReasonId[] = []
  if (s.hadConversation === false) out.push('no-conversation')
  const created = ms(s.createdAt)
  const ended = ms(s.endedAt)
  if (created && ended && ended >= created && ended - created < CLEANUP_SHORT_MS) out.push('short-lived')
  if (s.kind === 'shell') out.push('shell')
  if (ended && now - ended > CLEANUP_OLD_DAYS * 86_400_000) out.push('old')
  if (newest && unnamed(s)) { const n = newest.get(folderOf(s)); if (n !== undefined && n !== s.slotId) out.push('duplicate') }
  return out
}

/** One pass: per folder, the most recent (by last activity, ties by slotId) ended session with no name and no title. */
function newestUnnamedByFolder(slots: Iterable<SlotState>, now: number): Map<string, string> {
  const best = new Map<string, { id: string; act: number }>()
  for (const s of slots) {
    if (!unnamed(s) || sessionStateOf(s) !== 'ended') continue
    const f = folderOf(s)
    const act = activityOf(s, now)
    const b = best.get(f)
    if (!b || act > b.act || (act === b.act && s.slotId > b.id)) best.set(f, { id: s.slotId, act })
  }
  const out = new Map<string, string>()
  for (const [f, b] of best) out.set(f, b.id)
  return out
}

export const DEFAULT_LIMIT = 60
export const MAX_LIMIT = 500
const MAX_TERMS = 8
const MAX_TERM_LEN = 64

// --- the result --------------------------------------------------------------------------------

/** What a list line shows; not the whole SlotState. Times are epoch ms. */
export interface SessionRow {
  slotId: string
  name?: string
  /** The conversation's first line. */
  start?: string
  state: SessionStateId
  /** Why it calls, when it does. */
  reason?: 'asked' | 'finished'
  deskKey: string
  deskName?: string
  creator: CreatorBucket
  kind: string
  createdAt?: number
  /** Last activity (0 when nothing is known), clamped to `now`. */
  activity: number
  /** When the person last touched it. */
  touch?: number
  /** Working-set memory, live sessions only. */
  memoryMB?: number
  endedAt?: number
  /** View `cleanup` only: why the session is evident junk (at least one reason). */
  cleanup?: { id: CleanupReasonId; label: string }[]
  /** View `archived` only: the session is archived (its `state` reads as it was, `ended`), and since when (epoch ms). */
  archived?: true
  archivedAt?: number
}

export interface GroupCount { key: string; label: string; count: number; memoryMB: number }

export interface QueryResult {
  /** Rows matching view, text and ALL filters. */
  total: number
  /** Memory of the matching live sessions, MB. */
  memoryMB: number
  /** Present only when `group` is not `none`: the groups with matches, in display order (state and creator: the vocabulary's order; desk: biggest first, then by key). */
  groups?: GroupCount[]
  /** Per facet, the count of every bucket given the view, the text and the other facets' filters. */
  facets: SessionsFacets
  offset: number
  limit: number
  /** Only the window. When grouped, the rows follow the groups' order, each group in the requested order. */
  rows: SessionRow[]
}

/** What the query reads: the index (fast paths) and the slots (the scan and the projection). */
export interface QuerySource {
  index: Pick<SessionsIndex, 'size' | 'order' | 'facets' | 'callingAll' | 'summary'>
  slot(slotId: string): SlotState | undefined
  slots(): Iterable<SlotState>
  /** The archived sessions, for view `archived` only (absent: that view is empty). `at`: when each was archived (epoch ms). */
  archived?: { all(): Iterable<SlotState>; at(slotId: string): number | undefined }
}

// --- text --------------------------------------------------------------------------------------

/** Lowercase and strip accents: the one folding for search and for the name order. */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

/** The search terms of a text: folded, split on whitespace, at most MAX_TERMS of at most MAX_TERM_LEN characters. Plain substrings, never a pattern. */
export function termsOf(text: string | undefined): string[] {
  if (!text) return []
  const out: string[] = []
  for (const t of foldText(text.slice(0, 400)).split(/\s+/)) {
    if (!t) continue
    out.push(t.length > MAX_TERM_LEN ? t.slice(0, MAX_TERM_LEN) : t)
    if (out.length >= MAX_TERMS) break
  }
  return out
}

interface Hay {
  name?: string; title?: string; start?: string; cwd: string; folder?: string; deskName?: string; kind: string
  text: string
  nameKey: string
}
const hayCache = new WeakMap<SlotState, Hay>()

function hayOf(s: SlotState): Hay {
  const h = hayCache.get(s)
  const deskName = s.desk?.name
  if (h && h.name === s.name && h.title === s.title && h.start === s.conversationStart && h.cwd === s.cwd && h.folder === s.folder && h.deskName === deskName && h.kind === s.kind) return h
  const next: Hay = {
    name: s.name, title: s.title, start: s.conversationStart, cwd: s.cwd, folder: s.folder, deskName, kind: s.kind,
    text: foldText([s.name, s.title, s.conversationStart, s.cwd, s.folder, deskName, s.kind].filter(Boolean).join(' ')),
    nameKey: foldText(s.name ?? s.title ?? s.conversationStart ?? ''),
  }
  hayCache.set(s, next)
  return next
}

// --- small non-allocating helpers (the scan runs them once per session) -------------------------

function ms(iso: string | undefined): number {
  if (!iso) return 0
  const t = Date.parse(iso)
  return t > 0 ? t : 0
}

/** Same value as `lastActivityOf` (the test proves it), without the temporary array, clamped to `now`. */
function activityOf(s: SlotState, now: number): number {
  let best = ms(s.lastPersonInputAt)
  let t = ms(s.busySince); if (t > best) best = t
  t = ms(s.idleSince); if (t > best) best = t
  t = ms(s.endedAt); if (t > best) best = t
  t = ms(s.createdAt); if (t > best) best = t
  return best > now ? now : best
}

const STATE_RANK: Record<SessionStateId, number> = Object.fromEntries(SESSION_STATES.map((s, i) => [s, i])) as Record<SessionStateId, number>
const CREATOR_RANK: Record<CreatorBucket, number> = Object.fromEntries(CREATOR_BUCKETS.map((c, i) => [c, i])) as Record<CreatorBucket, number>

function startOfLocalDay(now: number, back: number): number {
  const d = new Date(now)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime()
}

const idCmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

const zeroed = <K extends string>(keys: readonly K[]): Record<K, number> => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>
const AGE_IDS = ['today', 'week', 'month', 'older'] as const

function toSet<T>(xs: readonly T[] | undefined): Set<T> | null {
  return xs && xs.length ? new Set(xs) : null
}

function clampInt(n: number | undefined, lo: number, hi: number, dflt: number): number {
  if (n === undefined || !Number.isFinite(n)) return dflt
  return Math.min(hi, Math.max(lo, Math.floor(n)))
}

// --- the projection ----------------------------------------------------------------------------

function project(s: SlotState, now: number, view?: ViewId, source?: QuerySource, newest?: ReadonlyMap<string, string>): SessionRow {
  const state = sessionStateOf(s)
  const r: SessionRow = { slotId: s.slotId, state, deskKey: deskBucketOf(s), creator: creatorBucketOf(s), kind: s.kind, activity: activityOf(s, now) }
  const name = s.name ?? s.title
  if (name) r.name = name
  if (s.conversationStart) r.start = s.conversationStart
  const reason = callReasonOf(s)
  if (reason) r.reason = reason
  if (s.desk?.name) r.deskName = s.desk.name
  const created = ms(s.createdAt)
  if (created) r.createdAt = created
  const touch = personTouchOf(s)
  if (touch !== undefined) r.touch = touch
  if (isLiveState(state) && s.memoryMB !== undefined) r.memoryMB = s.memoryMB
  const ended = ms(s.endedAt)
  if (ended) r.endedAt = ended
  if (view === 'cleanup') r.cleanup = cleanupReasonsOf(s, now, newest).map((id) => ({ id, label: CLEANUP_LABEL[id] }))
  else if (view === 'archived') {
    r.archived = true
    const at = source?.archived?.at(s.slotId)
    if (at) r.archivedAt = at
  }
  return r
}

// --- the query ---------------------------------------------------------------------------------

export function runQuery(source: QuerySource, query: SessionsQuery, now: number): QueryResult {
  const view: ViewId = query.view && VIEW_TEST[query.view] ? query.view : 'all'
  const order: OrderId = query.order && ORDER_DEFAULT_DIR[query.order] ? query.order : VIEW_DEFAULT_ORDER[view]
  const dir = query.dir ?? ORDER_DEFAULT_DIR[order]
  const group: GroupId = query.group && GROUP_LABEL[query.group] ? query.group : 'none'
  const offset = clampInt(query.offset, 0, Number.MAX_SAFE_INTEGER, 0)
  const limit = clampInt(query.limit, 0, MAX_LIMIT, DEFAULT_LIMIT)
  const f = query.filters
  const fState = toSet(f?.state)
  const fDesk = toSet(f?.desk)
  const fCreator = toSet(f?.creator)
  const fKind = toSet(f?.kind)
  const fAge = toSet(f?.age)
  const terms = termsOf(query.text)

  // O(p): the unfiltered "Todas" by last activity.
  if (view === 'all' && !fState && !fDesk && !fCreator && !fKind && !fAge && !terms.length && group === 'none' && order === 'activity' && dir === 'desc') {
    const rows: SessionRow[] = []
    for (const id of source.index.order(offset, limit)) {
      const s = source.slot(id)
      if (s) rows.push(project(s, now))
    }
    return { total: source.index.size, memoryMB: source.index.summary().memoryMB, facets: source.index.facets(), offset, limit, rows }
  }

  const todayStart = startOfLocalDay(now, 0)
  const weekStart = startOfLocalDay(now, AGE_WEEK_DAYS)
  const monthStart = startOfLocalDay(now, AGE_MONTH_DAYS)
  const deskKeys = new Map<string, string>()
  const test = VIEW_TEST[view]
  const newest = view === 'cleanup' ? newestUnnamedByFolder(source.slots(), now) : undefined

  const stateCount = zeroed(SESSION_STATES)
  const creatorCount = zeroed(CREATOR_BUCKETS)
  const ageCount = zeroed(AGE_IDS)
  const kindCount = new Map<string, number>()
  const deskCount = new Map<string, DeskCount>()
  let memoryMB = 0

  // The matches, in parallel arrays (no object per match).
  const cSlot: SlotState[] = []
  const cGroup: number[] = []
  const cKey: number[] = []
  const cName: string[] = []
  // Groups: state and creator use the vocabulary's rank as the index; desks are numbered as they are met.
  const gDeskIndex = new Map<string, number>()
  const gDeskKey: string[] = []
  const gDeskName: (string | undefined)[] = []
  const gCount: number[] = []
  const gMem: number[] = []
  const gSize = group === 'state' ? SESSION_STATES.length : group === 'creator' ? CREATOR_BUCKETS.length : 0
  for (let i = 0; i < gSize; i++) { gCount.push(0); gMem.push(0) }

  const consider = (s: SlotState): void => {
    const st = sessionStateOf(s)
    let deskKey: string
    if (s.desk) {
      let k = deskKeys.get(s.desk.id)
      if (k === undefined) { k = `desk:${s.desk.id}`; deskKeys.set(s.desk.id, k) }
      deskKey = k
    } else deskKey = s.inDrawer ? DESK_DRAWER : s.noDesk ? DESK_NONE : 'unknown'
    if (!test(st, deskKey)) return
    if (newest && cleanupReasonsOf(s, now, newest).length === 0) return
    if (terms.length) {
      const text = hayOf(s).text
      for (let i = 0; i < terms.length; i++) if (text.indexOf(terms[i]!) < 0) return
    }
    const creator = creatorBucketOf(s)
    const act = activityOf(s, now)
    const age = act >= todayStart ? 0 : act >= weekStart ? 1 : act >= monthStart ? 2 : 3
    const okState = !fState || fState.has(st)
    const okDesk = !fDesk || fDesk.has(deskKey)
    const okCreator = !fCreator || fCreator.has(creator)
    const okKind = !fKind || fKind.has(s.kind)
    const okAge = !fAge || fAge.has(AGE_IDS[age]!)
    const fails = (okState ? 0 : 1) + (okDesk ? 0 : 1) + (okCreator ? 0 : 1) + (okKind ? 0 : 1) + (okAge ? 0 : 1)
    if (fails > 1) return
    // A facet counts the session when every OTHER facet lets it through.
    if (fails === (okState ? 0 : 1)) stateCount[st]++
    if (fails === (okDesk ? 0 : 1)) {
      const d = deskCount.get(deskKey)
      if (d) { d.count++; if (!d.name && s.desk?.name) d.name = s.desk.name } else deskCount.set(deskKey, { key: deskKey, ...(s.desk?.name ? { name: s.desk.name } : {}), count: 1 })
    }
    if (fails === (okCreator ? 0 : 1)) creatorCount[creator]++
    if (fails === (okKind ? 0 : 1)) kindCount.set(s.kind, (kindCount.get(s.kind) ?? 0) + 1)
    if (fails === (okAge ? 0 : 1)) ageCount[AGE_IDS[age]!]++
    if (fails > 0) return

    // A match.
    const mem = isLiveState(st) ? s.memoryMB ?? 0 : 0
    memoryMB += mem
    let gi = 0
    if (group === 'state') gi = STATE_RANK[st]
    else if (group === 'creator') gi = CREATOR_RANK[creator]
    else if (group === 'desk') {
      const known = gDeskIndex.get(deskKey)
      if (known === undefined) {
        gi = gDeskKey.length
        gDeskIndex.set(deskKey, gi)
        gDeskKey.push(deskKey); gDeskName.push(s.desk?.name); gCount.push(0); gMem.push(0)
      } else gi = known
      if (!gDeskName[gi] && s.desk?.name) gDeskName[gi] = s.desk.name
    }
    if (group !== 'none') { gCount[gi]!++; gMem[gi]! += mem }
    cSlot.push(s)
    cGroup.push(gi)
    cKey.push(order === 'activity' ? act : order === 'created' ? ms(s.createdAt) : order === 'memory' ? mem : order === 'state' ? STATE_RANK[st] : 0)
    cName.push(order === 'name' ? hayOf(s).nameKey : '')
  }

  if (view === 'calling') {
    // O(c): the candidates are the calling list, not the sessions.
    for (const c of source.index.callingAll()) {
      const s = source.slot(c.slotId)
      if (s) consider(s)
    }
  } else if (view === 'archived') {
    // The archive, never the working set: the caller loaded it on demand (see daemon/archive.ts).
    if (source.archived) for (const s of source.archived.all()) consider(s)
  } else {
    for (const s of source.slots()) consider(s)
  }

  // Group display order -> a rank per group index.
  let groups: GroupCount[] | undefined
  let rankOf: number[] | undefined
  if (group !== 'none') {
    const entries: { gi: number; key: string; label: string }[] = []
    if (group === 'state') SESSION_STATES.forEach((id, i) => { if (gCount[i]) entries.push({ gi: i, key: id, label: SESSION_STATE_LABEL[id] }) })
    else if (group === 'creator') CREATOR_BUCKETS.forEach((id, i) => { if (gCount[i]) entries.push({ gi: i, key: id, label: CREATOR_LABEL[id] }) })
    else {
      gDeskKey.forEach((key, i) => entries.push({ gi: i, key, label: deskLabel(key, gDeskName[i]) }))
      entries.sort((a, b) => (gCount[b.gi]! - gCount[a.gi]!) || idCmp(a.key, b.key))
    }
    rankOf = []
    entries.forEach((e, rank) => { rankOf![e.gi] = rank })
    groups = entries.map((e) => ({ key: e.key, label: e.label, count: gCount[e.gi]!, memoryMB: gMem[e.gi]! }))
  }

  // One sort of the matches (a permutation, not the slots).
  const m = cSlot.length
  const idx = new Uint32Array(m)
  for (let i = 0; i < m; i++) idx[i] = i
  const sign = dir === 'asc' ? 1 : -1
  idx.sort((a, b) => {
    if (rankOf) {
      const d = rankOf[cGroup[a]!]! - rankOf[cGroup[b]!]!
      if (d) return d
    }
    if (order === 'name') {
      const x = cName[a]!
      const y = cName[b]!
      if (x !== y) {
        if (!x) return 1 // unnamed sessions go last in either direction
        if (!y) return -1
        return (x < y ? -1 : 1) * (sign)
      }
    } else {
      const d = cKey[a]! - cKey[b]!
      if (d) return d * sign
    }
    return idCmp(cSlot[a]!.slotId, cSlot[b]!.slotId)
  })

  const rows: SessionRow[] = []
  for (let i = offset; i < m && i < offset + limit; i++) rows.push(project(cSlot[idx[i]!]!, now, view, source, newest))

  const byKind: Record<string, number> = {}
  for (const [k, n] of kindCount) byKind[k] = n
  const facets: SessionsFacets = {
    byState: stateCount,
    byDesk: [...deskCount.values()].sort((a, b) => idCmp(a.key, b.key)),
    byCreator: creatorCount,
    byKind,
    byAge: ageCount,
  }
  return { total: m, memoryMB, ...(groups ? { groups } : {}), facets, offset, limit, rows }
}
