// The note's strip (app/renderer/note-strip.ts) and the modes behind it: which modes a file offers by its language, that
// switching a file Monaco draws changes neither its text nor the disk, that the mode goes to the pane params and back,
// and what the strip shows. The real NotePanel runs over a disk the test holds (support/note-panel-rig.ts).
import { afterEach, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { documentListenerCount, liveBarCount, modeButtons, pass, Rig, typeIn, type Note } from './support/note-panel-rig.ts'
import { languageName, nextNoteMode, noteModesFor, noteParams, withNote } from '../../app/shared/notes.ts'
// After the rig, whose hooks stand in for the icons; not a literal: the strip's types need the DOM, which the root typecheck does not have.
type Counts = { line: number; column: number; selected: number; words: number | undefined }
const { countsText, countWords } = await import(new URL('../../app/renderer/note-strip.ts', import.meta.url).href) as {
  countsText(c: Counts): { position: string; extra: string }
  countWords(text: string): number
}

let rig: Rig
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  rig = new Rig()
})
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

const codePath = (): string => rig.path.replace(/a\.md$/, 'a.ts')
const textPath = (): string => rig.path.replace(/a\.md$/, 'a.txt')
const shownModes = (n: Note): string[] => modeButtons(n).map(b => b.dataset.mode!)
const pressed = (n: Note): string[] => modeButtons(n).filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.mode!)

test('the modes a file offers follow its language', () => {
  assert.deepEqual(noteModesFor('markdown'), ['raw', 'formatted', 'rich'])
  assert.deepEqual(noteModesFor('typescript'), ['raw', 'formatted'])
  assert.deepEqual(noteModesFor('json'), ['raw', 'formatted'])
  assert.deepEqual(noteModesFor('plaintext'), ['raw'])
})

test('cycling goes round the modes offered only', () => {
  assert.equal(nextNoteMode(['raw', 'formatted', 'rich'], 'rich'), 'raw')
  assert.equal(nextNoteMode(['raw', 'formatted'], 'formatted'), 'raw')
  assert.equal(nextNoteMode(['raw', 'formatted'], 'raw'), 'formatted')
  assert.equal(nextNoteMode(['raw', 'formatted'], 'rich'), 'raw', 'a mode the file lacks starts the round')
  assert.equal(nextNoteMode(['raw'], 'raw'), 'raw')
})

test('language names a person reads, with a fallback for an id not listed', () => {
  assert.equal(languageName('markdown'), 'Markdown')
  assert.equal(languageName('typescript'), 'TypeScript')
  assert.equal(languageName('plaintext'), 'Texto simples')
  assert.equal(languageName('zig'), 'Zig')
})

test('the counters: position, then words or what is selected', () => {
  assert.deepEqual(countsText({ line: 3, column: 7, selected: 0, words: 12 }), { position: 'Ln 3, Col 7', extra: '12 palavras' })
  assert.deepEqual(countsText({ line: 1, column: 1, selected: 0, words: 1 }), { position: 'Ln 1, Col 1', extra: '1 palavra' })
  assert.deepEqual(countsText({ line: 2, column: 4, selected: 5, words: 12 }), { position: 'Ln 2, Col 4', extra: '5 selecionados' })
  assert.deepEqual(countsText({ line: 1, column: 1, selected: 0, words: undefined }), { position: 'Ln 1, Col 1', extra: '' })
  assert.equal(countWords(''), 0)
  assert.equal(countWords('  um  dois\ttrês\r\nquatro cinco '), 5)
})

test('a markdown note: the strip shows the file, the outline button and the three modes, the one in force pressed', async () => {
  rig.disk.set(rig.path, '# título\n\num texto curto')
  const n = await rig.note()
  const s = n.strip.snapshot()
  assert.equal(s.shown, true)
  assert.equal(s.name, 'a.md')
  assert.equal(s.language, 'Markdown')
  assert.equal(s.toc, true)
  assert.deepEqual(shownModes(n), ['raw', 'formatted', 'rich'])
  assert.deepEqual(pressed(n), ['rich'], 'the general setting')
  await pass(1000)
  assert.equal(n.strip.snapshot().counters, 'Ln 1, Col 1 · 5 palavras', 'the words are counted after a pause')
})

