// A markdown link to a Windows absolute path ([parecer](C:/atrium/notes/x.md)) is a file, not an address: the drive
// letter looks like a URL scheme ("C:"), and read as 'url' the link resolved to nothing and Ctrl+click did nothing.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditorState } from '@codemirror/state'
import { ensureSyntaxTree } from '@codemirror/language'
import { linkAt, linkKindOf, mdLanguageSupport } from '../../app/renderer/md-editor/syntax.ts'

const make = (doc: string): EditorState => {
  const s = EditorState.create({ doc, extensions: [mdLanguageSupport()] })
  ensureSyntaxTree(s, s.doc.length, 5000)
  return s
}

test('a markdown link to a drive-letter path is a path, as the note\'s own link in the pad', () => {
  const doc = 'leia o meu parecer em [parecer do inventário](C:/atrium/.tether/notes/parecer.md). Fim\n'
  const s = make(doc)
  assert.deepEqual(linkAt(s, doc.indexOf('parecer do')), { kind: 'path', value: 'C:/atrium/.tether/notes/parecer.md' })
})

test('linkKindOf: a drive letter with a slash or backslash is a path; a scheme is an address', () => {
  assert.equal(linkKindOf('C:/atrium/a.md'), 'path')
  assert.equal(linkKindOf('d:\\work\\b.md'), 'path')
  assert.equal(linkKindOf('https://e.x'), 'url')
  assert.equal(linkKindOf('tether://tab/ce0d7b28'), 'url')
  assert.equal(linkKindOf('mailto:a@b.c'), 'url')
  assert.equal(linkKindOf('../a.md'), 'path')
})
