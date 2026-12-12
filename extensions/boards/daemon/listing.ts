// A board's issues over the issues' door: what the door filters natively goes down to it (stage, with_you, one tag, one owner or
// one `to`), and every summary that comes back is tested again with the filter's own rules, so the rules decide. All from memory
// (the door's `list` reads no file). Newest first, in pages by the door's cursor `updated|id`.
import type { IssuesDoor } from '../../issues/daemon.ts'
import type { ListQuery } from '../../issues/daemon/store.ts'
import type { Summary } from '../../issues/schema.ts'
import { passes, stagesOf, type Filter, type Stage } from '../filter-rules.ts'

type Door = Pick<IssuesDoor, 'list'>
const PAGE = 200

/** What the door can filter for this filter; `whole` says the door's answer is already the board's (nothing left to test). */
export function pushDown(f: Filter, stage: readonly Stage[]): { query: ListQuery; whole: boolean } {
  const query: ListQuery = { stage: [...stage] }
  let left = (f.me === 'q' || f.me === 'd' ? 1 : 0) + (f.date ? 1 : 0) + (f.text?.trim() ? 1 : 0)
  if (f.me === 'any') query.with_you = true
  if (f.tags && f.tags.v.length > 0) {
    if (f.tags.how === 'any' && f.tags.v.length === 1) { query.tag = f.tags.v[0]!; left++ } // the door folds case, the rules do not: tested again
    else left++
  }
  if (f.agent && f.agent.v.length > 0) {
    if (!f.agent.not && f.agent.v.length === 1 && f.agent.role === 'owner') query.owner = f.agent.v[0]!
    else if (!f.agent.not && f.agent.v.length === 1 && f.agent.role === 'to') query.to = f.agent.v[0]!
    else left++
  }
  return { query, whole: left === 0 }
}

export const cursorOf = (s: Pick<Summary, 'updated' | 'id'>): string => `${s.updated}|${s.id}`

export interface StagePage { stage: Stage; issues: Summary[]; total: number; next?: string }

/** The first `per` of one stage and how many there are in all. */
export async function firstPage(door: Door, f: Filter, stage: Stage, per: number, now: number): Promise<StagePage> {
  const { query, whole } = pushDown(f, [stage])
  if (whole) {
    const page = await door.list({ ...query, limit: per })
    return { stage, issues: page.issues.filter((s) => passes(f, s, now)), total: page.total, ...(page.next ? { next: page.next } : {}) }
  }
  const kept: Summary[] = []
  let total = 0
  for (let cursor: string | undefined; ;) {
    const page = await door.list({ ...query, limit: PAGE, ...(cursor ? { cursor } : {}) })
    for (const s of page.issues) if (passes(f, s, now)) { total++; if (kept.length < per) kept.push(s) }
    if (!page.next) break
    cursor = page.next
  }
  const last = kept.at(-1)
  return { stage, issues: kept, total, ...(last && total > kept.length ? { next: cursorOf(last) } : {}) }
}

/** The `per` after `after` in one stage, and the cursor of the next page when there is more. */
export async function pageAfter(door: Door, f: Filter, stage: Stage, after: string, per: number, now: number): Promise<{ issues: Summary[]; next?: string }> {
  const { query, whole } = pushDown(f, [stage])
  const out: Summary[] = []
  let more = false
  for (let cursor: string | undefined = after; ;) {
    const page = await door.list({ ...query, limit: whole ? Math.min(PAGE, per + 1) : PAGE, ...(cursor ? { cursor } : {}) })
    for (const s of page.issues) {
      if (!passes(f, s, now)) continue
      if (out.length < per) out.push(s)
      else { more = true; break }
    }
    if (more || !page.next) break
    cursor = page.next
  }
  const last = out.at(-1)
  return { issues: out, ...(more && last ? { next: cursorOf(last) } : {}) }
}

/** Every id the board shows (all its stages). Only ids are kept. */
export async function scanIds(door: Door, f: Filter, now: number): Promise<Map<string, Stage>> {
  const { query } = pushDown(f, stagesOf(f))
  const ids = new Map<string, Stage>()
  for (let cursor: string | undefined; ;) {
    const page = await door.list({ ...query, limit: PAGE, ...(cursor ? { cursor } : {}) })
    for (const s of page.issues) if (passes(f, s, now)) ids.set(s.id, s.stage)
    if (!page.next) break
    cursor = page.next
  }
  return ids
}
