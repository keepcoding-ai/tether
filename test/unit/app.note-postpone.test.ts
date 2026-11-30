// The conflict's question closed without a choice (Esc): it does not come back by itself. Nothing is written, and every
// tab of the file shows a notice that does not cover the text, with "Resolver", until the conflict is settled. The real
// NotePanel runs over a disk the test holds (support/note-panel-rig.ts).
import { afterEach, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { drain, FAILED_READ, gate, pass, Rig, shownButton, shownTexts, type FakeElement, type Note, type Read } from './support/note-panel-rig.ts'
import { noteConflictChoice } from '../../extensions/note/conflict-choice.ts'

let rig: Rig
beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }); mock.method(console, 'error', () => {}); rig = new Rig() })
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

const NOTICE = 'Esta nota mudou fora do Tether'

async function esc(r = rig): Promise<void> { await r.answer(noteConflictChoice('cancel')) }

function resolveButton(n: Note): FakeElement {
  const b = shownButton(n, 'Resolver')
  assert.ok(b, 'the notice has "Resolver"')
  return b
}

async function postponed(): Promise<Note> {
  const n = await rig.conflict()
  await esc()
  return n
}

test('the question stays closed, nothing is written, and the notice does not cover the editor', async () => {
  const n = await postponed()
  n.editor!.type('mine, more')
  await pass(10_000)
  await n.save()
  assert.equal(await n.settle(), false)
  n.flush()
  assert.deepEqual([rig.questions.length, rig.writes.length, rig.onDisk, n.text, n.dirty], [1, 0, 'theirs', 'mine, more', true])
  assert.ok(shownTexts(n).includes(NOTICE))
  resolveButton(n)
  const state = n.element.children.find(e => e.className === 'note-state')!
  assert.equal(state.style.position, 'static')
  n.focus()
  assert.equal(resolveButton(n).focusCount, 0, 'the keyboard stays in the editor')
})

test('"Resolver" reads the disk, then asks once; the answer acts on that version and the notice goes', async () => {
  const n = await postponed()
  rig.disk.set(rig.path, 'theirs, again') // and no notice of it
  const read = gate<Read>()
  rig.onRead = () => read.promise
  const button = resolveButton(n)
  const reads = rig.reads
  button.click()
  button.click()
  await drain()
  assert.deepEqual([rig.reads, rig.questions.length], [reads + 1, 1], 'read first, once')
  rig.onRead = undefined
  read.open(rig.readDisk(rig.path))
  await drain()
  button.click()
  await drain()
  assert.equal(rig.questions.length, 2)
  assert.deepEqual(shownTexts(n), [], 'the question takes the place of the notice')
  await rig.answer('keep')
  await pass(1000)
  assert.deepEqual([rig.onDisk, n.dirty, rig.questions.length, shownTexts(n)], ['mine', false, 2, []])
})

test('"Resolver" then Esc again: the notice is back', async () => {
  const n = await postponed()
  resolveButton(n).click()
  await drain()
  await esc()
  await pass(10_000)
  assert.equal(rig.questions.length, 2)
  resolveButton(n)
})

test('"Resolver" with a read that fails: the error shows, nothing is written, and the question comes when a read works', async () => {
  const n = await postponed()
  rig.onRead = () => FAILED_READ
  resolveButton(n).click()
  await pass(1000)
  assert.ok(shownTexts(n).includes('Não foi possível ler o arquivo'))
  rig.onRead = undefined
  await pass(2000)
  assert.deepEqual([rig.questions.length, rig.writes.length, shownTexts(n)], [2, 0, []])
})

test('a change told while postponed updates the version and does not ask', async () => {
  const n = await postponed()
  await rig.outside(n, 'theirs, again')
  assert.equal(rig.questions.length, 1)
  resolveButton(n).click()
  await drain()
  await rig.answer('reload')
  assert.deepEqual([n.text, rig.questions.length, shownTexts(n)], ['theirs, again', 2, []])
})

test('a change told while postponed that cannot be read keeps the notice', async () => {
  const n = await postponed()
  rig.onRead = () => FAILED_READ
  await rig.outside(n, 'theirs, again')
  await pass(5000)
  resolveButton(n)
  assert.deepEqual([rig.questions.length, rig.writes.length], [1, 0])
})

