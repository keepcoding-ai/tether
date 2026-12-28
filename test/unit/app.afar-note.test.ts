// A note away from the PC: the real NotePanel over the afar files (extensions/note/files.ts), over the note's real daemon half
// (extensions/note/daemon.ts), over a temp folder. The PC is whoever writes the file on disk and tells `saved`. The file is named
// by its pane everywhere here: no path is asked, kept or shown.
import { afterEach, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Rig, shownTexts, typeIn, type Choice, type Note } from './support/note-panel-rig.ts'
import { afarPaneLayout, afarWhyOf, paneOptionsOf } from '../../app/renderer/afar.ts'
import { CORE_PANE_LAYOUTS } from '../../app/renderer/core-pane-layouts.ts'
import { NO_DAEMON } from '../../app/shared/api.ts'
import { afarFile, afarFilePane, shownFile } from '../../app/shared/afar-file.ts'
import { noteDirOf, noteParams } from '../../app/shared/notes.ts'
import { previewKindOf, previewParams } from '../../app/shared/preview.ts'
import { wire } from '../../extensions/note/daemon.ts'
import { afarFiles, keepOnLeaving, pcFiles, type NoteFiles } from '../../extensions/note/files.ts'
import { NOTE_PANE_LAYOUTS } from '../../extensions/note/layouts.ts'
import { noteConflictSituation } from '../../extensions/note/situations.ts'
import type { DeskMapPane } from '../../src/daemon/protocol.ts'

const FIRST = '# Plano\n\n- [ ] Tinta\n'
let dir = ''
let file = ''
let rig: Rig
let far: ReturnType<typeof device>
let said: string[] = []

/** The files as a device has them: requests to the daemon half of the PC, and its events when there is a connection. */
function device() {
  const handlers = new Map<string, (args: unknown, ctx: unknown) => unknown>()
  const events = new Set<(p: { id: string }) => void>()
  const connected = new Set<() => void>()
  const seen = new Set<() => void>()
  const asked: unknown[] = []
  const lost: { text: string; why: string }[] = []
  const state = { online: true }
  const sub = <T>(set: Set<T>, x: T): { dispose(): void } => { set.add(x); return { dispose: () => { set.delete(x) } } }
  wire({
    requests: { handle: (name: string, h: never) => { handlers.set(name, h); return { dispose() {} } }, onConnClosed: () => ({ dispose() {} }) },
    desks: { map: () => ({ desks: [{ id: 'd1', name: 'Obra', kind: 'queue', panes: [{ id: 'note:n1', type: 'note', title: 'plano.md', file }, { id: 'preview:i1', type: 'image-preview', title: 'Prévia: foto.png', file: join(dir, 'foto.png') }] }], drawer: [] }) },
    events: { emit: (_name: string, payload: { id: string }) => { if (state.online) for (const l of [...events]) l(payload) } },
  } as never)
  const files: NoteFiles = afarFiles({
    daemon: {
      request: async <T>(name: string, args?: unknown): Promise<T> => {
        asked.push([name, args])
        if (!state.online) throw new Error(NO_DAEMON)
        return await handlers.get(name)!(args, { client: 'remote' }) as T
      },
      onEvent: (_name, l) => sub(events, l as never),
      onConnected: l => sub(connected, l),
    },
    lost: (_address, text, why) => { lost.push({ text, why }) },
    onSeen: l => sub(seen, l),
  })
  return {
    files, asked, lost, state,
    /** The PC saved the file: written, and told. */
    pcSaves: async (text: string) => { writeFileSync(file, text); await handlers.get('saved')!({ path: file }, { client: 'app' }) },
    back: () => { state.online = true; for (const l of connected) l() },
    show: () => { for (const l of seen) l() },
  }
}

/** Real disk work is under way: the held timers go on with the real time, some 10 ms a turn (a file read at every turn would be in the way of its own rename). */
async function turn(): Promise<void> {
  const from = Date.now()
  while (Date.now() - from < 10) await new Promise(r => setImmediate(r))
  mock.timers.tick(Date.now() - from)
}
async function until(what: string, ok: () => boolean): Promise<void> {
  const end = Date.now() + 10_000
  while (!ok()) { if (Date.now() > end) throw new Error(`timed out: ${what}`); await turn() }
}
const settle = async (): Promise<void> => { for (let i = 0; i < 12; i++) await turn() }
const disk = (): string => readFileSync(file, 'utf8')

