// A note that travels, in its tab (#84): the band over the text (two versions; why it stays), "guardar as duas" in the question of the
// editor, and the tabs that follow what tetherd says. The real NotePanel over the fake DOM (support/note-panel-rig.ts).
import { afterEach, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { covered, drain, pass, Rig, shownButton, shownTexts, typeIn, type Note } from './support/note-panel-rig.ts'
import { noteConflictSituation } from '../../extensions/note/situations.ts'
import { followTravel, type TravelClient } from '../../extensions/note/travel-client.ts'
import type { NotesTravel, VersionRef } from '../../extensions/note/travel-rules.ts'

let rig: Rig
beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }); mock.method(console, 'error', () => {}); rig = new Rig() })
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

const folder = (): string => rig.path.replace(/\\a\.md$/, '')
const at = (name: string, hash = 'h1'): VersionRef => ({ id: `id-${name}`, hash, name, path: `${folder()}\\${name}` })
const state = (o: Partial<NotesTravel> = {}): NotesTravel => ({ kind: 'notes', state: 'on', folder: folder(), elsewhere: false, held: [], conflicts: [], failed: [], counts: { held: 0, conflicts: 0, failed: 0 }, ...o })

/** The window's side over notes of the rig and a tetherd that answers `now`. */
function client(now: NotesTravel, notes: Note[]) {
  const asked: { name: string; args: unknown }[] = []
  const events = new Map<string, (p: unknown) => void>()
  const opened: unknown[] = []
  let settings = (_: { keys: string[] }): void => {}
  let connected = (): void => {}
  const c = { removed: false, state: now, answer: undefined as (() => NotesTravel) | undefined }
  const none = { dispose() {} }
  const ui = {
    daemon: {
      request: async (name: string, args?: unknown) => { asked.push({ name, args }); return name === 'travel-path' ? { removed: c.removed } : c.answer && name !== 'travel' ? c.answer() : c.state },
      onEvent: (name: string, l: (p: unknown) => void) => { events.set(name, l); return none }, onConnected: (l: () => void) => { connected = l; return none },
    },
    configuration: { onDidChange: (l: typeof settings) => { settings = l; return none } },
    openers: { open: async (path: string, o: unknown) => { opened.push([path, o]) } },
  }
  const besides: string[] = []
  const t: TravelClient = followTravel(ui as never, {
    notes: () => notes as never, noteByPath: (p) => notes.find((n) => n.path === p) as never, previewsOf: () => [],
    writeBeside: async (path, text) => { besides.push(text); return { ok: true, path: path.replace('.md', ' (outra versão, 26-12 14h02).md') } },
  })
  connected()
  return { c, t, asked, opened, besides, events, settings: (...keys: string[]) => settings({ keys }) }
}

