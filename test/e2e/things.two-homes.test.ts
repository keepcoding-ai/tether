// The notes and the boards (#84) between two machines, before and after her "levar": the homes are things-homes.ts's.
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { existsSync } from 'node:fs'
import { before, describe, test } from 'node:test'
import type { TravelState } from '../../extensions/boards/daemon/travel.ts'
import { QUIET_MS } from '../../extensions/note/daemon/travel.ts'
import { objectsOf, pathsOf, SLOW } from './issues-homes.ts'
import { bareRemote } from './sync-homes.ts'
import { plain, things, type ThingsHome } from './things-homes.ts'

describe('the one setting on', () => {
  const { root, home } = things()
  let remote: string
  let a: ThingsHome
  let b: ThingsHome
  const ofA = {
    'solta.md': 'SÓ-DE-A: solta\n',
    'viagem/São João/Março, ação e coração.md': '\ufeff# Março\r\n\r\ncom BOM, CRLF e ✓, sem fim de linha',
    'viagem/vazia.md': '',
    'viagem/foto.png': Uint8Array.from({ length: 70_000 }, (_, i) => (i * 31 + (i >> 8)) % 256),
  }

  before(async () => {
    remote = bareRemote(root())
    a = home('a', { kinds: 'ask', desks: { 'desk-1': 'Obra', 'desk-2': 'Casa' } })
    b = home('b', { kinds: 'ask', desks: { 'desk-1': 'Casa', 'desk-7': 'Obra' } })
    await Promise.all([a.start(), b.start()])
  }, SLOW)

  test('the kinds not answered yet: nothing of the notes nor of the boards is written in what is exchanged, nor in the remote', SLOW, async () => {
    for (const [name, text] of Object.entries(ofA)) a.put(name, text)
    b.put('de b.md', 'SÓ-DE-B\n')
    await a.board('create', { name: 'QUADRO-DE-A', pinDesk: 'desk-1', view: 'list', filter: { text: 'cabo', desk: ['desk-2', 'here'], mom: ['doing'] } })
    await b.board('create', { name: 'QUADRO-DE-B', filter: { me: 'any' } })
    for (const m of [a, b]) {
      assert.equal((await m.note('travel-look')).state, 'ask')
      assert.equal((await m.board<TravelState>('travel')).kind, 'ask')
      await m.note('travel-touched')
    }
    await sleep(QUIET_MS + 1500)
    await a.connect(remote)
    await b.connect(remote)
    await a.sync()
    for (const m of [a, b]) for (const ext of ['note', 'boards'] as const) assert.equal(existsSync(m.synced(ext)), false, `${m.name}: ${ext}`)
    assert.ok(pathsOf(remote).length > 0, 'the cycles did send')
    assert.deepEqual(pathsOf(remote).filter((p) => /extensions\/(note|boards)\//.test(p)), [])
    const objects = objectsOf(remote)
    for (const mark of ['SÓ-DE-A', 'SÓ-DE-B', 'QUADRO-DE-A', 'QUADRO-DE-B']) assert.equal(objects.includes(mark), false, mark)
  })

  test('after "levar" in one of them: every note byte for byte and every board, with its desk by the name, in both', SLOW, async () => {
    a.say({ travelNotes: true, travelBoards: true })
    const s = await a.settle()
    assert.deepEqual([s.notes.state, s.notes.counts], ['on', { held: 0, conflicts: 0, failed: 0 }])
    await a.sync()
    await b.sync() // her answer comes with the settings
    await b.settle()
    await b.sync()
    await a.sync()
    await a.settle()

    const want = Object.fromEntries([...Object.entries(ofA), ['de b.md', 'SÓ-DE-B\n'] as const].map(([n, t]) => [n, Buffer.from(t as string).toString('base64')]))
    assert.deepEqual(a.here(), want)
    assert.deepEqual(b.here(), want)
    const [ofBoardsA, ofBoardsB] = [await a.boards(), await b.boards()]
    assert.deepEqual(ofBoardsA.map((x) => x.name).sort(), ['QUADRO-DE-A', 'QUADRO-DE-B'])
    const [onA, onB] = [ofBoardsA, ofBoardsB].map((all) => all.find((x) => x.name === 'QUADRO-DE-A')!)
    assert.deepEqual([onA!.pinDesk, onA!.filter.desk], ['desk-1', ['desk-2', 'here']])
    assert.deepEqual([onB!.pinDesk, onB!.filter.desk], ['desk-7', ['desk-1', 'here']])
    const noDesk = (all: typeof ofBoardsA) => plain(all).map((x) => ({ ...x, filter: { ...x.filter, desk: undefined } }))
    assert.deepEqual(noDesk(ofBoardsB), noDesk(ofBoardsA))
  })
})