async function openNote(): Promise<Note> {
  const n = rig.build(afarFile('note:n1', 'plano.md'))
  far.files.onChanged(address => { if (address === n.path) void n.onExternalChange() })
  await until('the note to open', () => n.isReady && !!n.md)
  return n
}
async function typed(n: Note, text: string): Promise<void> { typeIn(n, text); mock.timers.tick(400); await settle() }

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  said = []
  for (const k of ['error', 'warn', 'log'] as const) mock.method(console, k, (...a: unknown[]) => { said.push(a.map(String).join(' ')) })
  dir = mkdtempSync(join(tmpdir(), 'tether-afar-note-'))
  file = join(dir, 'plano.md')
  writeFileSync(file, FIRST)
  far = device()
  rig = new Rig()
  Object.assign(rig.host, { io: far.files.io })
})
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll(); rmSync(dir, { recursive: true, force: true }) })

describe('a note away from the PC, by its pane', () => {
  test('it opens with the text of the PC and says its name, never a path', async () => {
    const n = await openNote()
    assert.equal(n.text, FIRST)
    const strip = n.strip.snapshot()
    assert.deepEqual([strip.name, strip.folder], ['plano.md', ''])
    assert.deepEqual(far.asked[0], ['read', { paneId: 'note:n1' }])
  })

  test('typing is saved to the file after the pause, once', async () => {
    const n = await openNote()
    typeIn(n, `${FIRST}- [ ] R`)
    typeIn(n, `${FIRST}- [ ] Rolo`)
    await settle()
    assert.equal(disk(), FIRST, 'the pause is waited')
    mock.timers.tick(400)
    await until('the file to change', () => disk() !== FIRST && !n.dirty)
    await settle()
    assert.equal(disk(), `${FIRST}- [ ] Rolo`)
    assert.equal(n.dirty, false)
    assert.equal(far.asked.filter(a => (a as unknown[])[0] === 'write').length, 1)
  })

  test('what is typed while a save is on its way is saved after it', async () => {
    const n = await openNote()
    typeIn(n, 'one')
    mock.timers.tick(400)
    typeIn(n, 'one two')
    await settle()
    mock.timers.tick(400)
    await until('both', () => disk() === 'one two' && !n.dirty)
    await settle()
    assert.deepEqual([n.text, n.dirty, rig.questions.length], ['one two', false, 0])
  })

  test('a save of the PC appears here when nothing is pending', async () => {
    const n = await openNote()
    await far.pcSaves('from the PC')
    await until('the text of the PC', () => n.text === 'from the PC')
    assert.deepEqual([n.dirty, rig.questions.length], [false, 0])
    await typed(n, 'from the PC, and here')
    await until('the save', () => disk() === 'from the PC, and here')
  })

  test('with both changed the PC\'s question is asked and nothing is written until she chooses; keep writes hers', async () => {
    const n = await openNote()
    typeIn(n, 'mine')
    await far.pcSaves('theirs')
    await until('the question', () => rig.questions.length === 1)
    await typed(n, 'mine, more')
    assert.deepEqual([disk(), n.text, n.dirty], ['theirs', 'mine, more', true])
    rig.questions[0]!.open('keep')
    await settle()
    mock.timers.tick(400)
    await until('hers', () => disk() === 'mine, more')
  })

  test('reload takes the PC\'s text', async () => {
    const n = await openNote()
    typeIn(n, 'mine')
    await far.pcSaves('theirs')
    await until('the question', () => rig.questions.length === 1)
    rig.questions[0]!.open('reload' as Choice)
    await until('theirs', () => n.text === 'theirs')
    assert.equal(disk(), 'theirs')
  })

  test('a change nobody told (another program) is never written over: the save finds it and asks', async () => {
    const n = await openNote()
    writeFileSync(file, 'another program')
    await typed(n, 'mine')
    await until('the question', () => rig.questions.length === 1)
    assert.deepEqual([disk(), n.text], ['another program', 'mine'])
  })

  test('a change between the read and the write of a save is refused by the PC, and asked', async () => {
    const n = await openNote()
    const { write } = far.files.io
    far.files.io.write = (a, text) => { far.files.io.write = write; writeFileSync(file, 'in between'); return write(a, text) }
    await typed(n, 'mine')
    assert.deepEqual([disk(), n.text, n.dirty], ['in between', 'mine', true])
    await until('the question', () => rig.questions.length === 1)
    assert.equal(disk(), 'in between')
  })

  test('with no connection the text stays, the note says so, and it is saved when the connection is back', async () => {
    const n = await openNote()
    far.state.online = false
    await typed(n, 'typed offline')
    assert.deepEqual([disk(), n.text, n.dirty], [FIRST, 'typed offline', true])
    assert.ok(shownTexts(n).some(t => t.includes('Sem conexão com o computador')), JSON.stringify(shownTexts(n)))
    far.back()
    await until('the save', () => disk() === 'typed offline')
  })

  test('what changed while the page was away or out of sight is read when it is back', async () => {
    const n = await openNote()
    writeFileSync(file, 'while away')
    far.back()
    await until('read on the connection', () => n.text === 'while away')
    writeFileSync(file, 'out of sight')
    far.show()
    await until('read when shown', () => n.text === 'out of sight')
  })

  test('a closed note sends its last text; one that could not be sent is told with the text', async () => {
    const n = await openNote()
    typeIn(n, 'last words')
    n.flush()
    await until('the last text', () => disk() === 'last words')
    const other = await openNote()
    typeIn(other, 'never arrived')
    far.state.online = false
    other.flush()
    await until('told', () => far.lost.length === 1)
    assert.deepEqual(far.lost, [{ text: 'never arrived', why: 'Sem conexão com o computador.' }])
  })

  test('a file that is gone is not offered as an empty note', async () => {
    unlinkSync(file)
    const r = await far.files.io.read(afarFile('note:n1', 'plano.md'))
    assert.deepEqual(r, { ok: false, missing: false, message: 'O arquivo não existe mais no computador.' })
  })

  test('a byte-order mark of the file survives a save from here', async () => {
    writeFileSync(file, '\uFEFFcom marca')
    const a = afarFile('note:n1', 'plano.md')
    const r = await far.files.io.read(a)
    assert.ok(r.ok)
    assert.equal((await far.files.io.write(a, `${r.text}!`)).ok, true)
    assert.equal(disk(), '\uFEFFcom marca!')
  })

  test('an image comes as its bytes', async () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i)
    writeFileSync(join(dir, 'foto.png'), bytes)
    assert.deepEqual(await far.files.readImage(afarFile('preview:i1', 'foto.png')), { ok: true, bytes, size: 256 })
  })

  test('no path anywhere: asked, kept, shown or logged, with every failure on the way', async () => {
    const n = await openNote()
    await typed(n, 'a')
    typeIn(n, 'b')
    await far.pcSaves('c')
    await until('the question', () => rig.questions.length === 1)
    rig.questions[0]!.open('keep')
    await settle()
    far.state.online = false
    await typed(n, 'd')
    far.back()
    await until('the save', () => disk() === 'd' && !n.dirty)
    unlinkSync(file)
    await typed(n, 'e')
    // The disk's own error names the path: a folder where the file was.
    mkdirSync(file)
    const failed = await far.files.io.read(n.path)
    const tree = (e: { textContent: string; title: string; children: unknown[] }): string[] => [e.textContent, e.title, ...(e.children as never[]).flatMap(tree)]
    const all = JSON.stringify([far.asked, tree(n.element as never), n.snapshot(), n.lastError, failed, noteConflictSituation(n.path), said])
    assert.equal(failed.ok, false)
    for (const secret of ['tether-afar-note-', tmpdir(), 'AppData', ':\\\\']) assert.equal(all.includes(secret), false, `${secret} in ${all}`)
  })
})

