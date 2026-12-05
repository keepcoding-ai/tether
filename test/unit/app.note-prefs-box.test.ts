// The tab's preferences box, "Nesta guia" (app/renderer/note-prefs-box.ts), over the real NotePanel (support/note-panel-rig.ts):
// what it lists for a markdown note and for a code file, the value in force of each preference, that moving a control writes the
// tab's own value (never the general setting), the "↺" of one preference and "Voltar tudo", the dim state of a preference that
// does nothing in the tab's mode, the strip button's accent when the tab differs, the keys (Esc, Tab), and the pure helpers.
import { afterEach, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { Rig, type FakeElement, type Note } from './support/note-panel-rig.ts'
import { NOTE_PREFS, notePrefsFor, notePrefWhere } from '../../app/shared/note-prefs.ts'

let rig: Rig
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  rig = new Rig()
  rig.disk.set(rig.path, '# Plano\n\ntexto\n')
})
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

const codePath = (): string => rig.path.replace(/a\.md$/, 'b.ts')

const buttons = (n: Note): FakeElement[] => n.prefsBox.root.all().filter(e => e.tag === 'button')
/** The switch of a preference, or the option of a choice (by its value). */
const control = (n: Note, id: string, value?: string): FakeElement =>
  buttons(n).find(b => b.dataset.pref === id && b.dataset.action === undefined && (value === undefined || b.dataset.value === value))!
const undo = (n: Note, id: string): FakeElement => buttons(n).find(b => b.dataset.action === 'prefs-reset' && b.dataset.pref === id)!
const undoAll = (n: Note): FakeElement => buttons(n).find(b => b.dataset.action === 'prefs-reset-all')!
const row = (n: Note, id: string) => n.prefsBox.snapshot().groups.flatMap(g => g.rows).find(r => r.id === id)!
const key = (n: Note, k: string, target?: FakeElement, shiftKey = false) => {
  const ev = { key: k, shiftKey, isComposing: false, target, prevented: false, stopped: false, preventDefault() { ev.prevented = true }, stopPropagation() { ev.stopped = true } }
  n.prefsBox.root.dispatch('keydown', ev)
  return ev
}

test('a markdown note lists the four groups, a code file only "Geral"; nothing is open until asked', async () => {
  const md = await rig.note()
  assert.equal(md.prefsBox.snapshot().open, false)
  md.openPrefsBox()
  const s = md.prefsBox.snapshot()
  assert.equal(s.open, true)
  assert.deepEqual(s.groups.map(g => g.title), ['Geral', 'Markdown', 'Markdown › Formatado', 'Markdown › Rico'])
  assert.deepEqual(s.groups.flatMap(g => g.rows.map(r => r.id)), NOTE_PREFS.map(d => d.id))
  const code = await rig.note(codePath())
  code.openPrefsBox()
  const c = code.prefsBox.snapshot()
  assert.deepEqual(c.groups.map(g => g.title), ['Geral'])
  assert.deepEqual(c.groups[0]!.rows.map(r => r.id), ['wordWrap', 'minimap', 'lineNumbers'])
  assert.equal(c.groups[0]!.rows.every(r => !r.dim), true, 'all three act in a code file')
})

test('the mode and the language are not in the box', async () => {
  const n = await rig.note()
  n.openPrefsBox()
  const labels = buttons(n).map(b => b.textContent)
  for (const mode of ['Cru', 'Formatado', 'Rico']) assert.equal(labels.includes(mode), false, `no ${mode} button`)
  assert.doesNotMatch(n.prefsBox.snapshot().groups.map(g => g.title).join('|'), /Linguagem|Modo/)
  assert.equal(n.prefsBox.snapshot().groups.flatMap(g => g.rows).some(r => /mode|lang/i.test(r.id)), false)
})

test('it shows the value in force: the general one, and the tab\'s own over it; nothing differs at first', async () => {
  rig.richFont = 'serif'
  const n = await rig.note(rig.path, { richWidth: 'wide' })
  n.openPrefsBox()
  assert.equal(row(n, 'richFont').value, 'serif', 'the general value')
  assert.equal(row(n, 'richWidth').value, 'wide', 'the tab\'s own')
  assert.equal(row(n, 'wordWrap').value, 'true')
  assert.equal(row(n, 'minimap').value, 'false')
  assert.equal(control(n, 'richFont', 'serif').getAttribute('aria-pressed'), 'true')
  assert.equal(control(n, 'richFont', 'ui').getAttribute('aria-pressed'), 'false')
  assert.equal(control(n, 'wordWrap').getAttribute('aria-checked'), 'true')
  assert.equal(row(n, 'richWidth').differs, true)
  assert.equal(row(n, 'richFont').differs, false)
  assert.equal(n.prefsBox.snapshot().hint, '1 diferente do geral')
})

