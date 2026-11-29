// The Mural's order and the Panel's counts and lists (extensions/efforts/renderer/mural-rules.ts).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Summary } from '../../extensions/efforts/rules.ts'
import { muralOrder, muralRank, panelData, RECENT_LIMIT, rowStatuses } from '../../extensions/efforts/renderer/mural-rules.ts'

let n = 0
const eff = (o: Partial<Summary> & { title: string }): Summary => ({
  id: `e_${++n}`, status: 'queued', owner: 'a1', ownerName: 'Ana', labels: [], openDecisions: 0, attachments: 0,
  updated: new Date(2026, 10, 29, 10, 0, 0).toISOString(), updatedBy: 'a1', ...o,
})
const at = (h: number): string => new Date(2026, 10, 29, h, 0, 0).toISOString()

describe('mural order', () => {
  test('decisions first, then doing, review, stalled, queued, and done last', () => {
    const done = eff({ title: 'd', status: 'done', updated: at(23) })
    const queued = eff({ title: 'q', status: 'queued' })
    const stalled = eff({ title: 's', status: 'stalled' })
    const review = eff({ title: 'r', status: 'review' })
    const doing = eff({ title: 'g', status: 'doing' })
    const asking = eff({ title: 'a', status: 'queued', openDecisions: 1, updated: at(1) })
    assert.deepEqual(muralOrder([done, queued, stalled, review, doing, asking]).map(e => e.title), ['a', 'g', 'r', 's', 'q', 'd'])
  })

  test('inside a rank the most recently touched comes first, ties by id; the input is not changed', () => {
    const a = eff({ title: 'a', status: 'doing', updated: at(9) })
    const b = eff({ title: 'b', status: 'doing', updated: at(12) })
    const c = eff({ title: 'c', status: 'doing', updated: at(12) })
    const input = [a, c, b]
    assert.deepEqual(muralOrder(input).map(e => e.title), ['b', 'c', 'a'])
    assert.deepEqual(input.map(e => e.title), ['a', 'c', 'b'])
  })

  test('a done effort with a decision still goes first', () => {
    assert.equal(muralRank({ status: 'done', openDecisions: 1 }), 0)
    assert.ok(muralRank({ status: 'done', openDecisions: 0 }) > muralRank({ status: 'queued', openDecisions: 0 }))
  })
})

describe('panel data', () => {
  const A = eff({ title: 'A', status: 'doing', owner: 'a1', ownerName: 'Ana', updated: at(9) })
  const B = eff({ title: 'B', status: 'stalled', owner: 'a2', ownerName: 'Bia', updated: at(11) })
  const C = eff({ title: 'C', status: 'doing', owner: 'a2', ownerName: 'Bia', openDecisions: 2, question: { id: 'q1', text: 'Telha?', askedByName: 'Bia' }, updated: at(13) })
  const D = eff({ title: 'D', status: 'done', owner: 'a1', ownerName: 'Ana', updated: at(7) })

  test('counts per status', () => {
    assert.deepEqual(panelData([A, B, C, D]).counts, { queued: 0, doing: 2, stalled: 1, review: 0, done: 1 })
    assert.deepEqual(panelData([]).counts, { queued: 0, doing: 0, stalled: 0, review: 0, done: 0 })
  })

  test('"Com você" and "Parados" list the right efforts, newest first', () => {
    const p = panelData([A, B, C, D])
    assert.deepEqual(p.withYou.map(e => e.title), ['C'])
    assert.deepEqual(p.stalled.map(e => e.title), ['B'])
    assert.equal(p.withYou[0]!.question?.text, 'Telha?')
  })

  test('"Mexidos por último" keeps the ten newest', () => {
    const many = Array.from({ length: 14 }, (_, i) => eff({ title: `m${i}`, updated: new Date(2026, 10, 1 + i).toISOString() }))
    const p = panelData(many)
    assert.equal(p.recent.length, RECENT_LIMIT)
    assert.equal(p.recent[0]!.title, 'm13')
    assert.equal(p.recent[9]!.title, 'm4')
  })

  test('one row per owner, by name, with the count per status', () => {
    const p = panelData([A, B, C, D])
    assert.deepEqual(p.byOwner.map(r => [r.name, r.total]), [['Ana', 2], ['Bia', 2]])
    assert.deepEqual(rowStatuses(p.byOwner[0]!), ['doing', 'done'])
    assert.equal(p.byOwner[1]!.counts.stalled, 1)
  })
})
