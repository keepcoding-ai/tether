// A markdown note is drawn by the markdown editor (app/renderer/md-editor) while its buffer stays Monaco's text model:
// the mirror between the two, and what the file's rules (autosave, reload, conflict, tabs, params) make of it. The real
// NotePanel runs over a disk the test holds (support/note-panel-rig.ts), with a stand-in of the markdown editor.
import { afterEach, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { drain, modelOf, pass, Rig, typeIn, type FakeMd } from './support/note-panel-rig.ts'
import { noteParams, withNote } from '../../app/shared/notes.ts'

let rig: Rig
let errors: unknown[][]
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  errors = []
  mock.method(console, 'error', (...args: unknown[]) => { errors.push(args) })
  rig = new Rig()
})
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

/** The mirror never had to fall back to copying a whole text (it would say so). */
const mirrorHeld = (): void => assert.deepEqual(errors.filter(e => String(e[0]).includes('espelho')), [])

test('a markdown file is drawn by the markdown editor, over the text read', async () => {
  rig.disk.set(rig.path, '# título\n\ntexto')
  const n = await rig.note()
  assert.ok(n.md, 'the markdown editor draws it')
  assert.equal(n.editor, undefined, 'no Monaco editor on a markdown note')
  assert.equal(n.md.getText(), '# título\n\ntexto')
  assert.equal(n.md.undoDepth, 0, 'the text read is where the undo history starts')
})

test('(a) typing in the markdown editor is written by the autosave, exactly', async () => {
  rig.disk.set(rig.path, 'um\ndois\n')
  const n = await rig.note()
  n.md!.type('um\ndois e meio\n')
  assert.equal(n.text, 'um\ndois e meio\n')
  assert.equal(n.dirty, true)
  await pass(1000)
  assert.equal(rig.onDisk, 'um\ndois e meio\n')
  assert.deepEqual(rig.writes.map(w => w.text), ['um\ndois e meio\n'])
  assert.equal(n.dirty, false)
  mirrorHeld()
})

test('(a) a CRLF file keeps its line breaks: typing goes into the model at the right place', async () => {
  rig.disk.set(rig.path, 'um\r\ndois\r\ntrês')
  const n = await rig.note()
  assert.equal(n.md!.getText(), 'um\ndois\ntrês', 'the editor holds "\\n" breaks')
  n.md!.type('um\ndois\nnovo\ntrês!')
  assert.equal(n.text, 'um\r\ndois\r\nnovo\r\ntrês!')
  const edit = modelOf(n.path).events.at(-1)!
  assert.equal(edit.isFlush, false, 'a range, not the whole text')
  await pass(1000)
  assert.equal(rig.onDisk, 'um\r\ndois\r\nnovo\r\ntrês!')
  mirrorHeld()
})

test('a CRLF file in two tabs and a reload: every change crosses by ranges', async () => {
  rig.disk.set(rig.path, 'l1\r\nl2\r\nl3\r\nl4\r\n')
  const a = await rig.note()
  const b = await rig.note()
  a.md!.type('l1\nl2\nl3 mais\nl4\n')
  assert.equal(b.md!.getText(), 'l1\nl2\nl3 mais\nl4\n')
  assert.ok(Array.isArray(b.md!.external.at(-1)))
  await pass(1000)
  assert.equal(rig.onDisk, 'l1\r\nl2\r\nl3 mais\r\nl4\r\n')
  await rig.outside(a, 'l1\r\nL2\r\nl3 mais\r\nl4\r\nl5\r\n')
  assert.equal(a.md!.getText(), 'l1\nL2\nl3 mais\nl4\nl5\n')
  assert.equal(b.md!.getText(), 'l1\nL2\nl3 mais\nl4\nl5\n')
  assert.equal(a.dirty, false)
  mirrorHeld()
})

