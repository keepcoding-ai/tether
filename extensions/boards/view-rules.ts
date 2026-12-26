// What the list and the panel of a board compute from the summaries of its cut: when an issue counts as still, the panel's numbers
// and sections, the order of a column and the groups. Pure, like filter-rules.ts: no zod, no DOM, no disk, no clock (`now` comes
// in), so the screen and the tests run the very same code. Nothing here changes an issue or the board: these are readings.
// Only what the issues' `Summary` carries is used: the stage, `rest` (suspended, hibernated), `counts.blocked`, `withYou`, `now`,
// `owner`, `tags`, `updated`. Desk and folder are not in it yet (slice Q3), so no rule here speaks of them.
import { impededBy, reviewOf } from '../issues/hold-view.ts'
import type { Summary } from '../issues/schema.ts'
import { daysAgo, fold, type Stage } from './filter-rules.ts'
import { deskAway, ownerAway } from '../issues/away-rules.ts'
import { PAUSE_NAME, STAGE_NAME } from '../issues/words.ts'

/** An open issue untouched for this many days or more is "parada" (the list's tidy group and the panel's number). */
export const STALE_DAYS = 5
/** Rows of the list, and lines of a panel section, before "mais"; and what each press of "mais" adds. */
export const LIST_FIRST = 20
export const PANEL_FIRST = 5
export const MORE_STEP = 40
/** Issues a panel number lists in its menu. */
export const MENU_MAX = 12

// ---- what an issue is, for the views ---------------------------------------------------------

/** Not closed and not resting: what the panel counts as alive. */
export const isLive = (s: Pick<Summary, 'stage' | 'rest'>): boolean => s.stage !== 'closed' && s.rest === undefined
/** The days since the issue last changed, on the local calendar. */
export const daysStill = (s: Pick<Summary, 'updated'>, now: number): number => daysAgo(s.updated, now)
/** Open, awake, and no change for STALE_DAYS or more. */
export const isStale = (s: Summary, now: number): boolean => isLive(s) && daysStill(s, now) >= STALE_DAYS
/** Awake, of a moment other than `impeded`, with a blocked leaf in its plan. */
export const hasBlockedStep = (s: Summary): boolean => isLive(s) && s.stage !== 'impeded' && s.counts.blocked > 0
/** Awake, started and with nobody working on it. */
export const isImpeded = (s: Pick<Summary, 'stage' | 'rest'>): boolean => isLive(s) && s.stage === 'impeded'
/** Open and suspended. Hibernated is not counted. */
export const isSuspended = (s: Summary): boolean => s.stage !== 'closed' && s.rest === 'suspended'

/** The nearest deadline still to come among the impeded issues (`reviewOf`): when one of them starts to say something else with no event of the daemon's. */
export function nextReview(items: readonly Summary[], now: number): number | undefined {
  let next: number | undefined
  for (const s of items) {
    const review = s.stage === 'impeded' ? reviewOf(s, now) : undefined
    const at = review === undefined ? NaN : Date.parse(review)
    if (at > now && (next === undefined || at < next)) next = at
  }
  return next
}

/** The tokens of the "momento" column, in the order a person reads them; a resting issue shows its rest. */
export const TOKENS = ['planning', 'impeded', 'doing', 'presenting', 'closed', 'suspended', 'hibernated'] as const
export type Token = (typeof TOKENS)[number]
/** The word for a token as one issue says it ("andando", "suspensa"). */
export const tokenName = (t: Token): string => (t === 'suspended' || t === 'hibernated' ? PAUSE_NAME[t] : STAGE_NAME[t])
export const tokenOf = (s: Pick<Summary, 'stage' | 'rest'>): Token => (s.stage !== 'closed' && s.rest ? s.rest : s.stage)

// ---- the panel -------------------------------------------------------------------------------

export type NumberKey = 'me' | 'stop' | 'blk' | 'sus' | Stage

export interface OwnerCount { slot: string; name: string; /** It is of another machine. */ away?: true; n: number; by: Partial<Record<Stage, number>> }

