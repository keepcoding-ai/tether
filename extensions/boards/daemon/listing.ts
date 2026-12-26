// A board's issues over the issues' door: what the door filters natively goes down to it (stage, with_you, one tag, one owner or
// one `to`), and every summary that comes back is tested again with the filter's own rules, so the rules decide. All from memory
// (the door's `list` reads no file). Newest first, in pages by the door's cursor `updated|id`.
import type { IssuesDoor } from '../../issues/daemon.ts'
import type { ListQuery } from '../../issues/daemon/store.ts'
import { ownerHere } from '../../issues/away-rules.ts'
import type { Summary } from '../../issues/schema.ts'
import { agentRef } from '../away-refs.ts'
import { STAGES, momRests, passes, stagesOf, type Env, type Filter, type Stage } from '../filter-rules.ts'

type Door = Pick<IssuesDoor, 'list'>
const PAGE = 200

/** What the door can filter for this filter; `whole` says the door's answer is already the board's (nothing left to test). */
export function pushDown(f: Filter, stage: readonly Stage[]): { query: ListQuery; whole: boolean } {
  const query: ListQuery = { stage: [...stage] }
  let left = (f.me === 'q' || f.me === 'd' ? 1 : 0) + (f.dir && f.dir.length > 0 ? 1 : 0) + (f.date ? 1 : 0) + (f.text?.trim() ? 1 : 0)
  if (f.me === 'any') query.with_you = true
  if (f.tags && f.tags.v.length > 0) {
    if (f.tags.how === 'any' && f.tags.v.length === 1) { query.tag = f.tags.v[0]!; left++ } // the door folds case, the rules do not: tested again
    else left++
  }
  if (f.agent && f.agent.v.length > 0) {
    const one = f.agent.v[0]!
    if (!f.agent.not && f.agent.v.length === 1 && f.agent.role === 'owner') query.owner = agentRef(one)?.id ?? one
    else if (!f.agent.not && f.agent.v.length === 1 && f.agent.role === 'to') query.to = agentRef(one)?.id ?? one
    // The door compares ids alone, and an agent of another machine may have the id of one here: tested again. The person is one everywhere.
    if (query.to !== 'user') left++
  }
  // A rest in the moments is decided by the rules (a suspended one is in any stage; the door's total counts them all).
  return { query, whole: left === 0 && momRests(f).length === 0 }
}

const wantsHibernated = (f: Filter): boolean => f.mom?.includes('hibernated') === true
const newest = (a: Pick<Summary, 'updated' | 'id'>, b: Pick<Summary, 'updated' | 'id'>): number => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/**
 * Everything the board shows in these stages, newest first, when the moments name `hibernated`: the issues' list leaves the hibernated
 * out unless a pause filter asks, and that filter (`pause: 'hibernated'`) answers only the hibernated, so there are TWO reads of the
 * door (the stage filter as always, and the same filter with `pause: 'hibernated'`), both tested again by the rules and joined.
 */
async function gatherWithHibernated(door: Door, f: Filter, stages: readonly Stage[], now: number, env?: Env): Promise<Summary[]> {
  const { query } = pushDown(f, stages)
  const seen = new Map<string, Summary>()
  for (const q of [query, { ...query, pause: 'hibernated' as const }]) {
    for (let cursor: string | undefined; ;) {
      const page = await door.list({ ...q, limit: PAGE, ...(cursor ? { cursor } : {}) })
      for (const s of page.issues) if (passes(f, s, now, undefined, env)) seen.set(s.id, s)
      if (!page.next) break
      cursor = page.next
    }
  }
  return [...seen.values()].sort(newest)
}

export const cursorOf = (s: Pick<Summary, 'updated' | 'id'>): string => `${s.updated}|${s.id}`

export interface StagePage { stage: Stage; issues: Summary[]; total: number; next?: string }

