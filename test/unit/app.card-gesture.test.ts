import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CARD_PEEK_HINTS, cardAct, cardHow, cardPeekLine } from '../../app/shared/card-gesture.ts'

const keys = (o: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean }> = {}) => ({ altKey: false, ctrlKey: false, metaKey: false, ...o })

test('a plain click opens, Alt peeks, Ctrl peeks large', () => {
  assert.equal(cardAct(cardHow(keys())), 'open')
  assert.equal(cardAct(cardHow(keys({ altKey: true }))), 'peek')
  assert.equal(cardAct(cardHow(keys({ ctrlKey: true }))), 'peek-large')
})

test('Cmd counts as Ctrl, and Ctrl wins over Alt', () => {
  assert.deepEqual(cardHow(keys({ metaKey: true })), { alt: false, ctrl: true })
  assert.deepEqual(cardHow(keys({ altKey: true, ctrlKey: true })), { alt: true, ctrl: true })
  assert.equal(cardAct(cardHow(keys({ altKey: true, ctrlKey: true }))), 'peek-large')
})

test('the hints come from the same keys', () => {
  assert.deepEqual(CARD_PEEK_HINTS.map(h => h.keys[0]), ['Alt', 'Ctrl'])
  assert.equal(cardPeekLine(), 'Alt espia · Ctrl espia ampliado')
})