test('(b) a change on disk with nothing pending reaches the markdown editor, as one undoable step', async () => {
  rig.disk.set(rig.path, 'a\nb\nc\n')
  const n = await rig.note()
  await rig.outside(n, 'a\nB\nc\n')
  assert.equal(n.md!.getText(), 'a\nB\nc\n')
  assert.equal(n.dirty, false)
  assert.equal(n.md!.undoDepth, 1)
  assert.ok(Array.isArray(n.md!.external.at(-1)), 'by ranges, not the whole text')
  assert.ok(n.md!.undo(), 'Ctrl+Z takes the reload back')
  assert.equal(n.text, 'a\nb\nc\n')
  assert.equal(n.dirty, true, 'the text before the reload is now an edit')
  await pass(1000)
  assert.equal(rig.onDisk, 'a\nb\nc\n')
  mirrorHeld()
})

test('(b) only a disk reload asks the editor to flash its lines: another tab\'s typing and the undo do not', async () => {
  rig.disk.set(rig.path, 'a\nb\nc\n')
  const a = await rig.note()
  const b = await rig.note()
  a.md!.type('a\nb\nc\nd\n')
  assert.deepEqual(b.md!.flashes, [false], 'typing in another tab: no flash')
  await pass(1000) // saved: nothing pending, so the disk's change reloads
  await rig.outside(a, 'a\nB\nc\nd\n')
  assert.equal(a.md!.flashes.at(-1), true, 'the reload flashes in the tab that saw it')
  assert.equal(b.md!.flashes.at(-1), true, 'and in every tab on the file')
  const before = a.md!.flashes.length
  assert.ok(a.md!.undo())
  assert.equal(a.md!.flashes.length, before, 'the undo does not come back through the mirror as a flash')
  assert.equal(b.md!.flashes.at(-1), false, 'in the other tab the undo is an edit from another tab')
  mirrorHeld()
})

test('(c) a change on disk with an edit pending asks, and nothing is written', async () => {
  rig.disk.set(rig.path, 'first')
  const n = await rig.note()
  n.md!.type('mine')
  await rig.outside(n, 'theirs')
  assert.equal(rig.questions.length, 1)
  await pass(5000)
  assert.deepEqual(rig.writes, [])
  assert.equal(rig.onDisk, 'theirs')
  assert.equal(n.md!.getText(), 'mine', 'the editor keeps what was typed')
  await rig.answer('reload')
  assert.equal(n.md!.getText(), 'theirs')
  assert.equal(n.dirty, false)
  mirrorHeld()
})

test('(d) two tabs on one file: typing in one shows in the other, with no echo', async () => {
  rig.disk.set(rig.path, 'base\n')
  const a = await rig.note()
  const b = await rig.note()
  assert.ok(a.md && b.md && a.md !== b.md, 'each tab has its own editor')
  const events = modelOf(rig.path).events.length
  a.md.type('base\nfrom a\n')
  assert.equal(b.md.getText(), 'base\nfrom a\n')
  assert.equal(modelOf(rig.path).events.length, events + 1, 'one change of the model, no echo back')
  assert.equal(a.md.external.length, 0, 'nothing came back into the tab that typed')
  b.md.type('from b\nbase\nfrom a\n')
  assert.equal(a.md.getText(), 'from b\nbase\nfrom a\n')
  assert.equal(a.md.external.length, 1)
  await pass(1000)
  assert.equal(rig.onDisk, 'from b\nbase\nfrom a\n')
  assert.equal(rig.writes.length, 1, 'one write for both tabs')
  mirrorHeld()
})

test('(d) closing one of two tabs leaves the other mirroring the same model', async () => {
  rig.disk.set(rig.path, 'x')
  const a = await rig.note()
  const b = await rig.note()
  a.dispose()
  assert.equal(modelOf(rig.path).disposed, false, 'the model stays while a tab shows it')
  b.md!.type('xy')
  await pass(1000)
  assert.equal(rig.onDisk, 'xy')
  b.dispose()
  assert.throws(() => modelOf(rig.path), 'the last tab takes the model with it')
})

