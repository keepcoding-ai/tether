// An agent creates a note, writes in it and reads it: the real editor panel (support/note-panel-rig.ts) under the acts of
// extensions/note/agent-acts.ts, wired as renderer.ts wires them, and an isolated being through tetherd's registry.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, afterEach, beforeEach, mock, test } from 'node:test'
import { setMainExecutor } from '../../app/main/main-executor.ts'
import { prepareNote } from '../../app/main/note-files.ts'
import { titledNoteName } from '../../app/shared/notes.ts'
import type { FunctionCall, FunctionOutcome, FunctionResult } from '../../app/shared/functions.ts'
import { runCommandFunction } from '../../app/renderer/window-functions.ts'
import { withInput } from '../../extensions/command-input.ts'
import { noteActs, READ_MAX, type ActedNote } from '../../extensions/note/agent-acts.ts'
import { manifest } from '../../extensions/note/manifest.ts'
import { beingFunctionCaller } from '../../src/daemon/beings/caller.ts'
import { SlotKeys } from '../../src/daemon/door/slot-key.ts'
import { Reach } from '../../src/daemon/door/reach.ts'
import { VerbRegistry } from '../../src/daemon/door/verbs.ts'
import { FunctionRegistry } from '../../src/daemon/functions/registry.ts'
import { Executor } from '../../src/exec/executor.ts'
import { drain, FAILED_READ, Rig, shownButton, typeIn, type Note } from './support/note-panel-rig.ts'
import { tempDirs } from './tmp.helpers.ts'
import { assertDeclared, failureOf, resultOf, windowOf } from './window-commands.ts'

const tmp = tempDirs('tether-note-write-')
const ex = new Executor({ mode: 'inline' })
setMainExecutor(ex)
after(async () => { setMainExecutor(undefined); await ex.close(); tmp.cleanup() })

let rig: Rig
beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }); mock.method(console, 'error', () => {}); rig = new Rig() })
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

function setup() {
  const w = windowOf(manifest)
  const notes = new Map<string, Note>()
  const did: string[] = []
  const add = (n: Note): Note => { notes.set(n.id, n); return n }
  const acts = noteActs({ panes: { refreshTab: () => {} } } as never, {
    note: pane => notes.get(pane) as unknown as ActedNote | undefined, noteByPath: () => undefined,
    read: async path => rig.readDisk(path), saveAs: async () => undefined, languages: () => [],
    hasDesk: desk => desk === 'd1' || desk === 'd2',
    create: async note => { did.push(`create ${JSON.stringify(note)}`); rig.disk.set(rig.path, note.text ?? ''); return rig.path },
    openOnDesk: (path, desk) => { did.push(`behind on ${desk}`); return add(rig.build(path)) },
  })
  w.commands.registerCommand('note.new', withInput(acts.create, () => { did.push('the gesture') }))
  w.commands.registerCommand('note.write', withInput(acts.write, () => {}))
  w.commands.registerCommand('note.read', withInput(acts.read, () => {}))
  const write = (n: Note, text: string, mode: 'append' | 'replace') => w.agent('note.write', { pane: n.id, text, mode })
  return { ...w, did, add, write }
}

test('note.new: created with its text and opened behind on the desk named; written and read at once; no input, the gesture', async () => {
  const s = setup()
  assertDeclared(s.info('note.new'), { desk: 'desk' }, 'desk')
  const { pane, path } = resultOf(await s.agent('note.new', { desk: 'd1', title: 'Plano', text: '# Plano' })) as { pane: string; path: string }
  assert.equal(path, rig.path)
  assert.deepEqual(resultOf(await s.agent('note.write', { pane, text: 'Hello', mode: 'append' })), { pane, path, characters: 13, saved: true })
  assert.equal(rig.onDisk, '# Plano\nHello')
  assert.deepEqual(resultOf(await s.agent('note.read', { pane })), { pane, path, text: '# Plano\nHello', characters: 13, saved: true })
  assert.match(failureOf(await s.agent('note.new', { desk: 'd9' })), /desk "d9"/)
  assert.match(failureOf(await s.agent('note.new', { desk: 'd1', title: '../..' })), /title/)
  assert.deepEqual(s.did, ['create {"title":"Plano","text":"# Plano"}', 'behind on d1'], 'a refusal creates no file')
  s.person('note.new')
  assert.equal(s.did.at(-1), 'the gesture')
})

