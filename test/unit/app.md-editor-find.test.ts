// Find in the markdown editor's state (app/renderer/md-editor/find.ts): how many matches and where, the case switch, the
// current match (the first from the cursor, wrapping round), the marks drawn, the matches following an edit, and a match
// selected inside a table revealing its line. The view itself (scroll, focus, the bar) is covered by the e2e tests.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { ensureSyntaxTree } from '@codemirror/language'
import { findMatches, gotoMatchSpec, matchFrom, MAX_MATCHES, searchExtension, searchStateOf, setSearchSpec } from '../../app/renderer/md-editor/find.ts'
import { mdLanguageSupport } from '../../app/renderer/md-editor/syntax.ts'
import { revealField } from '../../app/renderer/md-editor/reveal.ts'

const make = (doc: string): EditorState => {
  const s = EditorState.create({ doc, extensions: [mdLanguageSupport(), revealField, searchExtension] })
  ensureSyntaxTree(s, s.doc.length, 5000)
  return s
}
const search = (s: EditorState, query: string, caseSensitive = false): EditorState => s.update(setSearchSpec(query, { caseSensitive })).state
const goto = (s: EditorState, i: number): EditorState => s.update(gotoMatchSpec(s, i)!.spec).state
/** The marks the field draws: class by start offset. */
const marks = (s: EditorState): string[] => {
  const out: string[] = []
  const view = { state: s } as unknown as EditorView
  for (const f of s.facet(EditorView.decorations)) {
    const set = typeof f === 'function' ? f(view) : f
    set.between(0, s.doc.length, (from: number, to: number, d: { spec: { class?: string } }) => { if (d.spec.class) out.push(`${from}-${to}:${d.spec.class}`) })
  }
  return out
}

const TEXT = 'Foo bar foo\nBAR Foo\nfoofoo'

test('the matches: the whole text, in order, literal, not overlapping', () => {
  assert.deepEqual(findMatches(TEXT, 'foo', false).map(m => m.from), [0, 8, 16, 20, 23])
  assert.deepEqual(findMatches('aaaa', 'aa', false).map(m => m.from), [0, 2], 'no overlap')
  assert.deepEqual(findMatches('a.b a*b axb', 'a.b', false).map(m => m.from), [0], 'the dot is a dot, not a regex')
  assert.deepEqual(findMatches('(x) [y] $z^', '[y]', false).map(m => m.from), [4])
  assert.deepEqual(findMatches(TEXT, '', false), [])
  assert.deepEqual(findMatches('x', 'nothing', false), [])
})

test('the case switch: off by default, on matches the exact case only', () => {
  assert.equal(findMatches(TEXT, 'foo', false).length, 5)
  assert.equal(findMatches(TEXT, 'Foo', true).length, 2)
  assert.equal(findMatches(TEXT, 'bar', false).length, 2)
  assert.equal(findMatches(TEXT, 'BAR', true).length, 1)
  const s = search(make(TEXT), 'foo')
  assert.equal(searchStateOf(s).matches.length, 5)
  assert.equal(searchStateOf(search(s, 'foo', true)).matches.length, 3)
})

test('case folding keeps the offsets of the text (a character that changes length when lowered)', () => {
  const text = 'İ x İ'
  assert.deepEqual(findMatches(text, 'x', false), [{ from: 2, to: 3 }])
})

test('a huge number of matches is capped', () => {
  assert.equal(findMatches('a'.repeat(MAX_MATCHES + 50), 'a', false).length, MAX_MATCHES)
})

test('the current match is the first from the cursor, and the first one when none follows', () => {
  let s = make(TEXT)
  s = s.update({ selection: EditorSelection.cursor(9) }).state
  assert.equal(searchStateOf(search(s, 'foo')).current, 2)
  s = s.update({ selection: EditorSelection.cursor(s.doc.length) }).state
  assert.equal(searchStateOf(search(s, 'foo')).current, 0, 'wraps to the first')
  assert.equal(searchStateOf(search(s, 'zzz')).current, -1)
  assert.equal(matchFrom([{ from: 5, to: 6 }], 5), 0)
})

