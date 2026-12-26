// The board's own order of the list (extensions/boards/order-rules.ts and the record's `order`): the pure rules of moving, entering,
// leaving and coming back, moving with rows hidden, the group boundary, the way back and its grouping by time, and the record
// (an old one without `order` loads; the order is kept once, whole, and a repeated id is refused).
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { BOARD_ID_RE } from '../../app/shared/tether-url.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { openBoardsStore } from '../../extensions/boards/daemon/store.ts'
import {
  ORDER_KEEP, RUN_MS, adoptSort, fullOrder, joinsRun, moveInOrder, orderItems, positionText, sameOrder, stepOf, trimOrder, unknownIds,
} from '../../extensions/boards/order-rules.ts'
import { ARGS, BoardError, readArgs, readBoard } from '../../extensions/boards/schema.ts'
import { removeAll } from './temp-homes.ts'

const s = (id: string, updated: string): { id: string; updated: string } => ({ id, updated })
const ids = (xs: readonly { id: string }[]): string[] => xs.map((x) => x.id)

describe('order rules: showing', () => {
  const items = [s('a', '2026-12-03'), s('b', '2026-12-02'), s('c', '2026-12-01'), s('d', '2026-12-04')]
  test('never placed: newest first, as the list was before', () => {
    assert.deepEqual(ids(orderItems(undefined, items)), ['d', 'a', 'b', 'c'])
    assert.deepEqual(ids(orderItems([], items)), ['d', 'a', 'b', 'c'])
  })
  test('placed: the order wins; what it does not know goes to the end, newest first', () => {
    assert.deepEqual(ids(orderItems(['c', 'b'], items)), ['c', 'b', 'd', 'a'])
  })
  test('one that leaves keeps its seat and, back, finds its place; ids that are not in the cut change nothing', () => {
    const order = ['a', 'x', 'b', 'c']
    assert.deepEqual(ids(orderItems(order, items.filter((i) => i.id !== 'b'))), ['a', 'c', 'd'])
    assert.deepEqual(ids(orderItems(order, items)), ['a', 'b', 'c', 'd'], 'back at its old place')
  })
  test('what enters goes to the end (the ones the order does not know), and only then is it "nova"', () => {
    const order = ['a', 'b', 'c']
    assert.deepEqual(unknownIds(order, ['a', 'b', 'c', 'd']), ['d'])
    assert.deepEqual(unknownIds(undefined, ['a', 'd']), [], 'never placed: nothing is new, the rows go newest first')
    assert.deepEqual(unknownIds([], ['a']), [])
  })
  test('fullOrder: the record then the loaded ids it does not know', () => {
    assert.deepEqual(fullOrder(['b', 'z'], ['a', 'b', 'c']), ['b', 'z', 'a', 'c'])
    assert.deepEqual(fullOrder(undefined, ['a', 'b']), ['a', 'b'])
  })
  test('sameOrder: content, with absent as empty', () => {
    assert.ok(sameOrder(undefined, []))
    assert.ok(sameOrder(['a', 'b'], ['a', 'b']))
    assert.ok(!sameOrder(['a', 'b'], ['b', 'a']))
  })
})