test('(e) changing the mode neither dirties the note nor writes', async () => {
  rig.disk.set(rig.path, 'texto')
  const n = await rig.note()
  for (const mode of ['raw', 'formatted', 'rich', 'raw']) {
    n.setMode(mode)
    assert.equal(n.md!.getMode(), mode)
  }
  n.cycleMode()
  assert.equal(n.md!.getMode(), 'formatted', 'cycle: Cru → Formatado → Rico')
  await pass(5000)
  assert.equal(n.dirty, false)
  assert.deepEqual(rig.writes, [])
})

test('(f) the mode goes to the params and comes back', async () => {
  rig.disk.set(rig.path, 'texto')
  rig.markdownMode = 'formatted'
  const n = await rig.note()
  assert.equal(n.md!.getMode(), 'formatted', 'no mode of its own: the general setting')
  assert.equal(n.modeOverride, undefined)
  n.setMode('raw')
  const told = rig.views.at(-1)!
  assert.equal(told.mode, 'raw')
  const params = withNote(undefined, { path: rig.path, view: told.view as Record<string, unknown>, mode: told.mode as 'raw' })
  const back = noteParams(params)!
  assert.equal(back.mode, 'raw')
  n.dispose()
  const again = await rig.note(rig.path, { mode: back.mode, view: back.view })
  assert.equal(again.md!.getMode(), 'raw')
  assert.deepEqual(again.md!.restored, told.view, 'the markdown editor gets its own view state back')
})

test('(f) a Monaco view state in the params is ignored by the markdown editor', async () => {
  rig.disk.set(rig.path, 'texto')
  const n = await rig.note(rig.path, { view: { cursorState: [], viewState: { scrollTop: 40 } } })
  assert.equal(n.md!.restored, undefined)
})

test('(g) a .ts file stays in Monaco', async () => {
  const path = rig.path.replace(/\.md$/, '.ts')
  rig.disk.set(path, 'const x = 1\n')
  const n = await rig.note(path)
  assert.equal(n.md, undefined)
  assert.ok(n.editor, 'a Monaco editor')
  assert.equal(n.isMarkdown, false)
  typeIn(n, 'const x = 2\n')
  await pass(1000)
  assert.equal(rig.disk.get(path), 'const x = 2\n')
})

test('a rename that changes the extension changes the editor, and the text goes along', async () => {
  rig.disk.set(rig.path, 'texto')
  const n = await rig.note()
  n.md!.type('texto novo')
  const txt = rig.path.replace(/\.md$/, '.txt')
  n.setPath(txt)
  assert.equal(n.md, undefined)
  assert.ok(n.editor)
  assert.equal(n.text, 'texto novo')
  await pass(1000)
  assert.equal(rig.disk.get(txt), 'texto novo')
  const md = rig.path.replace(/\.md$/, '.2.md')
  n.setPath(md)
  const back = (n as { md?: FakeMd }).md
  assert.ok(back, 'back to markdown')
  assert.equal(n.editor, undefined)
  assert.equal(back.getText(), 'texto novo')
  back.type('texto novo!')
  await pass(1000)
  assert.equal(rig.disk.get(md), 'texto novo!')
  mirrorHeld()
})

test('a change of the model from elsewhere (a search replace) reaches the editor by ranges, and is saved', async () => {
  rig.disk.set(rig.path, 'foo bar foo\nbaz foo\n')
  const n = await rig.note()
  const model = modelOf(rig.path)
  model.applyEdits([
    { range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 4 }, text: 'qux' },
    { range: { startLineNumber: 1, startColumn: 9, endLineNumber: 1, endColumn: 12 }, text: 'qux' },
    { range: { startLineNumber: 2, startColumn: 5, endLineNumber: 2, endColumn: 8 }, text: 'qux' },
  ])
  assert.equal(n.md!.getText(), 'qux bar qux\nbaz qux\n')
  await drain()
  await pass(1000)
  assert.equal(rig.onDisk, 'qux bar qux\nbaz qux\n')
  mirrorHeld()
})
