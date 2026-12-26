// "Minhas notas" on two machines (#84): what goes and comes, names, removals and their lock, conflicts that become two notes, secrets
// that hold only their note, and what does not change while she did not say "levar". Over the real mirror and api.synced.
import assert from 'node:assert/strict'
import { mkdir, readdir, rename, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, mock, test } from 'node:test'
import { setMainExecutor } from '../../app/main/main-executor.ts'
import { prepareNote, writeNote } from '../../app/main/note-files.ts'
import { Executor } from '../../src/exec/executor.ts'
import { bandOf, type HeldKind } from '../../extensions/note/travel-rules.ts'
import { heldWords } from '../../extensions/note/daemon/held.ts'
import { travelSetting } from '../../extensions/note/daemon.ts'
import { QUIET_MS } from '../../extensions/note/daemon/travel.ts'
import { filesIn, Notas, QUIET, rest, sleep } from './note-travel-rig.ts'

const TOKEN = `ghp_${'a1B2'.repeat(9)}`
const there = (path: string): Promise<boolean> => stat(path).then(() => true, () => false)
const two = async (files: Record<string, string> = {}): Promise<[Notas, Notas]> => {
  const [a, b] = [new Notas('machine-a'), new Notas('machine-b')]
  for (const [name, text] of Object.entries(files)) await a.write(name, text)
  await rest(a, b)
  return [a, b]
}
const other = (name: string): RegExp => new RegExp(`^${name} \\(outra versão, \\d\\d-\\d\\d \\d\\dh\\d\\d\\)\\.md$`)

describe('while she did not say levar', () => {
  test('turned off during a pass: nothing more goes, nor comes, and on again it ends with nobody asked', async () => {
    const [a, b] = [new Notas('machine-a'), new Notas('machine-b')]
    const names = ['uma.md', 'duas.md', 'pasta/três.md']
    for (const n of names) await a.write(n, n)
    const offAt = (x: Notas, part: string): void => { x.onWrite = (_, path) => { if (path.includes(part)) { x.setting.state = 'off'; x.onWrite = undefined } } }
    offAt(a, '/note-local/base/')
    const s = await a.rest()
    assert.deepEqual([s.state, s.failed, a.logs, await a.m.synced.list('registros')], ['off', [], [], []])
    a.setting.state = 'on'
    assert.deepEqual((await a.rest()).failed, [])

    await b.write('de b.md', 'b')
    await b.m.arrive(a.m)
    offAt(b, '/notas/')
    await b.rest()
    assert.equal(Object.keys(await b.all()).length, 2, 'its own, and the one that was being written')
    b.setting.state = 'on'
    await rest(a, b)
    assert.deepEqual(await b.all(), await a.all())
    assert.equal(Object.keys(await a.all()).length, 4)
    const [x, y] = [await a.t.state(), await b.t.state()]
    assert.deepEqual([x.conflicts, x.failed, x.gone, y.conflicts, y.failed, y.gone], [[], [], undefined, [], [], undefined])
    a.t.dispose(); b.t.dispose()
  })
  for (const state of ['off', 'ask'] as const) test(`${state}: nothing is written, and the folder is as it was`, async () => {
    const a = new Notas('machine-a')
    a.setting.state = state
    await a.write('Roteiro.md', 'um')
    await a.t.look()
    const s = await a.rest()
    assert.deepEqual([s.state, s.held, s.conflicts, s.total], [state, [], [], undefined])
    assert.equal((await a.t.state({ count: true })).total, state === 'ask' ? 1 : undefined)
    assert.deepEqual(await readdir(a.m.home), ['notas'])
    assert.deepEqual(a.wrote, [])
    await assert.rejects(a.t.gone('removed'), { code: 'bad-state' })
  })

  test('a folder that is not the usual one stays, and the state says which it is', async () => {
    const a = new Notas('machine-a')
    a.setting.elsewhere = true
    await a.write('Roteiro.md', 'um')
    const s = await a.rest()
    assert.deepEqual([s.state, s.elsewhere, s.folder], ['on', true, a.folder])
    assert.deepEqual(await readdir(a.m.home), ['notas'])
    const sync = { travel: true, travelNotes: true }
    assert.deepEqual(travelSetting({ sync, note: { personalFolder: 'D:/cofre' } }, a.folder).elsewhere, true)
    assert.deepEqual([undefined, '', '~/.tether/notes', a.folder].map((f) => travelSetting({ sync, note: { personalFolder: f } }, a.folder)), Array(4).fill({ state: 'on', folder: a.folder, elsewhere: false }))
  })
})

