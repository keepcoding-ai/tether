// The board's reading of the issues' door when its moments name a rest (extensions/boards/daemon/listing.ts): `suspended` is read
// with the open columns (the door's total counts them all, so the rules decide); `hibernated` takes a SECOND read of the door,
// the same filter with `pause: 'hibernated'` (the door's default list leaves them out, and a pause filter answers only the paused),
// and joins both newest first. With no rest the reading is what it was: one read per page, hibernated never asked for.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Summary } from '../../extensions/issues/schema.ts'
import type { ListQuery } from '../../extensions/issues/daemon/store.ts'
import { firstPage, pageAfter, scanIds } from '../../extensions/boards/daemon/listing.ts'

const NOW = Date.parse('2026-12-12T12:00:00Z')
const at = (n: number): string => new Date(NOW - n * 3_600_000).toISOString()
const mk = (n: number, stage: Summary['stage'], rest?: 'suspended' | 'hibernated'): Summary => ({
  id: `i_${String(n).padStart(7, '0')}`, number: n, title: `T${n}`, stage, to: 'user', toName: 'você', openedBy: 'user', openedByName: 'você', tags: [], created: at(100), updated: at(n),
  withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0, counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 },
  ...(rest ? { rest, pause: { kind: rest, by: 'user', byName: 'você', at: at(n) } } : {}),
} as Summary)
const ALL = [mk(1, 'doing'), mk(2, 'doing', 'suspended'), mk(3, 'doing', 'hibernated'), mk(4, 'planning', 'hibernated'), mk(5, 'planning', 'suspended'), mk(6, 'planning'), mk(7, 'closed')]

/** The store's own rules for what the boards ask: stage, `pause` ('any' = every paused one), and no hibernated unless a pause filter asks. */
function door() {
  const asked: ListQuery[] = []
  return {
    asked,
    list: (q: ListQuery = {}) => {
      asked.push(q)
      let xs = ALL.filter((s) => (q.stage?.length ? q.stage.includes(s.stage) : s.stage !== 'closed'))
      if (q.pause !== undefined) xs = xs.filter((s) => (q.pause === 'any' ? s.pause !== undefined : s.pause?.kind === q.pause))
      else xs = xs.filter((s) => s.pause?.kind !== 'hibernated')
      xs = xs.sort((a, b) => (a.updated < b.updated ? 1 : -1))
      const from = q.cursor?.split('|')[1]
      const rest = from === undefined ? xs : xs.slice(xs.findIndex((s) => s.id === from) + 1)
      const issues = rest.slice(0, q.limit ?? 50)
      return Promise.resolve({ issues, total: xs.length, counts: {}, hibernated: 0, broken: 0, ...(rest.length > issues.length ? { next: `${issues.at(-1)!.updated}|${issues.at(-1)!.id}` } : {}) } as never)
    },
  }
}
const ids = (xs: readonly Summary[]): number[] => xs.map((s) => s.number)

describe('reading with a rest in the moments', () => {
  test('no rest: one read per page, the door\'s default, hibernated never asked for', async () => {
    const d = door()
    const p = await firstPage(d, { mom: ['planning', 'doing', 'presenting'] }, 'doing', 10, NOW)
    assert.deepEqual([ids(p.issues), p.total], [[1, 2], 2], 'the suspended one stays in its column, the hibernated one is not there')
    assert.equal(d.asked.length, 1)
    assert.equal(d.asked[0]!.pause, undefined)
  })

  test('suspended alone: the open columns, the rules decide who is in and the total counts only them', async () => {
    const d = door()
    const f = { mom: ['suspended' as const] }
    const doing = await firstPage(d, f, 'doing', 10, NOW)
    const planning = await firstPage(d, f, 'planning', 10, NOW)
    assert.deepEqual([ids(doing.issues), doing.total, ids(planning.issues), planning.total], [[2], 1, [5], 1])
    assert.ok(d.asked.every((q) => q.pause === undefined), 'no pause filter: the default list already has them')
  })

  test('hibernated: a second read with pause hibernated, joined newest first; the stage filter goes with both', async () => {
    const d = door()
    const f = { mom: ['planning' as const, 'doing' as const, 'presenting' as const, 'hibernated' as const] }
    const p = await firstPage(d, f, 'doing', 10, NOW)
    assert.deepEqual([ids(p.issues), p.total], [[1, 2, 3], 3])
    assert.deepEqual(d.asked.map((q) => [q.stage, q.pause]), [[['doing'], undefined], [['doing'], 'hibernated']])
    const only = await firstPage(d, { mom: ['hibernated' as const] }, 'planning', 10, NOW)
    assert.deepEqual(ids(only.issues), [4], 'a stage alone is not asked: only the hibernated of the column')
  })

  test('paging joins the two reads: the cursor of one page continues the other', async () => {
    const d = door()
    const f = { mom: ['planning' as const, 'doing' as const, 'presenting' as const, 'hibernated' as const] }
    const first = await firstPage(d, f, 'doing', 2, NOW)
    assert.deepEqual([ids(first.issues), first.next !== undefined], [[1, 2], true])
    const next = await pageAfter(d, f, 'doing', first.next!, 2, NOW)
    assert.deepEqual([ids(next.issues), next.next], [[3], undefined])
  })

  test('scanIds (what the board shows, for the live watch) has the hibernated and the suspended when named', async () => {
    const d = door()
    const got = await scanIds(d, { mom: ['suspended', 'hibernated'] }, NOW)
    assert.deepEqual([...got.keys()].sort(), ['i_0000002', 'i_0000003', 'i_0000004', 'i_0000005'])
  })
})