describe('the files of the PC', () => {
  test('by path over main, and both a save and a change of another program are told to tetherd', async () => {
    const calls: unknown[] = []
    let changed: (path: string) => void = () => {}
    const ipc = { invoke: async (...a: unknown[]) => { calls.push(a); return { ok: a[2] !== 'refused', mtimeMs: 1 } }, send: (...a: unknown[]) => { calls.push(a) }, on: (_c: string, l: never) => { changed = l; return { dispose() {} } } }
    const pc = pcFiles(ipc as never, { request: async (...a: unknown[]) => { calls.push(a); throw new Error(NO_DAEMON) } } as never)
    await pc.io.write('C:\\a.md', 'x')
    await pc.io.write('C:\\a.md', 'refused')
    pc.io.flush('C:\\a.md', 'y')
    const heard: string[] = []
    pc.onChanged(p => { heard.push(p) })
    changed('C:\\b.md')
    assert.deepEqual(calls, [['write', 'C:\\a.md', 'x'], ['saved', { path: 'C:\\a.md' }], ['write', 'C:\\a.md', 'refused'], ['flush', 'C:\\a.md', 'y'], ['saved', { path: 'C:\\b.md' }]])
    assert.deepEqual(heard, ['C:\\b.md'])
  })
})

describe('leaving the page', () => {
  test('pending text is saved when the page is hidden, asked about when it is left, and sent when it goes for good', () => {
    const page = new EventTarget(), doc = Object.assign(new EventTarget(), { hidden: false })
    const did: string[] = []
    const note = { dirty: true, save: async () => { did.push('save') }, flush: () => { did.push('flush') } }
    const kept = keepOnLeaving({ notes: () => [note], page: page as never, doc: doc as never })
    doc.hidden = true
    doc.dispatchEvent(new Event('visibilitychange'))
    assert.deepEqual(did, ['save'])
    const leave = (): boolean => page.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    assert.equal(leave(), false, 'the browser asks')
    page.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }))
    assert.deepEqual(did, ['save', 'save'], 'a page kept in memory goes on saving')
    page.dispatchEvent(new Event('pagehide'))
    assert.deepEqual(did, ['save', 'save', 'flush'])
    note.dirty = false
    assert.equal(leave(), true, 'nothing pending: no question')
    kept.dispose()
    note.dirty = true
    assert.equal(leave(), true)
  })
})

