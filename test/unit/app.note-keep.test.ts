// "Manter o que está no editor": the editor's text goes over the file, an empty text too, and the note only counts as
// saved once it is there. The real NotePanel runs over a disk the test holds (support/note-panel-rig.ts).
import { afterEach, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { FAILED_READ, gate, pass, Rig, shownTexts, type Written } from './support/note-panel-rig.ts'

let rig: Rig
beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }); mock.method(console, 'error', () => {}); rig = new Rig() })
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

test('keeping an empty note writes it over the file', async () => {
  const n = await rig.conflict('first', '')
  await rig.answer('keep')
  await pass(1000)
  assert.equal(rig.onDisk, '')
  assert.equal(n.dirty, false)
})

test('keeping an empty note when the file is gone creates it', async () => {
  const n = await rig.conflict('first', '')
  rig.disk.delete(rig.path)
  await rig.answer('keep')
  await pass(1000)
  assert.equal(rig.onDisk, '')
  assert.equal(n.dirty, false)
})

test('the empty note is pending until its write ends', async () => {
  const n = await rig.conflict('first', '')
  const write = gate<Written>()
  rig.onWrite = () => write.promise
  await rig.answer('keep')
  await pass(1000)
  assert.equal(n.dirty, true)
  write.open({ ok: true, mtimeMs: 0 })
  await pass(0)
  assert.equal(n.dirty, false)
})

for (const [how, fail] of [
  ['refused', (): Written => ({ ok: false, message: 'EBUSY' })],
  ['thrown', (): Written => { throw new Error('EBUSY') }],
] as const) {
  test(`a failed write (${how}) keeps the empty text pending, shows the error and is tried again`, async () => {
    const n = await rig.conflict('first', '')
    rig.onWrite = fail
    await rig.answer('keep')
    await pass(1000)
    assert.deepEqual([n.text, n.dirty, rig.onDisk], ['', true, 'theirs'])
    assert.equal(n.snapshot().error, 'EBUSY')
    assert.ok(shownTexts(n).includes('Não foi possível gravar a nota'))
    assert.equal(await n.settle(), false)
    rig.onWrite = undefined
    await pass(2000)
    await pass(1000)
    assert.deepEqual([rig.onDisk, n.dirty, n.snapshot().error], ['', false, undefined])
    assert.deepEqual(shownTexts(n), [])
    assert.equal(rig.questions.length, 1, 'the same version: not asked again')
  })
}

for (const typed of ['', 'mine']) {
  test(`the retry of a kept ${typed === '' ? 'empty' : 'non-empty'} text does not write over a version the person has not seen`, async () => {
    const n = await rig.conflict('first', typed)
    rig.onWrite = () => ({ ok: false, message: 'EBUSY' })
    await rig.answer('keep')
    await pass(1000)
    rig.onWrite = undefined
    rig.disk.set(rig.path, 'theirs, again') // and no notice of it
    await pass(2000)
    await pass(1000)
    assert.equal(rig.onDisk, 'theirs, again')
    assert.deepEqual([n.text, n.dirty, rig.questions.length], [typed, true, 2])
  })
}

test('after a failed write, the kept text does not go out without the disk being read (flush, dispose, failed read)', async () => {
  const n = await rig.conflict('first', 'mine')
  rig.onWrite = () => ({ ok: false, message: 'EBUSY' })
  await rig.answer('keep')
  await pass(1000)
  rig.onWrite = undefined
  rig.onRead = () => FAILED_READ
  rig.disk.set(rig.path, 'theirs, again')
  await pass(2000)
  await pass(1000)
  n.flush()
  n.dispose()
  assert.equal(rig.onDisk, 'theirs, again')
})

test('after a failed read for the answer, a notice of the disk does not bring a second question', async () => {
  const n = await rig.conflict('first', 'mine')
  rig.onRead = () => FAILED_READ
  await rig.answer('keep')
  rig.onRead = undefined
  await rig.outside(n, 'theirs, again')
  await pass(2000)
  assert.equal(rig.questions.length, 2)
  assert.deepEqual([rig.onDisk, shownTexts(n)], ['theirs, again', []])
})

test('a new question takes the place of the write error, so the text shows', async () => {
  const n = await rig.conflict('first', 'mine')
  rig.onWrite = () => ({ ok: false, message: 'EBUSY' })
  await rig.answer('keep')
  assert.ok(shownTexts(n).length > 0)
  await rig.outside(n, 'theirs, again')
  assert.deepEqual([rig.questions.length, shownTexts(n)], [2, []])
})

test('a notice of the version already answered does not ask again', async () => {
  const n = await rig.conflict('first', '')
  rig.onWrite = () => ({ ok: false, message: 'EBUSY' })
  await rig.answer('keep')
  await pass(1000)
  await rig.outside(n, 'theirs')
  assert.equal(rig.questions.length, 1)
  assert.equal(n.dirty, true)
  rig.onWrite = undefined
  await pass(2000)
  await pass(1000)
  assert.equal(rig.onDisk, '')
})
