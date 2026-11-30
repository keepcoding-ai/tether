// "Salvar nota como…" that does not happen tells the person why, once, and never with the note's text. The real
// NotePanel runs over a disk the test holds (support/note-panel-rig.ts).
import { afterEach, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { drain, FAILED_READ, gate, pass, Rig, type Note, type Written } from './support/note-panel-rig.ts'

let rig: Rig
let other: string
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] }); mock.method(console, 'error', () => {})
  rig = new Rig(); other = `${rig.path}.other.md`
})
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

function told(reason: RegExp): void {
  assert.equal(rig.saveAsFailures.length, 1, 'the reason is shown once')
  assert.match(rig.saveAsFailures[0]!, reason)
  assert.doesNotMatch(rig.saveAsFailures[0]!, /mine|theirs/, 'without the note\'s text')
}

test('the note has a conflict to settle', async () => {
  const n = await rig.conflict()
  await rig.answer(undefined)
  assert.equal(await n.saveAs(other), false)
  told(/mudou fora do Tether/)
})

test('the chosen file is open with a conflict to settle', async () => {
  await rig.conflict()
  rig.disk.set(other, 'other')
  const n = await rig.note(other)
  assert.equal(await n.saveAs(rig.path), false)
  told(/outra guia/)
})

test('the chosen file is open with a kept text still to be written', async () => {
  const target = await rig.conflict()
  rig.onWrite = () => ({ ok: false, message: 'EBUSY' })
  await rig.answer('keep')
  rig.onWrite = undefined
  rig.disk.set(other, 'other')
  const n = await rig.note(other)
  assert.equal(await n.saveAs(rig.path), false)
  assert.equal(target.dirty, true)
  told(/outra guia/)
})

test('the note was not read yet', async () => {
  rig.onRead = () => FAILED_READ
  const n = await rig.note()
  assert.equal(await n.saveAs(other), false)
  told(/não foi lida/)
})

for (const [how, fail] of [
  ['refused', (): Written => ({ ok: false, message: 'EACCES: sem permissão' })],
  ['thrown', (): Written => { throw new Error('EACCES: sem permissão') }],
] as const) {
  test(`the write fails (${how}): the reason is shown and the note stays with its file`, async () => {
    rig.disk.set(rig.path, 'first')
    const n = await rig.note()
    rig.onWrite = fail
    assert.equal(await n.saveAs(other), false)
    assert.equal(n.path, rig.path)
    told(/EACCES/)
  })
}

test('a conflict that came during the write says that the copy was written', async () => {
  rig.disk.set(rig.path, 'first')
  const n: Note = await rig.note()
  const write = gate<Written>()
  rig.onWrite = () => write.promise
  n.editor!.type('mine')
  const done = n.saveAs(other)
  await drain()
  await rig.outside(n, 'theirs')
  write.open({ ok: true, mtimeMs: 0 })
  assert.equal(await done, false)
  assert.deepEqual([n.path, rig.disk.get(other), rig.onDisk], [rig.path, 'mine', 'theirs'])
  told(/arquivo escolhido foi gravado/)
})

test('it works: nothing is shown', async () => {
  rig.disk.set(rig.path, 'first')
  const n = await rig.note()
  n.editor!.type('mine')
  assert.equal(await n.saveAs(other), true)
  await pass(1000)
  assert.deepEqual([rig.saveAsFailures, n.path, rig.disk.get(other), n.dirty], [[], other, 'mine', false])
})
