// The cut of the list of the pad "Issues": when it is cut, which words, and what the search asks of the daemon.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CAP, cutWords, headCount, hiddenOf, searchArgs, thousands } from '../../extensions/issues/renderer/pad-cut-rules.ts'

test('the pad holds 2.000 and the cut is what the daemon counts beyond that', () => {
  assert.equal(CAP, 2000)
  assert.equal(hiddenOf(2000, 2600), 600)
  assert.equal(hiddenOf(2000, 2000), 0)
  assert.equal(hiddenOf(40, 40), 0)
  assert.equal(hiddenOf(40, undefined), 0)
})

test('the thousands point is written by hand', () => {
  assert.equal(thousands(2000), '2.000')
  assert.equal(thousands(999), '999')
  assert.equal(thousands(1234567), '1.234.567')
})

test('the line says how many are shown and the true total, and says the search looks at all', () => {
  assert.equal(cutWords({ held: 2000, total: 2600, searching: false }), 'Mostrando as 2.000 mexidas por último de 2.600 abertas. A busca olha todas.')
  assert.equal(cutWords({ held: 2000, total: 2000, searching: false }), '')
  assert.equal(cutWords({ held: 12, total: 12, searching: false }), '')
})

test('a search answered by the daemon is silent unless the answer is cut too', () => {
  assert.equal(cutWords({ held: 3, total: 2600, searching: true, matches: 3 }), '')
  assert.equal(cutWords({ held: 3, total: 2600, searching: true }), '')
  assert.match(cutWords({ held: 2000, total: 4000, searching: true, matches: 3100 }), /^Mostrando as 2\.000 mexidas por último de 3\.100 que batem\./)
})

test('a group head says "N+" only when the list is cut', () => {
  assert.equal(headCount(1500, true), '1.500+')
  assert.equal(headCount(1500, false), '1500')
  assert.equal(headCount(3, false), '3')
})

test('the search asks the daemon for the words and for the owner, desk and tag one chip names', () => {
  assert.deepEqual(searchArgs(['alvo', 'raro'], []), { text: 'alvo raro' })
  assert.deepEqual(searchArgs([], [{ k: 'owner', v: 'a1' }, { k: 'tag', v: 'x' }, { k: 'desk', v: '' }]), { owner: 'a1', tag: 'x', desk: '' })
  // Two chips of one kind widen the filter: the daemon takes one value, so the list filters the rest.
  assert.deepEqual(searchArgs(['a'], [{ k: 'owner', v: 'a1' }, { k: 'owner', v: 'a2' }]), { text: 'a' })
  assert.deepEqual(searchArgs([], [{ k: 'ask', v: '' }]), { with_you: true })
})
