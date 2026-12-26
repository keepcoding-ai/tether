// The notes a being made: recorded when `note.new` runs for it, found, read and opened again by their id. A real door and a real
// disk; the window is the acts of extensions/note/agent-acts.ts over panes of paper, wired to tetherd as renderer.ts wires them.
import assert from 'node:assert/strict'
import { appendFileSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { setMainExecutor } from '../../app/main/main-executor.ts'
import { prepareNote } from '../../app/main/note-files.ts'
import { runCommandFunction } from '../../app/renderer/window-functions.ts'
import type { FunctionCall } from '../../app/shared/functions.ts'
import { withInput } from '../../extensions/command-input.ts'
import { LATER, noteActs, READ_MAX } from '../../extensions/note/agent-acts.ts'
import { activate } from '../../extensions/note/daemon.ts'
import { authorsPath, LIST_PAGE, NoteAuthors } from '../../extensions/note/daemon/authors.ts'
import { manifest } from '../../extensions/note/manifest.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { Executor } from '../../src/exec/executor.ts'
import { type Being, BeingsBench } from './daemon.beings-bench.ts'
import { assertDeclared, windowOf } from './window-commands.ts'

const NOBODY = 'n_zzzzzzzzzz'
type Made = { pane: string; path: string; note: string; later: string }

let ex: Executor
let b: BeingsBench
let dir: string
let ana: Being, bia: Being, caio: Being
let app: (name: string, args: unknown, call?: string) => Promise<any>
let seq = 0

const w = windowOf(manifest)
/** The tab of a note is born on, or leaves, a desk of the map. */
const tab = (desk: string, id: string, file?: string): Promise<void> => b.setMap({
  ...b.map, desks: b.map.desks.map((d) => (d.id !== desk ? d : { ...d, panes: file === undefined ? d.panes.filter((p) => p.id !== id) : [...d.panes, { id, type: 'note', title: basename(file), file }] })),
})
const filesOn = (desk: string) => b.map.desks.find((d) => d.id === desk)?.panes ?? []

const acts = noteActs({ panes: { refreshTab: () => {} } } as never, {
  hasDesk: (d: string) => b.map.desks.some((x) => x.id === d),
  create: async (note: { title?: string; text?: string }) => (await prepareNote(undefined, { dir, ...note })).path,
  born: async (path: string, call?: string) => (await app('born', { path }, call)).note,
  locate: async (note: string, call?: string) => (await app('locate', { note }, call)).path,
  openOnDesk: (path: string, desk: string) => { const id = `note:${++seq}`; void tab(desk, id, path); return { id } },
  noteOn: (path: string, desk: string) => filesOn(desk).find((p) => p.file === path)?.id,
} as never)
w.commands.registerCommand('note.new', withInput(acts.create, () => {}))
w.commands.registerCommand('note.reopen', withInput(acts.reopen, () => {}))

async function begin(home?: string): Promise<void> {
  b = home === undefined ? new BeingsBench() : new BeingsBench(home)
  await b.start({ id: 'note', activate })
  const own: Record<string, string> = { db: 'being-bia', dc: 'being-caio' }
  b.own.add(b.apiOf('for-agents').desks.useAgentDesks({ commands: () => [], lastUsed: () => undefined, opened: () => {}, mayOpen: () => true, ownerOf: (d) => own[d] }))
  const ctx = { client: 'app', conn: 1, send: (e: { t: string }): void => {
    if (e.t === 'function-call') void runCommandFunction(w.registry, e as unknown as FunctionCall).then((r) => b.door.requestHandler('function-result')!({ t: 'function-result', id: 1, ...r }, ctx as never))
  } }
  app = async (name, args, call) => (await b.door.requestHandler('ext-request')!({ t: 'ext-request', id: 1, ext: 'note', name, args, ...(call !== undefined ? { call } : {}) }, ctx as never) as { result?: unknown }).result
  const offer = await b.door.requestHandler('functions-offer')!({ t: 'functions-offer', id: 1, host: 'window', functions: ['note.new', 'note.reopen'].map(w.info) }, ctx as never)
  assert.deepEqual(offer, {})
}

beforeEach(async () => {
  ex = new Executor({ mode: 'inline' })
  setMainExecutor(ex)
  await begin()
  dir = join(b.home, 'notes')
  await b.setMap({ desks: ['db', 'dc', 'p1'].map((id) => ({ id, name: id, kind: 'queue', panes: [] })), drawer: [], onScreen: 'p1' })
  ana = await b.register('Ana', true)
  bia = await b.register('Bia')
  caio = await b.register('Caio')
})
afterEach(async () => { await b.stop(); setMainExecutor(undefined); await ex.close() })

const ok = async (who: Being, id: string, input: Record<string, unknown> = {}): Promise<any> => {
  const r = await b.run(who, id, input)
  assert.ok(r.ok, `${who.name} ${id}: ${JSON.stringify(r)}`)
  return id.startsWith('command.') ? (r.output as any).result : r.output
}
const code = async (who: Being, id: string, input: Record<string, unknown>): Promise<string> => { const r = await b.run(who, id, input); return r.ok ? 'ran' : r.code }
const make = (who: Being, desk: string, title: string, text = title): Promise<Made> => ok(who, 'command.note.new', { desk, title, text })
const read = (who: Being, note: string, from?: number) => ok(who, 'note.read', { note, ...(from !== undefined ? { from } : {}) })
const titles = async (who: Being): Promise<string[]> => (await ok(who, 'note.list')).notes.map((n: any) => n.title)

test('the author is recorded and told how to come back; closed, the note is found, read and opened again behind on its own desk', async () => {
  assertDeclared(w.info('note.reopen'), { note: 'note', desk: 'desk' }, 'desk')
  const m = await make(bia, 'db', 'Plano', '# Plano')
  assert.equal(m.later, LATER)
  assert.equal(readFileSync(m.path, 'utf8'), '# Plano', 'nothing of the record is in the text')
  const { notes, total } = await ok(bia, 'note.list')
  assert.equal(total, 1)
  assert.deepEqual({ ...notes[0], at: '' }, { note: m.note, title: 'Plano', at: '', open: true, pane: m.pane })
  assert.ok(Math.abs(Date.parse(notes[0].at) - Date.now()) < 60_000)
  assert.deepEqual(await ok(bia, 'command.note.reopen', { note: m.note, desk: 'db' }), { note: m.note, pane: m.pane, opened: false })

  await tab('db', m.pane)
  const closed = await read(bia, m.note)
  assert.deepEqual([closed.text, closed.characters, closed.open, closed.pane, closed.cut], ['# Plano', 7, false, undefined, undefined])
  assert.ok(!JSON.stringify([closed, notes]).includes('notes\\') && !('path' in closed), 'no path')
  const again = await ok(bia, 'command.note.reopen', { note: m.note, desk: 'db' })
  assert.equal(again.opened, true)
  assert.notEqual(again.pane, m.pane)
  assert.equal((await read(bia, m.note)).pane, again.pane)
  assert.equal(await code(bia, 'command.note.reopen', { note: m.note, desk: 'p1' }), 'unknown-target')
  // Open on a desk she does not reach: it is told open, and not where.
  await tab('db', again.pane)
  await tab('p1', 'note:hers', m.path)
  assert.deepEqual([(await read(bia, m.note)).open, (await read(bia, m.note)).pane], [true, undefined])
  assert.equal((await read(ana, m.note)).pane, 'note:hers')
})

test('isolated: the note of another being and one of the person answer as an invented id; total reach has those of every being', async () => {
  const of = await make(caio, 'dc', 'Do Caio')
  const mine = await make(bia, 'db', 'Da Bia')
  const hers = (await prepareNote(undefined, { dir, title: 'Dela', text: 'hers' })).path
  assert.deepEqual(await app('born', { path: hers }), {}, 'the person is no author')
  for (const real of [of.note, 'Dela', ...[hers, mine.path].map((p) => p.replaceAll('\\', '/'))]) {
    await b.sameAsInvented(bia, 'note.read', (note) => ({ note }), real, NOBODY)
    await b.sameAsInvented(bia, 'command.note.reopen', (note) => ({ note, desk: 'db' }), real, NOBODY)
    await b.sameAsInvented(bia, 'note.list', (after) => ({ after }), real, NOBODY)
  }
  assert.deepEqual(await titles(bia), ['Da Bia'])
  const all = (await ok(ana, 'note.list')).notes
  assert.deepEqual(all.map((n: any) => [n.title, n.by]), [['Da Bia', bia.id], ['Do Caio', caio.id]])
  assert.equal((await read(ana, of.note)).text, 'Do Caio')
  assert.equal((await ok(ana, 'command.note.reopen', { note: of.note, desk: 'p1' })).opened, true)
  // Nobody asks for a file but a being, in its own call, by the app.
  await assert.rejects(app('locate', { note: of.note }), { code: 'beings-only' })
  await assert.rejects(async () => b.door.requestHandler('ext-request')!({ t: 'ext-request', id: 1, ext: 'note', name: 'born', args: { path: hers } }, { client: 'cli' }), { code: 'not-moderator' })
})

test('a restart keeps the record, a line cut by a crash included; a note made before has no author', async () => {
  const one = await make(bia, 'db', 'Uma')
  appendFileSync(authorsPath(b.home), '{"t":"made","id":"n_cut')
  const { home, map } = b
  await b.stop(true)
  await begin(home)
  await b.setMap(map)
  assert.equal((await read(bia, one.note)).text, 'Uma')
  const two = await make(bia, 'db', 'Duas')
  await b.stop(true)
  await begin(home)
  assert.deepEqual(await titles(bia), ['Duas', 'Uma'])
  assert.equal((await read(bia, two.note)).text, 'Duas')
})

test('a rename by the tether is followed, of the file or of a folder inside; outside the notes folder, and renamed by others, it is gone', async () => {
  const m = await make(bia, 'db', 'Antes')
  const to = join(dir, 'Depois.md')
  renameSync(m.path, to)
  await app('moved', { from: m.path, to })
  assert.deepEqual([(await read(bia, m.note)).title, (await read(bia, m.note)).text], ['Depois', 'Antes'])
  mkdirSync(join(dir, 'a'))
  const deep = join(dir, 'a', 'Depois.md')
  renameSync(to, deep); await app('moved', { from: to, to: deep })
  renameSync(join(dir, 'a'), join(dir, 'b')); await app('moved', { from: join(dir, 'a'), to: join(dir, 'b') })
  assert.equal((await read(bia, m.note)).text, 'Antes')
  const out = join(b.home, 'Segredo.md')
  renameSync(join(dir, 'b', 'Depois.md'), out); await app('moved', { from: join(dir, 'b', 'Depois.md'), to: out })
  assert.equal(await code(bia, 'note.read', { note: m.note }), 'gone')
  assert.deepEqual(await titles(bia), ['Depois'], 'nor is its new name told')
  renameSync(out, to); await app('moved', { from: out, to })
  assert.equal((await read(bia, m.note)).text, 'Antes', 'back inside')

  renameSync(to, join(dir, 'Por fora.md'))
  assert.equal(await code(bia, 'note.read', { note: m.note }), 'gone')
  writeFileSync(to, 'another note')
  assert.equal(await code(bia, 'note.read', { note: m.note }), 'gone', 'what came to its place is not it')
})

test('deleted: gone in the list, in the read and in the reopening; a note of the person made in its place stays hers', async () => {
  const m = await make(bia, 'db', 'Some')
  const other = await make(bia, 'db', 'Volta')
  unlinkSync(m.path)
  const row = (await ok(bia, 'note.list')).notes.find((n: any) => n.note === m.note)
  assert.deepEqual([row.gone, row.open, row.pane], [true, false, undefined])
  assert.equal(await code(bia, 'note.read', { note: m.note }), 'gone')
  assert.equal(await code(bia, 'command.note.reopen', { note: m.note, desk: 'db' }), 'failed')
  // Nobody looked between the two: what the tether makes there ends the record.
  unlinkSync(other.path)
  const hers = (await prepareNote(undefined, { dir, title: 'Volta', text: 'hers' })).path
  assert.equal(hers, other.path)
  await app('born', { path: hers })
  assert.equal(await code(bia, 'note.read', { note: other.note }), 'gone')
})

test('a link in the place of the file, a second name of another file and a folder that became a link are not the note', async (t) => {
  const secret = join(b.home, 'secret.md')
  writeFileSync(secret, 'secret')
  const [soft, hard] = [await make(bia, 'db', 'Link'), await make(bia, 'db', 'Dois nomes')]
  unlinkSync(hard.path); linkSync(secret, hard.path)
  assert.equal(await code(bia, 'note.read', { note: hard.note }), 'gone')
  assert.equal(await code(bia, 'command.note.reopen', { note: hard.note, desk: 'db' }), 'failed')
  unlinkSync(soft.path)
  let linked = true
  try { symlinkSync(secret, soft.path, 'file') } catch { linked = false; t.diagnostic('no right to make a symbolic link to a file here: a junction stands for it'); symlinkSync(b.home, soft.path, 'junction') }
  assert.equal(await code(bia, 'note.read', { note: soft.note }), 'gone', String(linked))
  rmSync(soft.path)

  const m = await make(bia, 'db', 'Pasta')
  mkdirSync(join(b.home, 'far')); writeFileSync(join(b.home, 'far', basename(m.path)), 'secret')
  renameSync(dirname(m.path), join(b.home, 'was'))
  symlinkSync(join(b.home, 'far'), dir, 'junction')
  assert.equal(await code(bia, 'note.read', { note: m.note }), 'gone')
  rmSync(dir)
})

test('pages: a long text comes cut and goes on; the list goes on with `next`', async () => {
  const long = await make(bia, 'db', 'Longa', 'x'.repeat(READ_MAX) + 'end')
  const first = await read(bia, long.note)
  assert.deepEqual([first.text.length, first.characters, first.cut, first.next], [READ_MAX, READ_MAX + 3, true, READ_MAX])
  const last = await read(bia, long.note, first.next)
  assert.deepEqual([last.text, last.cut, last.next], ['end', undefined, undefined])
  for (let i = 0; i < LIST_PAGE; i++) await make(bia, 'db', `N${i}`)
  const one = await ok(bia, 'note.list')
  assert.deepEqual([one.notes.length, one.total, one.notes[0].title], [LIST_PAGE, LIST_PAGE + 1, `N${LIST_PAGE - 1}`])
  const two = await ok(bia, 'note.list', { after: one.next })
  assert.deepEqual([two.notes.map((n: any) => n.title), two.next], [['Longa'], undefined])
})

test('a being removed leaves its notes, and one registered later with its name, and so its id, inherits none', async () => {
  const m = await make(bia, 'db', 'Herança')
  await b.door.beings!.registry.remove(bia.id)
  const next = await b.register('Bia')
  assert.equal(next.id, bia.id, 'the id comes back')
  await b.sameAsInvented(next, 'note.read', (note) => ({ note }), m.note, NOBODY)
  assert.equal((await ok(next, 'note.list')).total, 0)
  assert.equal(readFileSync(m.path, 'utf8'), 'Herança')
  assert.equal((await read(ana, m.note)).text, 'Herança')
  await make(next, 'db', 'Dela mesma')
  assert.deepEqual(await titles(next), ['Dela mesma'])
})

test('a tetherd that does not record is told, and the note is made all the same', async () => {
  const was = app
  const errors = console.error
  console.error = () => {}
  try {
    app = async () => { throw new Error('away') }
    const m = await make(bia, 'db', 'Sem dono')
    assert.equal(m.note, undefined)
    assert.match(m.later, /not recorded/)
    assert.equal(readFileSync(m.path, 'utf8'), 'Sem dono')
  } finally { app = was; console.error = errors }
})

test('the record is read from the disk once, and a rename told a moment after the file was missed still counts', async () => {
  const home = join(b.home, 'alone')
  mkdirSync(join(home, 'n'), { recursive: true })
  let reads = 0
  let now = 1_000_000
  const authors = new NoteAuthors({ io: { ...fsIo, tryReadText: (p) => { reads++; return fsIo.tryReadText(p) } }, home, log: () => {}, now: () => now })
  const life = async (): Promise<string> => 'l'
  const [a, c] = [join(home, 'n', 'a.md'), join(home, 'n', 'c.md')]
  writeFileSync(a, 'a')
  const r = (await authors.born(a, { id: 'being-x', life }))!
  renameSync(a, c)
  assert.equal((await authors.look(r)).is, 'gone')
  await authors.moved(a, c)
  assert.equal((await authors.text(r) as { text: string }).text, 'a')
  renameSync(c, a)
  assert.equal((await authors.look(r)).is, 'gone')
  now += 60_000
  await authors.moved(c, a)
  assert.equal((await authors.look(r)).is, 'gone', 'too late to be the same rename')
  assert.equal(reads, 1)
})
