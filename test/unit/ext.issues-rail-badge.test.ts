// The number on the Issues icon of the left rail: right from the start (the waiting issues read once, pad never opened), then one id
// per event, no rescan; zero is no badge; the host hears only when the number changes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Summary } from '../../extensions/issues/schema.ts'
import type { IssueListPage } from '../../extensions/issues/renderer/client.ts'
import { RailBadge, railCount, type RailCount } from '../../extensions/issues/renderer/rail-badge.ts'

const counts = { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }
const issue = (id: string, o: Partial<Summary> = {}): Summary => ({
  id, number: 1, title: id, stage: 'doing', owner: 'a1', ownerName: 'Ana', tags: [], created: '2026-12-01T00:00:00Z', updated: '2026-12-01T00:00:00Z',
  withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0, counts: { ...counts }, ...o,
}) as Summary
const page = (issues: Summary[]): IssueListPage => ({ issues, total: issues.length, counts: {} as IssueListPage['counts'], broken: 0 })

function rig(): { badge: RailBadge; sets: Array<RailCount | undefined>; reads: number } {
  const sets: Array<RailCount | undefined> = []
  return { badge: new RailBadge((b) => { sets.push(b) }), sets, reads: 0 }
}

test('startup: 2 waiting of 3 → badge 2, attention tone', async () => {
  const r = rig()
  let reads = 0
  await r.badge.reading(async () => { reads++; return page([issue('a', { withYou: 1 }), issue('b', { withYou: 2 }), issue('c')]) })
  assert.equal(reads, 1)
  assert.equal(r.sets.length, 1)
  assert.equal(r.sets[0]?.count, 2)
  assert.equal(r.sets[0]?.attention, true)
})

test('a summary that stops waiting → 1; closed leaves; none → undefined', async () => {
  const r = rig()
  await r.badge.reading(async () => page([issue('a', { withYou: 1 }), issue('b', { withYou: 1 })]))
  r.badge.seen('a', issue('a', { withYou: 0 }))
  assert.equal(r.sets.at(-1)?.count, 1)
  r.badge.seen('b', issue('b', { withYou: 1, stage: 'closed' }))
  assert.equal(r.sets.at(-1), undefined)
  r.badge.seen('c', issue('c', { withYou: 1 }))
  assert.equal(r.sets.at(-1)?.count, 1)
  r.badge.seen('c', undefined)
  assert.equal(r.sets.at(-1), undefined)
})

test('reopen and hibernated: reopened counts again, hibernated does not', () => {
  const r = rig()
  r.badge.seen('a', issue('a', { withYou: 1, stage: 'closed' }))
  assert.equal(r.sets.length, 0)
  r.badge.seen('a', issue('a', { withYou: 1 }))
  assert.equal(r.sets.at(-1)?.count, 1)
  r.badge.seen('a', issue('a', { withYou: 1, pause: { kind: 'hibernated', by: 'a1', byName: 'Ana', at: '2026-12-02T00:00:00Z' } } as Partial<Summary>))
  assert.equal(r.sets.at(-1), undefined)
})

test('the same number twice → setBadge once', () => {
  const r = rig()
  r.badge.seen('a', issue('a', { withYou: 1 }))
  r.badge.seen('a', issue('a', { withYou: 3 }))
  r.badge.seen('b', issue('b'))
  assert.equal(r.sets.length, 1)
})

test('an event heard while the reading is out wins over the reading', async () => {
  const r = rig()
  let release!: () => void
  const wait = new Promise<void>((res) => { release = res })
  const reading = r.badge.reading(async () => { await wait; return page([issue('a', { withYou: 1 })]) })
  r.badge.seen('a', issue('a', { withYou: 0 }))
  release()
  await reading
  assert.equal(r.sets.length, 0)
})

test('zero is no badge', () => { assert.equal(railCount(0), undefined); assert.equal(railCount(1)?.tooltip, '1 issue espera por você') })

test('a closed issue with a choice between versions counts, read at the start or told later', async () => {
  const r = rig()
  const closed = (id: string, choices?: number): Summary => ({ id, stage: 'closed', withYou: choices ?? 0, ...(choices ? { choices } : {}) }) as unknown as Summary
  await r.badge.reading(async () => ({ issues: [closed('i_1', 1), closed('i_2')], total: 2 }) as never)
  assert.equal(r.sets.at(-1)?.count, 1)
  r.badge.seen('i_2', closed('i_2', 1))
  assert.equal(r.sets.at(-1)?.count, 2)
  r.badge.seen('i_1', closed('i_1'))
  assert.equal(r.sets.at(-1)?.count, 1)
})