describe('the band', () => {
  test('two versions: beside, and joined; it goes when tetherd says there is one', async () => {
    rig.disk.set(rig.path, 'um')
    const n = await rig.note()
    const other = at('a (outra versão, 26-12 14h02).md')
    const w = client(state({ conflicts: [{ note: at('a.md'), other }] }), [n])
    await drain()
    assert.equal(covered(n), false)
    assert.ok(shownTexts(n).includes('Esta nota mudou nas duas máquinas'))
    assert.ok(shownTexts(n).some((t) => t.includes('"a (outra versão, 26-12 14h02).md"')))
    shownButton(n, 'Ver lado a lado')!.click()
    await drain()
    assert.deepEqual(w.opened, [[other.path, { side: true, source: true, root: folder() }]])
    // With text still to be written, it is written before anything is taken away.
    typeIn(n, 'um e dois')
    w.c.answer = () => { assert.equal(rig.onDisk, 'um e dois'); return state() }
    shownButton(n, 'Já juntei: tirar a outra')!.click()
    assert.equal(shownButton(n, 'Já juntei: tirar a outra')!.disabled, true)
    await drain()
    await pass(1000)
    assert.deepEqual(w.asked.at(-1), { name: 'travel-merged', args: { stays: 'id-a.md', goes: other.id, seen: 'h1' } })
    assert.deepEqual(shownTexts(n).filter((t) => t.includes('versão') || t.includes('máquina')), [])
    assert.equal(shownButton(n, 'Ver lado a lado'), undefined)
  })

  test('the other version says it of the first; a refusal is said in the band, and the buttons work again', async () => {
    const other = at('a.md')
    rig.disk.set(rig.path, 'um')
    const n = await rig.note()
    const w = client(state({ conflicts: [{ note: at('b.md'), other }] }), [n])
    await drain()
    assert.ok(shownTexts(n).some((t) => t.includes('"b.md"')))
    // The look that refuses is told before the refusal, with the other one's new text.
    w.c.answer = () => {
      w.c.state = state({ conflicts: [{ note: at('b.md', 'h2'), other }] })
      w.events.get('travel')!({})
      throw new Error('As duas versões mudaram; olhe de novo.')
    }
    shownButton(n, 'Já juntei: tirar a outra')!.click()
    await drain()
    assert.ok(shownTexts(n).some((t) => t.startsWith('As duas versões mudaram; olhe de novo.')))
    assert.equal(shownButton(n, 'Já juntei: tirar a outra')!.disabled, false)
    w.c.answer = () => state()
    shownButton(n, 'Já juntei: tirar a outra')!.click()
    await drain()
    assert.deepEqual(w.asked.at(-1)!.args, { stays: 'id-a.md', goes: 'id-b.md', seen: 'h2' })
    assert.deepEqual(shownTexts(n).filter((t) => t.includes('vers')), [])
  })

  test('joined in the other version: its tab, and the one of the note, are of the one file with the joined text', async () => {
    const copy = `${folder()}\\a (outra versão).md`
    rig.disk.set(rig.path, 'um')
    rig.disk.set(copy, 'um e dois')
    const [first, second] = [await rig.note(), await rig.note(copy)]
    const w = client(state(), [first, second])
    await drain()
    rig.disk.delete(copy)
    rig.disk.set(rig.path, 'um e dois')
    w.events.get('travel-renamed')!({ from: copy, to: rig.path })
    await first.onExternalChange()
    await pass(3000)
    assert.deepEqual([first, second].map((n) => [n.path, n.text, n.dirty]), [[rig.path, 'um e dois', false], [rig.path, 'um e dois', false]])
    assert.deepEqual([rig.writes, rig.questions.length, rig.disk.has(copy)], [[], 0, false])
  })

  test('held: a doubtful one may go or stay; a sure one can only stay; answered, or with nothing travelling, no band', async () => {
    rig.disk.set(rig.path, 'um')
    const n = await rig.note()
    const held = (sure: boolean, asks = true) => state({ held: [{ ...at('a.md'), why: 'tem o que parece uma senha escrita por extenso', findings: [{ id: 'f1', kind: sure ? 'token' : 'senha-escrita', sure }], asks }] })
    const w = client(held(false), [n])
    await drain()
    assert.ok(shownTexts(n).some((t) => t.startsWith('Ela tem o que parece uma senha escrita por extenso, e o repositório')))
    shownButton(n, 'Não é segredo, levar')!.click()
    await drain()
    assert.deepEqual(w.asked.at(-1), { name: 'travel-held', args: { id: 'id-a.md', say: 'carry' } })
    const say = async (s: NotesTravel): Promise<(boolean)[]> => { w.c.state = s; w.events.get('travel')!({}); await drain(); return ['Não é segredo, levar', 'Fica só aqui'].map((l) => shownButton(n, l) !== undefined) }
    assert.deepEqual(await say(state()), [false, false])
    assert.deepEqual(await say(held(true)), [false, true])
    assert.deepEqual(await say(held(true, false)), [false, false])
    assert.deepEqual(await say({ ...held(false), state: 'ask' }), [false, false])
  })
})

describe('the tabs follow', () => {
  test('a file the mirror gave another name; her own rename and the setting are told', async () => {
    rig.disk.set(rig.path, 'um')
    const n = await rig.note()
    const w = client(state(), [n])
    await drain()
    const to = `${folder()}\\Plano.md`
    rig.disk.set(to, 'um')
    w.events.get('travel-renamed')!({ from: rig.path, to })
    assert.equal(n.path, to)
    w.t.renamed(to, `${folder()}\\Outro.md`)
    w.t.renamed('C:\\projeto\\x.md', 'C:\\projeto\\y.md')
    w.settings('ui.deskLine')
    w.settings('extensions.sync.travelNotes')
    await drain()
    assert.deepEqual(w.asked.map((a) => a.name), ['travel', 'travel-renamed', 'travel-look'])
  })

  test('not travelling: one request, no question changed, no rename told', async () => {
    const n = await rig.note()
    const w = client(state({ state: 'off' }), [n])
    await drain()
    w.t.renamed(rig.path, `${folder()}\\b.md`)
    assert.equal(w.t.has(rig.path), false)
    assert.deepEqual(w.asked.map((a) => a.name), ['travel'])
    assert.deepEqual(noteConflictSituation(rig.path).choices.map((c) => c.id), ['keep', 'reload'])
    assert.equal(noteConflictSituation(rig.path).defaultChoice, undefined)
  })
})

