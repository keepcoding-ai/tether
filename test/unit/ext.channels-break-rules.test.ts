// The pure rule of "\" + Enter in the composer (extensions/channels/renderer/break-rules.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { backslashBreak } from '../../extensions/channels/renderer/break-rules.ts'

test('one backslash before the caret breaks the line', () => {
  assert.equal(backslashBreak('oi\\', 3, 3), true)
})

test('two backslashes are a literal pair: Enter sends; three break again', () => {
  assert.equal(backslashBreak('oi\\\\', 4, 4), false)
  assert.equal(backslashBreak('oi\\\\\\', 5, 5), true)
})

test('a non-empty selection sends', () => {
  assert.equal(backslashBreak('oi\\', 2, 3), false)
})

test('a backslash before the caret in the middle of the text breaks', () => {
  assert.equal(backslashBreak('ab\\cd', 3, 3), true)
})

test('no backslash, or caret at the start, sends', () => {
  assert.equal(backslashBreak('abc', 3, 3), false)
  assert.equal(backslashBreak('\\a', 0, 0), false)
})
