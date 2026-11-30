// The notices of a note that was read never cover its text, and a conflict waiting for the person and a failure show
// together, in every tab of the file, with "Resolver" at hand. The real NotePanel runs over a disk the test holds
// (support/note-panel-rig.ts).
import { afterEach, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { covered, drain, FAILED_READ, gate, pass, Rig, shownButton, shownTexts, type Note, type Written } from './support/note-panel-rig.ts'

let rig: Rig
beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }); mock.method(console, 'error', () => {}); rig = new Rig() })
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

const CONFLICT = 'Esta nota mudou fora do Tether'
const READ = 'Não foi possível ler o arquivo'
const WRITE = 'Não foi possível gravar a nota'

/** Which notices a note shows, in order; "Resolver" comes with the conflict's and only with it. */
function notices(n: Note): string[] {
  assert.equal(covered(n), false, 'the text is not covered')
  const shown = shownTexts(n).filter(t => [CONFLICT, READ, WRITE].includes(t))
  assert.equal(shownButton(n, 'Resolver') !== undefined, shown.includes(CONFLICT))
  return shown
}

/** Two tabs on one file, its conflict postponed. */
async function postponed(): Promise<[Note, Note]> {
  rig.disk.set(rig.path, 'first')
  const a = await rig.note()
  const b = await rig.note()
  a.editor!.type('mine')
  await rig.outside(a, 'theirs')
  await rig.answer(undefined)
  return [a, b]
}

test('a failed write does not cover the text, in any tab, and goes when a write works', async () => {
  rig.disk.set(rig.path, 'first')
  const a = await rig.note()
  const b = await rig.note()
  rig.onWrite = () => ({ ok: false, message: 'EBUSY' })
  a.editor!.type('mine')
  await pass(400)
  for (const n of [a, b]) assert.deepEqual(notices(n), [WRITE])
  b.editor!.type('mine, more')
  assert.equal(a.text, 'mine, more', 'it can still be edited')
  rig.onWrite = undefined
  await pass(2000)
  await pass(400)
  for (const n of [a, b]) assert.deepEqual(notices(n), [])
  assert.equal(rig.onDisk, 'mine, more')
})

test('a failed write, then a failed read, then neither: each takes the other\'s place', async () => {
  rig.disk.set(rig.path, 'first')
  const n = await rig.note()
  rig.onWrite = () => ({ ok: false, message: 'EBUSY' })
  n.editor!.type('mine')
  await pass(400)
  rig.onRead = () => FAILED_READ
  await pass(2000)
  await pass(400)
  assert.deepEqual(notices(n), [READ])
  rig.onRead = undefined
  await pass(2000)
  await pass(400)
  assert.deepEqual(notices(n), [WRITE])
  rig.onWrite = undefined
  await pass(2000)
  await pass(400)
  assert.deepEqual(notices(n), [])
})

test('a postponed conflict and a failed read show together, in every tab; the read works and only the conflict stays', async () => {
  const [a, b] = await postponed()
  rig.onRead = () => FAILED_READ
  await rig.outside(a, 'theirs, again')
  for (const n of [a, b]) assert.deepEqual(notices(n), [CONFLICT, READ])
  await pass(10_000)
  assert.deepEqual([rig.questions.length, rig.writes.length], [1, 0])
  rig.onRead = undefined
  await pass(2000)
  for (const n of [a, b]) assert.deepEqual(notices(n), [CONFLICT])
  assert.equal(rig.questions.length, 1, 'a read that works does not bring the question')
  const reads = rig.reads
  await pass(10_000)
  assert.equal(rig.reads, reads, 'no retry is left')
})

test('a tab opened later shows both, and so does one renamed', async () => {
  const [a] = await postponed()
  rig.onRead = path => rig.readDisk(path)
  const c = await rig.note()
  rig.onRead = () => FAILED_READ
  await rig.outside(a, 'theirs, again')
  assert.deepEqual(notices(c), [CONFLICT, READ])
  const to = `${rig.path}.renamed.md`
  rig.disk.set(to, 'theirs, again')
  a.setPath(to)
  assert.deepEqual(notices(a), [CONFLICT, READ])
  assert.deepEqual(notices(c), [CONFLICT, READ])
  rig.onRead = undefined
  await pass(2000)
  assert.deepEqual([notices(a), notices(c)], [[CONFLICT], [CONFLICT]])
})

