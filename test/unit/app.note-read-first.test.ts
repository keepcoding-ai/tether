// Every write of a note reads the file first: a version the note does not know opens the conflict, and a failed read
// holds the write until a read works. The real NotePanel runs over a disk the test holds (support/note-panel-rig.ts).
import { afterEach, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { drain, FAILED_READ, gate, pass, Rig, shownTexts, type Note, type Read, type Written } from './support/note-panel-rig.ts'

let rig: Rig
beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }); mock.method(console, 'error', () => {}); rig = new Rig() })
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

const READ_ERROR = 'Não foi possível ler o arquivo'

async function opened(text = 'first'): Promise<Note> {
  rig.disk.set(rig.path, text)
  return rig.note()
}

/** Types and lets the autosave run. */
async function saved(n: Note, text: string): Promise<void> {
  n.editor!.type(text)
  await pass(400)
}

describe('the file changed and no notice came', () => {
  for (const [how, go] of [
    ['autosave', () => pass(400)],
    ['"Salvar nota"', (n: Note) => n.save()],
    ['settle', async (n: Note) => { assert.equal(await n.settle(), false) }],
  ] as const) {
    test(`${how}: asks, and writes nothing`, async () => {
      const n = await opened()
      n.editor!.type('mine')
      rig.disk.set(rig.path, 'theirs')
      await go(n)
      await drain()
      assert.equal(rig.onDisk, 'theirs')
      assert.deepEqual([n.text, n.dirty, rig.questions.length], ['mine', true, 1])
    })
  }

  test('the retry of a failed write', async () => {
    const n = await opened()
    rig.onWrite = () => ({ ok: false, message: 'EBUSY' })
    await saved(n, 'mine')
    rig.onWrite = undefined
    rig.disk.set(rig.path, 'theirs')
    await pass(2000)
    await pass(400)
    assert.deepEqual([rig.onDisk, rig.questions.length], ['theirs', 1])
  })

  test('another tab of the file', async () => {
    const a = await opened()
    const b = await rig.note()
    a.editor!.type('mine')
    rig.disk.set(rig.path, 'theirs')
    await b.save()
    assert.deepEqual([rig.onDisk, rig.questions.length], ['theirs', 1])
  })

  test('a missing file that appeared', async () => {
    const n = await rig.note()
    n.editor!.type('mine')
    rig.disk.set(rig.path, 'theirs')
    await pass(400)
    assert.deepEqual([rig.onDisk, rig.questions.length], ['theirs', 1])
  })

  test('it holds the editor\'s text: saved, with no write', async () => {
    const n = await opened()
    n.editor!.type('mine')
    rig.disk.set(rig.path, 'mine')
    await pass(400)
    assert.deepEqual([rig.writes.length, n.dirty, rig.questions.length], [0, false, 0])
  })

  test('the edit was undone during the read: the note shows the disk', async () => {
    const n = await opened()
    const read = gate<Read>()
    n.editor!.type('mine')
    rig.disk.set(rig.path, 'theirs')
    rig.onRead = () => read.promise
    await pass(400)
    n.editor!.type('first')
    rig.onRead = undefined
    read.open(rig.readDisk(rig.path))
    await pass(400)
    assert.deepEqual([n.text, rig.onDisk, n.dirty, rig.questions.length], ['theirs', 'theirs', false, 0])
  })
})

describe('an older text of ours put back from outside is a version of the disk like any other', () => {
  test('with an edit pending it asks, told or not', async () => {
    for (const told of [false, true]) {
      const r = new Rig()
      r.disk.set(r.path, 'first')
      const n = await r.note()
      await saved(n, 'one')
      await saved(n, 'two')
      n.editor!.type('three')
      if (told) await r.outside(n, 'one')
      else r.disk.set(r.path, 'one')
      await pass(400)
      assert.deepEqual([r.onDisk, r.questions.length], ['one', 1])
      r.closeAll()
    }
  })

  test('with nothing pending the note shows it', async () => {
    const n = await opened()
    await saved(n, 'one')
    await saved(n, 'two')
    await rig.outside(n, 'one')
    assert.deepEqual([n.text, n.dirty], ['one', false])
  })
})

