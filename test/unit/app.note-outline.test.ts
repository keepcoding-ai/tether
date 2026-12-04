// The outline of a markdown note (app/renderer/note-outline.ts): its form (the tab's own shape and side over the general
// settings, a narrow pane always the box), the pin that writes the tab's shape, the sections from the headings (none from
// a frontmatter or a fenced block), the section the cursor is in, the filter, and the outline going away when the note
// stops being markdown. The rules are app/shared/notes.ts; the real NotePanel runs over a disk the test holds
// (support/note-panel-rig.ts); the headings are the markdown editor's own (md-editor/syntax.ts).
import { afterEach, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { ensureSyntaxTree } from '@codemirror/language'
import { pass, Rig, type Note } from './support/note-panel-rig.ts'
import { currentSection, filterSections, NOTE_OUTLINE_SIDE_MIN_WIDTH, noteOutlineForm, noteParams, sectionsCount, withNote } from '../../app/shared/notes.ts'
import { headings, mdLanguageSupport } from '../../app/renderer/md-editor/syntax.ts'

let rig: Rig
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  rig = new Rig()
})
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

const DOC = [
  '---',            // 1
  'title: x',       // 2
  '# not a heading',// 3
  '---',            // 4
  '# Plano',        // 5
  'texto',          // 6
  '## Metas',       // 7
  '```',            // 8
  '# nem este',     // 9
  '```',            // 10
  '### Detalhe',    // 11
  '## Riscos',      // 12
].join('\n')

const parsed = (doc: string) => {
  const s = EditorState.create({ doc, extensions: [mdLanguageSupport()] })
  ensureSyntaxTree(s, s.doc.length, 5000)
  return headings(s)
}

const lines = (n: Note): number[] => n.outline.snapshot().sections.map(s => s.line)
const here = (n: Note): number | undefined => n.outline.snapshot().sections.find(s => s.here)?.line

test('the form: the tab over the general setting, the side only for the column, a narrow pane always the box, none off markdown', () => {
  const at = (shape: 'menu' | 'side', side: 'left' | 'right', width?: number, markdown = true) => noteOutlineForm({ markdown, shape, side, width })
  assert.equal(at('menu', 'right'), 'menu')
  assert.equal(at('side', 'left'), 'left')
  assert.equal(at('side', 'right', 900), 'right')
  assert.equal(at('side', 'right', NOTE_OUTLINE_SIDE_MIN_WIDTH - 1), 'menu', 'a narrow pane')
  assert.equal(at('side', 'right', NOTE_OUTLINE_SIDE_MIN_WIDTH), 'right')
  assert.equal(at('side', 'left', 900, false), 'none')
})

test('the shape and the side go to the params and back; null clears them', () => {
  const p = withNote(undefined, { path: 'C:\\a.md', outline: 'side', outlineSide: 'right' })
  assert.deepEqual(noteParams(p), { path: 'C:\\a.md', outline: 'side', outlineSide: 'right' })
  assert.deepEqual(noteParams(withNote(p, { path: 'C:\\a.md' })), { path: 'C:\\a.md', outline: 'side', outlineSide: 'right' }, 'absent keeps them')
  assert.deepEqual(noteParams(withNote(p, { path: 'C:\\a.md', outline: null, outlineSide: null })), { path: 'C:\\a.md' })
  assert.deepEqual(noteParams({ note: { path: 'x', outline: 'floating', outlineSide: 'top' } }), { path: 'x' }, 'unknown values are dropped')
})

test('the sections are the headings, none from the frontmatter nor a fenced block; the cursor marks one; the filter', () => {
  const all = parsed(DOC)
  assert.deepEqual(all.map(h => `${h.level} ${h.text} ${h.line}`), ['1 Plano 5', '2 Metas 7', '3 Detalhe 11', '2 Riscos 12'])
  assert.equal(currentSection(all, 3), undefined, 'above the first heading')
  assert.equal(currentSection(all, 5)?.text, 'Plano')
  assert.equal(currentSection(all, 9)?.text, 'Metas')
  assert.equal(currentSection(all, 40)?.text, 'Riscos')
  assert.deepEqual(filterSections(all, 'METAS').map(h => h.text), ['Metas'])
  assert.deepEqual(filterSections(parsed('# Ação\n# Outra'), 'acao').map(h => h.text), ['Ação'], 'accents aside')
  assert.equal(filterSections(all, '  ').length, 4)
  assert.equal(sectionsCount(1), '1 seção')
  assert.equal(sectionsCount(4), '4 seções')
})

test('the effective shape and side: the general setting, the tab override, clearing it', async () => {
  rig.disk.set(rig.path, DOC)
  const n = await rig.note()
  assert.equal(n.outlineShape(), 'menu')
  assert.equal(n.outlineSide(), 'left')
  assert.equal(n.outline.snapshot().form, 'menu')
  assert.equal(n.outline.snapshot().open, false, 'the box waits to be asked')
  rig.outlineShape = 'side'
  n.refreshOutline()
  assert.equal(n.outline.snapshot().form, 'left', 'a general change reaches a tab without its own')
  assert.equal(n.outline.snapshot().open, true, 'the column shows at once')
  assert.equal(n.strip.snapshot().tocOn, true, 'the strip button shows it pressed')
  n.setOutlineSideOverride('right')
  assert.equal(n.outline.snapshot().form, 'right')
  assert.equal(rig.views.at(-1)!.outlineSide, 'right', 'the params are told')
  n.setOutlineOverride('menu')
  assert.equal(n.outline.snapshot().form, 'menu', 'the tab wins over the general setting')
  assert.equal(n.outline.snapshot().open, false)
  rig.outlineShape = 'side'
  n.refreshOutline()
  assert.equal(n.outline.snapshot().form, 'menu', 'still the tab')
  n.setOutlineOverride(undefined)
  n.setOutlineSideOverride(undefined)
  assert.equal(n.outline.snapshot().form, 'left', 'cleared: the general ones again')
  assert.equal(rig.views.at(-1)!.outline, undefined)
  assert.equal(rig.views.at(-1)!.outlineSide, undefined)
})