describe('what goes and comes', () => {
  test('a note an agent creates and writes with the tether goes as hers do: its name, its numbering, and a secret that holds it', async () => {
    const ex = new Executor({ mode: 'inline' })
    setMainExecutor(ex)
    try {
      const [a, b] = await two()
      const born = (n: Notas, title: string, text: string): Promise<{ path: string }> => prepareNote(undefined, { dir: n.folder, title, text })
      await born(a, 'Plano', 'de a')
      await born(a, 'Acesso', `o acesso é ${TOKEN}`)
      await born(b, 'Plano', 'de b')
      await rest(a, b)
      assert.deepEqual(Object.entries(await b.all()).sort(), [['Plano (2).md', 'de a'], ['Plano.md', 'de b']])
      assert.deepEqual((await a.t.state()).held.map((h) => [h.name, h.asks]), [['Acesso.md', true]])
      assert.equal(await a.read('Plano.md'), 'de a')
      assert.equal((await writeNote(join(a.folder, 'Plano.md'), 'de a, mais')).ok, true)
      await rest(a, b)
      assert.equal(await b.read('Plano (2).md'), 'de a, mais')
      // One more of that title takes a name that is free here, the arrived one's numbering included.
      const third = await born(a, 'Plano', 'outra')
      await rest(a, b)
      assert.equal(Object.values(await b.all()).filter((t) => t === 'outra').length, 1, third.path)
    } finally { setMainExecutor(undefined); await ex.close() }
  })

  test('texts in subfolders and pictures arrive byte for byte; what is hidden, temporary or litter does not go', async () => {
    const a = new Notas('machine-a')
    const b = new Notas('machine-b')
    const png = Uint8Array.from([0x89, 0x50, 0, 0, 1, 2, 3])
    await a.write('viagem/Roteiro.md', 'dia 1\r\nção\n')
    await a.write('viagem/foto.png', png)
    for (const n of ['.oculto.md', '.git/config', 'x.md.12.3.tmp', 'desktop.ini']) await a.write(n, 'x')
    const s = await a.rest()
    assert.equal(s.total, undefined)
    assert.equal((await a.t.state({ count: true })).total, 2)
    assert.ok(a.told.some((t) => t.sending?.total === 2) || a.told.length > 0)
    await rest(a, b)
    assert.deepEqual(Object.keys(await b.all()), ['viagem/Roteiro.md', 'viagem/foto.png'])
    assert.equal(await b.read('viagem/Roteiro.md'), 'dia 1\r\nção\n')
    const names = (await a.m.synced.list('registros')).map((f) => f.path.split('/').slice(2).join('/')).sort()
    assert.deepEqual(names, ['partes/conteudo.bin', 'partes/nome.json', 'partes/nome.json', 'partes/texto.md', 'registro.json', 'registro.json'])
  })

  test('an agent edits a file with its tab closed, on either side, and it reaches the other', async () => {
    const [a, b] = await two({ 'Roteiro.md': 'um' })
    await b.write('Roteiro.md', 'um, dois')
    await rest(a, b)
    assert.equal(await a.read('Roteiro.md'), 'um, dois')
    await a.write('Roteiro.md', 'um, dois, três')
    await a.write('Nova.md', 'nova')
    await rest(a, b)
    assert.deepEqual(await b.all(), { 'Nova.md': 'nova', 'Roteiro.md': 'um, dois, três' })
    assert.deepEqual((await a.t.state()).conflicts, [])
  })

  test('another name is the same note: found by the text, in a folder too, and told by the app when the text changed with it', async () => {
    const [a, b] = await two({ 'Roteiro.md': 'um', 'v/1.md': 'v1', 'v/2.md': 'v2' })
    const ids = async (): Promise<number> => (await a.m.synced.readdir('registros')).length
    await a.move('Roteiro.md', 'viagem/Plano.md')
    await a.move('v', 'w')
    await rest(a, b)
    assert.deepEqual(await b.all(), { 'viagem/Plano.md': 'um', 'w/1.md': 'v1', 'w/2.md': 'v2' })
    // Who waits for a file hears that some arrived.
    assert.equal(b.told.at(-1)?.brought, b.wrote.length)
    assert.deepEqual(b.wrote.filter((w) => w.from?.endsWith('Roteiro.md')).map((w) => w.path), [join(b.folder, 'viagem', 'Plano.md')])
    await a.move('viagem/Plano.md', 'Plano.md')
    await a.write('Plano.md', 'outro texto')
    a.t.renamed(join(a.folder, 'viagem', 'Plano.md'), join(a.folder, 'Plano.md'))
    await rest(a, b)
    assert.deepEqual(await b.all(), { 'Plano.md': 'outro texto', 'w/1.md': 'v1', 'w/2.md': 'v2' })
    assert.equal(await ids(), 3)
    // Only the letters.
    await a.move('Plano.md', 'plano.md')
    await rest(a, b)
    assert.deepEqual((await readdir(b.folder)).filter((n) => /plano/i.test(n)), ['plano.md'])
  })

  test('two notes with one name: the one that arrived is numbered here, and each goes on being itself', async () => {
    const a = new Notas('machine-a')
    const b = new Notas('machine-b')
    await a.write('2026-12-26-1402.md', 'de a')
    await b.write('2026-12-26-1402.md', 'de b')
    await rest(a, b)
    assert.deepEqual(await a.all(), { '2026-12-26-1402 (2).md': 'de b', '2026-12-26-1402.md': 'de a' })
    assert.deepEqual(await b.all(), { '2026-12-26-1402 (2).md': 'de a', '2026-12-26-1402.md': 'de b' })
    await a.write('2026-12-26-1402 (2).md', 'de b, escrito em a')
    await rest(a, b)
    assert.equal(await b.read('2026-12-26-1402.md'), 'de b, escrito em a')
  })

  test('the same folder copied by hand to more machines is one set of notes, whoever goes first; so is one whose map was lost', async () => {
    const files = { 'Roteiro.md': 'um', 'x/Lista.md': 'dois' }
    const [a, b] = [new Notas('machine-a'), new Notas('machine-b')]
    for (const n of [a, b]) for (const [k, v] of Object.entries(files)) await n.write(k, v)
    await rest(a, b)
    await a.write('Roteiro.md', 'um, mais')
    await rest(a, b)
    const c = new Notas('machine-c')
    await c.m.arrive(a.m)
    await c.write('Roteiro.md', 'um, mais')
    await c.rest()
    for (const n of [a, b, c]) assert.deepEqual(await n.all(), { 'Roteiro.md': 'um, mais', 'x/Lista.md': 'dois' })
    await rename(join(b.m.home, 'note-local'), join(b.m.home, 'perdida'))
    b.start()
    await rest(a, b)
    assert.deepEqual(await a.all(), { 'Roteiro.md': 'um, mais', 'x/Lista.md': 'dois' })
    assert.equal((await a.m.synced.readdir('registros')).length, 2)
  })
})