test('a pressed mode button sets the mode, and a command does too: the strip follows', async () => {
  rig.disk.set(rig.path, 'texto')
  const n = await rig.note()
  modeButtons(n).find(b => b.dataset.mode === 'raw')!.click()
  assert.equal(n.md!.getMode(), 'raw')
  assert.deepEqual(pressed(n), ['raw'])
  n.cycleMode()
  assert.equal(n.md!.getMode(), 'formatted')
  assert.deepEqual(pressed(n), ['formatted'])
})

test('a code file offers Cru and Formatado; switching changes neither the text nor the disk, and the language stays', async () => {
  const path = codePath()
  rig.disk.set(path, 'const a = 1\n')
  const n = await rig.note(path)
  assert.ok(n.editor, 'Monaco draws it')
  assert.deepEqual(shownModes(n), ['raw', 'formatted'])
  assert.equal(n.mode(), 'formatted', 'the general setting')
  assert.equal(n.strip.snapshot().toc, false, 'no outline for code')
  const writes = rig.writes.length
  n.setMode('raw')
  assert.equal(n.mode(), 'raw')
  assert.equal(n.element.dataset.mode, 'raw', 'the pane draws the tokens without colour')
  assert.deepEqual(n.editor!.options.bracketPairColorization, { enabled: false })
  assert.equal(n.languageId(), 'typescript', 'the model keeps its language')
  assert.equal(n.strip.snapshot().language, 'TypeScript')
  assert.equal(n.text, 'const a = 1\n')
  assert.equal(n.dirty, false)
  n.setMode('rich')
  assert.equal(n.mode(), 'raw', 'rich is not a mode of code')
  n.setMode('formatted')
  assert.equal(n.element.dataset.mode, 'formatted')
  assert.deepEqual(n.editor!.options.bracketPairColorization, { enabled: true })
  await pass(2000)
  assert.equal(rig.writes.length, writes, 'nothing written')
  assert.equal(rig.disk.get(path), 'const a = 1\n')
})

test('the mode of a code file goes to the params and comes back', async () => {
  const path = codePath()
  rig.disk.set(path, 'x')
  const n = await rig.note(path)
  n.setMode('raw')
  assert.equal(rig.views.at(-1)!.mode, 'raw')
  const params = withNote(undefined, { path, mode: rig.views.at(-1)!.mode as 'raw' })
  assert.equal(noteParams(params)?.mode, 'raw')
  n.dispose()
  const again = await rig.note(path, { mode: 'raw' })
  assert.equal(again.mode(), 'raw')
  assert.equal(again.element.dataset.mode, 'raw')
  assert.deepEqual(pressed(again), ['raw'])
})

test('a code file opens in the setting `openIn` when its tab has no mode; a rich mode in its params falls back to it', async () => {
  const path = codePath()
  rig.disk.set(path, 'x')
  rig.codeMode = 'raw'
  const n = await rig.note(path, { mode: 'rich' })
  assert.equal(n.mode(), 'raw')
})

test('cycling a code file goes between Cru and Formatado only', async () => {
  const path = codePath()
  rig.disk.set(path, 'x')
  const n = await rig.note(path)
  n.cycleMode()
  assert.equal(n.mode(), 'raw')
  n.cycleMode()
  assert.equal(n.mode(), 'formatted')
  n.cycleMode()
  assert.equal(n.mode(), 'raw')
})

test('plain text has only Cru: no switcher, and the mode commands do nothing', async () => {
  const path = textPath()
  rig.disk.set(path, 'só texto')
  const n = await rig.note(path)
  assert.deepEqual(n.modes(), ['raw'])
  assert.equal(n.strip.snapshot().switcher, 'none')
  assert.deepEqual(modeButtons(n), [])
  assert.equal(n.strip.snapshot().language, 'Texto simples')
  n.setMode('formatted')
  n.cycleMode()
  assert.equal(n.mode(), 'raw')
  assert.equal(n.modeOverride, undefined, 'nothing kept in the params')
})

