// Sticky and float pads (app/renderer/sidebar-rules.ts): per side at most one sticky (a column) and one float (over it);
// the mode is per pad (only 'float' stored, sticky by default), the width is per pad (any mode) with the side's width as
// the fallback; a float is never read back open from a file.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  closeFloat, DEFAULT_SIDEBAR_WIDTH, emptySideBars, floatPadOn, MAX_SIDEBAR_WIDTH, movePad, openPad, openPadOn, padMode, padWidth, readSideBars,
  setPadMode, setPadWidth, togglePad, togglePadFollowing, toggleSideBar, type PadDescriptor, type SideBarsLayout,
} from '../../app/renderer/sidebar-rules.ts'

const a: PadDescriptor = { id: 'x.a', title: 'A', icon: 'folder', defaultSide: 'right', scope: 'global', order: 1 }
const b: PadDescriptor = { id: 'x.b', title: 'B', icon: 'folder', defaultSide: 'right', scope: 'global', order: 2 }
const c: PadDescriptor = { id: 'x.c', title: 'C', icon: 'folder', defaultSide: 'right', scope: 'desk', order: 3 }
const l: PadDescriptor = { id: 'x.l', title: 'L', icon: 'folder', defaultSide: 'left', scope: 'global' }
const PADS = [a, b, c, l]

const floating = (...ids: string[]): SideBarsLayout => ids.reduce((s, id) => setPadMode(s, PADS, id, 'float'), emptySideBars())

describe('pad modes', () => {
  test('factory default: every pad sticky, nothing stored; the toggle is the one of before', () => {
    const s = emptySideBars()
    assert.equal(padMode(s, a.id), 'sticky')
    assert.equal(s.modes, undefined)
    const opened = togglePad(s, PADS, a.id)
    assert.deepEqual(opened.right, { width: DEFAULT_SIDEBAR_WIDTH, open: a.id, last: a.id })
    assert.equal(floatPadOn(PADS, opened, 'right'), undefined)
  })

  test('only float is stored; setting sticky back drops the entry', () => {
    const f = setPadMode(emptySideBars(), PADS, a.id, 'float')
    assert.deepEqual(f.modes, { [a.id]: 'float' })
    assert.equal(setPadMode(f, PADS, a.id, 'sticky').modes, undefined)
    assert.equal(setPadMode(f, PADS, a.id, 'float'), f, 'same mode: same object')
    assert.equal(setPadMode(f, PADS, 'nope', 'float'), f)
  })

  test('a float and a sticky open on the same side at once; the float icon toggles the float only', () => {
    let s = floating(b.id)
    s = togglePad(s, PADS, a.id)
    s = togglePad(s, PADS, b.id)
    assert.equal(openPadOn(PADS, s, 'right')?.id, a.id)
    assert.equal(floatPadOn(PADS, s, 'right')?.id, b.id)
    s = togglePad(s, PADS, b.id)
    assert.equal(floatPadOn(PADS, s, 'right'), undefined, 'the float closes')
    assert.equal(openPadOn(PADS, s, 'right')?.id, a.id, 'the sticky stays')
  })

  test('one float per side: another float replaces it; opening a sticky closes the side float, the other side untouched', () => {
    let s = floating(b.id, c.id, l.id)
    s = togglePad(s, PADS, l.id)
    s = togglePad(s, PADS, b.id)
    s = togglePad(s, PADS, c.id)
    assert.equal(floatPadOn(PADS, s, 'right')?.id, c.id)
    s = openPad(s, PADS, a.id)
    assert.equal(floatPadOn(PADS, s, 'right'), undefined)
    assert.equal(openPadOn(PADS, s, 'right')?.id, a.id)
    assert.equal(floatPadOn(PADS, s, 'left')?.id, l.id, 'the left float is untouched')
    assert.equal(openPad(s, PADS, a.id), s, 'opening the shown sticky is a no-op')
  })

  test('closing a sticky leaves the float; closeFloat closes only its side', () => {
    let s = floating(b.id, l.id)
    s = togglePad(togglePad(togglePad(s, PADS, a.id), PADS, b.id), PADS, l.id)
    s = togglePad(s, PADS, a.id)
    assert.equal(openPadOn(PADS, s, 'right'), undefined)
    assert.equal(floatPadOn(PADS, s, 'right')?.id, b.id)
    s = closeFloat(s, 'right')
    assert.equal(floatPadOn(PADS, s, 'right'), undefined)
    assert.equal(floatPadOn(PADS, s, 'left')?.id, l.id)
    assert.equal(closeFloat(s, 'right'), s)
  })

  test('changing the mode of an open pad keeps it open in the new mode', () => {
    let s = togglePad(emptySideBars(), PADS, a.id)
    s = setPadMode(s, PADS, a.id, 'float')
    assert.equal(openPadOn(PADS, s, 'right'), undefined)
    assert.equal(floatPadOn(PADS, s, 'right')?.id, a.id)
    assert.equal(s.right.last, undefined, 'a float is not the side bar\'s last sticky')
    s = setPadMode(s, PADS, a.id, 'sticky')
    assert.equal(openPadOn(PADS, s, 'right')?.id, a.id)
    assert.equal(floatPadOn(PADS, s, 'right'), undefined)
  })

  test('Ctrl+B reopens the last sticky (never a float); a side of floats only toggles its first float', () => {
    let s = floating(a.id)
    s = toggleSideBar(s, PADS, 'right')
    assert.equal(openPadOn(PADS, s, 'right')?.id, b.id, 'the first sticky of the strip')
    const allFloat = floating(l.id)
    const on = toggleSideBar(allFloat, PADS, 'left')
    assert.equal(floatPadOn(PADS, on, 'left')?.id, l.id)
    assert.equal(floatPadOn(PADS, toggleSideBar(on, PADS, 'left'), 'left'), undefined)
  })

  test('with padsFollowFocus a float toggles as a float (it follows no owner)', () => {
    const s = togglePadFollowing(floating(c.id), PADS, c.id, { deskId: 'd1' })
    assert.equal(floatPadOn(PADS, s, 'right')?.id, c.id)
    assert.equal(s.following, undefined)
  })

  test('moving an open float takes it to the other side as a float', () => {
    let s = togglePad(floating(b.id), PADS, b.id)
    s = movePad(s, PADS, b.id)
    assert.equal(floatPadOn(PADS, s, 'right'), undefined)
    assert.equal(floatPadOn(PADS, s, 'left')?.id, b.id)
    assert.equal(openPadOn(PADS, s, 'left'), undefined)
  })
})