describe('removed', () => {
  test('it leaves the other machine to a folder that nothing deletes; written there meanwhile, it comes back', async () => {
    const [a, b] = await two({ 'Roteiro.md': 'um', 'Lista.md': 'dois' })
    await a.remove('Roteiro.md')
    await rest(a, b)
    assert.deepEqual(await b.all(), { 'Lista.md': 'dois' })
    assert.deepEqual(Object.values(await filesIn(join(b.m.home, 'note-local', 'removidas'))), ['um'])

    await a.remove('Lista.md')
    await a.rest()
    await b.write('Lista.md', 'dois, e mais')
    await b.rest()
    await rest(a, b)
    for (const n of [a, b]) assert.deepEqual(await n.all(), { 'Lista.md': 'dois, e mais' })
    assert.deepEqual((await a.t.state()).conflicts, [])
  })

  test('what is told of a file that is not there: removed here, removed on another machine, removed before this one ever had it, or neither', async () => {
    const [a, b] = await two({ 'Aqui.md': '1', 'La.md': '2', 'Fica.md': '3' })
    const said = async (n: Notas, ...names: string[]): Promise<boolean[]> => Promise.all(names.map((name) => n.t.removed(join(n.folder, name))))
    await a.remove('Aqui.md')
    assert.deepEqual(await said(a, 'Aqui.md'), [true], 'before the pass too')
    await b.remove('La.md')
    await b.write('v/Nunca.md', '4')
    await b.rest()
    await b.remove('v/Nunca.md')
    await b.rest()
    const told = a.told.length
    await rest(a, b)
    assert.ok(a.told.length > told)
    assert.deepEqual(await said(a, 'Aqui.md', 'La.md', 'v/nunca.md', 'Ninguem.md'), [true, true, true, false])
    // A new process, asked before its first pass.
    a.start()
    assert.deepEqual(await said(a, 'La.md', 'v/Nunca.md', 'Ninguem.md'), [true, true, false])
    // Another one of that name is on its way.
    await b.write('v/Nunca.md', 'de novo')
    await b.rest()
    await a.m.arrive(b.m)
    assert.deepEqual(await said(a, 'v/Nunca.md'), [false])
    a.setting = { state: 'off', elsewhere: false }
    assert.deepEqual(await said(a, 'La.md'), [false])
  })

  test('started again under the name of a removed one: it stays, there too, with the same text or another', async () => {
    const [a, b] = await two({ 'Um.md': 'texto', 'Dois.md': 'texto dois' })
    await b.write('Nunca.md', 'texto tres')
    await b.rest()
    for (const name of ['Um.md', 'Dois.md', 'Nunca.md']) await b.remove(name)
    await rest(a, b)
    assert.deepEqual(await a.all(), {})
    const again = { 'Dois.md': 'outro', 'Nunca.md': 'texto tres', 'Um.md': 'texto' }
    for (const [name, text] of Object.entries(again)) await a.write(name, text)
    await rest(a, b)
    for (const n of [a, b]) assert.deepEqual(await n.all(), again)
  })

  test('started here before the other machine\'s note of that name arrives: both stay, each with its text', async () => {
    const [a, b] = await two()
    await b.write('Plano.md', 'de b')
    await b.rest()
    await a.write('Plano.md', 'começada em a')
    await rest(a, b)
    assert.deepEqual(await a.all(), { 'Plano (2).md': 'de b', 'Plano.md': 'começada em a' })
    assert.deepEqual(await b.all(), { 'Plano (2).md': 'começada em a', 'Plano.md': 'de b' })
    assert.deepEqual((await a.t.state()).conflicts, [])
  })

  test('a file that comes back under its name is the same note', async () => {
    const [a, b] = await two({ 'Roteiro.md': 'um' })
    await a.remove('Roteiro.md')
    await rest(a, b)
    await a.write('Roteiro.md', 'um')
    await rest(a, b)
    assert.deepEqual(await b.all(), { 'Roteiro.md': 'um' })
    assert.equal((await a.m.synced.readdir('registros')).length, 1)
  })

  const many = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`${i}.md`, `nota ${i}`]))
  test('the folder disappears: nothing is removed anywhere, she is asked, and it all goes on when it is there again', async () => {
    const [a, b] = await two(many)
    await rename(a.folder, `${a.folder}-longe`)
    await rest(a, b)
    const s = await a.t.state()
    assert.deepEqual([s.gone?.why, s.gone?.count, (await b.t.state()).gone], ['folder', 9, undefined])
    assert.deepEqual(await b.all(), many)
    // Half of it is there again: the rest is still only asked about.
    await mkdir(a.folder)
    for (const i of [0, 1, 2, 3, 4, 5]) await rename(join(`${a.folder}-longe`, `${i}.md`), join(a.folder, `${i}.md`))
    await rest(a, b)
    assert.deepEqual([(await a.t.state()).gone?.why, (await a.t.state()).gone?.count], ['many', 3])
    assert.deepEqual(await b.all(), many)
    for (const i of [6, 7, 8]) await rename(join(`${a.folder}-longe`, `${i}.md`), join(a.folder, `${i}.md`))
    await rest(a, b)
    assert.equal((await a.t.state()).gone, undefined)
  })

  test('most of them gone at once: asked; "back" brings them, "removed" removes them', async () => {
    const [a, b] = await two(many)
    for (const i of [0, 1, 2, 3, 4, 5]) await a.remove(`${i}.md`)
    await rest(a, b)
    assert.deepEqual([(await a.t.state()).gone?.why, (await a.t.state()).gone?.names.length], ['many', 6])
    assert.deepEqual(await b.all(), many)
    a.start()
    await a.rest()
    assert.equal((await a.t.state()).gone?.count, 6)
    assert.equal((await a.t.gone('back')).gone, undefined)
    assert.deepEqual(await a.all(), many)
    for (const i of [0, 1, 2, 3, 4, 5]) await a.remove(`${i}.md`)
    await a.rest()
    await a.t.gone('removed')
    await rest(a, b)
    assert.deepEqual(Object.keys(await b.all()), ['6.md', '7.md', '8.md'])
  })

  test('the folder is away and she wants the notes: it is made again', async () => {
    const [a] = await two({ 'Roteiro.md': 'um' })
    await rename(a.folder, `${a.folder}-longe`)
    await a.rest()
    await a.t.gone('back')
    assert.deepEqual(await a.all(), { 'Roteiro.md': 'um' })
  })
})