test('moving a control writes the tab\'s own value, tells the params, and leaves the general setting alone', async () => {
  const n = await rig.note()
  n.openPrefsBox()
  assert.equal(n.prefsBox.snapshot().hint, 'segue o geral')
  assert.equal(n.strip.snapshot().prefsDiffer, false)
  control(n, 'richWidth', 'wide').click()
  assert.deepEqual(n.prefOverrides(), { richWidth: 'wide' })
  assert.equal(rig.richWidth, 'medium', 'the general setting is not touched')
  assert.deepEqual(n.md!.look.richWidth, 1100, 'the editor follows')
  assert.deepEqual(rig.views.at(-1)!.prefs, { richWidth: 'wide' })
  assert.equal(row(n, 'richWidth').value, 'wide')
  assert.equal(row(n, 'richWidth').differs, true)
  assert.equal(control(n, 'richWidth', 'wide').getAttribute('aria-pressed'), 'true')
  assert.equal(control(n, 'richWidth', 'medium').getAttribute('aria-pressed'), 'false')
  control(n, 'wordWrap').click()
  assert.deepEqual(n.prefOverrides(), { richWidth: 'wide', wordWrap: false })
  assert.equal(control(n, 'wordWrap').getAttribute('aria-checked'), 'false')
  assert.equal(n.prefsBox.snapshot().hint, '2 diferentes do geral')
})

test('a value equal to the general one is not a difference', async () => {
  const n = await rig.note()
  n.openPrefsBox()
  control(n, 'richWidth', 'medium').click()
  assert.equal(row(n, 'richWidth').differs, false)
  assert.equal(n.prefsBox.snapshot().hint, 'segue o geral')
  assert.equal(n.strip.snapshot().prefsDiffer, false)
})

test('the "↺" of a preference gives back that one only, and the keys stay on it', async () => {
  const n = await rig.note(rig.path, { richWidth: 'wide', richFont: 'serif' })
  n.openPrefsBox()
  assert.equal(undo(n, 'richWidth').title, 'Voltar ao padrão geral')
  assert.equal(undo(n, 'richWidth').disabled, false)
  assert.equal(undo(n, 'wordWrap').disabled, true, 'nothing to give back')
  const focus = mock.method(control(n, 'richWidth', 'wide'), 'focus')
  undo(n, 'richWidth').click()
  assert.deepEqual(n.prefOverrides(), { richFont: 'serif' })
  assert.equal(row(n, 'richWidth').value, 'medium')
  assert.equal(row(n, 'richWidth').differs, false)
  assert.equal(row(n, 'richFont').differs, true)
  assert.equal(undo(n, 'richWidth').disabled, true)
  assert.equal(n.strip.snapshot().prefsDiffer, true, 'the other still differs')
  assert.equal(focus.mock.callCount() + control(n, 'richWidth', 'medium').focusCount > 0, true, 'the keys stay on the row')
})

test('"Voltar tudo ao padrão geral" is off while nothing differs, and clears every difference', async () => {
  const n = await rig.note(rig.path, { richWidth: 'wide', bigHeadings: false })
  n.openPrefsBox()
  assert.equal(undoAll(n).disabled, false)
  assert.equal(undoAll(n).textContent, 'Voltar tudo ao padrão geral')
  undoAll(n).click()
  assert.deepEqual(n.prefOverrides(), {})
  assert.equal(n.prefsBox.snapshot().hint, 'segue o geral')
  assert.equal(undoAll(n).disabled, true)
  assert.equal(n.strip.snapshot().prefsDiffer, false)
  assert.deepEqual(rig.views.at(-1)!.prefs, {})
  assert.equal(row(n, 'bigHeadings').value, 'true')
})

test('a preference that does nothing in this mode is dim, says where it acts, and still moves', async () => {
  const n = await rig.note()
  assert.equal(n.mode(), 'rich')
  n.openPrefsBox()
  assert.equal(row(n, 'bigHeadings').dim, true)
  assert.equal(row(n, 'bigHeadings').why, 'Age só no modo Formatado')
  assert.equal(row(n, 'lineNumbers').dim, true)
  assert.equal(row(n, 'lineNumbers').why, 'Age só nos modos Cru e Formatado')
  assert.equal(row(n, 'minimap').dim, true)
  assert.equal(row(n, 'minimap').why, 'Age só nos modos Cru e Formatado')
  assert.equal(row(n, 'richFont').dim, false)
  assert.equal(row(n, 'richFont').why, '')
  control(n, 'bigHeadings').click()
  assert.deepEqual(n.prefOverrides(), { bigHeadings: false }, 'dim is not disabled')
  // The mode changes while the box is open: it follows, and the keys are not taken from the control.
  n.setMode('formatted')
  assert.equal(row(n, 'bigHeadings').dim, false)
  assert.equal(row(n, 'minimap').dim, false, 'the markdown minimap acts in the formatted mode')
  assert.equal(row(n, 'richFont').dim, true)
  assert.equal(row(n, 'richFont').why, 'Age só no modo Rico')
  assert.equal(row(n, 'lineNumbers').dim, false)
})