describe('order rules: moving', () => {
  const full = ['a', 'b', 'c', 'd', 'e']
  test('one step up and down; the edges give nothing', () => {
    assert.deepEqual(stepOf(full, 'c', 'up'), { before: 'b' })
    assert.deepEqual(stepOf(full, 'c', 'down'), { after: 'd' })
    assert.equal(stepOf(full, 'a', 'up'), undefined)
    assert.equal(stepOf(full, 'e', 'down'), undefined)
    assert.equal(stepOf(full, 'a', 'top'), undefined)
    assert.equal(stepOf(full, 'e', 'end'), undefined)
    assert.deepEqual(stepOf(full, 'c', 'top'), { top: true })
    assert.deepEqual(stepOf(full, 'c', 'end'), { end: true })
  })
  test('one, to the top, to the bottom', () => {
    assert.deepEqual(moveInOrder(full, ['c'], { before: 'b' }, full), ['a', 'c', 'b', 'd', 'e'])
    assert.deepEqual(moveInOrder(full, ['c'], { after: 'd' }, full), ['a', 'b', 'd', 'c', 'e'])
    assert.deepEqual(moveInOrder(full, ['d'], { top: true }, full), ['d', 'a', 'b', 'c', 'e'])
    assert.deepEqual(moveInOrder(full, ['b'], { end: true }, full), ['a', 'c', 'd', 'e', 'b'])
  })
  test('where it already is, nothing changes (no write)', () => {
    assert.equal(moveInOrder(full, ['a'], { top: true }, full), undefined)
    assert.equal(moveInOrder(full, ['e'], { end: true }, full), undefined)
    assert.equal(moveInOrder(full, ['b'], { after: 'a' }, full), undefined)
    assert.equal(moveInOrder(full, ['b'], { before: 'zz' }, full), undefined)
  })
  test('with a word typed: it lands next to the visible neighbour and the hidden ones keep their order', () => {
    const f = ['a', 'h1', 'b', 'h2', 'c', 'h3']
    const seen = ['a', 'b', 'c']
    assert.deepEqual(moveInOrder(f, ['c'], { before: 'b' }, seen), ['a', 'h1', 'c', 'b', 'h2', 'h3'])
    assert.deepEqual(moveInOrder(f, ['a'], { end: true }, seen), ['h1', 'b', 'h2', 'c', 'a', 'h3'])
    assert.deepEqual(moveInOrder(f, ['c'], { top: true }, seen), ['c', 'a', 'h1', 'b', 'h2', 'h3'])
    const out = moveInOrder(f, ['b'], { after: 'c' }, seen)!
    assert.deepEqual(out.filter((x) => x.startsWith('h')), ['h1', 'h2', 'h3'], 'hidden ones keep their order among themselves')
  })
  test('inside a group: top and end are the group\'s, and the rows of the others keep their seats', () => {
    const f = ['a', 'g1', 'b', 'g2', 'c']
    const group = ['a', 'b', 'c']
    assert.deepEqual(moveInOrder(f, ['c'], { top: true }, group), ['c', 'a', 'g1', 'b', 'g2'])
    assert.deepEqual(moveInOrder(f, ['a'], { end: true }, group), ['g1', 'b', 'g2', 'c', 'a'])
    // a row of two groups (two tags) moves in each by its own scope, and the order is one
    const two = moveInOrder(['x', 'a', 'y', 'b'], ['b'], { top: true }, ['a', 'b'])!
    assert.deepEqual(two, ['x', 'b', 'a', 'y'])
  })
  test('several together keep their order among themselves', () => {
    assert.deepEqual(moveInOrder(full, ['d', 'b'], { top: true }, full), ['b', 'd', 'a', 'c', 'e'])
    assert.deepEqual(moveInOrder(full, ['a', 'c'], { after: 'd' }, full), ['b', 'd', 'a', 'c', 'e'])
  })
  test('the pad\'s cases: all moved at the scope\'s top is nothing', () => {
    assert.equal(moveInOrder(['a', 'b'], ['a', 'b'], { top: true }, ['a', 'b']), undefined)
  })
})