describe('a note that did not arrive', () => {
  const TITLE = 'Esta nota ainda não chegou da outra máquina'
  const waits = (n: Note): boolean => covered(n) && shownTexts(n).includes(TITLE)
  /** The window opens the layout before tetherd answers, or after. */
  const window = (now: NotesTravel, notes: Note[]) => { const w = client(now, notes); rig.awaits = (p) => w.t.awaits(p); return w }

  for (const name of ['a.md', 'a.txt']) test(`${name}: it says so, writes nothing, and reads itself when it arrives`, async () => {
    const notes: Note[] = []
    const w = window(state(), notes)
    await drain()
    const path = `${folder()}\\viagem\\${name}`
    const n = await rig.note(path)
    notes.push(n)
    assert.deepEqual([waits(n), n.isReady, n.dirty], [true, false, false])
    typeIn(n, 'nada')
    n.flush()
    await pass(3000)
    assert.deepEqual(rig.writes, [])
    w.events.get('travel')!({})
    await drain()
    assert.equal(waits(n), true)
    // Its folder may not have been there to be watched: what tetherd tells is enough.
    rig.disk.set(path, 'chegou')
    w.events.get('travel')!({})
    await drain()
    assert.deepEqual([covered(n), n.text, n.isReady, n.dirty, rig.writes], [false, 'chegou', true, false, []])
    typeIn(n, 'chegou e mudou')
    await pass(3000)
    assert.equal(rig.disk.get(path), 'chegou e mudou')
  })

  test('the watcher alone is enough too', async () => {
    rig.awaits = async (): Promise<'removed' | 'waiting'> => 'waiting'
    const n = await rig.note()
    assert.equal(waits(n), true)
    assert.deepEqual(rig.watched, [rig.path])
    await rig.outside(n, 'chegou')
    assert.deepEqual([covered(n), n.text, rig.watched.length], [false, 'chegou', 2])
  })

  test('opened before tetherd answers: the empty note becomes one that waits; one she wrote in stays hers', async () => {
    const [n, hers] = [await rig.note(), await rig.note(`${folder()}\\b.md`)]
    typeIn(hers, 'meu')
    window(state(), [n, hers])
    await drain()
    assert.deepEqual([waits(n), waits(hers), hers.text], [true, false, 'meu'])
    await rig.outside(n, 'chegou')
    assert.deepEqual([covered(n), n.text, n.md?.getText()], [false, 'chegou', 'chegou'])
  })

  test('it stops travelling: an empty note, as ever', async () => {
    const notes: Note[] = []
    const w = window(state(), notes)
    await drain()
    const n = await rig.note()
    notes.push(n)
    assert.equal(waits(n), true)
    w.c.state = state({ state: 'off' })
    w.settings('extensions.sync.travelNotes')
    await drain()
    assert.deepEqual([covered(n), n.isReady, n.text], [false, true, ''])
    typeIn(n, 'novo')
    await pass(3000)
    assert.equal(rig.onDisk, 'novo')
  })

  for (const removed of [false, true]) test(`"começar uma nota aqui" (${removed ? 'removed' : 'not arrived'}): an empty note, written when she types, and no card again`, async () => {
    const notes: Note[] = []
    const w = window(state(), notes)
    w.c.removed = removed
    await drain()
    const n = await rig.note()
    notes.push(n)
    assert.ok(covered(n))
    assert.equal(shownTexts(n)[0], removed ? 'Esta nota foi removida' : TITLE)
    assert.equal(removed && shownTexts(n).some((t) => t.includes('cheg')), false)
    shownButton(n, 'Começar uma nota aqui')!.click()
    await drain()
    w.events.get('travel')!({})
    await pass(3000)
    assert.deepEqual([covered(n), n.isReady, n.text, n.dirty, rig.writes], [false, true, '', false, []])
    typeIn(n, 'nova')
    await pass(3000)
    w.events.get('travel')!({})
    await drain()
    assert.deepEqual([rig.onDisk, covered(n), rig.questions.length], ['nova', false, 0])
  })

  test('begun and still empty when the note arrives: it is shown, with nothing written', async () => {
    const notes: Note[] = []
    const w = window(state(), notes)
    await drain()
    const n = await rig.note()
    notes.push(n)
    shownButton(n, 'Começar uma nota aqui')!.click()
    await drain()
    rig.disk.set(rig.path, 'chegou')
    w.events.get('travel')!({})
    await drain()
    assert.deepEqual([covered(n), n.text, n.dirty, rig.writes, rig.questions.length], [false, 'chegou', false, [], 0])
  })

  test('while it waits it is removed there: the card says so; it comes back: it reads itself', async () => {
    const notes: Note[] = []
    const w = window(state(), notes)
    await drain()
    const n = await rig.note()
    notes.push(n)
    w.c.removed = true
    w.events.get('travel')!({})
    await drain()
    assert.equal(shownTexts(n)[0], 'Esta nota foi removida')
    await rig.outside(n, 'voltou')
    assert.deepEqual([covered(n), n.text], [false, 'voltou'])
  })

  test('off, asked, another folder in the setting, a project, a file that does not travel: an empty note, as today', async () => {
    const cases: [NotesTravel, string][] = [
      [state({ state: 'off' }), `${folder()}\\1.md`], [state({ state: 'ask' }), `${folder()}\\2.md`], [state({ elsewhere: true }), `${folder()}\\3.md`],
      [state(), 'C:\\projeto\\.tether\\4.md'], [state(), `${folder()}\\.oculta\\5.md`],
    ]
    for (const [s, path] of cases) {
      const notes: Note[] = []
      window(s, notes)
      await drain()
      const n = await rig.note(path)
      notes.push(n)
      assert.deepEqual([path, covered(n), n.isReady, n.text], [path, false, true, ''])
    }
  })
})