describe('our own writes are never a conflict', () => {
  test('several saves, each with its late notice, while the person keeps typing in two tabs', async () => {
    const a = await opened()
    const b = await rig.note()
    for (const text of ['o', 'on', 'one', 'one ', 'one t', 'one two']) {
      await saved(text.length % 2 ? a : b, text)
      a.editor!.type(`${text}…`)
      void a.onExternalChange()
      await drain()
    }
    await pass(400)
    assert.deepEqual([rig.questions.length, rig.onDisk, a.dirty, b.dirty], [0, 'one two…', false, false])
  })

  test('typing during the read before a write: the newest text goes', async () => {
    const n = await opened()
    const read = gate<Read>()
    rig.onRead = () => read.promise
    await saved(n, 'one')
    n.editor!.type('one two')
    rig.onRead = undefined
    read.open(rig.readDisk(rig.path))
    await pass(400)
    assert.deepEqual([rig.onDisk, n.dirty, rig.questions.length, rig.writes.length], ['one two', false, 0, 1])
  })

  test('typing and a notice during a write in flight', async () => {
    const n = await opened()
    const write = gate<Written>()
    rig.onWrite = () => write.promise
    await saved(n, 'one')
    n.editor!.type('one two')
    rig.disk.set(rig.path, 'one') // the write landed, its answer is on the way
    void n.onExternalChange()
    await pass(400)
    rig.onWrite = undefined
    write.open({ ok: true, mtimeMs: 0 })
    await pass(400)
    assert.deepEqual([rig.questions.length, rig.onDisk, n.dirty], [0, 'one two', false])
  })

  for (const landed of [true, false]) {
    test(`renamed with a write in flight (${landed ? 'it landed before the rename' : 'it did not land'})`, async () => {
      const n = await opened()
      const write = gate<Written>()
      rig.onWrite = () => write.promise
      await saved(n, 'one')
      const to = `${rig.path}.renamed.md`
      rig.disk.set(to, landed ? 'one' : 'first')
      rig.disk.delete(rig.path)
      n.setPath(to)
      n.editor!.type('one two')
      rig.onWrite = undefined
      await pass(400)
      assert.deepEqual([rig.questions.length, rig.disk.get(to), n.dirty], [0, 'one two', false])
      write.open({ ok: false, message: 'ENOENT' })
      await drain()
      assert.deepEqual([rig.questions.length, n.dirty], [0, false])
    })
  }

  test('renamed during the read before a write', async () => {
    const n = await opened()
    const read = gate<Read>()
    rig.onRead = () => read.promise
    await saved(n, 'one')
    const to = `${rig.path}.renamed.md`
    rig.disk.set(to, 'first')
    rig.disk.delete(rig.path)
    n.setPath(to)
    rig.onRead = undefined
    read.open({ ok: false, missing: true, message: 'ENOENT' })
    await pass(400)
    assert.deepEqual([rig.questions.length, rig.disk.get(to), rig.disk.has(rig.path)], [0, 'one', false])
  })

  test('a write that failed for us but landed', async () => {
    const n = await opened()
    rig.onWrite = (path, text) => { rig.disk.set(path, text); return { ok: false, message: 'stat: EBUSY' } }
    await saved(n, 'one')
    rig.onWrite = undefined
    await saved(n, 'one two')
    assert.deepEqual([rig.questions.length, rig.onDisk, n.dirty], [0, 'one two', false])
  })

  for (const landed of [true, false]) {
    test(`the page stayed after a flush (${landed ? 'it landed' : 'it was lost'})`, async () => {
      const n = await opened()
      await saved(n, 'one')
      n.editor!.type('two')
      n.flush()
      if (!landed) rig.disk.set(rig.path, 'one')
      await saved(n, 'three')
      assert.deepEqual([rig.questions.length, rig.onDisk, n.dirty], [0, 'three', false])
    })
  }

  for (const phase of ['read', 'write'] as const) {
    test(`a flush during the ${phase} of a save neither brings old text back nor asks`, async () => {
      const n = await opened()
      const read = gate<Read>()
      const write = gate<Written>()
      if (phase === 'read') rig.onRead = () => read.promise
      else rig.onWrite = () => write.promise
      await saved(n, 'one')
      n.editor!.type('two')
      n.flush()
      assert.equal(rig.onDisk, 'two')
      rig.onRead = undefined
      rig.onWrite = undefined
      if (phase === 'read') read.open({ ok: true, text: 'first', mtimeMs: 0 }) // read before the flush landed
      else write.open({ ok: false, message: 'late answer' })
      await drain()
      assert.equal(n.text, 'two')
      rig.disk.set(rig.path, 'two')
      await saved(n, 'three')
      assert.deepEqual([rig.questions.length, rig.onDisk], [0, 'three'])
    })
  }

  test('a flush after a write that answers well keeps the flushed text as the known one', async () => {
    const n = await opened()
    const write = gate<Written>()
    rig.onWrite = async () => { await write.promise; return { ok: true, mtimeMs: 0 } }
    await saved(n, 'one')
    n.editor!.type('two')
    n.flush()
    rig.onWrite = undefined
    write.open({ ok: true, mtimeMs: 0 })
    await drain()
    rig.disk.set(rig.path, 'two') // main writes in the order asked
    await saved(n, 'three')
    assert.deepEqual([rig.questions.length, rig.onDisk], [0, 'three'])
  })

  test('a deleted file is created again', async () => {
    const n = await opened()
    rig.disk.delete(rig.path)
    await saved(n, 'one')
    assert.deepEqual([rig.onDisk, rig.questions.length], ['one', 0])
  })
})