test('"Resolver" during the read of a notice: one question, about the disk as it is', async () => {
  const n = await postponed()
  const read = gate<Read>()
  rig.onRead = () => read.promise
  rig.disk.set(rig.path, 'theirs, again')
  void n.onExternalChange()
  await drain()
  rig.onRead = undefined
  resolveButton(n).click()
  await drain()
  read.open({ ok: true, text: 'theirs', mtimeMs: 0 })
  await drain()
  assert.equal(rig.questions.length, 2)
  await rig.answer('keep')
  await pass(1000)
  assert.deepEqual([rig.onDisk, rig.questions.length], ['mine', 2])
})

test('the disk came to hold the editor\'s text: settled, and the notice goes', async () => {
  const n = await postponed()
  await rig.outside(n, 'mine')
  assert.deepEqual([n.dirty, shownTexts(n), rig.questions.length, rig.writes.length], [false, [], 1, 0])
  n.editor!.type('mine, more')
  await pass(1000)
  assert.equal(rig.onDisk, 'mine, more')
})

test('every tab of the file shows the notice, one opened later too, and any of them settles it for all', async () => {
  rig.disk.set(rig.path, 'first')
  const a = await rig.note()
  const b = await rig.note()
  a.editor!.type('mine')
  await rig.outside(a, 'theirs')
  await esc()
  const c = await rig.note()
  for (const n of [a, b, c]) resolveButton(n)
  a.dispose() // the one that asked
  await pass(1000)
  assert.deepEqual([rig.onDisk, rig.questions.length], ['theirs', 1])
  resolveButton(c).click()
  await drain()
  await rig.answer('keep')
  await pass(1000)
  assert.deepEqual([rig.onDisk, rig.questions.length], ['mine', 2])
  assert.deepEqual([shownTexts(b), shownTexts(c)], [[], []])
})

test('the tab that asked closed: another one settles it', async () => {
  rig.disk.set(rig.path, 'first')
  const a = await rig.note()
  const b = await rig.note()
  a.editor!.type('mine')
  await rig.outside(a, 'theirs')
  a.dispose() // with the question open
  await esc()
  resolveButton(b).click()
  await drain()
  await rig.answer('keep')
  await pass(1000)
  assert.deepEqual([rig.onDisk, b.dirty, rig.questions.length, shownTexts(b)], ['mine', false, 2, []])
})

test('renamed while postponed: the notice goes along and settles at the new name', async () => {
  const n = await postponed()
  const to = `${rig.path}.renamed.md`
  rig.disk.set(to, 'theirs')
  rig.disk.delete(rig.path)
  n.setPath(to)
  await pass(1000)
  assert.deepEqual([rig.disk.get(to), rig.questions.length], ['theirs', 1])
  resolveButton(n).click()
  await drain()
  await rig.answer('keep')
  await pass(1000)
  assert.deepEqual([rig.disk.get(to), rig.disk.has(rig.path), shownTexts(n)], ['mine', false, []])
})

test('one of two tabs renamed while postponed: each file has its own conflict to settle', async () => {
  rig.disk.set(rig.path, 'first')
  const a = await rig.note()
  const b = await rig.note()
  a.editor!.type('mine')
  await rig.outside(a, 'theirs')
  await esc()
  const to = `${rig.path}.renamed.md`
  rig.disk.set(to, 'theirs')
  a.setPath(to)
  resolveButton(a).click()
  await drain()
  await rig.answer('keep')
  await pass(1000)
  assert.deepEqual([rig.disk.get(to), rig.onDisk], ['mine', 'theirs'])
  resolveButton(b).click()
  await drain()
  assert.equal(rig.questions.length, 3)
  await rig.answer('reload')
  assert.deepEqual([b.text, shownTexts(b), a.text], ['theirs', [], 'mine'])
})

test('renamed with the question open, then Esc: both files keep a notice of their own', async () => {
  rig.disk.set(rig.path, 'first')
  const a = await rig.note()
  const b = await rig.note()
  a.editor!.type('mine')
  await rig.outside(a, 'theirs')
  const to = `${rig.path}.renamed.md`
  rig.disk.set(to, 'theirs')
  a.setPath(to)
  await esc()
  resolveButton(b).click()
  await drain()
  assert.equal(rig.questions.length, 2)
  resolveButton(a)
})