export interface Panel {
  /** Awake issues that wait for the person: something is hers to answer or check (`withYou`), or the turn is hers (`impededBy`). */
  me: Summary[]
  /** The ones with no change for STALE_DAYS (the number "paradas"). */
  stop: Summary[]
  /** The ones of another moment with a blocked step (the number "com passo impedido"); `impeded` ones are counted in `by` alone. */
  blk: Summary[]
  sus: Summary[]
  /** The section "Impedidas": impeded and not waiting for the person (those are in `me` alone). */
  imp: Summary[]
  /** The section "Parou": stale or suspended, and not impeded. */
  still: Summary[]
  /** The section "Andando agora": awake, in `doing`, with a step impeded or not. */
  go: Summary[]
  /** One list per stage the board shows. */
  by: Record<Stage, Summary[]>
  owners: OwnerCount[]
}

const NO_OWNER = 'sem dono'

/**
 * The panel's numbers and sections for the summaries of a cut (in the order given). `stages` are the columns the board shows: the
 * ones the filter lets in. A stage's list is what is loaded of it; the column's number is `totals[stage]` when the daemon counted
 * more than was loaded.
 */
export function panelOf(items: readonly Summary[], stages: readonly Stage[], now: number): Panel {
  const p: Panel = { me: [], stop: [], blk: [], sus: [], imp: [], still: [], go: [], by: { planning: [], impeded: [], doing: [], presenting: [], closed: [] }, owners: [] }
  const own = new Map<string, OwnerCount>()
  for (const s of items) {
    if (stages.includes(s.stage)) p.by[s.stage].push(s)
    const live = isLive(s)
    // The turn may be the person's with nothing of hers to answer: the owner was called and did not.
    const mine = s.withYou > 0 || impededBy(s, now)?.turn === 'you'
    if (live && mine) p.me.push(s)
    const stale = isStale(s, now), sus = isSuspended(s)
    if (stale) p.stop.push(s)
    if (hasBlockedStep(s)) p.blk.push(s)
    if (sus) p.sus.push(s)
    if (isImpeded(s)) { if (!mine) p.imp.push(s) } else if (stale || sus) p.still.push(s)
    if (live && s.stage === 'doing') p.go.push(s)
    if (live) {
      const slot = s.owner ?? ''
      let o = own.get(slot)
      if (!o) own.set(slot, (o = { slot, name: ownerAway(s) ?? (s.ownerName || (slot === '' ? NO_OWNER : slot)), ...(s.away?.owner ? { away: true as const } : {}), n: 0, by: {} }))
      o.n++
      o.by[s.stage] = (o.by[s.stage] ?? 0) + 1
    }
  }
  p.owners = [...own.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name))
  return p
}

/** What a panel number counts, as the issues it opens. */
export function listOf(p: Panel, k: NumberKey): Summary[] {
  return k === 'me' ? p.me : k === 'stop' ? p.stop : k === 'blk' ? p.blk : k === 'sus' ? p.sus : p.by[k]
}

/** Why an issue is in "Parou", in the words of the panel. */
export type StillWhy = { kind: 'suspended' } | { kind: 'stale'; days: number; token: Token }
export function whyStill(s: Summary, now: number): StillWhy {
  if (isSuspended(s)) return { kind: 'suspended' }
  return { kind: 'stale', days: daysStill(s, now), token: tokenOf(s) }
}

// ---- the order of a column -------------------------------------------------------------------

export const SORT_KEYS = ['title', 'moment', 'me', 'owner', 'changed'] as const
export type SortKey = (typeof SORT_KEYS)[number]
export interface SortState { sort: SortKey; desc: boolean }

/** A click on a header: a new column sorts ascending, the same one reverses, and once more it goes back to the board's own order. */
export function nextSort(cur: SortState | undefined, k: SortKey): SortState | undefined {
  if (!cur || cur.sort !== k) return { sort: k, desc: false }
  return cur.desc ? undefined : { sort: k, desc: true }
}

