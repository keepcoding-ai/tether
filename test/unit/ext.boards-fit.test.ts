// The narrow kanban: which columns stay open and which become rails, from the width the observer hands over.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { RAIL, ROOM, choose, openCount, openStages, railWidth, readingOrder } from '../../extensions/boards/renderer/fit.ts'

describe('fit', () => {
  test('all columns open when they fit; fewer, with rails, when they do not; one at least', () => {
    assert.equal(openCount(4 * ROOM, 4), 4)
    assert.equal(openCount(3 * ROOM + RAIL, 4), 3)
    assert.equal(openCount(2 * ROOM + 2 * RAIL, 4), 2)
    assert.equal(openCount(120, 4), 1)
    assert.equal(openCount(10, 1), 1)
    assert.equal(openCount(0, 0), 0)
  })
  test('a very narrow tab has thinner rails', () => {
    assert.equal(railWidth(300), RAIL)
    assert.ok(railWidth(200) < RAIL)
  })
  test('the order: chosen first, then with issues, then by priority; the open ones are the first of it', () => {
    const count = (s: string): number => ({ planning: 0, doing: 2, presenting: 0, closed: 5 })[s] ?? 0
    const order = readingOrder(['planning', 'doing', 'presenting', 'closed'], count, [])
    assert.deepEqual(order, ['doing', 'closed', 'presenting', 'planning'])
    assert.deepEqual([...openStages(ROOM + RAIL * 3, order)], ['doing'])
    assert.deepEqual([...openStages(2 * ROOM + 2 * RAIL, readingOrder(['planning', 'doing', 'presenting', 'closed'], count, ['planning']))], ['planning', 'doing'])
    assert.equal(openStages(0, order).size, 4, 'not laid out: nothing is a rail')
  })
  test('choosing a rail puts it first and keeps the last ones at hand', () => {
    assert.deepEqual(choose(choose(choose(choose([], 'doing'), 'closed'), 'planning'), 'presenting'), ['presenting', 'planning', 'closed'])
  })
})
