import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AFAR_TYPING_MS, afarBadge, afarTypingLeft } from '../../app/renderer/afar-rules.ts'

const NOW = 1_000_000

test('afarBadge: absent means no mark', () => {
  assert.equal(afarBadge(undefined, NOW), undefined)
})

test('afarBadge: watched without typing', () => {
  const b = afarBadge({}, NOW)
  assert.equal(b?.kind, 'watched')
  assert.equal(b?.text, 'vista de longe')
  assert.match(b?.tip ?? '', /sendo vista de longe, pelo seu aparelho pareado/)
})

test('afarBadge: typing now, and back to watched after 10 s', () => {
  assert.equal(afarBadge({ typedAt: NOW }, NOW)?.text, 'digitando de longe')
  assert.equal(afarBadge({ typedAt: NOW - 9_999 }, NOW)?.kind, 'typing')
  assert.equal(afarBadge({ typedAt: NOW - AFAR_TYPING_MS }, NOW)?.kind, 'watched')
  assert.equal(afarBadge({ typedAt: NOW - 11_000 }, NOW)?.text, 'vista de longe')
})

test('afarTypingLeft: time to the repaint, none when not typing', () => {
  assert.equal(afarTypingLeft(undefined, NOW), undefined)
  assert.equal(afarTypingLeft({}, NOW), undefined)
  assert.equal(afarTypingLeft({ typedAt: NOW - 4_000 }, NOW), 6_000)
  assert.equal(afarTypingLeft({ typedAt: NOW - 11_000 }, NOW), undefined)
})
