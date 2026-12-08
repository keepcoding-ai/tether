// The order of a side bar's icons the person dragged into (app/renderer/sidebar-rules.ts padsOn / reorderPad / resetOrder):
// saved per side as a list of pad ids; pads not listed come last in default order; ids of pads that are gone are ignored.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { dropIndex, emptySideBars, padsOn, readSideBars, reorderPad, resetOrder, type PadDescriptor } from '../../app/renderer/sidebar-rules.ts'

const pad = (id: string, order?: number): PadDescriptor => ({ id, title: id, icon: 'folder', defaultSide: 'left', scope: 'global', ...(order !== undefined ? { order } : {}) })
const A = pad('a.one', 1), B = pad('b.two', 2), C = pad('c.three', 3), D = pad('d.four', 4)
const PADS = [A, B, C, D]
const ids = (l: ReturnType<typeof emptySideBars>, side: 'left' | 'right' = 'left'): string[] => padsOn(PADS, l, side).map(p => p.id)

describe('order of the strip', () => {
  test('no saved order: the default order (pad.order, then registration)', () => {
    assert.deepEqual(ids(emptySideBars()), ['a.one', 'b.two', 'c.three', 'd.four'])
  })

  test('reorderPad moves a pad to an index among the others and saves the whole side', () => {
    const l = reorderPad(emptySideBars(), PADS, 'left', 'd.four', 0)
    assert.deepEqual(ids(l), ['d.four', 'a.one', 'b.two', 'c.three'])
    assert.deepEqual(l.order, { left: ['d.four', 'a.one', 'b.two', 'c.three'] })
    assert.deepEqual(ids(reorderPad(l, PADS, 'left', 'd.four', 99)), ['a.one', 'b.two', 'c.three', 'd.four'])
    assert.deepEqual(ids(reorderPad(l, PADS, 'left', 'a.one', 2)), ['d.four', 'b.two', 'a.one', 'c.three'])
  })

  test('a move that changes nothing returns the same layout; an unknown pad too', () => {
    const l = emptySideBars()
    assert.equal(reorderPad(l, PADS, 'left', 'b.two', 1), l)
    assert.equal(reorderPad(l, PADS, 'left', 'zzz', 0), l)
    assert.equal(reorderPad(l, PADS, 'right', 'a.one', 0), l, 'a pad not on that side')
  })

  test('pads not in the list go last in default order; ids that no longer exist are ignored', () => {
    const l = { ...emptySideBars(), order: { left: ['gone.pad', 'c.three', 'a.one'] } }
    assert.deepEqual(ids(l), ['c.three', 'a.one', 'b.two', 'd.four'])
  })

  test('the order is per side and follows a pad moved to the other side', () => {
    let l = reorderPad(emptySideBars(), PADS, 'left', 'c.three', 0)
    l = { ...l, placement: { 'c.three': 'right' } }
    assert.deepEqual(ids(l), ['a.one', 'b.two', 'd.four'])
    assert.deepEqual(ids(l, 'right'), ['c.three'])
  })

  test('resetOrder drops one side and leaves the other', () => {
    let l = reorderPad(emptySideBars(), PADS, 'left', 'd.four', 0)
    l = { ...l, order: { ...l.order, right: ['x'] } }
    const r = resetOrder(l, 'left')
    assert.deepEqual(r.order, { right: ['x'] })
    assert.deepEqual(ids(r), ['a.one', 'b.two', 'c.three', 'd.four'])
    assert.equal('order' in resetOrder(r, 'right'), false)
    assert.equal(resetOrder(emptySideBars(), 'left').order, undefined)
  })

  test('readSideBars keeps a well-formed order, drops junk and duplicates, and round-trips', () => {
    const l = readSideBars({ order: { left: ['b.two', 7, 'a.one', 'b.two', ''], right: 'bad', up: ['x'] } })
    assert.deepEqual(l.order, { left: ['b.two', 'a.one'] })
    assert.deepEqual(readSideBars(JSON.parse(JSON.stringify(l))).order, l.order)
    assert.equal(readSideBars({ order: { left: [] } }).order, undefined)
    assert.equal(readSideBars({}).order, undefined)
  })
})

describe('drop index', () => {
  test('counts the other icons whose midpoint is above the pointer', () => {
    const mids = [22, 66, 110]
    assert.equal(dropIndex(mids, 0), 0)
    assert.equal(dropIndex(mids, 22), 0)
    assert.equal(dropIndex(mids, 23), 1)
    assert.equal(dropIndex(mids, 100), 2)
    assert.equal(dropIndex(mids, 500), 3)
    assert.equal(dropIndex([], 10), 0)
  })
})
