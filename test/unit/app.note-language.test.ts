// The note's language: this tab's own choice over the one the file name gives. It goes to the pane params and back, changes the
// engine at run time (markdown is the markdown editor, anything else Monaco) without touching the text, the dirty mark or the
// disk, readjusts the mode, survives a rename, and the markdown editor's rich mode has no line numbers. The real NotePanel
// runs over a disk the test holds (support/note-panel-rig.ts).
import { afterEach, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { modeButtons, modelOf, pass, Rig } from './support/note-panel-rig.ts'
import { languageChoices, noteParams, withNote } from '../../app/shared/notes.ts'

let rig: Rig
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  rig = new Rig()
})
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

test('the language goes to the params and comes back; null clears it', () => {
  const own = withNote(undefined, { path: 'a.md', lang: 'typescript' })
  assert.equal(noteParams(own)?.lang, 'typescript')
  assert.equal(noteParams(withNote(own, { path: 'a.md', view: { x: 1 } }))?.lang, 'typescript', 'absent keeps it')
  assert.equal(noteParams(withNote(own, { path: 'a.md', lang: null }))?.lang, undefined, 'null clears it')
  assert.equal(noteParams({ note: { path: 'a.md', lang: 3 } })?.lang, undefined, 'malformed reads as no choice')
})

test('the box lists plain text and markdown first, then the rest by name, and filters by name or id', () => {
  const all = languageChoices(['typescript', 'css', 'markdown', 'python', 'plaintext', 'css'])
  assert.deepEqual(all, ['plaintext', 'markdown', 'css', 'python', 'typescript'])
  assert.deepEqual(languageChoices(['typescript', 'javascript'], 'script'), ['javascript', 'typescript'])
  assert.deepEqual(languageChoices(['typescript'], 'texto'), ['plaintext'])
  assert.deepEqual(languageChoices(['typescript'], 'zzz'), [])
  assert.deepEqual(languageChoices(['search-result', 'css']), ['plaintext', 'markdown', 'css'], "Monaco's search view is no language")
})

test('markdown to TypeScript swaps the engine, keeps the text, the mark and the disk, and the mode becomes Formatado', async () => {
  rig.disk.set(rig.path, '# título\n\ntexto')
  const n = await rig.note()
  assert.ok(n.md && !n.editor)
  assert.equal(n.mode(), 'rich')
  const writes = rig.writes.length
  n.setLanguage('typescript')
  assert.ok(n.editor && !n.md, 'Monaco now')
  assert.equal(n.languageId(), 'typescript')
  assert.equal(n.snapshot().text, '# título\n\ntexto')
  assert.equal(n.snapshot().dirty, false)
  assert.equal(n.mode(), 'formatted')
  assert.equal(n.modeOverride, undefined)
  assert.deepEqual(modeButtons(n).map(b => b.dataset.mode), ['raw', 'formatted'])
  assert.equal(n.strip.snapshot().language, 'TypeScript')
  assert.equal(n.strip.snapshot().toc, false)
  assert.equal(rig.views.at(-1)!.lang, 'typescript', 'the params are told')
  await pass(3000)
  assert.equal(rig.writes.length, writes, 'nothing written')
  assert.equal(rig.disk.get(rig.path), '# título\n\ntexto')
})

test('TypeScript to markdown swaps back; "Detectar" returns to the language of the name', async () => {
  rig.disk.set(rig.path, 'um texto')
  const n = await rig.note()
  n.setLanguage('typescript')
  assert.ok(n.editor && !n.md)
  n.setLanguage('markdown')
  assert.ok(n.md && !n.editor, 'markdown editor again')
  assert.equal(n.snapshot().text, 'um texto')
  assert.equal(n.snapshot().dirty, false)
  n.setLanguage('python')
  n.setLanguage(undefined)
  assert.equal(n.languageId(), 'markdown', 'a .md name detects markdown')
  assert.ok(n.md && !n.editor)
  assert.equal(n.langOverride, undefined)
  assert.equal(rig.views.at(-1)!.lang, undefined, 'the choice leaves the params')
})

test('a code file made markdown, and plain text made code, readjust the mode', async () => {
  const ts = rig.path.replace(/a\.md$/, 'a.ts')
  rig.disk.set(ts, 'const a = 1')
  const n = await rig.note(ts)
  n.setMode('raw')
  n.setLanguage('markdown')
  assert.ok(n.md)
  assert.equal(n.mode(), 'raw', 'Cru is offered by markdown too')
  n.setLanguage('plaintext')
  assert.ok(n.editor && !n.md)
  assert.deepEqual(n.modes(), ['raw'])
  assert.equal(n.mode(), 'raw')
  assert.equal(n.strip.snapshot().switcher, 'none')
})

test('the choice lives in the tab: a relaunch (a new panel with the params) keeps it', async () => {
  rig.disk.set(rig.path, 'texto')
  const n = await rig.note()
  n.setLanguage('typescript')
  const lang = rig.views.at(-1)!.lang
  n.dispose()
  const again = await rig.note(rig.path, { lang })
  assert.equal(again.languageId(), 'typescript')
  assert.ok(again.editor && !again.md)
  assert.equal(again.strip.snapshot().language, 'TypeScript')
})

test('a rename keeps the language the person chose, and follows the new name when there is none', async () => {
  rig.disk.set(rig.path, 'texto')
  const manual = await rig.note()
  manual.setLanguage('python')
  const to = rig.path.replace(/a\.md$/, 'b.md')
  manual.setPath(to)
  assert.equal(manual.languageId(), 'python')
  assert.equal(manual.langOverride, 'python')
  manual.dispose()

  const auto = await rig.note(rig.path.replace(/a\.md$/, 'c.md'))
  assert.equal(auto.languageId(), 'markdown')
  auto.setPath(rig.path.replace(/a\.md$/, 'c.ts'))
  assert.equal(auto.languageId(), 'typescript', 'detected by the new name')
  assert.ok(auto.editor && !auto.md)
})

test('two tabs on one file share the language: the other tab adopts it and shows it', async () => {
  rig.disk.set(rig.path, 'texto')
  const a = await rig.note()
  const b = await rig.note()
  assert.ok(a.md && b.md)
  a.setLanguage('typescript')
  assert.equal(modelOf(rig.path).getLanguageId(), 'typescript')
  assert.equal(b.languageId(), 'typescript')
  assert.ok(b.editor && !b.md, 'its engine followed')
  assert.equal(b.strip.snapshot().language, 'TypeScript')
  assert.equal(b.langOverride, 'typescript', 'kept as its own, so a relaunch agrees')
  b.setLanguage(undefined)
  assert.ok(a.md && !a.editor, 'and back')
  assert.equal(a.langOverride, undefined)
})

test('the rich mode of markdown has no line numbers, whatever the setting; Cru and Formatado have them', async () => {
  rig.disk.set(rig.path, 'texto')
  const n = await rig.note()
  assert.equal(n.mode(), 'rich')
  assert.equal(n.md!.lineNumbers, false)
  assert.equal(n.lineNumbersShown().option, 0)
  n.setMode('raw')
  assert.equal(n.md!.lineNumbers, true)
  n.setMode('formatted')
  assert.equal(n.md!.lineNumbers, true)
  n.setMode('rich')
  assert.equal(n.md!.lineNumbers, false)
  n.setLineNumbersOverride(true)
  assert.equal(n.md!.lineNumbers, false, 'not even a choice of the tab')
})
