// The loose links of the markdown note editor (app/renderer/md-editor/links.ts), at the state level: which finds are the
// editor's to draw (the markdown's own links are not drawn twice), which find lies under a position, how the finds follow edits.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditorState } from '@codemirror/state'
import { ensureSyntaxTree } from '@codemirror/language'
import { claimedByMarkdown, covers, foundAt, foundField, linkHitAt, normalizeFound, unclaimed, type MdFoundLink } from '../../app/renderer/md-editor/links.ts'
import { linkSpanAt, mdLanguageSupport } from '../../app/renderer/md-editor/syntax.ts'

const make = (doc: string, found: MdFoundLink[] = []): EditorState => {
  const s = EditorState.create({ doc, extensions: [mdLanguageSupport(), foundField.init(() => found)] })
  ensureSyntaxTree(s, s.doc.length, 5000)
  return s
}
const at = (doc: string, text: string): MdFoundLink => {
  const from = doc.indexOf(text)
  assert.ok(from >= 0, `"${text}" is in the text`)
  return { from, to: from + text.length, ref: text }
}

const DOC = '> Guia do agente: tether://tab/69ca600b\n\nVeja [site](https://e.x/a) e https://bare.dev/b e [[nota]] e src/app.ts:3.\n'

test('a loose tether:// link in a quote is the editor\'s to draw, the markdown\'s own links are not drawn twice', () => {
  const tether = at(DOC, 'tether://tab/69ca600b')
  const inLink = at(DOC, 'https://e.x/a')
  const bare = at(DOC, 'https://bare.dev/b')
  const inWiki = at(DOC, 'nota')
  const path = at(DOC, 'src/app.ts:3')
  const s = make(DOC)
  const open = unclaimed([tether, inLink, bare, inWiki, path], claimedByMarkdown(s, 0, DOC.length))
  assert.deepEqual(open.map(l => l.ref), ['tether://tab/69ca600b', 'src/app.ts:3'])
})

test('claimedByMarkdown: link, autolink and bare URL nodes and wikilinks, only inside the asked span', () => {
  const doc = '[a](https://x.y) <https://auto.z> https://bare.q [[w]]\n\nfim https://far.away\n'
  const s = make(doc)
  const spans = claimedByMarkdown(s, 0, doc.indexOf('\n'))
  const texts = spans.map(c => doc.slice(c.from, c.to))
  assert.ok(texts.includes('[a](https://x.y)'))
  assert.ok(texts.includes('<https://auto.z>'))
  assert.ok(texts.includes('https://bare.q'))
  assert.ok(texts.includes('[[w]]'))
  assert.ok(!texts.some(t => t.includes('far.away')), 'the second paragraph was not asked')
})

test('covers: the character under the pointer decides at the edges of a find', () => {
  const l = { from: 5, to: 10 }
  assert.equal(covers(l, 7, 1), true)
  assert.equal(covers(l, 5, 1), true, 'left half of the first character')
  assert.equal(covers(l, 5, -1), false, 'right half of the character before')
  assert.equal(covers(l, 10, -1), true, 'right half of the last character')
  assert.equal(covers(l, 10, 1), false, 'left half of the character after')
  assert.equal(covers(l, 5, 0), true)
  assert.equal(covers(l, 10, 0), true)
  assert.equal(covers(l, 4, 0), false)
})

test('foundAt and linkHitAt: the find under the position; the markdown link wins; a claimed find is no link', () => {
  const tether = at(DOC, 'tether://tab/69ca600b')
  const inLink = at(DOC, 'https://e.x/a')
  const s = make(DOC, [tether, inLink])
  const mid = tether.from + 4
  const hit = foundAt(s, mid, 1)!
  assert.equal(hit.kind, 'found')
  assert.equal(hit.value, 'tether://tab/69ca600b')
  assert.equal(hit.ref, 'tether://tab/69ca600b')
  assert.equal(foundAt(s, tether.to + 1, 0), null)
  // inside [site](https://e.x/a): the markdown's own link, and the find over it is not a second one
  assert.equal(foundAt(s, inLink.from + 2, 0), null)
  const md = linkHitAt(s, inLink.from + 2)!
  assert.deepEqual(md.link, { kind: 'url', value: 'https://e.x/a' })
  assert.equal(DOC.slice(md.from, md.to), 'https://e.x/a', 'the span is the destination the pointer is over')
  const loose = linkHitAt(s, mid, 1)!
  assert.equal(loose.link.kind, 'found')
  assert.equal(loose.from, tether.from)
  assert.equal(loose.to, tether.to)
})