test('the file of a titled note: in the folder given whatever the title says, never over another, always markdown', async () => {
  assert.equal(titledNoteName('..\\..\\Windows/run.bat'), '....Windowsrun.bat.md')
  assert.equal(titledNoteName('Relatório v1.2'), 'Relatório v1.2.md')
  assert.equal(titledNoteName('Plano.MD'), 'Plano.MD')
  assert.equal(titledNoteName('../..'), undefined)
  const dir = tmp.make()
  const a = await prepareNote(undefined, { dir, title: '../Plano', text: 'one' })
  const b = await prepareNote(undefined, { dir, title: '../plano', text: 'two' })
  assert.deepEqual([a.path, b.path], [join(dir, '..Plano.md'), join(dir, '..plano-2.md')])
  assert.deepEqual([readFileSync(a.path, 'utf8'), readFileSync(b.path, 'utf8'), readdirSync(dir).length], ['one', 'two', 2])
})

test('note.write append: what the person typed and is not saved stays, is saved with it, and her undo takes only the text put in', async () => {
  const s = setup()
  assertDeclared(s.info('note.write'), { pane: 'pane' }, 'desk')
  rig.disk.set(rig.path, 'first')
  const n = s.add(await rig.note())
  typeIn(n, 'first and hers')
  resultOf(await s.write(n, 'mine', 'append'))
  assert.equal(rig.onDisk, 'first and hers\nmine')
  assert.equal(n.md!.undo(), true)
  assert.equal(n.text, 'first and hers')
})

test('note.write replace: undoable; refused, with nothing touched, while there is text not saved', async () => {
  const s = setup()
  rig.disk.set(rig.path, 'first')
  const n = s.add(await rig.note())
  typeIn(n, 'hers')
  assert.match(failureOf(await s.write(n, 'mine', 'replace')), /not saved yet/)
  assert.deepEqual([n.text, rig.onDisk], ['hers', 'first'])
  await n.settle()
  assert.deepEqual((resultOf(await s.write(n, 'mine', 'replace')) as { characters: number }).characters, 4)
  assert.equal(rig.onDisk, 'mine')
  n.md!.undo()
  assert.equal(n.text, 'hers')
})

test('note.write: a version from outside is taken in first; with a conflict open nothing is written; a failed save is told', async () => {
  const s = setup()
  rig.disk.set(rig.path, 'first')
  const n = s.add(await rig.note())
  rig.disk.set(rig.path, 'from outside')
  resultOf(await s.write(n, 'mine', 'append'))
  assert.equal(rig.onDisk, 'from outside\nmine')
  rig.onWrite = () => ({ ok: false, message: 'EBUSY' })
  assert.match(failureOf(await s.write(n, 'more', 'append')), /do not write it again: EBUSY/)
  assert.equal(n.text, 'from outside\nmine\nmore')
  rig.onWrite = undefined
  await rig.outside(n, 'theirs')
  assert.match(failureOf(await s.write(n, 'late', 'append')), /has not chosen a version/)
  assert.equal(rig.onDisk, 'theirs')
})

test('a note whose file travels and is not here: nothing is written in it, also when that is learnt during the act; begun by her, it takes the text', async () => {
  const s = setup()
  const n = s.add(await rig.note())
  // Read as an empty note before the host knew what travels.
  assert.equal(n.isReady, true)
  let known = (): void => {}
  rig.onRead = path => { known(); return rig.readDisk(path) }
  known = () => { known = () => {}; rig.awaits = async (): Promise<'removed' | 'waiting'> => 'removed'; void n.awaitedChanged() }
  assert.match(failureOf(await s.write(n, 'mine', 'append')), /nothing was written|could not be read/)
  await drain()
  assert.match(failureOf(await s.write(n, 'mine', 'append')), /holds no text/)
  assert.match(failureOf(await s.agent('note.read', { pane: n.id })), /holds no text/)
  assert.deepEqual([n.isReady, rig.writes], [false, []])
  shownButton(n, 'Começar uma nota aqui')!.click()
  assert.deepEqual((resultOf(await s.write(n, 'mine', 'append')) as { saved: boolean }).saved, true)
  assert.equal(rig.onDisk, 'mine')
})

test('a file Monaco draws takes the text at its end, in its own line endings', async () => {
  const s = setup()
  const path = `${rig.path}.txt`
  rig.disk.set(path, 'a\r\nb')
  const n = s.add(await rig.note(path))
  assert.ok(n.editor && !n.isMarkdown)
  resultOf(await s.write(n, 'c\nd', 'append'))
  assert.equal(rig.disk.get(path), 'a\r\nb\r\nc\r\nd')
})

