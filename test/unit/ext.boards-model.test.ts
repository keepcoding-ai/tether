// What a board pane holds of its issues: the reading, the events laid over it (in place, moving, leaving), the pages and the word.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { BoardData, byNewest, cursorOf } from '../../extensions/boards/renderer/board-model.ts'
import type { IssuesAnswer } from '../../extensions/boards/renderer/client.ts'
import type { Summary } from '../../extensions/issues/schema.ts'

const NOW = new Date(2026, 11, 12, 15).getTime()
const sum = (n: number, o: Partial<Summary> = {}): Summary => ({
  id: `i_${String(n).padStart(7, '0')}`, number: n, title: `Issue ${n}`, stage: 'doing', owner: 's_a', ownerName: 'Ana', to: 'user', toName: 'Você', openedBy: 's_a', openedByName: 'Ana',
  tags: [], created: '2026-12-01T10:00:00.000Z', updated: `2026-12-10T10:00:${String(n % 60).padStart(2, '0')}.000Z`, withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
  counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, ...o,
})
const idsOf = (d: BoardData, s: 'planning' | 'doing' | 'presenting' | 'closed'): string[] => d.stage(s)!.issues.map((x) => x.id)
const answer = (): IssuesAnswer => ({
  id: 'b_a', rev: 3,
  stages: [
    { stage: 'planning', issues: [], total: 0 },
    { stage: 'doing', issues: [sum(5), sum(3), sum(1)], total: 7 },
    { stage: 'presenting', issues: [sum(2, { stage: 'presenting' })], total: 1 },
  ],
})
const ev = (s: Summary | undefined, id?: string, from?: 'planning' | 'doing' | 'presenting' | 'closed') => ({ board: 'b_a', id: id ?? s!.id, ...(s ? { summary: s } : {}), ...(from ? { from } : {}) })

describe('a reading and the events over it', () => {
  test('the reading sets the stages, the order is newest first with the id as the tie', () => {
    const d = new BoardData()
    d.read(answer())
    assert.deepEqual(d.stages, ['planning', 'doing', 'presenting'])
    assert.deepEqual(idsOf(d, 'doing'), [sum(5).id, sum(3).id, sum(1).id])
    assert.equal(d.totalAll(), 8)
    assert.equal(d.left('doing'), 4)
    assert.equal(d.after('doing'), cursorOf(sum(1)))
    const a = sum(1, { updated: 'same' }), b = sum(2, { updated: 'same' })
    assert.ok(byNewest(a, b) < 0)
  })

  test('a changed card stays in its stage and goes to the top; one that changes column moves; one that leaves goes', () => {
    const d = new BoardData()
    d.read(answer())
    const up = sum(1, { updated: '2026-12-12T09:00:00.000Z', title: 'Mudou' })
    const t1 = d.apply(ev(up))!
    assert.deepEqual([...t1.stages], ['doing'])
    assert.deepEqual(idsOf(d, 'doing'), [sum(1).id, sum(5).id, sum(3).id])
    assert.equal(d.stage('doing')!.total, 7, 'known issue: the total does not move')
    const t2 = d.apply(ev({ ...up, stage: 'presenting', updated: '2026-12-12T09:05:00.000Z' }))!
    assert.deepEqual([...t2.stages].sort(), ['doing', 'presenting'])
    assert.deepEqual(idsOf(d, 'presenting'), [sum(1).id, sum(2).id])
    assert.equal(d.stage('doing')!.total, 6)
    const t3 = d.apply(ev(undefined, sum(5).id))!
    assert.deepEqual([...t3.stages], ['doing'])
    assert.deepEqual(idsOf(d, 'doing'), [sum(3).id])
    assert.equal(d.apply(ev(undefined, 'i_zzzzzzz')), undefined, 'leaving what was never here changes nothing')
  })

  test('an older summary than the one held changes nothing; events that waited are laid over the reading in order', () => {
    const d = new BoardData()
    d.read(answer(), [ev(sum(3, { updated: '2020-01-01T00:00:00.000Z' })), ev(sum(9, { updated: '2026-12-12T08:00:00.000Z' })), ev(undefined, sum(5).id)])
    assert.deepEqual(idsOf(d, 'doing'), [sum(9).id, sum(3).id, sum(1).id])
  })

  test('totals follow the stages of the event (from, to), not whether the card is loaded', () => {
    const d = new BoardData()
    d.read({ id: 'b_a', rev: 1, stages: [{ stage: 'doing', issues: [sum(1)], total: 5 }, { stage: 'closed', issues: [sum(2, { stage: 'closed' })], total: 5 }] })
    const at = '2026-12-12T01:00:00.000Z'
    d.apply(ev(sum(9, { stage: 'closed', updated: at })))
    assert.equal(d.stage('closed')!.total, 6, 'new to the board, never loaded, more left: it counts')
    d.apply(ev(sum(8, { stage: 'closed', updated: at }), undefined, 'doing'))
    assert.equal(d.stage('doing')!.total, 4, 'moved from a stage where it was never loaded: leaves there')
    assert.equal(d.stage('closed')!.total, 7, 'and enters here')
    d.apply(ev(sum(7, { stage: 'closed', updated: at }), undefined, 'closed'))
    assert.equal(d.stage('closed')!.total, 7, 'changed in place, never loaded: the total does not move')
    d.apply(ev(undefined, 'i_0000006', 'doing'))
    assert.equal(d.stage('doing')!.total, 3, 'left from a stage it was never loaded in')
    assert.equal(d.apply(ev(undefined, 'i_0000005')), undefined, 'a leave that says nothing of where it was and is not loaded: nothing')
  })

  test('an issue new to a fully loaded stage counts; to a stage with more left, it counts too (the daemon said it is new)', () => {
    const d = new BoardData()
    d.read({ id: 'b_a', rev: 1, stages: [{ stage: 'doing', issues: [sum(1)], total: 1 }, { stage: 'closed', issues: [sum(2, { stage: 'closed' })], total: 5 }] })
    d.apply(ev(sum(8, { updated: '2026-12-12T01:00:00.000Z' })))
    assert.equal(d.stage('doing')!.total, 2)
    d.apply(ev(sum(9, { stage: 'closed', updated: '2026-12-12T01:00:00.000Z' })))
    assert.equal(d.stage('closed')!.total, 6)
  })

  test('a stage the board does not list only lets the issue leave', () => {
    const d = new BoardData()
    d.read(answer())
    d.apply(ev(sum(5, { stage: 'closed', updated: '2026-12-12T01:00:00.000Z' })))
    assert.deepEqual(idsOf(d, 'doing'), [sum(3).id, sum(1).id])
    assert.equal(d.stage('closed'), undefined)
  })
})

