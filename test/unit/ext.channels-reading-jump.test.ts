// The jump button's pure rules (extensions/channels/renderer/reading-rules.ts): the corner number, glide or straight jump, "na sola".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isMine, jumpBehavior, unreadBadge } from '../../extensions/channels/renderer/reading-rules.ts'
import { BOTTOM_SLACK_PX, isNearBottom, stickAfterScroll } from '../../extensions/channels/renderer/view-model.ts'

test('the number on the jump button is the count up to 99 and "99+" from a hundred', () => {
  assert.equal(unreadBadge(1), '1')
  assert.equal(unreadBadge(99), '99')
  assert.equal(unreadBadge(100), '99+')
  assert.equal(unreadBadge(5000), '99+')
})

test('the click glides with less than two screens below and jumps straight with more', () => {
  assert.equal(jumpBehavior(0, 500, 1000), 'smooth')
  assert.equal(jumpBehavior(0, 500, 1500), 'smooth')
  assert.equal(jumpBehavior(0, 500, 1501), 'auto', 'more than two views below')
  assert.equal(jumpBehavior(0, 500, 20000), 'auto')
})

test('"na sola" is up to 80px from the end', () => {
  assert.equal(BOTTOM_SLACK_PX, 80)
  assert.equal(isNearBottom(420, 500, 1000), true, '80px')
  assert.equal(isNearBottom(419, 500, 1000), false, '81px')
  assert.equal(isNearBottom(500, 500, 1000), true, 'at the end')
})

test('a speech of the person or the moderator is hers', () => {
  const at = { id: 'x', name: 'x' }
  assert.equal(isMine({ from: { ...at, id: 'user' } } as never), true)
  assert.equal(isMine({ from: { ...at, role: 'moderator' } } as never), true)
  assert.equal(isMine({ from: { ...at, role: 'member' } } as never), false)
})

test('a scroll seen before the resize was handled does not turn stick off; a scroll by the person does', () => {
  assert.equal(stickAfterScroll(true, 500, 500, 200, 1000), true, 'a card took 300px: not a scroll')
  assert.equal(stickAfterScroll(false, 500, 100, 200, 1000), false, 'reading above stays reading above')
  assert.equal(stickAfterScroll(true, 200, 500, 200, 1000), false, 'same height, 300px from the end: she scrolled')
  assert.equal(stickAfterScroll(false, 500, 500, 500, 1000), true, 'back at the end')
  assert.equal(stickAfterScroll(true, undefined, 100, 500, 1000), false, 'no height seen yet: the position decides')
})
