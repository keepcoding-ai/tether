// The references a speech's text makes to its files (extensions/channels/renderer/file-refs.ts): `[imagem N]` / `[anexo N]`, N
// the file's place in the speech. Pure rules, no DOM: inserting at the caret (a paste, a click on a chip), renumbering when a chip
// goes, and recognizing the references a speech's files can answer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { allRefs, dropRef, fileRef, insertRefs, refSpans } from '../../extensions/channels/renderer/file-refs.ts'

test('fileRef: imagem for an image, anexo for the rest, one number', () => {
  assert.deepEqual([fileRef(1, 'a.png'), fileRef(2, 'b.pdf'), fileRef(3, 'c.webp')], ['[imagem 1]', '[anexo 2]', '[imagem 3]'])
})

test('insertRefs: at the caret, with a space where the text needs one', () => {
  assert.deepEqual(insertRefs('', 0, 0, ['[imagem 1]']), { text: '[imagem 1] ', caret: 11 })
  assert.deepEqual(insertRefs('olha', 4, 4, ['[imagem 1]']), { text: 'olha [imagem 1] ', caret: 16 })
  assert.deepEqual(insertRefs('olha ', 5, 5, ['[imagem 1]']), { text: 'olha [imagem 1] ', caret: 16 })
  assert.deepEqual(insertRefs('olha  o botão', 5, 5, ['[imagem 1]']), { text: 'olha [imagem 1] o botão', caret: 15 }, 'a space already after: none added')
  assert.deepEqual(insertRefs('olha o botão', 4, 4, ['[imagem 1]']), { text: 'olha [imagem 1] o botão', caret: 15 })
  assert.deepEqual(insertRefs('nesta, olha', 5, 5, ['[imagem 2]']), { text: 'nesta [imagem 2], olha', caret: 16 }, 'no space before a comma')
  assert.deepEqual(insertRefs('xy', 0, 0, ['[anexo 1]']), { text: '[anexo 1] xy', caret: 10 })
})

test('insertRefs: over a selection, several at once joined by a space', () => {
  assert.deepEqual(insertRefs('troca ISTO aqui', 6, 10, ['[anexo 2]']), { text: 'troca [anexo 2] aqui', caret: 15 })
  assert.deepEqual(insertRefs('veja', 4, 4, ['[imagem 1]', '[imagem 2]']), { text: 'veja [imagem 1] [imagem 2] ', caret: 27 })
  assert.deepEqual(insertRefs('veja', 4, 4, []), { text: 'veja', caret: 4 })
  assert.deepEqual(insertRefs('veja', 9, 9, ['[imagem 1]']).text, 'veja [imagem 1] ', 'a caret past the end is the end')
})

test('dropRef: the references to the file that went are taken out, the later ones move down, the earlier stay', () => {
  const t = 'na [imagem 1] o botão, na [anexo 2] o menu e na [imagem 3] a cor'
  assert.equal(dropRef(t, 2, 0).text, 'na [imagem 1] o botão, na o menu e na [imagem 2] a cor')
  assert.equal(dropRef(t, 1, 0).text, 'na o botão, na [anexo 1] o menu e na [imagem 2] a cor')
  assert.equal(dropRef(t, 3, 0).text, 'na [imagem 1] o botão, na [anexo 2] o menu e na a cor')
  assert.equal(dropRef(t, 4, 0).text, t, 'no reference to it nor after it: unchanged')
  assert.equal(dropRef('[imagem 1] [imagem 1] fim', 1, 0).text, 'fim', 'two references in a row, both go, no space left')
  assert.equal(dropRef('veja [imagem 2].', 2, 0).text, 'veja.')
  assert.equal(dropRef('veja [imagem 2]', 2, 0).text, 'veja')
  assert.equal(dropRef('[imagem 2] veja', 2, 0).text, 'veja')
  assert.equal(dropRef('linha\n[imagem 2] veja', 2, 0).text, 'linha\nveja')
  assert.equal(dropRef('veja [Imagem 3]', 2, 0).text, 'veja [Imagem 2]', 'the word kept as written')
})

test('dropRef: the caret follows its text', () => {
  const t = 'a [imagem 1] b [imagem 2] c'
  // Caret at the end: the text shrinks before it.
  assert.deepEqual(dropRef(t, 1, t.length), { text: 'a b [imagem 1] c', caret: 'a b [imagem 1] c'.length })
  // Caret before every edit: stays.
  assert.deepEqual(dropRef(t, 1, 1).caret, 1)
  // Caret inside the reference that went: at the place it was.
  assert.equal(dropRef(t, 1, 6).caret, 1)
  // Caret right after a renumbered one keeps its place (same length).
  assert.equal(dropRef(t, 1, t.indexOf(' c')).caret, 'a b [imagem 1]'.length)
})

test('refSpans: only the numbers the speech carries; any case; a bracket that is not a reference stays text', () => {
  const t = 'veja [imagem 1], [anexo 2], [imagem 3] e [IMAGEM 1]; [imagem 0] [imagem 1a] [imagem  1] [foto 1]'
  assert.deepEqual(refSpans(t, 2).map(s => [t.slice(s.start, s.end), s.n]), [['[imagem 1]', 1], ['[anexo 2]', 2], ['[IMAGEM 1]', 1]])
  assert.deepEqual(refSpans(t, 0), [], 'a speech without files has no reference')
  assert.equal(allRefs(t).length, 4)
  assert.deepEqual(refSpans('[anexo 10]', 10).map(s => s.n), [10])
})

test('refSpans: the word does not have to match the kind; the number decides', () => {
  assert.deepEqual(refSpans('[anexo 1]', 1).map(s => s.n), [1])
})
