// The look of the markdown modes (bigger headings, the rich font and width) in the note panel: the effective value (the tab's
// own over the general setting) goes to the markdown editor when it opens, when a general setting changes and when the tab's own
// value changes, without a new editor and with the text and the saved view untouched; the tab's choice goes to the pane params.
// The real NotePanel runs over a disk the test holds (support/note-panel-rig.ts); the engine's own class and style are in
// app.md-editor.test.ts (rootLook).
import { afterEach, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { Rig } from './support/note-panel-rig.ts'

let rig: Rig
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  rig = new Rig()
  rig.disk.set(rig.path, '# Plano\n\ntexto\n')
})
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

test('it opens with the general look: the values the code had fixed before', async () => {
  const n = await rig.note()
  assert.deepEqual(n.md!.look, { bigHeadings: true, richFont: 'ui', richWidth: 820, fitNarrow: true, collapseFrontmatter: true })
})

test('it opens with the general settings the person set', async () => {
  rig.bigHeadings = false
  rig.richFont = 'serif'
  rig.richWidth = 'narrow'
  const n = await rig.note()
  assert.deepEqual(n.md!.look, { bigHeadings: false, richFont: 'serif', richWidth: 640, fitNarrow: true, collapseFrontmatter: true })
})

test('collapseFrontmatter: collapsed by default, the own value of the tab wins, reset returns to the general one, and the chevron writes the value of the tab', async () => {
  const free = await rig.note()
  assert.equal(free.md!.look.collapseFrontmatter, true, 'collapsed is the general default')
  rig.collapseFrontmatter = false
  free.refreshMarkdownLook()
  assert.equal(free.md!.look.collapseFrontmatter, false, 'the general setting reaches an open note')
  const own = await rig.note(rig.path, { collapseFrontmatter: true })
  assert.equal(own.md!.look.collapseFrontmatter, true, 'its own value wins')
  own.setPrefOverride('collapseFrontmatter', false)
  assert.equal(own.md!.look.collapseFrontmatter, false)
  assert.deepEqual(rig.views.at(-1)!.prefs, { collapseFrontmatter: false })
  own.setPrefOverride('collapseFrontmatter', undefined)
  assert.equal(own.md!.look.collapseFrontmatter, false, 'back to the general setting')
  assert.deepEqual(rig.views.at(-1)!.prefs, {})
  // The chevron asks for the wanted value; it becomes the tab's own value and the editor follows.
  own.md!.clickFrontmatterChevron(true)
  assert.equal(own.collapseFrontmatterOverride, true)
  assert.equal(own.md!.look.collapseFrontmatter, true)
  assert.deepEqual(rig.views.at(-1)!.prefs, { collapseFrontmatter: true })
  assert.equal(free.md!.look.collapseFrontmatter, false, 'another tab is untouched')
})

test('the tab\'s own value wins over the general setting, and the full width is no limit', async () => {
  rig.richFont = 'serif'
  const n = await rig.note(rig.path, { bigHeadings: false, richFont: 'ui', richWidth: 'full', fitNarrow: true, collapseFrontmatter: true })
  assert.deepEqual(n.md!.look, { bigHeadings: false, richFont: 'ui', richWidth: null, fitNarrow: true, collapseFrontmatter: true })
  assert.deepEqual(n.effectivePrefs(), { wordWrap: true, minimap: false, lineNumbers: true, outline: 'menu', outlineSide: 'left', bigHeadings: false, richFont: 'ui', richWidth: 'full', fitNarrow: true, collapseFrontmatter: true })
})

test('a general setting that changes reaches the tab that has no value of its own, and only that one', async () => {
  const free = await rig.note()
  const own = await rig.note(rig.path, { richWidth: 'wide' })
  rig.richWidth = 'full'
  rig.bigHeadings = false
  free.refreshMarkdownLook()
  own.refreshMarkdownLook()
  assert.deepEqual(free.md!.look, { bigHeadings: false, richFont: 'ui', richWidth: null, fitNarrow: true, collapseFrontmatter: true })
  assert.deepEqual(own.md!.look, { bigHeadings: false, richFont: 'ui', richWidth: 1100, fitNarrow: true, collapseFrontmatter: true }, 'its own width stays')
})

