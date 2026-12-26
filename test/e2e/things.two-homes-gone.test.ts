// Notes renamed, removed and gone all at once on one of two machines (#84), and a board removed.
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { before, describe, test } from 'node:test'
import type { BoardRecord } from '../../extensions/boards/schema.ts'
import { SLOW } from './issues-homes.ts'
import { bareRemote } from './sync-homes.ts'
import { carry, things, type ThingsHome } from './things-homes.ts'

describe('what leaves the folder of one machine', () => {
  const { root, home } = things()
  let a: ThingsHome
  let b: ThingsHome
  let board: string
  const LOST = Array.from({ length: 7 }, (_, i) => `n${i}.md`)

  before(async () => {
    const remote = bareRemote(root())
    ;[a, b] = [home('a'), home('b')]
    for (let i = 0; i < 12; i++) a.put(`n${i}.md`, `texto da nota ${i}.\n`)
    await Promise.all([a.start(), b.start()])
    board = (await a.board<{ board: BoardRecord }>('create', { name: 'Sai', filter: {} })).board.id
    await a.settle()
    await a.connect(remote)
    await b.connect(remote)
    await b.settle()
    assert.equal(Object.keys(b.here()).length, 12)
    assert.equal((await b.boards()).length, 1)
  }, SLOW)

  test('a rename and a removal arrive; what was removed is still on the disk of both', SLOW, async () => {
    a.move('n10.md', 'guardadas/Décima.md')
    a.take('n11.md')
    await a.board('remove', { id: board })
    await carry(a, b)
    assert.equal(Object.keys(a.here()).length, 11)
    assert.deepEqual(b.here(), a.here())
    assert.equal(b.text('guardadas/Décima.md'), 'texto da nota 10.\n')
    assert.equal(b.keeps('texto da nota 11.').away, true, 'moved aside where it was removed by the mirror')
    assert.equal(a.keeps('texto da nota 11.').synced, true, 'kept in what is exchanged where she removed it')
    for (const m of [a, b]) {
      assert.deepEqual(await m.boards(), [])
      assert.ok(readdirSync(join(m.home, 'boards', '.removed')).some((f) => f.startsWith(board)), m.name)
    }
  })

  test('more than half of the folder gone: nothing leaves the other machine until she answers', SLOW, async () => {
    const whole = b.here()
    for (const n of LOST) a.take(n)
    const { notes } = await a.settle()
    assert.deepEqual([notes.gone?.why, notes.gone?.count], ['many', LOST.length])
    await a.sync()
    await b.sync()
    await b.settle()
    assert.deepEqual(b.here(), whole)

    await a.note('travel-gone', { say: 'back' })
    assert.deepEqual(a.here(), whole, 'she wants them')

    for (const n of LOST) a.take(n)
    assert.equal((await a.settle()).notes.gone?.count, LOST.length)
    assert.equal((await a.note('travel-gone', { say: 'removed' })).gone, undefined)
    await carry(a, b)
    assert.equal(Object.keys(a.here()).length, 4)
    assert.deepEqual(b.here(), a.here(), 'she removed them')
    for (let i = 0; i < LOST.length; i++) assert.deepEqual([b.keeps(`texto da nota ${i}.`).away, a.keeps(`texto da nota ${i}.`).synced], [true, true], LOST[i])
  })
})