describe('a failed read holds the write', () => {
  for (const [how, fail] of [['refused', (): Read => FAILED_READ], ['thrown', (): Read => { throw new Error('IPC') }]] as const) {
    test(`before a write (${how}): nothing is written, the error shows, and it goes when a read works`, async () => {
      const n = await opened()
      rig.onRead = fail
      await saved(n, 'mine')
      assert.equal(await n.settle(), false)
      await pass(5000)
      assert.deepEqual([rig.writes.length, n.text, n.dirty], [0, 'mine', true])
      assert.ok(shownTexts(n).includes(READ_ERROR))
      rig.onRead = undefined
      await pass(2000)
      await pass(400)
      assert.deepEqual([rig.onDisk, n.dirty, shownTexts(n), n.snapshot().error], ['mine', false, [], undefined])
      const reads = rig.reads
      await pass(10_000)
      assert.equal(rig.reads, reads, 'no retry is left')
    })
  }

  test('after a notice: the pending save waits for a read, which finds the other version', async () => {
    const n = await opened()
    n.editor!.type('mine')
    rig.onRead = () => FAILED_READ
    await rig.outside(n, 'theirs')
    await pass(5000)
    assert.deepEqual([rig.onDisk, rig.writes.length, n.dirty], ['theirs', 0, true])
    assert.ok(shownTexts(n).includes(READ_ERROR))
    rig.onRead = undefined
    await pass(2000)
    await pass(400)
    assert.deepEqual([rig.onDisk, rig.questions.length, shownTexts(n)], ['theirs', 1, []])
  })

  test('after a notice, a note with no edit is not held, and shows the new text when a read works', async () => {
    const n = await opened()
    rig.onRead = () => FAILED_READ
    await rig.outside(n, 'theirs')
    assert.deepEqual([n.dirty, await n.settle(), n.text], [false, true, 'first'])
    assert.ok(shownTexts(n).includes(READ_ERROR))
    rig.onRead = undefined
    await pass(2000)
    assert.deepEqual([n.text, shownTexts(n)], ['theirs', []])
  })

  test('every tab shows the error, one opened later too, and the other goes on when one closes', async () => {
    const a = await opened()
    const b = await rig.note()
    rig.onRead = () => FAILED_READ
    await saved(a, 'mine')
    assert.ok(shownTexts(a).includes(READ_ERROR) && shownTexts(b).includes(READ_ERROR))
    const answers: Read[] = [rig.readDisk(rig.path)]
    rig.onRead = () => answers.shift() ?? FAILED_READ
    const c = await rig.note()
    assert.ok(shownTexts(c).includes(READ_ERROR))
    c.dispose()
    a.dispose()
    rig.onRead = undefined
    await pass(2000)
    await pass(400)
    assert.deepEqual([rig.onDisk, b.dirty, shownTexts(b)], ['mine', false, []])
  })

  test('renamed while it waits: the read goes on at the new name', async () => {
    const n = await opened()
    rig.onRead = () => FAILED_READ
    await saved(n, 'mine')
    const to = `${rig.path}.renamed.md`
    rig.disk.set(to, 'first')
    rig.disk.delete(rig.path)
    n.setPath(to)
    await pass(400)
    assert.ok(shownTexts(n).includes(READ_ERROR))
    rig.onRead = undefined
    await pass(2000)
    await pass(400)
    assert.deepEqual([rig.disk.get(to), rig.disk.has(rig.path), n.dirty, shownTexts(n)], ['mine', false, false, []])
  })

  test('the error does not cover the editor', async () => {
    const n = await opened()
    rig.onRead = () => FAILED_READ
    await saved(n, 'mine')
    const state = n.element.children.find(e => e.className === 'note-state')!
    assert.equal(state.hidden, false)
    assert.equal(state.style.position, 'static')
  })
})