test('the switcher goes where the setting says, and follows a change of it', async () => {
  rig.disk.set(rig.path, 'texto')
  const n = await rig.note()
  assert.equal(n.strip.snapshot().switcher, 'top')
  assert.equal(n.strip.foot.hidden, true)
  rig.modeSwitcher = 'bottom'
  n.applyMode()
  assert.equal(n.strip.snapshot().switcher, 'bottom')
  assert.equal(n.strip.foot.hidden, false)
  assert.deepEqual(shownModes(n), ['raw', 'formatted', 'rich'])
  rig.modeSwitcher = 'hidden'
  n.applyMode()
  assert.equal(n.strip.snapshot().switcher, 'none')
  assert.equal(n.strip.foot.hidden, true)
  n.setMode('raw')
  assert.equal(n.md!.getMode(), 'raw', 'the commands still work')
  rig.modeSwitcher = 'top'
  n.applyMode()
  assert.equal(n.strip.snapshot().switcher, 'top')
})

test('a note without an editor (no file, failed read) shows no strip', async () => {
  const empty = new (Object.getPrototypeOf(await rig.note()).constructor)(rig.host) as Note
  empty.init({ api: { id: 'note:x', isActive: false, onDidActiveChange: () => ({ dispose() {} }), setTitle() {} }, params: {} })
  assert.equal(empty.strip.snapshot().shown, false)
  empty.dispose()
  rig.onRead = () => ({ ok: false, missing: false, message: 'EACCES' })
  const failed = await rig.note(codePath())
  assert.equal(failed.strip.snapshot().shown, false)
})

test('Alt+Z in the markdown editor flips the word wrap', async () => {
  rig.disk.set(rig.path, 'texto')
  const n = await rig.note()
  let prevented = false
  n.md!.dom.dispatch('keydown', { altKey: true, ctrlKey: false, shiftKey: false, metaKey: false, code: 'KeyZ', preventDefault: () => { prevented = true }, stopPropagation() {} })
  assert.equal(rig.wrapToggles, 1)
  assert.equal(prevented, true)
  n.md!.dom.dispatch('keydown', { altKey: false, ctrlKey: true, shiftKey: false, metaKey: false, code: 'KeyZ', preventDefault() {}, stopPropagation() {} })
  assert.equal(rig.wrapToggles, 1, 'Ctrl+Z is not it')
})

test('the word count waits for a pause in typing', async () => {
  rig.disk.set(rig.path, 'um')
  const n = await rig.note()
  await pass(1000)
  assert.match(n.strip.snapshot().counters, /1 palavra$/)
  typeIn(n, 'um dois')
  await pass(100)
  typeIn(n, 'um dois três')
  await pass(100)
  assert.match(n.strip.snapshot().counters, /1 palavra$/, 'not yet')
  await pass(1000)
  assert.match(n.strip.snapshot().counters, /3 palavras$/)
})

test("closing the note releases the strip's action bar", async () => {
  rig.disk.set(rig.path, 'texto')
  const before = liveBarCount()
  const n = await rig.note()
  assert.ok(liveBarCount() > before, 'the strip made its bar')
  n.dispose()
  assert.equal(liveBarCount(), before, 'no bar of the closed note stays alive')
  n.dispose()
  assert.equal(liveBarCount(), before, 'a second dispose changes nothing')
})

test('closing the note takes back the listeners its boxes put on the document', async () => {
  rig.disk.set(rig.path, '# título\n\ntexto')
  const before = documentListenerCount()
  const n = await rig.note()
  assert.ok(documentListenerCount() > before, 'the boxes listen on the document')
  n.dispose()
  assert.equal(documentListenerCount(), before, 'no listener of the closed note stays on the document')
})