describe('changed on both', () => {
  test('both become notes, the same on the two machines; joined, the other one leaves both', async () => {
    const [a, b] = await two({ 'v/Roteiro.md': 'um' })
    await a.write('v/Roteiro.md', 'de a')
    await b.write('v/Roteiro.md', 'de b')
    await rest(a, b)
    const all = await a.all()
    assert.deepEqual(await b.all(), all)
    const [copy, name] = Object.keys(all).sort()
    assert.equal(name, 'v/Roteiro.md')
    assert.match(copy!.slice(2), other('Roteiro'))
    assert.deepEqual(Object.values(all).sort(), ['de a', 'de b'])
    const same = (x: string, y: string): boolean => x === y
    for (const n of [a, b]) {
      const s = await n.t.state()
      assert.deepEqual(s.conflicts.map((c) => [c.note.name, c.other.name]), [[name, copy]])
      const [here, beside] = [bandOf(s, join(n.folder, 'v', 'Roteiro.md'), same), bandOf(s, s.conflicts[0]!.other.path, same)]
      assert.deepEqual([here?.kind, here?.kind === 'versions' && here.other.name, beside?.kind === 'versions' && beside.other.name], ['versions', copy, name])
    }
    const { note, other: o } = (await b.t.state()).conflicts[0]!
    await assert.rejects(b.t.merged(note.id, 'x', o.hash), { code: 'not-found' })
    await b.t.merged(note.id, o.id, o.hash)
    await rest(a, b)
    for (const n of [a, b]) { assert.deepEqual(Object.keys(await n.all()), ['v/Roteiro.md']); assert.deepEqual((await n.t.state()).conflicts, []) }
    assert.equal(Object.values(await filesIn(join(b.m.home, 'note-local', 'removidas'))).length, 1)
  })

  test('joined in the other version: it has the name of the note on both machines, and the first text is kept away', async () => {
    const [a, b] = await two({ 'v/Roteiro.md': 'um' })
    await a.write('v/Roteiro.md', 'de a')
    await b.write('v/Roteiro.md', 'de b')
    await rest(a, b)
    const { note, other: copy } = (await a.t.state()).conflicts[0]!
    const first = await a.read(note.name)
    await a.write(copy.name, 'de a e de b')
    a.wrote.length = 0
    const s = await a.t.merged(copy.id, note.id, note.hash)
    assert.deepEqual([await a.all(), s.conflicts], [{ 'v/Roteiro.md': 'de a e de b' }, []])
    assert.deepEqual(a.wrote[0], { path: note.path, from: copy.path })
    assert.deepEqual(Object.values(await filesIn(join(a.m.home, 'note-local', 'removidas'))), [first])
    await rest(a, b)
    for (const n of [a, b]) { assert.deepEqual(await n.all(), { 'v/Roteiro.md': 'de a e de b' }); assert.deepEqual((await n.t.state()).conflicts, []) }
    assert.ok(Object.values(await filesIn(join(b.m.home, 'note-local', 'antes'))).includes(first))
    // It is the same note as ever: written on either side, it arrives as itself.
    await b.write('v/Roteiro.md', 'mais')
    await rest(a, b)
    assert.deepEqual(await a.all(), { 'v/Roteiro.md': 'mais' })
  })

  test('the one to be taken away changed since she was shown it: refused in words, nothing moves, and the new look lets her', async () => {
    const [a, b] = await two({ 'Roteiro.md': 'um' })
    await a.write('Roteiro.md', 'de a')
    await b.write('Roteiro.md', 'de b')
    await rest(a, b)
    for (const back of [false, true]) {
      const pair = (await a.t.state()).conflicts[0]!
      const [stays, goes] = back ? [pair.note, pair.other] : [pair.other, pair.note]
      await a.write(goes.name, `outro texto ${back}`)
      await sleep(QUIET + 5)
      const before = await a.all()
      await assert.rejects(a.t.merged(stays.id, goes.id, goes.hash), (e: Error & { code: string }) => e.code === 'changed' && /mudou/.test(e.message))
      assert.deepEqual(await a.all(), before)
    }
    const { note, other: copy } = (await a.t.state()).conflicts[0]!
    await a.t.merged(copy.id, note.id, note.hash)
    await rest(a, b)
    for (const n of [a, b]) assert.deepEqual(await n.all(), { 'Roteiro.md': 'outro texto true' })
  })

  test('joined here while the other machine goes on writing the first: its text is not lost', async () => {
    const [a, b] = await two({ 'Roteiro.md': 'um' })
    await a.write('Roteiro.md', 'de a')
    await b.write('Roteiro.md', 'de b')
    await rest(a, b)
    const { note, other: copy } = (await a.t.state()).conflicts[0]!
    await b.write('Roteiro.md', 'b continua')
    await b.rest()
    await a.t.merged(copy.id, note.id, note.hash)
    const joined = await a.read('Roteiro.md')
    await rest(a, b)
    // Two other versions of the same minute have one name, which each disk may number.
    for (const n of [a, b]) {
      const all = await n.all()
      assert.deepEqual([all['Roteiro.md'], Object.values(all).sort()], [joined, [joined, 'b continua'].sort()])
    }
  })

  test('the editor saves every 300 ms while a version arrives: nothing written is lost, and one other version is made', async () => {
    const [a, b] = await two({ 'Roteiro.md': 'um' })
    await b.write('Roteiro.md', 'de b')
    await b.rest()
    let text = 'um'
    // The clock and the timers are the test's: a gap of the machine is no pause of hers. The real quiet, and 18 s of writing.
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
      a.start(QUIET_MS)
      a.clock = Date.now()
      const pass = async (ms: number): Promise<void> => { a.clock! += ms; mock.timers.tick(ms); await sleep(1) }
      for (let i = 0; i < 60; i++) {
        text += ` ${i}`
        await a.write('Roteiro.md', text)
        a.t.touched()
        if (i === 10) await a.m.arrive(b.m)
        await pass(300)
      }
      await pass(QUIET_MS - 301)
      assert.deepEqual(await a.all(), { 'Roteiro.md': text }, 'nothing is touched while she writes')
      await pass(1)
      let ended = false
      void a.t.settled().then(() => { ended = true })
      for (let i = 0; i < 5000 && !ended; i++) await pass(10)
    } finally { mock.timers.reset(); a.clock = undefined }
    assert.deepEqual(Object.values(await a.all()).sort(), ['de b', text].sort(), 'after the quiet')
    a.start()
    await rest(a, b)
    const all = await a.all()
    assert.deepEqual(await b.all(), all)
    assert.deepEqual(Object.values(all).sort(), ['de b', text].sort())
  })

  for (const when of ['the same pass', 'the next one'] as const) test(`saved twice between the other version and the write of the note (${when} tries again): one other version, with the last text`, async () => {
    const [a, b] = await two({ 'Roteiro.md': 'um' })
    await b.write('Roteiro.md', 'de b')
    await b.rest()
    await a.write('Roteiro.md', 'a, 1')
    await sleep(QUIET + 5)
    await a.m.arrive(b.m)
    const file = join(a.folder, 'Roteiro.md')
    let saves = 0
    a.onWrite = async (op, path) => {
      if (op !== 'writeBytes' || path !== file.replaceAll('\\', '/') || saves === 2) return
      await writeFile(file, `a, ${++saves + 1}`)
      // One written a moment ago is left for the next pass.
      const at = new Date(Date.now() + (when === 'the same pass' ? -60_000 : 0) + saves)
      await utimes(file, at, at)
    }
    await rest(a, b)
    assert.equal(saves, 2)
    const all = await a.all()
    assert.deepEqual(await b.all(), all)
    assert.deepEqual(Object.values(all).sort(), ['a, 3', 'de b'])
    assert.equal(all['Roteiro.md'], 'de b')
    const kept = Object.values(await filesIn(join(a.m.home, 'note-local', 'antes')))
    for (const text of ['a, 1', 'a, 2']) assert.ok(kept.includes(text), text)
  })

  test('written in by her, the other version of a try is hers: the next try makes another', async () => {
    const [a, b] = await two({ 'Roteiro.md': 'um' })
    await b.write('Roteiro.md', 'de b')
    await b.rest()
    await a.write('Roteiro.md', 'a, 1')
    await sleep(QUIET + 5)
    await a.m.arrive(b.m)
    const file = join(a.folder, 'Roteiro.md')
    let done = false
    a.onWrite = async (op, path) => {
      if (op !== 'writeBytes' || path !== file.replaceAll('\\', '/') || done) return
      done = true
      await writeFile(file, 'a, 2')
      const copy = Object.keys(await a.all()).find((n) => n !== 'Roteiro.md')!
      await writeFile(join(a.folder, copy), 'a, 1 e o que ela pôs')
    }
    await rest(a, b)
    assert.deepEqual(Object.values(await a.all()).sort(), ['a, 1 e o que ela pôs', 'a, 2', 'de b'])
    assert.deepEqual(await b.all(), await a.all())
  })

  test('somebody who never stops writing one file does not keep the others here', async () => {
    const [a, b] = await two({ 'Diario.md': 'x' })
    await a.write('Nota.md', 'vai')
    await sleep(QUIET + 5)
    let on = true
    const writer = (async () => { for (let i = 0; on; i++) { await a.write('Diario.md', `x ${i}`); await sleep(3) } })()
    // A pass that does not wait any more.
    const pass = a.t.look().then(() => sleep(QUIET * 4))
    await pass
    on = false
    await writer
    await rest(a, b)
    assert.deepEqual(Object.keys(await b.all()), ['Diario.md', 'Nota.md'])
    assert.deepEqual((await a.t.state()).conflicts, [])
  })

  test('"guardar as duas" in the editor: the two are told as a pair, there too', async () => {
    const [a, b] = await two({ 'Roteiro.md': 'um' })
    await a.write('Roteiro (outra versão, 26-12 14h02).md', 'do editor')
    a.t.both(join(a.folder, 'Roteiro.md'), join(a.folder, 'Roteiro (outra versão, 26-12 14h02).md'))
    await rest(a, b)
    for (const n of [a, b]) assert.deepEqual((await n.t.state()).conflicts.map((c) => [c.note.name, c.other.name]), [['Roteiro.md', 'Roteiro (outra versão, 26-12 14h02).md']])
  })
})