describe('pad widths', () => {
  test('no width of its own: the side\'s; a sticky pad\'s width is also its side\'s, a float\'s is not', () => {
    let s = emptySideBars()
    assert.equal(padWidth(s, a.id, 'right'), DEFAULT_SIDEBAR_WIDTH)
    s = setPadWidth(s, 'right', a.id, 500)
    assert.equal(padWidth(s, a.id, 'right'), 500)
    assert.equal(s.right.width, 500, 'the side follows its sticky (what a pad with no width of its own opens at)')
    s = setPadMode(s, PADS, b.id, 'float')
    s = setPadWidth(s, 'right', b.id, 260)
    assert.equal(padWidth(s, b.id, 'right'), 260)
    assert.equal(padWidth(s, a.id, 'right'), 500)
    assert.equal(s.right.width, 500)
    s = setPadWidth(s, 'right', a.id, 99_999)
    assert.equal(padWidth(s, a.id, 'right'), MAX_SIDEBAR_WIDTH)
  })
})

describe('reading', () => {
  test('modes and widths round-trip; malformed entries are dropped; an open float is never read back', () => {
    let s = setPadWidth(floating(b.id), 'right', b.id, 300)
    s = togglePad(s, PADS, b.id)
    const read = readSideBars(JSON.parse(JSON.stringify(s)))
    assert.deepEqual(read.modes, { [b.id]: 'float' })
    assert.deepEqual(read.widths, { [b.id]: 300 })
    assert.equal(read.right.float, undefined)
    const bad = readSideBars({ modes: { [a.id]: 'sticky', [b.id]: 'weird', [c.id]: 'float' }, widths: { [a.id]: 'x', [b.id]: 50 } })
    assert.deepEqual(bad.modes, { [c.id]: 'float' })
    assert.deepEqual(bad.widths, { [b.id]: 200 })
    const none = readSideBars({})
    assert.equal(none.modes, undefined)
    assert.equal(none.widths, undefined)
  })
})