describe('order rules: sort kept, trim, undo grouping, words', () => {
  test('adoptSort: the cut sits in the sorted order in the seats it had; out of the cut keep theirs', () => {
    assert.deepEqual(adoptSort(['a', 'x', 'b', 'c'], ['c', 'a', 'b']), ['c', 'x', 'a', 'b'])
    assert.equal(adoptSort(['a', 'b'], ['a', 'b']), undefined)
  })
  test('trimOrder drops only ids out of the cut, from the end, and only above the cap', () => {
    const o = ['a', 'o1', 'b', 'o2', 'c', 'o3']
    assert.deepEqual(trimOrder(o, new Set(['a', 'b', 'c']), 4), ['a', 'o1', 'b', 'c'])
    assert.deepEqual(trimOrder(o, new Set(['a', 'b', 'c']), 100), o)
    assert.deepEqual(trimOrder(o, new Set(o), 2), o, 'the loaded ones are never dropped')
    assert.equal(ORDER_KEEP < 2000, true)
  })
  test('presses of one run within 3 s are one act; another run, another key or a later press are not (a stamp compare, no timer)', () => {
    const last = { run: 'alt:a', at: 1000 }
    assert.ok(joinsRun(last, 'alt:a', 1000 + RUN_MS - 1))
    assert.ok(!joinsRun(last, 'alt:a', 1000 + RUN_MS))
    assert.ok(!joinsRun(last, 'alt:b', 1500))
    assert.ok(!joinsRun(last, undefined, 1500), 'a drag or a menu act is its own')
    assert.ok(!joinsRun(undefined, 'alt:a', 1500))
  })
  test('positionText', () => {
    assert.equal(positionText(['c', 'a', 'b'], ['c'], false), 'em primeiro')
    assert.equal(positionText(['a', 'b', 'c'], ['c'], false), 'no fim')
    assert.equal(positionText(['a', 'c', 'b', 'd'], ['c'], false), 'em 2º')
    assert.equal(positionText(['a', 'c', 'b', 'd'], ['c'], true), 'mudou de lugar')
  })
})

describe('the record keeps the order', () => {
  const homes: string[] = []
  after(() => removeAll(homes))

  test('a record from before has no order and loads; set keeps it whole, once, and the same one writes nothing', async () => {
    const h = await mkdtemp(join(tmpdir(), 'tether-boards-order-'))
    homes.push(h)
    const st = openBoardsStore({ io: fsIo, home: h })
    const b = await st.create({ name: 'A' })
    assert.match(b.id, BOARD_ID_RE)
    assert.equal(b.order, undefined)
    assert.doesNotThrow(() => readBoard(JSON.stringify(b), 'x.json'), 'a file without `order` is a good file')
    const c = await st.set(b.id, { order: ['i_1', 'i_2', 'i_3'] })
    assert.deepEqual(c.order, ['i_1', 'i_2', 'i_3'])
    assert.equal(c.rev, b.rev + 1, 'one write for the gesture')
    assert.equal((await st.set(b.id, { order: ['i_1', 'i_2', 'i_3'] })).rev, c.rev, 'the same order writes nothing')
    const d = await st.set(b.id, { view: 'list' })
    assert.deepEqual(d.order, c.order, 'another change of the board leaves the order')
    const e = await st.set(b.id, { order: [] })
    assert.deepEqual(e.order, [])
    const back = openBoardsStore({ io: fsIo, home: h })
    await back.ready
    assert.deepEqual(back.get(b.id)?.order, [])
  })

  test('the arguments: a list of ids without repeating; a repeated or empty id is refused in words', () => {
    assert.deepEqual(readArgs('set', { id: 'b_ab12cd3', order: ['x', 'y'] }).order, ['x', 'y'])
    assert.throws(() => readArgs('set', { id: 'b_ab12cd3', order: ['x', 'x'] }), (e: BoardError) => e.code === 'bad-arg')
    assert.throws(() => readArgs('set', { id: 'b_ab12cd3', order: [''] }), (e: BoardError) => e.code === 'bad-arg')
    assert.ok('order' in ARGS.set.shape)
  })

  test('the agents\' verb does not take `order` in this step', async () => {
    const { VERB_ARGS } = await import('../../extensions/boards/schema.ts')
    assert.ok(!('order' in VERB_ARGS.set.shape))
    assert.equal(VERB_ARGS.set.safeParse({ board: 'b_ab12cd3', order: ['x'] }).success, false)
  })
})
