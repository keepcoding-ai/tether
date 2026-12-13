// The members of a channel in pages (the rich box of the app asks them this way): a stable order (the members the app lists last after
// the others, then display name, then id), the
// filters applied here (a text, desks, states) and a cursor that names the last row of the page before. Pure: the caller gives the
// names and, only when asked, the facts of a member (its desk and state), so a page with no desk or state filter reads the facts
// of its own rows alone.
import type { PaneState } from '../../../app/shared/pane-state.ts'

// The same alphabetical order the app's lists use (renderer/names.ts): accents and case do not tell names apart, 2 before 10.
const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true })
const compareNamed = (a: { name: string; id: string }, b: { name: string; id: string }): number =>
  collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** The state chips of the box: the free and the working together ("vivo/ocupado"), and the three that stop or wait. */
export type MemberStateTag = 'live' | 'waiting' | 'suspended' | 'asleep'
export const MEMBER_STATE_TAGS: readonly MemberStateTag[] = ['live', 'waiting', 'suspended', 'asleep']

/** The default and the ceiling of a page. */
export const MEMBERS_PAGE = 50
export const MEMBERS_PAGE_MAX = 200

export interface MembersPageArgs {
  cursor?: string
  limit: number
  query?: string
  desks?: readonly string[]
  states?: readonly MemberStateTag[]
  /** Members the app lists last, under their own heading ("Sem mesa": live agents no pane shows); the order stays by name inside. */
  last?: readonly string[]
}

/** What a member is, for the filters: its desk (absent: none known) and its pane's state (absent: no pane says it). */
export interface MemberFacts { desk?: string; state?: PaneState; ended?: boolean }

/**
 * The paged form when the request carries any of `cursor`, `limit`, `query`, `desks`, `states`; undefined otherwise (the request
 * answers the whole list as before). Unknown states and non-text entries are dropped; the limit is kept between 1 and the ceiling.
 */
export function pageArgsOf(a: Record<string, unknown>): MembersPageArgs | undefined {
  if (!['cursor', 'limit', 'query', 'desks', 'states', 'last'].some(k => a[k] !== undefined)) return undefined
  const texts = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : undefined)
  const desks = texts(a.desks)
  const states = texts(a.states)?.filter((s): s is MemberStateTag => (MEMBER_STATE_TAGS as readonly string[]).includes(s))
  const last = texts(a.last)
  const raw = typeof a.limit === 'number' && Number.isFinite(a.limit) ? Math.floor(a.limit) : MEMBERS_PAGE
  return {
    limit: Math.min(Math.max(raw, 1), MEMBERS_PAGE_MAX),
    ...(typeof a.cursor === 'string' && a.cursor !== '' ? { cursor: a.cursor } : {}),
    ...(typeof a.query === 'string' && a.query.trim() !== '' ? { query: a.query.trim() } : {}),
    ...(desks && desks.length > 0 ? { desks } : {}),
    ...(states && states.length > 0 ? { states } : {}),
    ...(last && last.length > 0 ? { last } : {}),
  }
}

/** The state chip a member answers to: none for an ended process (it is neither alive nor stopped on purpose). */
export function stateTagOf(f: MemberFacts): MemberStateTag | undefined {
  if (f.ended || f.state === undefined) return undefined
  return f.state === 'busy' || f.state === 'idle' ? 'live' : f.state
}

const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** The text matches the name or the id, ignoring case and accents. */
export function matchesQuery(m: { id: string; name: string }, query: string | undefined): boolean {
  if (query === undefined) return true
  const q = fold(query)
  return fold(m.name).includes(q) || m.id.toLowerCase().includes(q)
}

/** A member's place in the order: the band (0, or 1 for the members listed last) and then the name. */
interface Placed { id: string; name: string; band: number }
const comparePlaced = (a: Placed, b: Placed): number => a.band - b.band || compareNamed(a, b)
// The cursor names the last row of the page before; a cursor of two (before the band existed) reads as the first band.
const cursorOf = (m: Placed): string => JSON.stringify(m.band === 0 ? [m.name, m.id] : [m.name, m.id, m.band])
const afterCursor = (cursor: string): Placed | undefined => {
  try {
    const v: unknown = JSON.parse(cursor)
    return Array.isArray(v) && typeof v[0] === 'string' && typeof v[1] === 'string' ? { name: v[0], id: v[1], band: v[2] === 1 ? 1 : 0 } : undefined
  } catch { return undefined }
}

/**
 * One page of members. `facts` is asked only while a desk or state filter is on (then for each member the text kept); `total` is
 * how many pass every filter. `next` is present when rows are left after this page. A cursor that cannot be read starts over.
 */
export function membersPage<M extends { id: string; name: string }>(members: readonly M[], args: MembersPageArgs, facts: (id: string) => MemberFacts): { items: M[]; next?: string; total: number } {
  const filtered = members.filter(m => matchesQuery(m, args.query))
  const byFacts = args.desks !== undefined || args.states !== undefined
  const kept = !byFacts ? filtered : filtered.filter(m => {
    const f = facts(m.id)
    if (args.desks && (f.desk === undefined || !args.desks.includes(f.desk))) return false
    if (args.states) { const t = stateTagOf(f); if (t === undefined || !args.states.includes(t)) return false }
    return true
  })
  const last = args.last !== undefined ? new Set(args.last) : undefined
  const placed = kept.map(m => ({ m, p: { id: m.id, name: m.name, band: last?.has(m.id) ? 1 : 0 } }))
  const sorted = placed.sort((a, b) => comparePlaced(a.p, b.p))
  const from = args.cursor !== undefined ? afterCursor(args.cursor) : undefined
  const start = from ? sorted.findIndex(x => comparePlaced(x.p, from) > 0) : 0
  const rest = start < 0 ? [] : sorted.slice(start)
  const page = rest.slice(0, args.limit)
  return { items: page.map(x => x.m), ...(rest.length > args.limit ? { next: cursorOf(page[page.length - 1]!.p) } : {}), total: sorted.length }
}
