// A conflict is open: the file changed outside while edits were pending. Until the person chooses, no path of the note
// writes over the file, and the choice only acts on the version the question was about. The real NotePanel runs over a
// disk the test holds (support/note-panel-rig.ts).
import { afterEach, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { drain, FAILED_READ, gate, pass, Rig, shownTexts, type Read, type Written } from './support/note-panel-rig.ts'
import { noteConflictChoice } from '../../extensions/note/conflict-choice.ts'

let rig: Rig
beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }); mock.method(console, 'error', () => {}); rig = new Rig() })
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

describe('while the question is open nothing writes over the file', () => {
  test('the pending autosave, a new edit, "Salvar nota" and settle', async () => {
    const n = await rig.conflict()
    assert.equal(rig.questions.length, 1)
    await pass(1000)
    n.editor!.type('mine, more')
    await pass(1000)
    await n.save()
    assert.equal(await n.settle(), false)
    assert.equal(rig.onDisk, 'theirs')
    assert.deepEqual(rig.writes, [])
    assert.equal(n.text, 'mine, more')
    assert.equal(n.dirty, true)
  })

  test('the retry of a write that had failed', async () => {
    rig.disk.set(rig.path, 'first')
    const n = await rig.note()
    rig.onWrite = () => ({ ok: false, message: 'EBUSY' })
    n.editor!.type('mine')
    await pass(400)
    assert.equal(rig.writes.length, 1)
    rig.onWrite = undefined
    await rig.outside(n, 'theirs')
    await pass(5000)
    await pass(5000)
    assert.equal(rig.onDisk, 'theirs')
  })

  test('flush (beforeunload)', async () => {
    const n = await rig.conflict()
    n.flush()
    assert.equal(rig.onDisk, 'theirs')
    assert.equal(n.dirty, true)
  })

  test('dispose (closed, moved, extension turned off)', async () => {
    const n = await rig.conflict()
    n.dispose()
    rig.questions[0]!.open('keep')
    await pass(5000)
    assert.equal(rig.onDisk, 'theirs')
  })

  test('"Salvar nota como…"', async () => {
    const n = await rig.conflict()
    const other = `${rig.path}.other.md`
    assert.equal(await n.saveAs(other), false)
    assert.equal(n.path, rig.path)
    assert.equal(rig.disk.has(other), false)
    assert.equal(rig.onDisk, 'theirs')
  })

  test('"Salvar nota como…" of another note over the file in conflict', async () => {
    await rig.conflict()
    const otherPath = `${rig.path}.other.md`
    rig.disk.set(otherPath, 'other')
    const other = await rig.note(otherPath)
    assert.equal(await other.saveAs(rig.path), false)
    assert.equal(rig.onDisk, 'theirs')
    assert.equal(other.path, otherPath)
  })

  test('a rename: the conflict goes with the file, and the answer acts on it there', async () => {
    const n = await rig.conflict()
    const to = `${rig.path}.renamed.md`
    rig.disk.set(to, 'theirs')
    rig.disk.delete(rig.path)
    n.setPath(to)
    n.editor!.type('mine, renamed')
    await pass(1000)
    assert.equal(rig.disk.get(to), 'theirs')
    assert.equal(rig.questions.length, 1, 'the question on screen is still the one')
    rig.questions[0]!.open('keep')
    await pass(1000)
    assert.equal(rig.disk.get(to), 'mine, renamed')
    assert.equal(rig.disk.has(rig.path), false, 'the old name is not created again')
  })

  test('another tab on the same file', async () => {
    rig.disk.set(rig.path, 'first')
    const a = await rig.note()
    const b = await rig.note()
    a.editor!.type('mine')
    await rig.outside(a, 'theirs')
    await pass(1000)
    await b.save()
    b.flush()
    assert.equal(await b.settle(), false)
    b.dispose()
    assert.equal(rig.onDisk, 'theirs')
    assert.deepEqual(rig.writes, [])
    assert.equal(a.text, 'mine')
  })

  test('a tab opened on the file now keeps the text on screen and writes nothing', async () => {
    const a = await rig.conflict()
    const b = await rig.note()
    await pass(1000)
    assert.equal(a.text, 'mine')
    assert.equal(b.text, 'mine')
    assert.equal(rig.onDisk, 'theirs')
  })
})

