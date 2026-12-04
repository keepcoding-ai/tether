// The markdown editor's minimap (app/renderer/md-editor/minimap.ts), its pure parts: what each line is, how tall a line
// is in the column, where the visible region sits, and which line a press or drag lands on.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifyLines, lineAtY, lineHeightFor, MAX_LINE_PX, MIN_VIEW_PX, topLineForPointer, viewRect } from '../../app/renderer/md-editor/minimap.ts'

test('each line is classified once, with fences and frontmatter carried across lines', () => {
  const text = ['---', 'title: x', '---', '# Title', '', 'text with words', '## Sub', '```ts', '# not a heading', '```', '- item', '  - nested', '> quote', '***', '#### deep', '###### deeper', '\tindented'].join('\n')
  const s = classifyLines(text.split('\n'))
  assert.deepEqual(s.map(l => l.kind), ['fm', 'fm', 'fm', 'h1', 'blank', 'text', 'h2', 'fence', 'fence', 'fence', 'list', 'list', 'quote', 'rule', 'h4', 'h4', 'text'])
  assert.equal(s[5]!.length, 'text with words'.length)
  assert.equal(s[11]!.indent, 2)
  assert.equal(s[16]!.indent, 2, 'a tab counts two columns')
})

test('a frontmatter only opens on the first line, and a fence closes only with its own marker', () => {
  assert.deepEqual(classifyLines(['', '---', 'more']).map(l => l.kind), ['blank', 'rule', 'text'])
  assert.deepEqual(classifyLines(['Title', '===', 'Sub', '---', '', '- - -']).map(l => l.kind), ['h1', 'h1', 'h2', 'h2', 'blank', 'rule'], 'setext headings')
  assert.deepEqual(classifyLines(['~~~', '```', 'x', '~~~', 'after']).map(l => l.kind), ['fence', 'fence', 'fence', 'fence', 'text'])
})

test('a line is at most MAX_LINE_PX tall, and shrinks so the whole document fits the column', () => {
  assert.equal(lineHeightFor(10, 600), MAX_LINE_PX)
  assert.equal(lineHeightFor(6000, 600), 0.1)
  assert.equal(lineHeightFor(0, 600), MAX_LINE_PX)
})

test('the visible region covers the visible lines, never thinner than MIN_VIEW_PX, never out of the column', () => {
  assert.deepEqual(viewRect(10, 40, 2, 600), { y: 20, height: 60 })
  assert.deepEqual(viewRect(100, 100.5, 0.1, 600), { y: 10, height: MIN_VIEW_PX })
  assert.deepEqual(viewRect(5900, 6000, 0.1, 600), { y: 590, height: 10 })
  assert.deepEqual(viewRect(299, 300, 2, 600), { y: 592, height: MIN_VIEW_PX }, 'held inside at the bottom')
  assert.deepEqual(viewRect(0, 1000, 2, 600), { y: 0, height: 600 })
})

test('a column y is a source line within the document; the press keeps its hold of the region', () => {
  assert.equal(lineAtY(20, 2, 100), 10)
  assert.equal(lineAtY(-5, 2, 100), 0)
  assert.equal(lineAtY(5000, 2, 100), 99)
  // Pressed 30 px into the region: its top follows the pointer 30 px above.
  assert.equal(topLineForPointer(130, 30, 2, 1000), 50)
  // Outside the region the hold is its middle: the region centres on the pointer.
  assert.equal(topLineForPointer(100, 25, 0.5, 1000), 150)
  assert.equal(topLineForPointer(10, 30, 2, 1000), 0)
})