describe('secrets', () => {
  test('why it stays, in words of what the note has', () => {
    const words = (...kinds: HeldKind[]): string => heldWords(kinds.map((kind) => ({ id: kind, kind, sure: false })))
    assert.equal(words('chave-privada'), 'tem o que parece uma chave privada')
    assert.equal(words('senha-em-endereco', 'senha-em-endereco'), 'tem o que parece uma senha dentro de um endereço')
    assert.equal(words('token', 'nome-de-segredo', 'senha-escrita'), 'tem nome de arquivo de segredo e o que parece um token de acesso e uma senha escrita por extenso')
  })
  test('a note with one stays and the others go; a sure one never goes, a doubtful one after she says', async () => {
    const [a, b] = await two()
    await a.write('Acesso.md', `o acesso é ${TOKEN}`)
    await a.write('Casa.md', 'senha = abacate42')
    await a.write('Roteiro.md', 'um')
    await a.write('id_rsa.txt', 'x')
    await rest(a, b)
    assert.deepEqual(await b.all(), { 'Roteiro.md': 'um' })
    const s = await a.t.state()
    assert.deepEqual(s.held.map((h) => [h.name, h.asks, h.findings.map((f) => f.sure)]), [['Acesso.md', true, [true]], ['Casa.md', true, [false]], ['id_rsa.txt', true, [true]]])
    assert.equal(JSON.stringify([s, a.logs]).includes('abacate42') || JSON.stringify(s).includes(TOKEN), false)
    assert.deepEqual(s.held.map((h) => h.why), ['tem o que parece um token de acesso', 'tem o que parece uma senha escrita por extenso', 'tem nome de arquivo de segredo'])
    const [sure, maybe] = s.held
    await assert.rejects(a.t.held(sure!.id, 'carry'), { code: 'sure' })
    assert.deepEqual((await a.t.held(sure!.id, 'stay')).held.find((h) => h.id === sure!.id)?.asks, false)
    const after = await a.t.held(maybe!.id, 'carry')
    assert.deepEqual(after.held.map((h) => h.name).sort(), ['Acesso.md', 'id_rsa.txt'])
    // What she said holds while she goes on writing, and after a restart.
    a.start()
    await a.write('Casa.md', 'senha = abacate42\nmais uma linha')
    await rest(a, b)
    assert.deepEqual(await b.all(), { 'Casa.md': 'senha = abacate42\nmais uma linha', 'Roteiro.md': 'um' })
    assert.equal((await a.t.state()).held.find((h) => h.id === sure!.id)?.asks, false)
    await a.write('Acesso.md', 'o acesso está no cofre')
    await rest(a, b)
    assert.equal(await b.read('Acesso.md'), 'o acesso está no cofre')
  })
})

