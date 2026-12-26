// The same note and the same board changed on two machines while apart (#84): both versions are on both, under the same names.
import assert from 'node:assert/strict'
import { before, describe, test } from 'node:test'
import type { BoardRecord } from '../../extensions/boards/schema.ts'
import { SLOW } from './issues-homes.ts'
import { bareRemote } from './sync-homes.ts'
import { carry, plain, things, type ThingsHome } from './things-homes.ts'

describe('changed on both while apart', () => {
  const { root, home } = things()
  let a: ThingsHome
  let b: ThingsHome
  let board: string

  before(async () => {
    const remote = bareRemote(root())
    ;[a, b] = [home('a'), home('b')]
    a.put('viagem/Roteiro.md', 'o de antes\n')
    a.put('outra.md', 'ninguém muda\n')
    await Promise.all([a.start(), b.start()])
    board = (await a.board<{ board: BoardRecord }>('create', { name: 'Meu dia', filter: { text: 'antes' } })).board.id
    await a.settle()
    await a.connect(remote)
    await b.connect(remote)
    await b.settle()
    assert.deepEqual(b.here(), a.here())
    assert.equal((await b.boards())[0]!.filter.text, 'antes')
  }, SLOW)

  test('a note and the filter of a board: both texts and both filters on both machines, the names the same', SLOW, async () => {
    a.put('viagem/Roteiro.md', 'escrito em A\n')
    b.put('viagem/Roteiro.md', 'escrito em B, mais longo\n')
    await a.board('set', { id: board, filter: { text: 'de A' } })
    await b.board('set', { id: board, filter: { text: 'de B' } })
    await Promise.all([a.settle(), b.settle()])
    await a.sync()
    await b.sync()
    const { notes, boards } = await b.settle()
    assert.deepEqual([notes.counts.conflicts, boards.conflicts.length], [1, 1], 'she is told where it was joined')
    await carry(b, a)

    const [onA, onB] = [a.here(), b.here()]
    assert.deepEqual(onB, onA)
    assert.equal(Object.keys(onA).length, 3)
    const other = Object.keys(onA).find((n) => n.includes('outra versão'))!
    assert.match(other, /^viagem\/Roteiro \(outra versão, \d\d-\d\d \d\dh\d\d\)\.md$/)
    assert.deepEqual([a.text('viagem/Roteiro.md'), a.text(other)].sort(), ['escrito em A\n', 'escrito em B, mais longo\n'])
    assert.equal((await a.note('travel')).counts.conflicts, 1, 'the other machine knows they are two of one')

    const [boardsA, boardsB] = [await a.boards(), await b.boards()]
    assert.deepEqual(plain(boardsB), plain(boardsA))
    assert.deepEqual(boardsA.map((x) => x.name).sort(), ['Meu dia', 'Meu dia (outra versão)'])
    assert.deepEqual(boardsA.map((x) => x.filter.text).sort(), ['de A', 'de B'])
  })
})