test('linkSpanAt: the span of a wikilink, a link and a bare URL', () => {
  const s = make(DOC)
  const wiki = linkSpanAt(s, DOC.indexOf('[[nota]]') + 3)!
  assert.deepEqual(wiki.target, { kind: 'wikilink', value: 'nota' })
  assert.equal(DOC.slice(wiki.from, wiki.to), '[[nota]]')
  const bare = linkSpanAt(s, DOC.indexOf('https://bare.dev/b') + 2)!
  assert.deepEqual(bare.target, { kind: 'url', value: 'https://bare.dev/b' })
  assert.equal(linkSpanAt(s, 3), null)
})

test('the finds follow the edits until the next scan lands', () => {
  const doc = 'um tether://tab/ab dois\n'
  const link = at(doc, 'tether://tab/ab')
  let s = make(doc, [link])
  s = s.update({ changes: { from: 0, insert: 'XX' } }).state
  assert.deepEqual(s.field(foundField).map(l => [l.from, l.to]), [[link.from + 2, link.to + 2]])
  // an edit inside the link stretches it; deleting all of it drops it
  s = s.update({ changes: { from: link.from + 2 + 5, insert: 'zz' } }).state
  assert.equal(s.field(foundField)[0]!.to, link.to + 4)
  s = s.update({ changes: { from: 0, to: s.doc.length, insert: 'nada' } }).state
  assert.deepEqual(s.field(foundField), [])
})

test('normalizeFound keeps whole spans inside the text, in order', () => {
  const found: MdFoundLink[] = [{ from: 8, to: 12, ref: 'b' }, { from: 0, to: 4, ref: 'a' }, { from: 3, to: 3, ref: 'empty' }, { from: 9, to: 99, ref: 'past' }, { from: -1, to: 2, ref: 'neg' }]
  assert.deepEqual(normalizeFound(found, 20).map(l => l.ref), ['a', 'b'])
})

test('a loose link inside a table reaches the rendered table model, relative to the table, and not a link markdown claims', async () => {
  const { buildBlocks, modeExtension, widgetKitFacet } = await import('../../app/renderer/md-editor/decorate.ts')
  const doc = 'intro\n\n| a | b |\n|---|---|\n| tether://tab/1 | [x](https://e.x) |\n'
  const seen: Array<{ offset: number; text: string; ref: unknown }[] | undefined> = []
  const kit = { bullet: () => ({}), task: () => ({}), fenceLabel: () => ({}), frontmatter: () => ({}), table: (m: { loose?: never }) => { seen.push(m.loose); return { toDOM: () => document, eq: () => false, updateDOM: () => false, estimatedHeight: 0, lineBreaks: 0, ignoreEvent: () => true, coordsAt: () => null, destroy() {}, compare: () => false } } }
  const found = [at(doc, 'tether://tab/1'), at(doc, 'https://e.x')]
  const s = EditorState.create({ doc, extensions: [mdLanguageSupport(), foundField.init(() => found), widgetKitFacet.of(kit as never), modeExtension('rich')] })
  ensureSyntaxTree(s, s.doc.length, 5000)
  buildBlocks(s)
  const tableStart = doc.indexOf('| a')
  assert.deepEqual(seen[0], [{ offset: doc.indexOf('tether://') - tableStart, text: 'tether://tab/1', ref: 'tether://tab/1' }])
})