test('note.read: the text of the editor, cut and gone on with; a note of no pane or not readable is refused; neither is listed for the person', async () => {
  const s = setup()
  assertDeclared(s.info('note.read'), { pane: 'pane' }, 'desk')
  const long = 'x'.repeat(READ_MAX) + 'end'
  rig.disk.set(rig.path, long)
  const n = s.add(await rig.note())
  const first = resultOf(await s.agent('note.read', { pane: n.id })) as Record<string, unknown>
  assert.deepEqual([(first.text as string).length, first.characters, first.cut, first.next], [READ_MAX, READ_MAX + 3, true, READ_MAX])
  assert.deepEqual(resultOf(await s.agent('note.read', { pane: n.id, from: READ_MAX })), { pane: n.id, path: n.path, text: 'end', characters: READ_MAX + 3, saved: true })
  typeIn(n, 'typed')
  const typed = resultOf(await s.agent('note.read', { pane: n.id })) as Record<string, unknown>
  assert.deepEqual([typed.text, typed.saved], ['typed', false])
  assert.match(failureOf(await s.agent('note.read', { pane: 'nope' })), /no note in a pane "nope"/)
  rig.onRead = () => FAILED_READ
  const bad = s.add(await rig.note(`${rig.path}.bad.md`))
  assert.match(failureOf(await s.agent('note.read', { pane: bad.id })), /could not be read/)
  assert.match(failureOf(await s.write(bad, 'x', 'append')), /could not be read/)
  assert.equal(rig.writes.length, 0)
  for (const id of ['note.write', 'note.read']) assert.equal(s.registry.isAvailable(s.registry.get(id)!), false, id)
  assert.equal(s.registry.isAvailable(s.registry.get('note.new')!), true)
})

test('an isolated being: on its own desk and pane the three run; those of another answer as invented ones and reach nothing', async () => {
  const s = setup()
  const reach = new Reach()
  const own = new Set(['desk d1'])
  for (const kind of ['desk', 'pane', 'house']) reach.teach(kind, (_being, id) => own.has(`${kind} ${id}`))
  const functions = new FunctionRegistry({ verbs: new VerbRegistry({ keys: new SlotKeys(), stateOf: () => undefined, reach }), log: () => {}, reach, inFront: () => 'd2' })
  const ctx = { client: 'app', conn: 1, send: (e: { t: string }): void => {
    if (e.t !== 'function-call') return
    void runCommandFunction(s.registry, e as unknown as FunctionCall).then((r: FunctionResult) => functions.handleResult({ t: 'function-result', id: 1, ...r }, ctx as never))
  } }
  const reply = functions.handleOffer({ t: 'functions-offer', id: 1, host: 'window', functions: ['note.new', 'note.write', 'note.read'].map(s.info) }, ctx as never) as { refused?: unknown }
  assert.equal(reply.refused, undefined)
  const being = beingFunctionCaller({ id: 'being-guest', name: 'guest' })
  const run = (id: string, input: Record<string, unknown>): Promise<FunctionOutcome> => functions.run(being, `command.${id}`, input)
  const code = (r: FunctionOutcome): string => (r.ok ? 'ran' : r.code)

  assert.equal(code(await run('note.new', { desk: 'd2', text: 'x' })), 'unknown-target')
  assert.deepEqual(s.did, [])
  const born = await run('note.new', { desk: 'd1' })
  assert.ok(born.ok)
  const { pane } = (born.output as { result: { pane: string } }).result
  own.add(`pane ${pane}`)
  assert.equal(code(await run('note.write', { pane, text: 'Hello', mode: 'append' })), 'ran')
  assert.equal(rig.onDisk, 'Hello')
  const read = await run('note.read', { pane })
  assert.equal(read.ok && (read.output as { result: { text: string } }).result.text, 'Hello')

  const hers = `${rig.path}.hers.md`
  rig.disk.set(hers, 'hers')
  const other = s.add(await rig.note(hers))
  assert.equal(code(await run('note.write', { pane: other.id, text: 'x', mode: 'append' })), 'unknown-target')
  assert.equal(code(await run('note.read', { pane: other.id })), 'unknown-target')
  assert.equal(rig.disk.get(hers), 'hers')
})