describe('"guardar as duas"', () => {
  test('it is the first and the default of a note that travels', () => {
    const s = noteConflictSituation(rig.path, true)
    assert.deepEqual([s.choices[0]!.id, s.choices[0]!.tone, s.defaultChoice, s.choices.filter((c) => c.tone === 'safe').length], ['both', 'safe', 'both', 1])
  })

  test('the text of the editor becomes the other file, and the note shows what is on the disk', async () => {
    const n = await rig.conflict()
    await rig.answer('both')
    await pass(1000)
    assert.deepEqual(rig.besides, [{ path: rig.path, text: 'mine' }])
    assert.deepEqual([n.text, rig.onDisk, n.dirty, rig.writes.length], ['theirs', 'theirs', false, 0])
  })

  test('it could not be kept: nothing is decided, the text is still in the editor, and it is asked again', async () => {
    const n = await rig.conflict()
    rig.onBeside = async () => ({ ok: false, message: 'ENOSPC' })
    await rig.answer('both')
    assert.deepEqual([n.text, rig.onDisk, n.dirty], ['mine', 'theirs', true])
    assert.ok(shownTexts(n).some((t) => t.includes('ENOSPC')))
    rig.onBeside = undefined
    await pass(3000)
    assert.equal(rig.questions.length, 2)
    await rig.answer('both')
    assert.deepEqual([n.text, rig.besides.length], ['theirs', 1])
  })

  test('typed, or changed on the disk, while it is answered: asked about again, and nothing is lost', async () => {
    const n = await rig.conflict()
    rig.onBeside = async () => { typeIn(n, 'mine, more'); return { ok: true } }
    await rig.answer('both')
    assert.deepEqual([n.text, rig.onDisk, rig.questions.length], ['mine, more', 'theirs', 2])
    rig.onBeside = undefined
    rig.disk.set(rig.path, 'theirs, again')
    await rig.answer('both')
    assert.deepEqual([n.text, rig.besides.length, rig.questions.length], ['mine, more', 1, 3])
    await rig.answer('both')
    assert.deepEqual([n.text, rig.besides.map((b) => b.text)], ['theirs, again', ['mine', 'mine, more']])
  })
})
