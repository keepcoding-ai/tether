// The find bar of a markdown note (app/renderer/note-find.ts, the engine side is md-editor/find.ts and has its own tests):
// opening it, the count as the person types, next and previous round the ends, the case switch, the current match from the
// cursor, the matches following an edit, closing and the text remembered, the compact bar of a narrow pane, and the bar
// going away when the tab stops being markdown. The real NotePanel runs over a disk the test holds (support/note-panel-rig.ts).
import { afterEach, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { pass, Rig, typeIn, type FakeElement, type Note } from './support/note-panel-rig.ts'

/** Longer than the bar's pause before it searches (note-find.ts FIND_DELAY_MS), which the test cannot import: its icons need the DOM. */
const FIND_DELAY_MS = 500
const NARROW = 439
const TEXT = 'Foo bar foo\nBAR Foo\nfoofoo\nplain\n'

let rig: Rig
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  rig = new Rig()
})
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

const markdown = async (text = TEXT): Promise<Note> => {
  rig.disk.set(rig.path, text)
  return rig.note()
}
/** The person types `query` in the field and the pause passes. */
const typeQuery = async (n: Note, query: string): Promise<void> => {
  n.find.input.value = query
  n.find.input.dispatch('input', {})
  await pass(FIND_DELAY_MS)
}
interface KeyEvent { key: string; shiftKey: boolean; isComposing: boolean; prevented: boolean; stopped: boolean; preventDefault(): void; stopPropagation(): void }
const key = (n: Note, k: string, shiftKey = false): KeyEvent => {
  const ev: KeyEvent = { key: k, shiftKey, isComposing: false, prevented: false, stopped: false, preventDefault() { ev.prevented = true }, stopPropagation() { ev.stopped = true } }
  n.find.input.dispatch('keydown', ev)
  return ev
}
const button = (n: Note, cls: string): FakeElement => n.find.root.all().find(e => e.className.split(' ').includes(cls))!
const count = (n: Note): string => n.find.snapshot().count

test('Ctrl+F opens the bar with the field focused and selected; with nothing typed the count is empty', async () => {
  const n = await markdown()
  assert.equal(n.find.snapshot().open, false)
  n.openFind()
  const s = n.find.snapshot()
  assert.equal(s.open, true)
  assert.equal(count(n), '')
  assert.equal(s.none, false)
  assert.ok(n.find.input.focusCount > 0 && n.find.input.selected, 'the field has the keyboard, its text selected')
  assert.equal(n.find.root.attributes['role'], 'search')
  assert.equal(button(n, 'nf-count').attributes['aria-live'], 'polite')
})

test('typing searches the whole text after a short pause and the first match from the cursor is the current one', async () => {
  const n = await markdown()
  n.openFind()
  n.find.input.value = 'foo'
  n.find.input.dispatch('input', {})
  assert.equal(count(n), '', 'not before the pause')
  await pass(FIND_DELAY_MS)
  assert.equal(count(n), '1 de 5')
  assert.deepEqual([n.md!.sel.from, n.md!.sel.to], [0, 3], 'the current match is selected in the editor')
  n.md!.select(9, 9)
  await typeQuery(n, 'bar')
  assert.equal(count(n), '2 de 2', 'from the cursor on: the second one')
})

test('no match says it, as a warning; an empty field says nothing', async () => {
  const n = await markdown()
  n.openFind()
  await typeQuery(n, 'zzz')
  assert.equal(count(n), 'Sem resultados')
  assert.equal(n.find.snapshot().none, true)
  await typeQuery(n, '')
  assert.equal(count(n), '')
  assert.equal(n.find.snapshot().none, false)
})

test('Enter goes to the next match and Shift+Enter to the previous, round the ends', async () => {
  const n = await markdown()
  n.openFind()
  await typeQuery(n, 'foo')
  assert.equal(count(n), '1 de 5')
  assert.equal(key(n, 'Enter').prevented, true)
  assert.equal(count(n), '2 de 5')
  assert.deepEqual([n.md!.sel.from, n.md!.sel.to], [8, 11])
  key(n, 'Enter', true)
  key(n, 'Enter', true)
  assert.equal(count(n), '5 de 5', 'before the first: the last')
  key(n, 'Enter')
  assert.equal(count(n), '1 de 5', 'after the last: the first')
  button(n, 'nf-next').click()
  assert.equal(count(n), '2 de 5')
  button(n, 'nf-prev').click()
  assert.equal(count(n), '1 de 5')
  n.findNext()
  assert.equal(count(n), '2 de 5', 'F3')
  n.findPrev()
  n.findPrev()
  assert.equal(count(n), '5 de 5', 'Shift+F3')
})

test('Enter before the pause is over searches first, then moves', async () => {
  const n = await markdown()
  n.openFind()
  n.find.input.value = 'foo'
  n.find.input.dispatch('input', {})
  key(n, 'Enter')
  assert.equal(count(n), '2 de 5')
  await pass(FIND_DELAY_MS)
  assert.equal(count(n), '2 de 5', 'the pause that was owed does not search again')
})