test('the strip button takes the accent while the tab differs, from any way of setting a value', async () => {
  const n = await rig.note()
  assert.equal(n.strip.snapshot().prefsDiffer, false)
  n.setPrefOverride('richFont', 'serif')
  assert.equal(n.strip.snapshot().prefsDiffer, true)
  n.setPrefOverride('richFont', undefined)
  assert.equal(n.strip.snapshot().prefsDiffer, false)
  n.setLineNumbersOverride(false)
  assert.equal(n.strip.snapshot().prefsDiffer, true, 'the tab menu\'s setters count')
  n.resetPrefs()
  assert.equal(n.strip.snapshot().prefsDiffer, false)
  assert.deepEqual(n.prefOverrides(), {})
})

test('it opens already differing from a saved tab, and a general setting that catches up ends the difference', async () => {
  const n = await rig.note(rig.path, { richWidth: 'wide' })
  assert.equal(n.strip.snapshot().prefsDiffer, true)
  rig.richWidth = 'wide'
  n.refreshPrefsUi()
  assert.equal(n.strip.snapshot().prefsDiffer, false, 'equal to the general value is no difference')
  rig.richWidth = 'full'
  n.refreshPrefsUi()
  assert.equal(n.strip.snapshot().prefsDiffer, true)
})

test('Esc closes the box and gives the keyboard back to the editor', async () => {
  const n = await rig.note()
  n.openPrefsBox()
  const focus = mock.method(n.md!, 'focus')
  const ev = key(n, 'Escape', control(n, 'wordWrap'))
  assert.equal(ev.prevented && ev.stopped, true)
  assert.equal(n.prefsBox.isOpen, false)
  assert.equal(focus.mock.callCount(), 1)
})

test('Enter and the arrows stay with the focused control', async () => {
  const n = await rig.note()
  n.openPrefsBox()
  for (const k of ['Enter', 'ArrowDown', 'ArrowUp', ' ']) assert.equal(key(n, k, control(n, 'wordWrap')).prevented, false, k)
})

test('Tab walks the controls and wraps at both ends', async () => {
  const n = await rig.note()
  n.openPrefsBox()
  assert.equal(undoAll(n).disabled, true)
  // Nothing differs: the last control the keys reach is the last preference's own.
  const before = buttons(n).filter(b => !b.disabled)
  assert.equal(before.at(-1)!.dataset.pref, 'collapseFrontmatter')
  n.setPrefOverride('richFont', 'serif')
  const reachable = buttons(n).filter(b => !b.disabled)
  const end = reachable.at(-1)!
  assert.equal(end, undoAll(n), 'with a difference the foot is reachable and last')
  const first = reachable[0]!
  const [firstSeen, endSeen] = [first.focusCount, end.focusCount]
  const fw = key(n, 'Tab', end)
  assert.equal(fw.prevented, true)
  assert.equal(first.focusCount, firstSeen + 1, 'past the last control the first one takes the keys')
  const bw = key(n, 'Tab', first, true)
  assert.equal(bw.prevented, true)
  assert.equal(end.focusCount, endSeen + 1, 'before the first control the last one does')
  assert.equal(key(n, 'Tab', reachable[2]!).prevented, false, 'in the middle the browser walks')
})

test('the strip button toggles the box; another box takes its place', async () => {
  const n = await rig.note()
  n.togglePrefsBox()
  assert.equal(n.prefsBox.isOpen, true)
  n.togglePrefsBox()
  assert.equal(n.prefsBox.isOpen, false)
  n.openPrefsBox()
  n.openLanguageBox()
  assert.equal(n.prefsBox.isOpen, false, 'the language box replaces it')
  n.openPrefsBox()
  n.openFind()
  assert.equal(n.prefsBox.isOpen, false, 'so does the find bar')
})

test('switching the file to code while the box is open closes it (its list was another kind)', async () => {
  const n = await rig.note()
  n.openPrefsBox()
  n.setLanguage('typescript')
  assert.equal(n.prefsBox.isOpen, false)
  n.openPrefsBox()
  assert.deepEqual(n.prefsBox.snapshot().groups.map(g => g.title), ['Geral'])
})

test('the list of a file kind, and where each preference acts, in words', () => {
  assert.deepEqual(notePrefsFor({ markdown: false }).map(d => d.id), ['wordWrap', 'minimap', 'lineNumbers'])
  assert.equal(notePrefsFor({ markdown: true }).length, NOTE_PREFS.length)
  assert.equal(notePrefWhere('richWidth'), 'Age só no modo Rico')
  assert.equal(notePrefWhere('bigHeadings'), 'Age só no modo Formatado')
  assert.equal(notePrefWhere('lineNumbers'), 'Age só nos modos Cru e Formatado')
  assert.equal(notePrefWhere('minimap'), 'Age só nos modos Cru e Formatado')
  assert.equal(notePrefWhere('outline'), 'Age só em nota markdown')
})
