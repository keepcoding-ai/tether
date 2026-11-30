// The tabs of the note and the previews (app/renderer/note-tab.ts): what they say of a pane, not how the core draws it.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { noteNameSelection, noteTab, previewTab } from '../../app/renderer/note-tab.ts'

const host = (dirty: boolean, name: string | undefined) => ({ isDirty: () => dirty, nameOf: () => name, rename: () => {}, close: () => {} })

describe('note tab', () => {
  test('tooltip: title, "Nota" and the path; "Gravando…" only while dirty', () => {
    const pane = { id: 'note:1', title: 'ideias.md', params: { note: { path: 'C:\\n\\ideias.md' } } }
    const clean = noteTab(host(false, 'ideias.md')).describe!(pane)
    assert.equal(clean.tooltip, 'ideias.md\nNota\nC:\\n\\ideias.md')
    assert.deepEqual(clean.marks, [])
    assert.deepEqual(noteTab(host(true, 'ideias.md')).describe!(pane).marks, [{ kind: 'saving' }])
  })

  test('rename selects the name without its extension', () => {
    assert.deepEqual(noteNameSelection('ideias.md'), [0, 6])
    assert.deepEqual(noteNameSelection('.env'), [0, 4])
    assert.deepEqual(noteNameSelection('sem-extensao'), [0, 12])
    const begin = noteTab(host(false, 'a.b.md')).rename!.begin('note:1')
    assert.deepEqual(begin, { value: 'a.b.md', aria: 'Nome da nota', select: [0, 3] })
    assert.equal(noteTab(host(false, undefined)).rename!.begin('note:1'), undefined)
  })
})

describe('preview tab', () => {
  const pane = { id: 'preview:1', title: 'Prévia: x', params: { preview: { path: 'C:\\x.png' } } }
  test('each type names itself; the image no longer says markdown', () => {
    assert.equal(previewTab('image', () => {}).describe!(pane).tooltip, 'Prévia: x\nPrévia de imagem\nC:\\x.png')
    assert.match(previewTab('html', () => {}).describe!(pane).tooltip!, /Prévia de HTML/)
    assert.match(previewTab('md', () => {}).describe!(pane).tooltip!, /Prévia de markdown/)
  })
  test('the eye for the three', () => {
    assert.equal(previewTab('image', () => {}).describe!(pane).icon, 'eye')
  })
})