test('typing more of the query keeps the match the cursor is on', () => {
  let s = search(make(TEXT), 'fo')
  s = goto(s, 2)
  assert.equal(s.selection.main.from, 16)
  s = search(s, 'foo')
  assert.equal(searchStateOf(s).current, 2, 'the selected match is the first from the cursor')
})

test('going to a match selects it and makes it the current; past the end it wraps round, and before the start too', () => {
  let s = search(make(TEXT), 'foo')
  const last = searchStateOf(s).matches.length - 1
  s = goto(s, 1)
  assert.deepEqual([s.selection.main.from, s.selection.main.to, searchStateOf(s).current], [8, 11, 1])
  s = goto(s, searchStateOf(s).current + 1)
  assert.equal(searchStateOf(s).current, 2)
  s = goto(s, last + 1)
  assert.equal(searchStateOf(s).current, 0, 'past the last')
  s = goto(s, -1)
  assert.equal(searchStateOf(s).current, last, 'before the first')
  assert.equal(gotoMatchSpec(search(s, 'zzz'), 0), undefined)
  assert.equal(gotoMatchSpec(make(TEXT), 0), undefined, 'no search at all')
})

test('every match is marked, the current one stronger; clearing removes the marks and keeps the selection', () => {
  let s = goto(search(make(TEXT), 'foo'), 1)
  const m = marks(s)
  assert.equal(m.length, 5)
  assert.deepEqual(m.filter(x => x.includes('md-find-current')), ['8-11:md-find md-find-current'])
  s = s.update(setSearchSpec('', { caseSensitive: false })).state
  assert.deepEqual(marks(s), [])
  assert.deepEqual(searchStateOf(s).matches, [])
  assert.deepEqual([s.selection.main.from, s.selection.main.to], [8, 11], 'the last current match stays selected')
})

test('an edit finds the matches again; the current is the first from the cursor', () => {
  let s = goto(search(make('one foo\ntwo foo\n'), 'foo'), 1)
  assert.equal(searchStateOf(s).matches.length, 2)
  s = s.update({ changes: { from: s.doc.length, insert: 'three foo foo\n' }, selection: EditorSelection.cursor(s.doc.length + 14) }).state
  assert.equal(searchStateOf(s).matches.length, 4, 'the new matches count')
  assert.equal(marks(s).length, 4)
  s = s.update({ changes: { from: 4, to: 7, insert: 'bar' }, selection: EditorSelection.cursor(0) }).state
  assert.deepEqual(searchStateOf(s).matches.map(m => m.from), [12, 22, 26])
  assert.equal(searchStateOf(s).current, 0)
})

test('no query, no work: an edit keeps the empty search', () => {
  const s = make('abc').update({ changes: { from: 0, insert: 'x' } }).state
  assert.equal(searchStateOf(s).matches.length, 0)
  assert.equal(searchStateOf(s).current, -1)
})

test('a match inside a table, a heading marker or a link reveals its line once it is the current one', () => {
  const doc = '# Title\n\n| name | qty |\n|---|---|\n| apple | 3 |\n| pear | 4 |\n\nsee [the pear](https://x.y)\n'
  let s = search(make(doc), 'pear')
  assert.equal(searchStateOf(s).matches.length, 2)
  s = s.update({ selection: EditorSelection.cursor(0) }).state
  assert.deepEqual(s.field(revealField).lines, [[1, 1]])
  s = goto(s, 0)
  const lineOfFirst = s.doc.lineAt(s.selection.main.from).number
  assert.equal(lineOfFirst, 6)
  assert.deepEqual(s.field(revealField).lines, [[6, 6]], 'the table row is revealed: its table turns back into text')
  s = goto(s, 1)
  assert.deepEqual(s.field(revealField).lines, [[8, 8]], 'the link line is revealed, the table is a table again')
  s = search(s, '# ')
  assert.equal(searchStateOf(s).matches.length, 1, 'the hidden marker of a heading is found')
  s = goto(s, 0)
  assert.deepEqual(s.field(revealField).lines, [[1, 1]])
})