describe('more pages and the word', () => {
  test('a page adds without doubling; a page with no next makes the total exact', () => {
    const d = new BoardData()
    d.read(answer())
    d.addMore('doing', [sum(1), sum(0 + 11, { updated: '2026-12-01T00:00:00.000Z' })], 'cur')
    assert.equal(d.stage('doing')!.issues.length, 4)
    assert.equal(d.stage('doing')!.total, 7)
    d.addMore('doing', [], undefined)
    assert.equal(d.stage('doing')!.total, 4)
    assert.equal(d.left('doing'), 0)
  })

  test('the word leaves in sight what it finds among the loaded ones, with the filter\'s own rules', () => {
    const d = new BoardData()
    d.read(answer())
    d.apply(ev(sum(5, { title: 'Lentidão na troca', updated: '2026-12-12T01:00:00.000Z' })))
    assert.deepEqual(d.shown('doing', 'lentidao', NOW).map((s) => s.number), [5])
    assert.equal(d.shown('doing', '  ', NOW).length, 3)
    assert.equal(d.hits('nada disso', NOW), 0)
    assert.equal(d.hits('issue', NOW), 4, 'the haystack has issue#N')
  })
})

describe('empty: with the desk cut the daemon\'s totals of other desks do not count', () => {
  const none = (): boolean => false
  const mine = (s: Summary): boolean => s.number === 9
  test('no desk cut: empty only when the daemon counts none', () => {
    const d = new BoardData()
    d.read(answer())
    assert.equal(d.isEmpty(NOW, 2000), false)
    d.read({ id: 'b_a', rev: 1, stages: [{ stage: 'doing', issues: [], total: 0 }] })
    assert.equal(d.isEmpty(NOW, 2000), true)
  })
  test('other desks have issues and this one none, all read: empty', () => {
    const d = new BoardData()
    d.read({ id: 'b_a', rev: 1, stages: [{ stage: 'doing', issues: [sum(1), sum(2)], total: 2 }, { stage: 'planning', issues: [sum(3, { stage: 'planning' })], total: 1 }] })
    d.deskPass = none
    assert.equal(d.isEmpty(NOW, 2000), true)
  })
  test('the same with pages still to come: not empty yet; empty once the stage is read whole or reaches the cap', () => {
    const d = new BoardData()
    d.read({ id: 'b_a', rev: 1, stages: [{ stage: 'doing', issues: [sum(1), sum(2)], total: 5, next: 'x' }] })
    d.deskPass = none
    assert.equal(d.isEmpty(NOW, 2000), false)
    assert.equal(d.isEmpty(NOW, 2), true, 'the cap stops the wait')
    d.addMore('doing', [sum(3), sum(4), sum(5)], undefined)
    assert.equal(d.isEmpty(NOW, 2000), true)
  })
  test('an issue of this desk arrives: not empty; the last one leaves: empty again', () => {
    const d = new BoardData()
    d.read({ id: 'b_a', rev: 1, stages: [{ stage: 'doing', issues: [sum(1)], total: 1 }] })
    d.deskPass = mine
    assert.equal(d.isEmpty(NOW, 2000), true)
    d.apply(ev(sum(9)))
    assert.equal(d.isEmpty(NOW, 2000), false)
    d.apply(ev(undefined, sum(9).id, 'doing'))
    assert.equal(d.isEmpty(NOW, 2000), true)
  })
})