test('with both, "Resolver" reads again: a read that works asks, and the answer takes both away', async () => {
  const [a, b] = await postponed()
  rig.onRead = () => FAILED_READ
  await rig.outside(a, 'theirs, again')
  rig.onRead = undefined
  shownButton(b, 'Resolver')!.click()
  await drain()
  assert.equal(rig.questions.length, 2)
  for (const n of [a, b]) assert.deepEqual(notices(n), [])
  await rig.answer('keep')
  await pass(1000)
  for (const n of [a, b]) assert.deepEqual(notices(n), [])
  assert.deepEqual([rig.onDisk, rig.questions.length], ['mine', 2])
})

test('a read that fails for "Resolver" leaves both, and "Resolver" tries at once, with one question', async () => {
  const [a, b] = await postponed()
  rig.onRead = () => FAILED_READ
  shownButton(a, 'Resolver')!.click()
  await drain()
  for (const n of [a, b]) assert.deepEqual(notices(n), [CONFLICT, READ])
  rig.onRead = undefined
  shownButton(b, 'Resolver')!.click()
  shownButton(a, 'Resolver')?.click()
  await drain()
  assert.equal(rig.questions.length, 2)
  await pass(10_000)
  assert.equal(rig.questions.length, 2, 'the automatic try does not ask again')
})

test('a read that fails for an answer leaves both, until the question is back', async () => {
  for (const choice of ['keep', 'reload'] as const) {
    const r = new Rig()
    const n = await r.conflict()
    r.onRead = () => FAILED_READ
    await r.answer(choice)
    assert.deepEqual(notices(n), [CONFLICT, READ])
    r.onRead = undefined
    await pass(2000)
    assert.deepEqual([notices(n), r.questions.length, r.onDisk], [[], 2, 'theirs'])
    r.closeAll()
  }
})

test('a question that could not be shown leaves the conflict in sight', async () => {
  rig.onAsk = () => Promise.reject(new Error('dialog'))
  const n = await rig.conflict()
  assert.deepEqual(notices(n), [CONFLICT])
  rig.onAsk = undefined
  shownButton(n, 'Resolver')!.click()
  await drain()
  assert.deepEqual([notices(n), rig.questions.length], [[], 1])
  await pass(10_000)
  assert.equal(rig.questions.length, 1)
})

test('a postponed conflict and a failed write show together, in every tab', async () => {
  const a = await rig.conflict()
  await rig.answer(undefined)
  // Renamed onto a file that another tab has, with a write of its own in flight.
  const to = `${rig.path}.renamed.md`
  rig.disk.set(to, 'other')
  const c = await rig.note(to)
  const write = gate<Written>()
  rig.onWrite = () => write.promise
  c.editor!.type('other, more')
  await pass(400)
  rig.disk.set(to, 'theirs')
  a.setPath(to)
  write.open({ ok: false, message: 'EBUSY' })
  await drain()
  for (const n of [a, c]) assert.deepEqual(notices(n), [CONFLICT, WRITE])
  assert.ok(!shownTexts(a).some(t => t.includes('tentada de novo')), 'no write is tried while the conflict is open')
  rig.onWrite = undefined
  await pass(10_000)
  assert.equal(rig.disk.get(to), 'theirs')
  shownButton(c, 'Resolver')!.click()
  await drain()
  await rig.answer('reload')
  for (const n of [a, c]) assert.deepEqual([notices(n), n.text], [[], 'theirs'])
})

test('a note that could not be read at all still shows only the card over it', async () => {
  rig.onRead = () => FAILED_READ
  const n = await rig.note()
  assert.equal(covered(n), true)
  assert.ok(shownButton(n, 'Tentar de novo'))
  rig.disk.set(rig.path, 'first')
  rig.onRead = undefined
  shownButton(n, 'Tentar de novo')!.click()
  await drain()
  assert.deepEqual(notices(n), [])
})
