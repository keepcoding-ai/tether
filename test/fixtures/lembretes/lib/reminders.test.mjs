// Run: node --test reminders.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_TEXT, add, cleanText, normalize, remove, restore } from './reminders.js'

test('normalize drops what is not a reminder', () => {
  assert.deepEqual(normalize(undefined), [])
  assert.deepEqual(normalize([null, { id: 1 }, { id: 'a', text: 'x' }]), [{ id: 'a', text: 'x' }])
})

test('add trims, caps and ignores empty text', () => {
  assert.deepEqual(add([], '  ligar \n hoje ', 'a'), [{ id: 'a', text: 'ligar hoje' }])
  assert.deepEqual(add([], '   ', 'a'), [])
  assert.equal(cleanText('x'.repeat(MAX_TEXT + 5)).length, MAX_TEXT)
})

test('remove then restore keeps the place, once', () => {
  const list = [{ id: 'a', text: '1' }, { id: 'b', text: '2' }, { id: 'c', text: '3' }]
  const without = remove(list, 'b')
  assert.deepEqual(without.map((i) => i.id), ['a', 'c'])
  assert.deepEqual(restore(without, list[1], 1), list)
  assert.equal(restore(list, list[1], 1), list)
})
