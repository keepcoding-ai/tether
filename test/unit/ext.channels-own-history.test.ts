// The own-speeches history of the speaking box (extensions/channels/renderer/own-history.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { caretOnFirstLine, caretOnLastLine, createHistoryWalker, HISTORY_CAP, historyKey, parseHistory, pushHistory, readHistory, rememberSent } from '../../extensions/channels/renderer/own-history.ts'

const E = ['a', 'b', 'c']

test('ring: one key per channel, repeat of the newest and blanks are not added, cap drops the oldest', () => {
  assert.notEqual(historyKey('x'), historyKey('y'))
  assert.deepEqual(pushHistory(['a'], 'a'), ['a'])
  assert.deepEqual(pushHistory(['a'], '  '), ['a'])
  assert.deepEqual(pushHistory(['a'], 'b'), ['a', 'b'])
  let r: string[] = []
  for (let i = 0; i < HISTORY_CAP + 5; i++) r = pushHistory(r, `m${i}`)
  assert.equal(r.length, HISTORY_CAP)
  assert.equal(r[0], 'm5')
})

test('ring: malformed storage is an empty ring; a failing storage never throws', () => {
  assert.deepEqual(parseHistory('{'), [])
  assert.deepEqual(parseHistory('{"a":1}'), [])
  assert.deepEqual(parseHistory(JSON.stringify(['ok', 3, ' ', 'x'])), ['ok', 'x'])
  const broken = { getItem() { throw new Error('no') }, setItem() { throw new Error('no') } }
  assert.deepEqual(readHistory(broken, 'c'), [])
  rememberSent(broken, 'c', 'x')
  const m = new Map<string, string>()
  const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }
  rememberSent(s, 'c', 'um'); rememberSent(s, 'c', 'dois')
  assert.deepEqual(readHistory(s, 'c'), ['um', 'dois'])
  assert.deepEqual(readHistory(s, 'outro'), [])
})

test('caret lines', () => {
  assert.equal(caretOnFirstLine('ab\ncd', 1, 1), true)
  assert.equal(caretOnFirstLine('ab\ncd', 4, 4), false)
  assert.equal(caretOnFirstLine('ab', 0, 2), false)
  assert.equal(caretOnLastLine('ab\ncd', 4, 4), true)
  assert.equal(caretOnLastLine('ab\ncd', 1, 1), false)
})

test('up walks back and stops at the oldest; down walks forward and past the newest restores the stash', () => {
  const w = createHistoryWalker()
  assert.equal(w.up(E, '', 0, 0), 'c')
  assert.equal(w.up(E, 'c', 1, 1), 'b')
  assert.equal(w.up(E, 'b', 1, 1), 'a')
  assert.equal(w.up(E, 'a', 1, 1), undefined)
  assert.equal(w.down('a', 1, 1), 'b')
  assert.equal(w.down('b', 1, 1), 'c')
  assert.equal(w.down('c', 1, 1), '')
  assert.equal(w.walking, false)
  assert.equal(w.down('', 0, 0), undefined)
})

test('a typed text is kept as the stash and comes back', () => {
  const w = createHistoryWalker()
  assert.equal(w.up(E, 'rascunho', 3, 3), 'c')
  assert.equal(w.down('c', 1, 1), 'rascunho')
})

test('up needs the empty field or the first line; nothing sent is not a walk', () => {
  const w = createHistoryWalker()
  assert.equal(w.up(E, 'l1\nl2', 5, 5), undefined)
  assert.equal(w.up([], '', 0, 0), undefined)
  assert.equal(w.walking, false)
  assert.equal(w.up(E, 'l1\nl2', 1, 1), 'c')
})

test('multiline entries: up/down only at the first/last line while walking', () => {
  const w = createHistoryWalker()
  assert.equal(w.up(['x', 'l1\nl2'], '', 0, 0), 'l1\nl2')
  assert.equal(w.up(['x', 'l1\nl2'], 'l1\nl2', 5, 5), undefined)
  assert.equal(w.down('l1\nl2', 1, 1), undefined)
  assert.equal(w.up(['x', 'l1\nl2'], 'l1\nl2', 1, 1), 'x')
})

test('editing a recalled speech ends the walk; reset ends it too', () => {
  const w = createHistoryWalker()
  w.up(E, '', 0, 0)
  w.edited('c')
  assert.equal(w.walking, true)
  w.edited('cx')
  assert.equal(w.walking, false)
  assert.equal(w.down('cx', 2, 2), undefined)
  w.up(E, '', 0, 0)
  w.reset()
  assert.equal(w.walking, false)
})