/** The first `per` of one stage and how many there are in all. */
export async function firstPage(door: Door, f: Filter, stage: Stage, per: number, now: number, env?: Env): Promise<StagePage> {
  if (wantsHibernated(f)) {
    const all = await gatherWithHibernated(door, f, [stage], now, env)
    const kept = all.slice(0, per), last = kept.at(-1)
    return { stage, issues: kept, total: all.length, ...(last && all.length > kept.length ? { next: cursorOf(last) } : {}) }
  }
  const { query, whole } = pushDown(f, [stage])
  if (whole) {
    const page = await door.list({ ...query, limit: per })
    return { stage, issues: page.issues.filter((s) => passes(f, s, now, undefined, env)), total: page.total, ...(page.next ? { next: page.next } : {}) }
  }
  const kept: Summary[] = []
  let total = 0
  for (let cursor: string | undefined; ;) {
    const page = await door.list({ ...query, limit: PAGE, ...(cursor ? { cursor } : {}) })
    for (const s of page.issues) if (passes(f, s, now, undefined, env)) { total++; if (kept.length < per) kept.push(s) }
    if (!page.next) break
    cursor = page.next
  }
  const last = kept.at(-1)
  return { stage, issues: kept, total, ...(last && total > kept.length ? { next: cursorOf(last) } : {}) }
}

/** The `per` after `after` in one stage, and the cursor of the next page when there is more. */
export async function pageAfter(door: Door, f: Filter, stage: Stage, after: string, per: number, now: number, env?: Env): Promise<{ issues: Summary[]; next?: string }> {
  if (wantsHibernated(f)) {
    const rest = (await gatherWithHibernated(door, f, [stage], now, env)).filter((s) => newest({ updated: after.split('|')[0] ?? '', id: after.split('|')[1] ?? '' }, s) < 0)
    const out = rest.slice(0, per), last = out.at(-1)
    return { issues: out, ...(last && rest.length > out.length ? { next: cursorOf(last) } : {}) }
  }
  const { query, whole } = pushDown(f, [stage])
  const out: Summary[] = []
  let more = false
  for (let cursor: string | undefined = after; ;) {
    const page = await door.list({ ...query, limit: whole ? Math.min(PAGE, per + 1) : PAGE, ...(cursor ? { cursor } : {}) })
    for (const s of page.issues) {
      if (!passes(f, s, now, undefined, env)) continue
      if (out.length < per) out.push(s)
      else { more = true; break }
    }
    if (more || !page.next) break
    cursor = page.next
  }
  const last = out.at(-1)
  return { issues: out, ...(more && last ? { next: cursorOf(last) } : {}) }
}

/** Every issue the board shows (all its stages), as the door gave them: the summaries are the door's own memory, not copies. Newest first. */
export async function scanSummaries(door: Door, f: Filter, now: number, env?: Env): Promise<Summary[]> {
  if (wantsHibernated(f)) return gatherWithHibernated(door, f, stagesOf(f), now, env)
  const out: Summary[] = []
  const { query } = pushDown(f, stagesOf(f))
  for (let cursor: string | undefined; ;) {
    const page = await door.list({ ...query, limit: PAGE, ...(cursor ? { cursor } : {}) })
    for (const s of page.issues) if (passes(f, s, now, undefined, env)) out.push(s)
    if (!page.next) break
    cursor = page.next
  }
  return out
}

/** Every id the board shows (all its stages). Only ids are kept. */
export async function scanIds(door: Door, f: Filter, now: number, env?: Env): Promise<Map<string, Stage>> {
  return new Map((await scanSummaries(door, f, now, env)).map((s) => [s.id, s.stage]))
}

/** The folders of the slots that own some issue, sorted: the choices of the `dir` condition (an owner whose folder is unknown adds none). */
export async function foldersOf(door: Door, env: Env | undefined): Promise<string[]> {
  const owners = new Set<string>()
  const out = new Set<string>()
  for (let cursor: string | undefined; ;) {
    const page = await door.list({ stage: [...STAGES], limit: PAGE, ...(cursor ? { cursor } : {}) })
    for (const s of page.issues) {
      const owner = ownerHere(s)
      if (!owner || owners.has(owner)) continue
      owners.add(owner)
      const d = env?.folderOf?.(owner)
      if (d !== undefined) out.add(d)
    }
    if (!page.next) break
    cursor = page.next
  }
  return [...out].sort((x, y) => x.localeCompare(y))
}
