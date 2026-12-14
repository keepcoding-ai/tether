// The note and preview pane types read their file two ways: `fileOfParams` off the saved params (the desk map, app/renderer/main.ts
// `paneFile`) and `fileOf` off the live pane id. Built as extensions/note/renderer.ts builds them: the layout spread, then `fileOf` set.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { htmlPreviewLayout, imagePreviewLayout, mdPreviewLayout, noteLayout } from '../../extensions/note/layouts.ts'
import type { PaneTypeContribution } from '../../extensions/types.ts'

type Built = PaneTypeContribution & { fileOf(id: string): string | undefined }
const live = new Map<string, string>([['note-1', 'C:/live/a.md'], ['preview-1', 'C:/live/b.png']])
const build = (layout: PaneTypeContribution): Built => ({ ...layout, fileOf: (id: string) => live.get(id) })

describe('note and preview pane types: file by params and by id', () => {
  const note = build(noteLayout)
  const previews = [mdPreviewLayout, htmlPreviewLayout, imagePreviewLayout].map(build)

  test('fileOfParams reads the path off the params for all four, after the spread and override', () => {
    assert.equal(note.fileOfParams!({ note: { path: 'C:/a.md' } }), 'C:/a.md')
    for (const t of previews) assert.equal(t.fileOfParams!({ preview: { path: 'C:/b.png', kind: 'image' } }), 'C:/b.png', t.id)
  })

  test('fileOf still reads by the pane id', () => {
    assert.equal(note.fileOf('note-1'), 'C:/live/a.md')
    for (const t of previews) assert.equal(t.fileOf('preview-1'), 'C:/live/b.png', t.id)
    assert.equal(note.fileOf('{"note":{"path":"x"}}'), undefined)
  })
})
