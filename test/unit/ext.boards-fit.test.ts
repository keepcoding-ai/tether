// The narrow kanban: which columns stay open and which become rails, from the width the observer hands over.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { ACCORDION_BAR, GROUP_VIEW_CHOICES } from '../../app/renderer/group-view-rules.ts'
import { KN_CHOICES, RAIL, ROOM, choose, isNarrow, knIcon, knNow, knOf, openCount, openStages, readingOrder } from '../../extensions/boards/renderer/fit.ts'

describe('fit', () => {
  test('all columns open when they fit; fewer, with rails, when they do not; one at least', () => {
    assert.equal(openCount(4 * ROOM, 4), 4)
    assert.equal(openCount(3 * ROOM + RAIL, 4), 3)
    assert.equal(openCount(2 * ROOM + 2 * RAIL, 4), 2)
    assert.equal(openCount(120, 4), 1)
    assert.equal(openCount(10, 1), 1)
    assert.equal(openCount(0, 0), 0)
  })
  test('a rail is as thin as a closed pane bar, at any width', () => {
    assert.equal(RAIL, 24)
    assert.equal(RAIL, ACCORDION_BAR)
    assert.equal(openCount(ROOM + 3 * RAIL, 4), 1, 'one open column and three 24 px rails fill exactly')
    assert.equal(openCount(ROOM + 3 * RAIL - 1, 4), 1)
    assert.equal(openCount(2 * ROOM + 2 * RAIL, 4), 2)
  })
  test('the mode: the record\'s own where narrow; all open where it is not; an old record is the horizontal one', () => {
    assert.equal(knOf(undefined), 'horizontal')
    assert.equal(knOf('stack'), 'horizontal', 'a value no one writes any more')
    assert.equal(knOf('tabs'), 'tabs')
    assert.equal(knOf('vertical'), 'vertical')
    assert.equal(isNarrow(4 * ROOM, 4), false)
    assert.equal(isNarrow(4 * ROOM - 1, 4), true)
    assert.equal(isNarrow(0, 4), false, 'not laid out')
    assert.equal(isNarrow(100, 1), false, 'one column is never narrow')
    assert.equal(knNow(4 * ROOM, 4, 'tabs'), 'horizontal', 'with room, no mode is applied')
    assert.equal(knNow(300, 4, 'tabs'), 'tabs')
    assert.equal(knNow(300, 4, 'vertical'), 'vertical')
    assert.equal(knNow(300, 4, undefined), 'horizontal')
  })
  test('the menu entries are the panes\' own: same views, labels and icons', () => {
    assert.deepEqual(KN_CHOICES.map((c) => [c.view, c.label]), GROUP_VIEW_CHOICES.map((c) => [c.view, c.label]))
    assert.deepEqual(KN_CHOICES.map((c) => [c.label, knIcon(c.view)]), [['Guias', 'tabs'], ['Sanfona vertical', 'rows'], ['Sanfona horizontal', 'columns']])
  })
  test('the order: chosen first, then with issues, then by priority; the open ones are the first of it', () => {
    const count = (s: string): number => ({ planning: 0, doing: 2, presenting: 0, closed: 5 })[s] ?? 0
    const order = readingOrder(['planning', 'doing', 'presenting', 'closed'], count, [])
    assert.deepEqual(order, ['doing', 'closed', 'presenting', 'planning'])
    assert.deepEqual([...openStages(ROOM + RAIL * 3, order)], ['doing'])
    assert.deepEqual([...openStages(2 * ROOM + 2 * RAIL, readingOrder(['planning', 'doing', 'presenting', 'closed'], count, ['planning']))], ['planning', 'doing'])
    assert.equal(openStages(0, order).size, 4, 'not laid out: nothing is a rail')
    assert.deepEqual(readingOrder(['planning', 'impeded', 'doing', 'presenting', 'closed'], () => 1, []), ['doing', 'impeded', 'presenting', 'planning', 'closed'])
  })
  test('choosing a rail puts it first and keeps the last ones at hand', () => {
    assert.deepEqual(choose(choose(choose(choose([], 'doing'), 'closed'), 'planning'), 'presenting'), ['presenting', 'planning', 'closed'])
  })
})
