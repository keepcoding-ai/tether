import test from 'node:test'
import assert from 'node:assert/strict'
import { DONE_ARCHIVE_AFTER_MS, DONE_SHOWN_MAX, splitDone, type DoneAt } from '../../extensions/done-rules.ts'

const NOW = Date.parse('2026-12-22T12:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000
type Item = { id: string; at?: DoneAt }
const item = (id: string, at?: DoneAt): Item => ({ id, at })
const ids = (list: Item[]): string[] => list.map((i) => i.id)
const split = (items: Item[]) => splitDone(items, NOW, (i) => i.at)

test('the constants are five items and seven days', () => {
  assert.equal(DONE_SHOWN_MAX, 5)
  assert.equal(DONE_ARCHIVE_AFTER_MS, 7 * DAY)
})

test('newest first: five shown, the rest of the week in more, older archived, nothing dropped', () => {
  const items = [8, 3, 0, 6, 1, 5, 2, 30, 4].map((d) => item(`d${d}`, NOW - d * DAY))
  const before = ids(items)
  const r = split(items)
  assert.deepEqual(ids(r.shown), ['d0', 'd1', 'd2', 'd3', 'd4'])
  assert.deepEqual(ids(r.more), ['d5', 'd6'])
  assert.deepEqual(ids(r.archived), ['d8', 'd30'])
  assert.deepEqual(ids(items), before)
})

test('exactly seven days is still within; one ms more is archived', () => {
  const r = split([item('over', NOW - DONE_ARCHIVE_AFTER_MS - 1), item('edge', NOW - DONE_ARCHIVE_AFTER_MS)])
  assert.deepEqual(ids(r.shown), ['edge'])
  assert.deepEqual(ids(r.archived), ['over'])
})

test('an archived item never fills a free place in shown', () => {
  const r = split([item('old', NOW - 8 * DAY)])
  assert.deepEqual(r, { shown: [], more: [], archived: [item('old', NOW - 8 * DAY)] })
})

test('ISO text, epoch ms and Date are read alike', () => {
  const r = split([
    item('day', '2026-12-20'),
    item('ms', NOW - DAY),
    item('iso', '2026-12-22T11:00:00.000Z'),
    item('date', new Date(NOW - 3 * DAY)),
    item('old', '2026-12-01T00:00:00Z'),
  ])
  assert.deepEqual(ids(r.shown), ['iso', 'ms', 'day', 'date'])
  assert.deepEqual(ids(r.archived), ['old'])
})

test('no usable date sorts last, keeps the given order and is never archived', () => {
  const bad = [item('none'), item('empty', ''), item('junk', 'ontem'), item('nan', NaN), item('null', null), item('invalid', new Date('x'))]
  const r = split([...bad, item('new', NOW), item('old', NOW - 9 * DAY)])
  assert.deepEqual(ids(r.shown), ['new', 'none', 'empty', 'junk', 'nan'])
  assert.deepEqual(ids(r.more), ['null', 'invalid'])
  assert.deepEqual(ids(r.archived), ['old'])
})

test('a date ahead of this clock is shown; no items gives three empty lists', () => {
  assert.deepEqual(ids(split([item('ahead', NOW + DAY)]).shown), ['ahead'])
  assert.deepEqual(split([]), { shown: [], more: [], archived: [] })
})
