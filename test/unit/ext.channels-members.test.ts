// The members' box as the pane changes width (members-rules.ts): once seen, narrowing never closes an open box.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { membersOnPaint, membersOnWidth, type MembersBoxState } from '../../extensions/channels/renderer/members-rules.ts'

const TOP = 720
const BUILT: MembersBoxState = { open: true, touched: false, seen: false }
/** The pane as built, then each width in turn, a frame painted after each one. */
const after = (...widths: number[]): MembersBoxState => widths.reduce((s, w) => membersOnPaint(s, w, TOP, w, w), BUILT)

describe('members box on width', () => {
  test('a pane first seen with room starts open, one first seen narrow starts closed', () => {
    assert.equal(after(900).open, true)
    assert.equal(after(500).open, false)
    assert.equal(after(0, 500).open, false, 'a hidden pane decides at its first size')
    assert.equal(after(0).seen, false, 'a hidden pane is not seen')
  })

  test('a stale width measured before the first frame does not stick', () => {
    const stale = membersOnPaint(BUILT, 1312, TOP, 1360, 521)
    assert.equal(stale.open, true)
    assert.equal(stale.seen, false, 'a pane past the window edge is not yet seen')
    assert.equal(membersOnPaint(stale, 431, TOP, 479, 521).open, false)
  })

  test('a box seen open stays open through narrowing, hiding and widening', () => {
    assert.equal(after(900, 500).open, true)
    assert.equal(after(900, 0, 500, 900, 400).open, true)
    assert.equal(membersOnWidth(after(900), 500, TOP).open, true)
  })

  test('a box closed by the width opens with room and then stays', () => {
    assert.equal(after(500, 400).open, false)
    assert.equal(after(500, 900).open, true)
    assert.equal(after(500, 900, 500).open, true)
  })

  test('the person\'s own choice wins over the width', () => {
    const closed = { open: false, touched: true, seen: true }
    assert.equal(membersOnWidth(closed, 900, TOP).open, false)
    assert.equal(membersOnWidth({ ...closed, open: true }, 500, TOP).open, true)
  })
})