describe('the panes of a file in the map', () => {
  const types = new Map([...CORE_PANE_LAYOUTS, afarPaneLayout, ...NOTE_PANE_LAYOUTS].map(t => [t.id, t]))
  const open = (pane: DeskMapPane) => paneOptionsOf(pane, { type: id => types.get(id) as never, hasSlot: () => false })

  test('a note, a markdown preview and an image open by the pane, under the name of the title', () => {
    const note = open({ id: 'note:n1', type: 'note', title: 'plano.md' })
    const address = noteParams(note.params)!.path
    assert.deepEqual([note.component, note.id, note.title, afarFilePane(address), shownFile(address), noteDirOf(address)], ['note', 'note:n1', 'plano.md', 'note:n1', 'plano.md', ''])
    const md = open({ id: 'preview:p1', type: 'md-preview', title: 'Prévia: plano.md' })
    assert.deepEqual([previewKindOf(md.params), shownFile(previewParams(md.params)!.path)], ['md', 'plano.md'])
    const image = open({ id: 'preview:i1', type: 'image-preview', title: 'Prévia: foto.png' })
    assert.deepEqual([previewKindOf(image.params), afarFilePane(previewParams(image.params)!.path), shownFile(previewParams(image.params)!.path)], ['image', 'preview:i1', 'foto.png'])
  })

  test('a pane opened so goes to another desk as it is', () => {
    for (const pane of [{ id: 'note:n1', type: 'note', title: 'plano.md' }, { id: 'preview:i1', type: 'image-preview', title: 'Prévia: foto.png' }]) {
      const o = open(pane)
      assert.deepEqual(types.get(pane.type)!.optionsOf({ id: o.id, title: o.title!, params: o.params as Record<string, unknown> }), o)
    }
  })

  test('an html preview keeps its place: it needs the PC\'s own page', () => {
    assert.equal(afarWhyOf(open({ id: 'preview:h1', type: 'html-preview', title: 'Prévia: a.html' }).params), 'pc')
  })
})
