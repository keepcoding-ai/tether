// The members' box as the pane changes width (members-rules.ts): narrowing never closes an open box.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { membersOnWidth, type MembersBoxState } from '../../extensions/channels/renderer/members-rules.ts'

const TOP = 720
/** The pane as built (not measured), then each width in turn. */
const after = (...widths: number[]): MembersBoxState =>
  widths.reduce((s, w) => membersOnWidth(s, w, TOP), { open: true, touched: false, measured: false } as MembersBoxState)

describe('members box on width', () => {
  test('a pane first opened with room starts open, one first opened narrow starts closed', () => {
    assert.equal(after(900).open, true)
    assert.equal(after(500).open, false)
    assert.equal(after(0, 500).open, false, 'a hidden pane decides at its first size')
  })

  test('an open box stays open through narrowing, hiding and widening', () => {
    assert.equal(after(900, 500).open, true)
    assert.equal(after(900, 0, 500, 900, 400).open, true)
  })

  test('a box closed by the width opens with room and then stays', () => {
    assert.equal(after(500, 400).open, false)
    assert.equal(after(500, 900).open, true)
    assert.equal(after(500, 900, 500).open, true)
  })

  test('the person\'s own choice wins over the width', () => {
    const closed = { open: false, touched: true, measured: true }
    assert.equal(membersOnWidth(closed, 900, TOP).open, false)
    assert.equal(membersOnWidth({ ...closed, open: true }, 500, TOP).open, true)
  })
})