describe('cuts', () => {
  /** The `n`th write of `act` fails, with a new process after it; the two machines end the same, with these texts and no other. Says whether there was an `n`th. */
  async function cut(n: number, act: (a: Notas, b: Notas) => Promise<void>, texts: string[]): Promise<boolean> {
    const [a, b] = await two({ 'Roteiro.md': 'um', 'Lista.md': 'dois' })
    await act(a, b)
    await b.rest()
    let left = n
    const hit = (): void => { if (--left === 0) throw new Error('caiu') }
    await sleep(QUIET + 5)
    a.onWrite = hit
    const armed = (): void => { a.m.beforeWrite(() => { armed(); hit() }) }
    armed()
    await a.m.arrive(b.m)
    await a.rest()
    a.onWrite = undefined
    a.start()
    await rest(a, b)
    const all = await a.all()
    assert.deepEqual(await b.all(), all, `cut ${n}`)
    assert.deepEqual(Object.values(all).sort(), [...texts].sort(), `cut ${n}`)
    return left <= 0
  }
  /** The same for the join of two versions; what a cut left undone is asked for again, as she would. */
  async function cutJoin(n: number, into: 'note' | 'other'): Promise<boolean> {
    const [a, b] = await two({ 'Roteiro.md': 'um' })
    await a.write('Roteiro.md', 'de a')
    await b.write('Roteiro.md', 'de b')
    await rest(a, b)
    const join2 = async (): Promise<void> => {
      const p = (await a.t.state()).conflicts[0]
      if (p) await a.t.merged(p[into].id, p[into === 'note' ? 'other' : 'note'].id, p[into === 'note' ? 'other' : 'note'].hash)
    }
    const stays = await a.read((await a.t.state()).conflicts[0]![into].name)
    let left = n
    const hit = (): void => { if (--left === 0) throw new Error('caiu') }
    a.onWrite = hit
    const armed = (): void => { a.m.beforeWrite(() => { armed(); hit() }) }
    armed()
    await join2()
    a.onWrite = undefined
    a.start()
    await rest(a, b)
    await join2()
    await rest(a, b)
    for (const m of [a, b]) assert.deepEqual(await m.all(), { 'Roteiro.md': stays }, `cut ${n} ${m === a ? 'a' : 'b'}`)
    return left <= 0
  }
  /** Every write in its turn, a few homes at a time. Answers how many there were. */
  const cuts = (act: (a: Notas, b: Notas) => Promise<void>, texts: string[]): Promise<number> => inTurn((n) => cut(n, act, texts))
  async function inTurn(one: (n: number) => Promise<boolean>): Promise<number> {
    for (let n = 0; ; n += 8) {
      const done = await Promise.all(Array.from({ length: 8 }, (_, i) => one(n + i + 1)))
      if (done.includes(false)) return n + done.filter((d) => d).length
    }
  }
  test('a new note, another name, a removal', async () => {
    const n = await cuts(async (a) => { await a.write('Nova.md', 'nova'); await a.move('Roteiro.md', 'x/Plano.md'); await a.remove('Lista.md') }, ['nova', 'um'])
    assert.ok(n > 8, String(n))
  })
  test('what arrives: a new note, another name with another text, a removal', async () => {
    const n = await cuts(async (_, b) => { await b.write('Nova.md', 'nova'); await b.move('Roteiro.md', 'Plano.md'); b.t.renamed(join(b.folder, 'Roteiro.md'), join(b.folder, 'Plano.md')); await b.write('Plano.md', 'outro'); await b.remove('Lista.md') }, ['nova', 'outro'])
    assert.ok(n > 8, String(n))
  })
  for (const into of ['note', 'other'] as const) test(`two versions joined in ${into === 'note' ? 'the note' : 'the other one'}`, async () => {
    const n = await inTurn((i) => cutJoin(i, into))
    assert.ok(n > 5, String(n))
  })
  test('changed on both', async () => {
    const n = await cuts(async (a, b) => { await a.write('Roteiro.md', 'de a'); await b.write('Roteiro.md', 'de b') }, ['de a', 'de b', 'dois'])
    assert.ok(n > 5, String(n))
  })
})

test('a name from another machine never leaves the folder', async () => {
  const [a, b] = await two({ 'Roteiro.md': 'um' })
  const [id] = (await a.m.synced.readdir('registros')).map((d) => d.name)
  const named = JSON.parse(await a.m.synced.readText(`registros/${id}/partes/nome.json`)) as Record<string, unknown>
  await writeFile(join(a.m.folder, 'registros', id!, 'partes', 'nome.json'), JSON.stringify({ ...named, name: '../../fora: x.md' }))
  await b.m.arrive(a.m)
  await b.rest()
  assert.deepEqual(await b.all(), { '__/__/fora_ x.md': 'um' })
  assert.equal(await there(join(b.m.home, 'fora: x.md')), false)
})
