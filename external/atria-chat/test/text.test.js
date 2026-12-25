import assert from 'node:assert/strict'
import { test } from 'node:test'
import { envelope, MAX_INPUT, plain, validInput } from '../lib/text.js'

test('plain keeps newline and tab and drops the other control characters', () => {
  assert.equal(plain('a\r\nb\tc\x1b[31m\u202e\u2028\0d'), 'a\nb\tc[31md')
})

test('validInput refuses what is not a text, is empty or is too long', () => {
  assert.equal(validInput('  olá\n\n'), '  olá')
  assert.equal(validInput('x'.repeat(MAX_INPUT)).length, MAX_INPUT)
  for (const bad of [undefined, 3, '', ' \n\t', '\x1b', 'x'.repeat(MAX_INPUT + 1)]) assert.throws(() => validInput(bad))
})

test('envelope is the one of the chat verb, with the speaker in one line', () => {
  assert.equal(envelope('Gu\nga', 'oi'), '[soul-d chat] speaker: Gu ga | pane: -\n\noi')
})