test('the case switch is off by default, pressed on, and searches again', async () => {
  const n = await markdown()
  n.openFind()
  await typeQuery(n, 'Foo')
  assert.equal(count(n), '1 de 5')
  const aa = button(n, 'nf-case')
  assert.equal(aa.attributes['aria-pressed'], 'false')
  assert.equal(aa.title, 'Diferenciar maiúsculas')
  aa.click()
  assert.equal(aa.attributes['aria-pressed'], 'true')
  assert.equal(n.find.snapshot().caseSensitive, true)
  assert.equal(count(n), '1 de 2')
  aa.click()
  assert.equal(count(n), '1 de 5')
})

test('the matches follow an edit made with the bar open', async () => {
  const n = await markdown()
  n.openFind()
  await typeQuery(n, 'plain')
  assert.equal(count(n), '1 de 1')
  typeIn(n, `${TEXT}plain plain\n`)
  assert.equal(count(n), '1 de 3', 'the new matches count at once; none is left after the cursor, so the first is the current')
  typeIn(n, 'nothing here')
  assert.equal(count(n), 'Sem resultados')
})

test('a selection on one line goes into the field; one over several lines does not; the match left selected keeps the typed case', async () => {
  const n = await markdown()
  n.md!.select(4, 7)
  n.openFind()
  assert.equal(n.find.input.value, 'bar')
  assert.equal(count(n), '1 de 2')
  n.find.close()
  n.md!.select(0, 15)
  n.openFind()
  assert.equal(n.find.input.value, 'bar', 'two lines: the remembered text stays')
  n.find.close()
  n.md!.select(0, 0)
  n.openFind()
  await typeQuery(n, 'FOO')
  n.find.close()
  assert.equal(n.md!.selectedText(), 'foo', 'the last current match stays selected')
  n.openFind()
  assert.equal(n.find.input.value, 'FOO','not rewritten with the match\'s own case')
})

test('Esc closes the bar, the marks go, the match stays selected and the keyboard goes back to the editor; the text comes back', async () => {
  const n = await markdown()
  n.openFind()
  await typeQuery(n, 'foo')
  key(n, 'Enter')
  const focus = mock.method(n.md!, 'focus')
  const ev = key(n, 'Escape')
  assert.equal(ev.prevented && ev.stopped, true, 'Esc is the bar\'s, not the app\'s')
  assert.equal(n.find.snapshot().open, false)
  assert.equal(n.md!.searchState().count, 0, 'no marks')
  assert.equal(focus.mock.callCount(), 1)
  assert.deepEqual([n.md!.sel.from, n.md!.sel.to], [8, 11], 'the last current match stays selected')
  n.openFind()
  assert.equal(n.find.input.value, 'foo', 'remembered')
  assert.equal(count(n), '2 de 5', 'and searched again from where the cursor is')
  button(n, 'nf-close').click()
  assert.equal(n.find.snapshot().open, false)
})

test('opening again with the bar open only gives the field the keyboard', async () => {
  const n = await markdown()
  n.openFind()
  await typeQuery(n, 'foo')
  key(n, 'Enter')
  const before = n.find.input.focusCount
  n.md!.select(4, 7)
  n.openFind()
  assert.equal(n.find.input.focusCount, before + 1)
  assert.equal(n.find.input.value, 'foo', 'the query is not replaced')
  assert.equal(count(n), '2 de 5')
})

test('F3 and Shift+F3 do nothing while the bar is closed', async () => {
  const n = await markdown()
  n.findNext()
  n.findPrev()
  assert.equal(n.find.snapshot().open, false)
  assert.equal(n.md!.sel.from, 0)
})

test('a narrow pane gets the compact bar: the count reads 3/12 and the bar is told it is narrow', async () => {
  const n = await markdown()
  n.openFind()
  await typeQuery(n, 'foo')
  assert.equal(count(n), '1 de 5')
  n.paneWidthChanged(NARROW)
  assert.equal(n.find.snapshot().narrow, true)
  assert.equal(count(n), '1/5')
  assert.equal(n.find.root.classList.contains('narrow'), true)
  n.paneWidthChanged(900)
  assert.equal(count(n), '1 de 5')
})

test('changing the mode keeps the bar and the matches', async () => {
  const n = await markdown()
  n.openFind()
  await typeQuery(n, 'foo')
  key(n, 'Enter')
  for (const mode of ['raw', 'formatted', 'rich']) {
    n.setMode(mode)
    assert.equal(n.find.snapshot().open, true, mode)
    assert.equal(count(n), '2 de 5', mode)
  }
})

test('a language that is not markdown closes the bar and a code file never opens it', async () => {
  const n = await markdown()
  n.openFind()
  await typeQuery(n, 'foo')
  n.setLanguage('typescript')
  assert.equal(n.find.snapshot().open, false)
  n.openFind()
  assert.equal(n.find.snapshot().open, false, 'Monaco finds in a code file')
  const code = await rig.note(rig.path.replace(/a\.md$/, 'a.ts'))
  code.openFind()
  assert.equal(code.find.snapshot().open, false)
})