/** The daemon's order: newest first, the id breaks a tie. */
export const newestFirst = (a: Pick<Summary, 'updated' | 'id'>, b: Pick<Summary, 'updated' | 'id'>): number =>
  (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

const stamp = (s: Pick<Summary, 'updated'>): number => Date.parse(s.updated)

/**
 * The items sorted by a column, stable: equal ones keep the order they came in, in both directions. A column ascending reads
 * "mexida" as the most recent first, "com você" as what waits first. Passing: it returns a new array and touches nothing else.
 */
export function sortItems(items: readonly Summary[], st: SortState): Summary[] {
  const d = st.desc ? -1 : 1
  const cmp = (a: Summary, b: Summary): number => {
    const recent = stamp(b) - stamp(a) // the changed column, ascending: newest first
    switch (st.sort) {
      case 'title': { const x = fold(a.title), y = fold(b.title); return (x < y ? -1 : x > y ? 1 : 0) || recent }
      case 'owner': { const x = fold(a.ownerName || NO_OWNER), y = fold(b.ownerName || NO_OWNER); return (x < y ? -1 : x > y ? 1 : 0) || recent }
      case 'moment': return TOKENS.indexOf(tokenOf(a)) - TOKENS.indexOf(tokenOf(b)) || recent
      case 'me': {
        const x = isLive(a) && a.withYou > 0 ? 0 : 1, y = isLive(b) && b.withYou > 0 ? 0 : 1
        return x - y || (x === 0 ? recent : -recent)
      }
      case 'changed': return recent
    }
  }
  return items.map((s, i) => ({ s, i })).sort((a, b) => d * cmp(a.s, b.s) || a.i - b.i).map((x) => x.s)
}

// ---- the groups ------------------------------------------------------------------------------

export type Grouping = 'none' | 'agent' | 'tag' | 'desk' | 'tidy'
export const GROUP_LABEL: Record<Exclude<Grouping, 'none'>, string> = { agent: 'Agente', tag: 'Etiqueta', desk: 'Mesa', tidy: 'Arrumar' }
/** What is out of order, each under its own name, in the order the groups show. */
export const TIDY_LABEL = { tag: 'sem etiqueta', owner: 'sem dono', stale: 'paradas' } as const
export type TidyKey = keyof typeof TIDY_LABEL
const TIDY_KEYS = Object.keys(TIDY_LABEL) as TidyKey[]

/** What is out of order in an open, awake issue. */
export const tidyOf = (s: Summary, now: number): TidyKey[] =>
  !isLive(s) ? [] : [s.tags.length === 0 && 'tag', !s.owner && 'owner', isStale(s, now) && 'stale'].filter((x): x is TidyKey => x !== false)

export interface Group { key: string; label: string; items: Summary[] }

const COLLATOR = new Intl.Collator()

/** What the key of a desk of another machine starts with: it goes by its name, apart from every id. */
const AWAY_DESK = '\0'

/** The groups of an ordered list: an issue is in every group it belongs to (two tags, two groups); the order inside a group is kept. */
export function groupsOf(items: readonly Summary[], by: Exclude<Grouping, 'none'>, now: number, deskName: (id: string) => string = (id) => id): Group[] {
  const keysOf = (s: Summary): string[] => by === 'agent' ? [s.owner ?? ''] : by === 'tag' ? (s.tags.length > 0 ? s.tags : ['']) : by === 'desk' ? [s.desk ?? (deskAway(s) ? AWAY_DESK + s.away!.desk! : '')] : tidyOf(s, now)
  const labelOf = (k: string): string => by === 'tidy' ? TIDY_LABEL[k as TidyKey] : by === 'agent' ? (k === '' ? NO_OWNER : k) : by === 'desk' ? (k === '' ? 'sem mesa' : k.startsWith(AWAY_DESK) ? deskAway({ away: { desk: k.slice(1) } })! : deskName(k)) : (k === '' ? 'sem etiqueta' : k)
  const groups = new Map<string, Group>()
  for (const s of items) {
    for (const k of keysOf(s)) {
      let g = groups.get(k)
      if (!g) groups.set(k, (g = { key: k, label: by === 'agent' ? ownerAway(s) ?? (s.ownerName || labelOf(k)) : labelOf(k), items: [] }))
      g.items.push(s)
    }
  }
  const rank = (g: Group): number => (by === 'tidy' ? TIDY_KEYS.indexOf(g.key as TidyKey) : 0)
  return [...groups.values()].sort((a, b) => Number(a.key === '') - Number(b.key === '') || rank(a) - rank(b) || COLLATOR.compare(a.label, b.label))
}

/** The key under which a group's fold is kept in the board. */
export const foldKey = (by: Grouping, group: string): string => `${by}.${group}`

