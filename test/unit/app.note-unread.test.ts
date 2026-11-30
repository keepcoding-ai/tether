// A note whose file could not be read: it shows the error with "Tentar de novo", takes no edit and writes nothing until
// a read works. A missing file and an empty one are not that. The real NotePanel runs over a disk the test holds
// (support/note-panel-rig.ts).
import { afterEach, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { drain, FAILED_READ, gate, pass, Rig, shownButton, shownTexts, type Note, type Read } from './support/note-panel-rig.ts'

let rig: Rig
beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }); mock.method(console, 'error', () => {}); rig = new Rig() })
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

const thrown = (): Read => { throw new Error('IPC caiu') }

async function unread(fail: () => Read = () => FAILED_READ): Promise<Note> {
  rig.disk.set(rig.path, 'theirs')
  rig.onRead = fail
  return rig.note()
}

test('a failed read shows the error with "Tentar de novo" and takes no edit', async () => {
  const n = await unread()
  assert.equal(n.isReady, false)
  assert.ok(shownTexts(n).includes('Não foi possível ler a nota'))
  assert.ok(shownButton(n, 'Tentar de novo'))
  n.editor!.type('mine')
  assert.equal(n.text, '')
  n.focus()
  assert.equal(shownButton(n, 'Tentar de novo')!.focusCount, 1, 'the keyboard goes to the button')
})

test('no path writes: autosave, "Salvar nota", "Salvar nota como…", settle, flush, dispose', async () => {
  const n = await unread()
  n.editor!.getModel().setValue('not from the file') // something other than the keyboard changes the shared model
  await pass(5000)
  await n.save()
  assert.equal(await n.saveAs(`${rig.path}.other.md`), false)
  await n.settle()
  n.flush()
  n.dispose()
  assert.deepEqual(rig.writes, [])
  assert.equal(rig.onDisk, 'theirs')
})

test('a read that throws is a failed read', async () => {
  const unhandled: unknown[] = []
  const note = (err: unknown): void => { unhandled.push(err) }
  process.on('unhandledRejection', note)
  try {
    const n = await unread(thrown)
    assert.ok(shownTexts(n).includes('IPC caiu'))
    assert.ok(shownButton(n, 'Tentar de novo'))
    assert.deepEqual(unhandled, [])
  } finally { process.off('unhandledRejection', note) }
})

test('"Tentar de novo": failing again, a double click, then the text', async () => {
  const n = await unread()
  shownButton(n, 'Tentar de novo')!.click()
  await drain()
  assert.equal(rig.reads, 2)
  assert.equal(n.element.shown().filter(e => e.tag === 'button').length, 1)
  assert.deepEqual(rig.watched, [])
  const read = gate<Read>()
  rig.onRead = () => read.promise
  const button = shownButton(n, 'Tentar de novo')!
  button.click()
  button.click()
  assert.equal(rig.reads, 3, 'one read for both clicks')
  rig.onRead = undefined
  read.open(rig.readDisk(rig.path))
  await drain()
  assert.deepEqual([n.text, n.isReady, n.dirty], ['theirs', true, false])
  assert.deepEqual(shownTexts(n), [])
  assert.deepEqual(rig.watched, [rig.path])
  n.editor!.type('mine')
  await pass(1000)
  assert.equal(rig.onDisk, 'mine')
})

test('closed during the new read: nothing happens', async () => {
  const n = await unread()
  const read = gate<Read>()
  rig.onRead = () => read.promise
  shownButton(n, 'Tentar de novo')!.click()
  n.dispose()
  read.open({ ok: true, text: 'theirs', mtimeMs: 0 })
  await drain()
  assert.equal(n.isReady, false)
  assert.deepEqual([rig.watched, rig.writes], [[], []])
})

test('a missing file is an empty note that the first key creates; an empty file is an empty note', async () => {
  const missing = await rig.note()
  assert.deepEqual([missing.isReady, missing.text, shownTexts(missing)], [true, '', []])
  missing.editor!.type('m')
  await pass(1000)
  assert.equal(rig.onDisk, 'm')
  const emptyPath = `${rig.path}.empty.md`
  rig.disk.set(emptyPath, '')
  const empty = await rig.note(emptyPath)
  assert.deepEqual([empty.isReady, empty.text, shownTexts(empty)], [true, '', []])
  await pass(1000)
  assert.equal(rig.writes.length, 1)
})

test('another tab holds the file: the failed one changes neither its text nor the disk', async () => {
  rig.disk.set(rig.path, 'theirs')
  const a = await rig.note()
  a.editor!.type('mine')
  rig.onRead = () => FAILED_READ
  const b = await rig.note()
  assert.deepEqual([a.text, b.isReady], ['mine', false])
  assert.ok(shownButton(b, 'Tentar de novo'))
  await b.save()
  b.flush()
  assert.deepEqual(rig.writes, [], 'the failed tab writes nothing')
  rig.onRead = undefined
  shownButton(b, 'Tentar de novo')!.click()
  await drain()
  assert.deepEqual([a.text, b.text, b.isReady], ['mine', 'mine', true])
  await pass(1000)
  assert.deepEqual([rig.onDisk, a.dirty, b.dirty], ['mine', false, false])
})

test('a change told to a tab that could not read goes to the tab that did', async () => {
  rig.onRead = () => FAILED_READ
  rig.disk.set(rig.path, 'first')
  const failed = await rig.note()
  rig.onRead = undefined
  const good = await rig.note()
  assert.equal(good.isReady, true)
  await rig.outside(failed, 'theirs')
  assert.equal(good.text, 'theirs')
})

test('a failed note renamed over an open one does not empty it', async () => {
  const n = await unread()
  rig.onRead = undefined
  const otherPath = `${rig.path}.other.md`
  rig.disk.set(otherPath, 'other')
  const other = await rig.note(otherPath)
  n.setPath(otherPath)
  await pass(1000)
  assert.deepEqual([other.text, rig.disk.get(otherPath)], ['other', 'other'])
})

test('renamed during the first read: the text comes from the new name, not from the missing old one', async () => {
  rig.disk.set(rig.path, 'theirs')
  const read = gate<Read>()
  rig.onRead = () => read.promise
  const n = await rig.note()
  const to = `${rig.path}.renamed.md`
  rig.disk.set(to, 'theirs')
  rig.disk.delete(rig.path)
  n.setPath(to)
  rig.onRead = undefined
  read.open(rig.readDisk(rig.path))
  await drain()
  assert.deepEqual([n.text, n.dirty], ['theirs', false])
})

for (const [how, fail] of [['refused', (): Read => FAILED_READ], ['thrown', thrown]] as const) {
  test(`a failed read (${how}) with the note open keeps the text on screen`, async () => {
    rig.disk.set(rig.path, 'first')
    const n = await rig.note()
    rig.onRead = fail
    await assert.doesNotReject(n.onExternalChange())
    assert.deepEqual([n.text, n.isReady], ['first', true])
    assert.ok(shownTexts(n).includes('Não foi possível ler o arquivo'))
  })
}
