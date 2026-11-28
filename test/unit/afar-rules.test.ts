import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AFAR_SHOT_MS, AFAR_TYPING_MS, afarBadge, afarShotLeft, afarTypingLeft } from '../../app/renderer/afar-rules.ts'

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
  assert.match(afarBadge({ typedAt: NOW }, NOW)?.tip ?? '', /^Digitando de longe/)
  assert.equal(afarBadge({ typedAt: NOW - 9_999 }, NOW)?.kind, 'typing')
  assert.equal(afarBadge({ typedAt: NOW - AFAR_TYPING_MS }, NOW)?.kind, 'watched')
  assert.equal(afarBadge({ typedAt: NOW - 11_000 }, NOW)?.text, 'vista de longe')
})

test('afarBadge: a browser tab photo lights "watched" for 10 s after the last photo, then nothing', () => {
  const b = afarBadge({ shotAt: NOW }, NOW)
  assert.equal(b?.kind, 'watched')
  assert.equal(b?.text, 'vista de longe')
  assert.match(b?.tip ?? '', /Foto desta guia tirada de longe/)
  assert.equal(afarBadge({ shotAt: NOW - (AFAR_SHOT_MS - 1) }, NOW)?.kind, 'watched')
  assert.equal(afarBadge({ shotAt: NOW - AFAR_SHOT_MS }, NOW), undefined)
  assert.equal(afarBadge({ shotAt: NOW - 60_000 }, NOW), undefined)
})

test('afarShotLeft: time to the repaint, none when the photo mark is gone', () => {
  assert.equal(afarShotLeft(undefined, NOW), undefined)
  assert.equal(afarShotLeft({ typedAt: NOW }, NOW), undefined)
  assert.equal(afarShotLeft({ shotAt: NOW - 3_000 }, NOW), 7_000)
  assert.equal(afarShotLeft({ shotAt: NOW - AFAR_SHOT_MS }, NOW), undefined)
})

test('afarTypingLeft: time to the repaint, none when not typing', () => {
  assert.equal(afarTypingLeft(undefined, NOW), undefined)
  assert.equal(afarTypingLeft({}, NOW), undefined)
  assert.equal(afarTypingLeft({ typedAt: NOW - 4_000 }, NOW), 6_000)
  assert.equal(afarTypingLeft({ typedAt: NOW - 11_000 }, NOW), undefined)
})
