import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selfPadRefusal, SELF_PAD_NEXT } from '../../app/renderer/self-pad-rules.ts'

test('a panel pad refuses only its own owner', () => {
  const pad = { padId: 'frame-pads.panel', panelId: 'f2aabc47' }
  const why = selfPadRefusal('f2aabc47', pad)
  assert.ok(why, 'the owner is refused')
  assert.ok(why.includes('f2aabc47'), 'names the pane')
  assert.ok(why.includes('frame-pads.panel@f2aabc47'), 'names the pad')
  assert.equal(selfPadRefusal('note:abc', pad), undefined, 'another pane enters')
})

test('a desk pad or a global pad refuses nothing', () => {
  assert.equal(selfPadRefusal('desk-5', { padId: 'frame-pads.desk', deskId: 'desk-5' }), undefined)
  assert.equal(selfPadRefusal('f2aabc47', { padId: 'frame-pads.global' }), undefined)
})

test('the next step of a command names --pad desk', () => {
  assert.ok(SELF_PAD_NEXT.command.includes('--pad desk'))
  assert.ok(SELF_PAD_NEXT.gesture.length > 0)
})