test('fitNarrow: the general setting and the tab\'s own value reach the editor, and a value that does not change is no call', async () => {
  rig.fitNarrow = false
  const free = await rig.note()
  assert.equal(free.md!.look.fitNarrow, false)
  const own = await rig.note(rig.path, { fitNarrow: true })
  assert.equal(own.md!.look.fitNarrow, true, 'its own value wins')
  rig.fitNarrow = true
  free.refreshMarkdownLook()
  assert.equal(free.md!.look.fitNarrow, true)
  own.setPrefOverride('fitNarrow', false)
  assert.equal(own.md!.look.fitNarrow, false)
  assert.deepEqual(rig.views.at(-1)!.prefs, { fitNarrow: false })
  own.setPrefOverride('fitNarrow', undefined)
  assert.equal(own.md!.look.fitNarrow, true)
  assert.deepEqual(rig.views.at(-1)!.prefs, {})
})

test('the tab\'s own value applies at once, goes to the params, and clearing it returns to the general one', async () => {
  const n = await rig.note()
  const md = n.md!
  n.setPrefOverride('richFont', 'serif')
  n.setPrefOverride('richWidth', 'wide')
  n.setPrefOverride('bigHeadings', false)
  assert.deepEqual(md.look, { bigHeadings: false, richFont: 'serif', richWidth: 1100, fitNarrow: true, collapseFrontmatter: true })
  assert.deepEqual(rig.views.at(-1)!.prefs, { bigHeadings: false, richFont: 'serif', richWidth: 'wide' })
  n.setPrefOverride('richFont', undefined)
  n.setPrefOverride('richWidth', undefined)
  n.setPrefOverride('bigHeadings', undefined)
  assert.deepEqual(md.look, { bigHeadings: true, richFont: 'ui', richWidth: 820, fitNarrow: true, collapseFrontmatter: true })
  assert.deepEqual(rig.views.at(-1)!.prefs, {})
})

test('the other preferences go through the same entry', async () => {
  const n = await rig.note()
  n.setPrefOverride('wordWrap', false)
  n.setPrefOverride('lineNumbers', false)
  n.setPrefOverride('outline', 'side')
  n.setPrefOverride('outlineSide', 'right')
  assert.deepEqual(n.prefOverrides(), { wordWrap: false, lineNumbers: false, outline: 'side', outlineSide: 'right' })
  assert.equal(n.md!.wordWrap, false)
  assert.equal(n.outline.snapshot().form, 'right')
})

test('the same editor, the same text and the same view: nothing is recreated or typed', async () => {
  const n = await rig.note()
  const md = n.md!
  const text = md.getText()
  const edits = md.external.length
  n.setPrefOverride('richWidth', 'narrow')
  n.setPrefOverride('richFont', 'serif')
  n.setPrefOverride('bigHeadings', false)
  rig.richFont = 'ui'
  n.refreshMarkdownLook()
  assert.equal(n.md, md, 'one editor')
  assert.equal(md.disposed, false)
  assert.equal(md.getText(), text)
  assert.equal(md.external.length, edits, 'no edit came from outside')
  assert.equal(n.dirty, false, 'the file is not changed by a look')
  assert.deepEqual(md.moves, [], 'no scroll or reveal was asked')
})

test('a tab reopened from its params brings its own look back', async () => {
  const n = await rig.note()
  n.setPrefOverride('richFont', 'serif')
  const saved = rig.views.at(-1)!.prefs
  const again = await rig.note(rig.path, saved)
  assert.equal(again.md!.look.richFont, 'serif')
})