test('the params of a reopened tab bring its shape and side back', async () => {
  rig.disk.set(rig.path, DOC)
  const n = await rig.note(rig.path, { outline: 'side', outlineSide: 'right' })
  assert.equal(n.outline.snapshot().form, 'right')
})

test('the pin writes the tab shape and keeps the side in force; a narrow pane is the box whatever the shape', async () => {
  rig.disk.set(rig.path, DOC)
  rig.outlineSide = 'right'
  const n = await rig.note()
  n.toggleOutline()
  assert.equal(n.outline.snapshot().pin, 'Fixar na lateral')
  n.toggleOutlineDock()
  assert.equal(n.outlineOverride, 'side')
  assert.equal(rig.views.at(-1)!.outline, 'side', 'the pin goes to the params')
  assert.equal(n.outline.snapshot().form, 'right', 'on the side in force')
  assert.equal(n.outline.snapshot().pin, 'Desafixar (voltar à caixinha)')
  n.paneWidthChanged(320)
  assert.equal(n.outline.snapshot().form, 'menu', 'too narrow for the column')
  assert.equal(n.outline.snapshot().open, false)
  n.paneWidthChanged(900)
  assert.equal(n.outline.snapshot().form, 'right', 'back to the column when it widens')
  assert.equal(n.outline.snapshot().open, true)
  n.toggleOutline()
  assert.equal(n.outline.snapshot().open, false, 'the strip button hides the column')
  assert.equal(n.strip.snapshot().tocOn, false)
  n.toggleOutline()
  assert.equal(n.outline.snapshot().open, true)
  n.toggleOutlineDock()
  assert.equal(n.outlineOverride, 'menu')
  assert.equal(n.outline.snapshot().form, 'menu')
})

test('the box lists the sections, marks the one of the cursor, follows the text after a pause, and a row takes the editor there', async () => {
  rig.disk.set(rig.path, DOC)
  const n = await rig.note()
  n.md!.moveCursor(8)
  n.toggleOutline()
  assert.equal(n.outline.snapshot().open, true)
  assert.equal(n.outline.snapshot().count, '4 seções')
  assert.deepEqual(lines(n), [5, 7, 11, 12])
  assert.deepEqual(n.outline.snapshot().sections.map(s => s.level), [1, 2, 3, 2])
  assert.equal(here(n), 7)
  n.md!.moveCursor(12)
  assert.equal(here(n), 7, 'not yet: after the pause')
  await pass(200)
  assert.equal(here(n), 12)
  n.md!.type(`${DOC}\n## Novo`)
  await pass(200)
  assert.deepEqual(lines(n), [5, 7, 11, 12, 13], 'a new heading appears')
  const row = n.outline.root.all().find(e => e.tag === 'button' && e.dataset.line === '11')!
  assert.equal(row.getAttribute('aria-current'), null)
  row.click()
  assert.deepEqual(n.md!.moves.slice(-2), ['reveal 11:end', 'top 10'], 'the cursor on the heading, the heading at the top')
  assert.equal(n.outline.snapshot().open, false, 'the box closes')
  assert.equal(n.outline.root.all().find(e => e.dataset.line === '12')!.getAttribute('aria-current'), 'location')
})

test('a document without headings says so', async () => {
  rig.disk.set(rig.path, 'só texto\n\nmais texto')
  const n = await rig.note()
  n.toggleOutline()
  assert.equal(n.outline.snapshot().count, '0 seções')
  assert.deepEqual(n.outline.snapshot().sections, [])
  assert.equal(n.outline.snapshot().empty, 'Nenhum título neste documento.')
})

test('a note that stops being markdown has no outline; back to markdown, the column returns', async () => {
  rig.disk.set(rig.path, DOC)
  rig.outlineShape = 'side'
  const n = await rig.note()
  assert.equal(n.outline.snapshot().form, 'left')
  n.setLanguage('typescript')
  assert.equal(n.outline.snapshot().form, 'none')
  assert.equal(n.outline.snapshot().open, false)
  assert.equal(n.strip.snapshot().toc, false, 'no button for code')
  n.toggleOutline()
  assert.equal(n.outline.snapshot().open, false, 'the command does nothing on code')
  n.setLanguage(undefined)
  assert.equal(n.outline.snapshot().form, 'left')
  assert.equal(n.outline.snapshot().open, true)
})

test('changing the mode keeps the outline as it was', async () => {
  rig.disk.set(rig.path, DOC)
  const n = await rig.note()
  n.toggleOutline()
  n.setMode('raw')
  assert.equal(n.outline.snapshot().open, true)
  assert.equal(n.outline.snapshot().form, 'menu')
})