describe('the choice', () => {
  test('keep writes what was typed during the question too, in every tab', async () => {
    rig.disk.set(rig.path, 'first')
    const a = await rig.note()
    const b = await rig.note()
    a.editor!.type('mine')
    await rig.outside(a, 'theirs')
    b.editor!.type('mine, more')
    await pass(1000)
    rig.questions[0]!.open('keep')
    await pass(1000)
    assert.equal(rig.onDisk, 'mine, more')
    assert.deepEqual([a.dirty, b.dirty], [false, false])
    assert.equal(rig.writes.length, 1)
  })

  test('reload shows the disk in every tab and writes nothing', async () => {
    rig.disk.set(rig.path, 'first')
    const a = await rig.note()
    const b = await rig.note()
    a.editor!.type('mine')
    await rig.outside(a, 'theirs')
    rig.questions[0]!.open('reload')
    await drain()
    assert.deepEqual([a.text, b.text, a.dirty, b.dirty], ['theirs', 'theirs', false, false])
    await pass(1000)
    assert.deepEqual(rig.writes, [])
  })

  for (const choice of ['keep', 'reload'] as const) {
    test(`${choice}: the file changed again with the question open, so it asks again`, async () => {
      const n = await rig.conflict()
      await rig.outside(n, 'theirs, again')
      assert.equal(rig.questions.length, 1, 'one question at a time')
      rig.questions[0]!.open(choice)
      await pass(1000)
      assert.equal(rig.questions.length, 2)
      assert.equal(n.text, 'mine')
      assert.equal(rig.onDisk, 'theirs, again')
      rig.questions[1]!.open(choice)
      await pass(1000)
      const end = choice === 'keep' ? 'mine' : 'theirs, again'
      assert.deepEqual([n.text, rig.onDisk, n.dirty], [end, end, false])
    })

    test(`${choice}: the new read fails, so nothing acts and the question comes back`, async () => {
      for (const fail of [(): Read => FAILED_READ, (): Read => { throw new Error('IPC') }]) {
        const r = new Rig()
        const n = await r.conflict()
        r.onRead = fail
        r.questions[0]!.open(choice)
        await pass(1000)
        assert.equal(await n.settle(), false)
        assert.deepEqual([n.text, r.onDisk, n.dirty, r.writes.length], ['mine', 'theirs', true, 0])
        assert.ok(shownTexts(n).length > 0, 'the failure shows')
        r.onRead = undefined
        await pass(5000)
        assert.equal(r.questions.length, 2)
        assert.deepEqual(shownTexts(n), [], 'the failure is gone with the read that worked')
        r.questions[1]!.open(choice)
        await pass(1000)
        const end = choice === 'keep' ? 'mine' : 'theirs'
        assert.deepEqual([n.text, r.onDisk, n.dirty], [end, end, false])
        r.closeAll()
      }
    })
  }

  test('the question fails: nothing is written and it is asked again', async () => {
    rig.onAsk = () => Promise.reject(new Error('dialog'))
    rig.disk.set(rig.path, 'first')
    const n = await rig.note()
    n.editor!.type('mine')
    rig.disk.set(rig.path, 'theirs')
    void n.onExternalChange().catch(() => {}) // today it rejects; the failure is the one below
    await pass(1000)
    assert.equal(await n.settle(), false)
    assert.deepEqual([n.text, rig.onDisk], ['mine', 'theirs'])
    rig.onAsk = undefined
    await pass(5000)
    assert.equal(rig.questions.length, 1)
  })

  test('the dialog closed without a choice (Esc) is no choice (app.note-postpone.test.ts has the rest)', async () => {
    const n = await rig.conflict()
    rig.questions[0]!.open(noteConflictChoice('cancel'))
    await pass(1000)
    assert.equal(rig.onDisk, 'theirs')
    assert.equal(n.text, 'mine')
    assert.equal(rig.questions.length, 1)
  })

  test('the tab that asked closed: the answer acts on the other tab of the file', async () => {
    rig.disk.set(rig.path, 'first')
    const a = await rig.note()
    const b = await rig.note()
    a.editor!.type('mine')
    await rig.outside(a, 'theirs')
    a.dispose()
    b.editor!.type('mine, b')
    await pass(1000)
    assert.equal(rig.onDisk, 'theirs')
    rig.questions[0]!.open('keep')
    await pass(1000)
    assert.deepEqual([rig.onDisk, b.dirty], ['mine, b', false])
  })

  test('the file is gone when the person keeps the text: it is created again', async () => {
    const n = await rig.conflict()
    rig.disk.delete(rig.path)
    rig.questions[0]!.open('keep')
    await pass(1000)
    assert.deepEqual([rig.onDisk, n.dirty], ['mine', false])
  })
})

describe('a write and a change at the same time', () => {
  test('told of a change, the note reads the file before any write starts', async () => {
    rig.disk.set(rig.path, 'first')
    const n = await rig.note()
    n.editor!.type('mine')
    const read = gate<Read>()
    rig.onRead = () => read.promise
    rig.disk.set(rig.path, 'theirs')
    void n.onExternalChange()
    await pass(1000)
    rig.onRead = undefined
    read.open(rig.readDisk(rig.path))
    await pass(1000)
    assert.equal(rig.onDisk, 'theirs')
    assert.equal(rig.questions.length, 1)
  })

  test('a write already asked of main goes on; the change told meanwhile is read after it', async () => {
    rig.disk.set(rig.path, 'first')
    const n = await rig.note()
    const write = gate<Written>()
    rig.onWrite = () => write.promise
    n.editor!.type('mine')
    await pass(400)
    n.editor!.type('mine, more')
    await rig.outside(n, 'theirs')
    rig.onWrite = undefined
    write.open({ ok: false, message: 'EBUSY' })
    await pass(5000)
    assert.equal(rig.onDisk, 'theirs')
    assert.equal(rig.questions.length, 1)
  })
})

test('without a conflict, flush and dispose still write what is pending', async () => {
  rig.disk.set(rig.path, 'first')
  const a = await rig.note()
  a.editor!.type('one')
  a.flush()
  assert.equal(rig.onDisk, 'one')
  a.editor!.type('two')
  a.dispose()
  assert.equal(rig.onDisk, 'two')
})

test('without a conflict, the text of a closed tab is written by the other tab of the file', async () => {
  rig.disk.set(rig.path, 'first')
  const a = await rig.note()
  const b = await rig.note()
  a.editor!.type('one')
  a.dispose()
  await pass(1000)
  assert.deepEqual([rig.onDisk, b.dirty], ['one', false])
})
