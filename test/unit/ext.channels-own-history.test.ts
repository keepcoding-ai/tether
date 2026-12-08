// The own-speeches history of the speaking box (extensions/channels/renderer/own-history.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHistoryWalker, type CaretPlace, HISTORY_CAP, historyKey, parseHistory, pushHistory, readHistory, rememberSent } from '../../extensions/channels/renderer/own-history.ts'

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

// The caret as the box measures it (visual lines): the first line, the last line, the middle of a wrapped paragraph, a selection.
const TOP: CaretPlace = { collapsed: true, first: true, last: false }
const MID: CaretPlace = { collapsed: true, first: false, last: false }
const END: CaretPlace = { collapsed: true, first: false, last: true }
const ONE: CaretPlace = { collapsed: true, first: true, last: true }
const SEL: CaretPlace = { collapsed: false, first: true, last: true }

test('up walks back and stops at the oldest; down walks forward and past the newest restores the stash', () => {
  const w = createHistoryWalker()
  assert.equal(w.up(E, '', ONE), 'c')
  assert.equal(w.up(E, 'c', ONE), 'b')
  assert.equal(w.up(E, 'b', ONE), 'a')
  assert.equal(w.up(E, 'a', ONE), undefined)
  assert.equal(w.down('a', ONE), 'b')
  assert.equal(w.down('b', ONE), 'c')
  assert.equal(w.down('c', ONE), '')
  assert.equal(w.walking, false)
  assert.equal(w.down('', ONE), undefined)
})

test('a typed text is kept as the stash and comes back', () => {
  const w = createHistoryWalker()
  assert.equal(w.up(E, 'rascunho', TOP), 'c')
  assert.equal(w.down('c', ONE), 'rascunho')
})

test('up needs the empty field or the first line; nothing sent is not a walk', () => {
  const w = createHistoryWalker()
  assert.equal(w.up(E, 'l1\nl2', END), undefined)
  assert.equal(w.up([], '', ONE), undefined)
  assert.equal(w.walking, false)
  assert.equal(w.up(E, 'l1\nl2', TOP), 'c')
})

test('multiline entries: up/down only at the first/last line while walking', () => {
  const w = createHistoryWalker()
  assert.equal(w.up(['x', 'l1\nl2'], '', ONE), 'l1\nl2')
  assert.equal(w.up(['x', 'l1\nl2'], 'l1\nl2', END), undefined)
  assert.equal(w.down('l1\nl2', TOP), undefined)
  assert.equal(w.up(['x', 'l1\nl2'], 'l1\nl2', TOP), 'x')
})

test('editing a recalled speech ends the walk; reset ends it too', () => {
  const w = createHistoryWalker()
  w.up(E, '', ONE)
  w.edited('c')
  assert.equal(w.walking, true)
  w.edited('cx')
  assert.equal(w.walking, false)
  assert.equal(w.down('cx', ONE), undefined)
  w.up(E, '', ONE)
  w.reset()
  assert.equal(w.walking, false)
})

test('a paragraph that only wraps has no line break but several visual lines: the arrows walk only at its edges', () => {
  const para = 'palavra '.repeat(40).trim()
  const w = createHistoryWalker()
  assert.equal(w.up(E, para, MID), undefined, 'draft, caret in the middle: the key moves the caret')
  assert.equal(w.up(E, para, END), undefined, 'draft, caret on the last visual line only')
  assert.equal(w.walking, false)
  assert.equal(w.up(['x', para], '', ONE), para)
  assert.equal(w.up(['x', para], para, MID), undefined, 'recalled paragraph: middle line does not walk up')
  assert.equal(w.down(para, MID), undefined, 'recalled paragraph: middle line does not walk down')
  assert.equal(w.down(para, TOP), undefined, 'first line is not the last line')
  assert.equal(w.up(['x', para], para, END), undefined, 'last line is not the first line')
  assert.equal(w.up(['x', para], para, TOP), 'x')
  assert.equal(w.down('x', ONE), para)
  assert.equal(w.down(para, END), '')
})

test('a selection never walks', () => {
  const w = createHistoryWalker()
  assert.equal(w.up(E, '', SEL), 'c', 'the empty field walks (nothing to select)')
  assert.equal(w.up(E, 'c', SEL), undefined)
  assert.equal(w.down('c', SEL), undefined)
  assert.equal(createHistoryWalker().up(E, 'abc', SEL), undefined)
})
