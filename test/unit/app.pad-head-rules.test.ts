// The text of a pad header's context element (app/renderer/pad-head-rules.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { padContextText } from '../../app/renderer/pad-head-rules.ts'

test('context only', () => assert.equal(padContextText('3 rodando', undefined), '3 rodando'))
test('scope name only', () => assert.equal(padContextText(undefined, 'Soul'), 'Soul'))
test('both: the view\'s context first', () => assert.equal(padContextText('3 rodando', 'Soul'), '3 rodando · Soul'))
test('empty or blank context counts as none', () => {
  assert.equal(padContextText('', 'Soul'), 'Soul')
  assert.equal(padContextText('   ', 'Soul'), 'Soul')
})
test('both absent: undefined', () => {
  assert.equal(padContextText(undefined, undefined), undefined)
  assert.equal(padContextText('', ' '), undefined)
})
