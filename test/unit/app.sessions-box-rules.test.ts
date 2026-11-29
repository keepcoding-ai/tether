// The sessions box's pure rules: the windowing arithmetic (what a scroll position asks the daemon, a pool that does not
// grow with the number of sessions), the group layout, the query built from view + filters + text + order + group, the
// "N sessões mudaram" count and the gesture of a row click.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_LIMIT } from '../../src/daemon/sessions-query.ts'
import {
  FETCH_MARGIN, ROW_PX, changedCount, changedNotice, fetchRange, initialState, layoutOf, lineAt, lineOfRow, needsFetch, poolSize,
  queryOf, rowClickAct, rowsOfLines, summaryLine, visibleRange, withFilter, withHeaderOrder, withView, withoutFilters,
} from '../../app/renderer/sessions-box/rules.ts'

const click = (o: Partial<{ button: number; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
  ({ button: 0, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o })

test('the pool of row elements follows the viewport only, never the number of sessions', () => {
  const vp = 600
  const p = poolSize(vp)
  assert.equal(p, Math.ceil(vp / ROW_PX) + 3)
  // Whatever the list's length, the lines drawn at any scroll position never exceed the pool.
  for (const n of [30, 300, 3000]) {
    for (const top of [0, 1000, n * ROW_PX]) {
      const { first, end } = visibleRange(top, vp, n)
      assert.ok(end - first <= p, `n=${n} top=${top}`)
    }
  }
  assert.equal(poolSize(0), poolSize(100), 'a hidden or tiny viewport still gets the minimum pool')
})

test('a scroll position asks only the rows in view plus the margin', () => {
  const vp = 600
  const n = 3000
  const top = 1500 * ROW_PX
  const { first, end } = visibleRange(top, vp, n)
  assert.equal(first, 1499)
  const rows = rowsOfLines(layoutOf(n), first, end)
  assert.deepEqual(rows, { from: 1499, to: 1499 + poolSize(vp) })
  const r = fetchRange(rows.from, rows.to)
  assert.equal(r.offset, 1499 - FETCH_MARGIN)
  assert.equal(r.limit, (rows.to - rows.from) + 2 * FETCH_MARGIN)
  assert.ok(r.limit < 100, 'a page is a window, not the list')
  assert.equal(fetchRange(0, 10).offset, 0, 'never a negative offset')
  assert.ok(fetchRange(0, 10_000).limit <= MAX_LIMIT)
  // Held rows cover the view: no request; scrolled past them: one.
  assert.equal(needsFetch({ offset: r.offset, count: r.limit }, rows.from, rows.to, n), false)
  assert.equal(needsFetch({ offset: 0, count: 60 }, rows.from, rows.to, n), true)
  assert.equal(needsFetch(undefined, 0, 10, 0), false, 'nothing to ask in an empty list')
  assert.equal(needsFetch({ offset: 2980, count: 20 }, 2980, 3010, 3000), false, 'rows past the total are never asked')
})

test('with a grouping, each group is a header line followed by its rows', () => {
  const groups = [{ key: 'a', label: 'A', count: 2, memoryMB: 0 }, { key: 'b', label: 'B', count: 3, memoryMB: 0 }]
  const l = layoutOf(5, groups)
  assert.equal(l.length, 7)
  assert.deepEqual(lineAt(l, 0), { kind: 'group', group: groups[0] })
  assert.deepEqual(lineAt(l, 2), { kind: 'row', row: 1 })
  assert.deepEqual(lineAt(l, 3), { kind: 'group', group: groups[1] })
  assert.deepEqual(lineAt(l, 6), { kind: 'row', row: 4 })
  assert.equal(lineAt(l, 7), undefined)
  for (let row = 0; row < 5; row++) assert.deepEqual(lineAt(l, lineOfRow(l, row)), { kind: 'row', row })
  assert.deepEqual(rowsOfLines(l, 0, 4), { from: 0, to: 2 })
})

test('the query carries the view, the ticked filters, the text, the order and the grouping', () => {
  let s = initialState()
  assert.deepEqual(queryOf(s, 0, 60), { view: 'now', offset: 0, limit: 60 })
  s = withFilter(withFilter(s, 'state', 'idle', true), 'desk', 'none', true)
  s = { ...s, text: '  relay  ', group: 'desk' }
  assert.deepEqual(queryOf(s, 40, 80), { view: 'now', offset: 40, limit: 80, filters: { state: ['idle'], desk: ['none'] }, text: 'relay', group: 'desk' })
  // A second click on the same column flips the direction; another view goes back to its own order, keeping the filters.
  s = withHeaderOrder(s, 'name')
  assert.equal(queryOf(s, 0, 1).order, 'name')
  assert.equal(queryOf(s, 0, 1).dir, undefined)
  s = withHeaderOrder(s, 'name')
  assert.equal(queryOf(s, 0, 1).dir, 'desc')
  s = withView(s, 'heavy')
  assert.equal(queryOf(s, 0, 1).order, undefined, 'Pesando keeps its own order (memory)')
  assert.deepEqual(queryOf(s, 0, 1).filters, { state: ['idle'], desk: ['none'] })
  s = withFilter(s, 'state', 'idle', false)
  assert.deepEqual(queryOf(s, 0, 1).filters, { desk: ['none'] })
  const cleared = withoutFilters(s)
  assert.equal(queryOf(cleared, 0, 1).filters, undefined)
  assert.equal(queryOf(cleared, 0, 1).text, undefined)
  assert.equal(queryOf(cleared, 0, 1).group, 'desk', 'clearing filters keeps the grouping')
  assert.equal(queryOf(s, 0, 100_000).limit, MAX_LIMIT)
})

test('"N sessões mudaram": state changes and rows in or out of the held window, else the change of the total', () => {
  const a = { slotId: 'a', state: 'idle' as const }
  const b = { slotId: 'b', state: 'working' as const }
  const c = { slotId: 'c', state: 'ended' as const }
  assert.equal(changedCount([a, b], [a, b], 2, 2), 0)
  assert.equal(changedCount([a, b], [a, { ...b, state: 'calling' }], 2, 2), 1)
  assert.equal(changedCount([a, b], [b, c], 2, 2), 2, 'a left, c came in')
  assert.equal(changedCount([a, b], [b, a], 2, 2), 0, 'the same rows in another order: nothing to say')
  assert.equal(changedCount([a, b], [a, b], 2, 5), 3, 'rows outside the window: the totals say it')
  assert.equal(changedNotice(1), '1 sessão mudou')
  assert.equal(changedNotice(3), '3 sessões mudaram')
})

test('the header line and the row gestures', () => {
  assert.equal(summaryLine(0, 0), '0 sessões')
  assert.equal(summaryLine(283, 0, true), '283 sessões · paradas')
  assert.equal(summaryLine(2, 0), '2 sessões', 'live shells with no measured memory are not called stopped')
  assert.equal(summaryLine(17, 4198), '17 sessões · 4,1 GB')
  assert.equal(rowClickAct(click(), false), 'focus')
  assert.equal(rowClickAct(click({ ctrlKey: true }), false), 'go')
  assert.equal(rowClickAct(click({ ctrlKey: true, altKey: true }), false), 'peek')
  assert.equal(rowClickAct(click({ metaKey: true }), true), 'go')
  assert.equal(rowClickAct(click({ ctrlKey: true, shiftKey: true }), false), undefined)
  assert.equal(rowClickAct(click({ button: 2 }), false), undefined)
})
