// The setting turned off on one of two machines (#84): what is there stays, and nothing more goes or comes.
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { before, describe, test } from 'node:test'
import type { BoardRecord } from '../../extensions/boards/schema.ts'
import { QUIET_MS } from '../../extensions/note/daemon/travel.ts'
import { objectsOf, SLOW } from './issues-homes.ts'
import { bareRemote } from './sync-homes.ts'
import { filesIn, things, type ThingsHome } from './things-homes.ts'

describe('turned off on one machine', () => {
  const { root, home } = things()
  let remote: string
  let a: ThingsHome
  let b: ThingsHome
  let board: string

  before(async () => {
    remote = bareRemote(root())
    ;[a, b] = [home('a'), home('b')]
    a.put('uma.md', 'uma\n')
    a.put('pasta/duas.md', 'duas\n')
    await Promise.all([a.start(), b.start()])
    board = (await a.board<{ board: BoardRecord }>('create', { name: 'Fica', filter: { text: 'um' } })).board.id
    await a.settle()
    await a.connect(remote)
    await b.connect(remote)
    await b.settle()
    assert.deepEqual(b.here(), a.here())
  }, SLOW)

  test('its notes and boards stay as they are, and nothing it does goes, nor what the other does comes', SLOW, async () => {
    const [notes, boards] = [b.here(), await b.boards()]
    b.say({ travel: false })
    await b.knows('off')
    assert.deepEqual([b.here(), await b.boards()], [notes, boards])

    // The other one, that did not hear of it yet, goes on.
    a.put('uma.md', 'uma, mudada em A\n')
    await a.settle()
    await a.sync()

    const exchanged = [filesIn(b.synced('note')), filesIn(b.synced('boards'))]
    b.put('pasta/duas.md', 'MUDADA-DESLIGADA\n')
    b.put('nova.md', 'NOVA-DESLIGADA\n')
    await b.board('set', { id: board, name: 'QUADRO-DESLIGADO' })
    await b.note('travel-touched')
    await sleep(QUIET_MS + 1500)
    assert.deepEqual([filesIn(b.synced('note')), filesIn(b.synced('boards'))], exchanged)

    await b.sync()
    await b.note('travel-touched')
    await sleep(QUIET_MS + 1500)
    assert.deepEqual([b.text('uma.md'), b.text('pasta/duas.md'), b.text('nova.md')], ['uma\n', 'MUDADA-DESLIGADA\n', 'NOVA-DESLIGADA\n'])
    assert.deepEqual((await b.boards()).map((x) => x.name), ['QUADRO-DESLIGADO'])
    const objects = objectsOf(remote)
    assert.equal(objects.includes('uma, mudada em A'), true, 'the search finds what went')
    for (const mark of ['MUDADA-DESLIGADA', 'NOVA-DESLIGADA', 'QUADRO-DESLIGADO']) assert.equal(objects.includes(mark), false, mark)

    // The setting is hers, not of the machine: it goes with the settings, and there too everything stays.
    await a.sync()
    await a.knows('off')
    assert.deepEqual([a.text('uma.md'), a.text('pasta/duas.md'), Object.keys(a.here()).length], ['uma, mudada em A\n', 'duas\n', 2])
    assert.deepEqual((await a.boards()).map((x) => x.name), ['Fica'])
  })
})
