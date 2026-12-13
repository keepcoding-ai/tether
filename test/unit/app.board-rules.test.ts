// Collapsing a board and the rail of a column (app/renderer/board-rules.ts): a collapsed board in a column gives its height
// away, a column all collapsed becomes a rail, never every column of a row, and a board alone keeps its size ("stuck").
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BOARD_RAIL_SIZE, BOARD_STRIP_SIZE, boardChanges, boardKey, boardLeaves, boardPlan, frameOfBoardKey, pillCount, pillDodge, pillMap, readCollapsedBoards, reopenSize, type BoardNode } from '../../app/renderer/board-rules.ts'

const leaf = (id: string): BoardNode => ({ leaf: id })
const col = (...ids: string[]): BoardNode => ({ orientation: 'VERTICAL', children: ids.map(leaf) })
/** Two columns: a, b above each other; c, d, e above each other (the prototype's desk). */
const DESK: BoardNode = { orientation: 'HORIZONTAL', children: [col('a', 'b'), col('c', 'd', 'e')] }

const modes = (root: BoardNode, collapsed: string[]): Record<string, string> =>
  Object.fromEntries([...boardPlan(root, new Set(collapsed))].map(([id, p]) => [id, p.stuck ? `${p.mode}!` : p.mode]))

test('the sizes are the strip and the rail with the card border and the gutter', () => {
  assert.equal(BOARD_STRIP_SIZE, 32 + 2 + 8)
  assert.equal(BOARD_RAIL_SIZE, 38 + 8)
})

test('nothing collapsed: every board open', () => {
  assert.deepEqual(modes(DESK, []), { a: 'open', b: 'open', c: 'open', d: 'open', e: 'open' })
})

test('a collapsed board in a column gives its height away; the others stay open', () => {
  assert.deepEqual(modes(DESK, ['d']), { a: 'open', b: 'open', c: 'open', d: 'collapsed', e: 'open' })
})

test('a column all collapsed becomes a rail', () => {
  assert.deepEqual(modes(DESK, ['c', 'd', 'e']), { a: 'open', b: 'open', c: 'rail', d: 'rail', e: 'rail' })
})

test('never every column a rail: then none is, and the boards are collapsed in their columns', () => {
  assert.deepEqual(modes(DESK, ['a', 'b', 'c', 'd', 'e']), { a: 'collapsed', b: 'collapsed', c: 'collapsed', d: 'collapsed', e: 'collapsed' })
})

test('a board alone in its column is a column: collapsed it becomes a rail', () => {
  const row: BoardNode = { orientation: 'HORIZONTAL', children: [leaf('a'), col('b', 'c')] }
  assert.deepEqual(modes(row, ['a']), { a: 'rail', b: 'open', c: 'open' })
  // Every column of the row collapsed: the lone board cannot give its height away (stuck), the column's boards can.
  assert.deepEqual(modes(row, ['a', 'b', 'c']), { a: 'collapsed!', b: 'collapsed', c: 'collapsed' })
})

test('a board alone in its grid is stuck: it keeps its size and draws only its strip', () => {
  assert.deepEqual(modes(leaf('a'), ['a']), { a: 'collapsed!' })
  assert.deepEqual(modes({ orientation: 'HORIZONTAL', children: [leaf('a')] }, ['a']), { a: 'collapsed!' })
})

test('a column with a nested row is never a rail, even with its own boards collapsed', () => {
  const nested: BoardNode = { orientation: 'HORIZONTAL', children: [{ orientation: 'VERTICAL', children: [leaf('a'), { orientation: 'HORIZONTAL', children: [leaf('b'), leaf('c')] }] }, leaf('d')] }
  assert.deepEqual(modes(nested, ['a']), { a: 'collapsed', b: 'open', c: 'open', d: 'open' })
  // The nested row is a row of its own: b alone collapsed becomes its rail.
  assert.deepEqual(modes(nested, ['b']), { a: 'open', b: 'rail', c: 'open', d: 'open' })
})

test('a root stacked vertically: collapsed boards give their height away, no rail', () => {
  assert.deepEqual(modes(col('a', 'b'), ['a', 'b']), { a: 'collapsed', b: 'collapsed' })
})

test('unknown ids are ignored; every leaf has a place', () => {
  assert.deepEqual(modes(DESK, ['zz']), { a: 'open', b: 'open', c: 'open', d: 'open', e: 'open' })
  assert.deepEqual(boardLeaves(DESK), ['a', 'b', 'c', 'd', 'e'])
})

test('changes: only the boards whose place differs, new ones included', () => {
  const before = boardPlan(DESK, new Set(['c', 'd']))
  const after = boardPlan(DESK, new Set(['c', 'd', 'e']))
  assert.deepEqual(boardChanges(before, after), ['c', 'd', 'e'])
  assert.deepEqual(boardChanges(after, after), [])
  assert.deepEqual(boardChanges(new Map(), boardPlan(leaf('x'), new Set())), ['x'])
})

test('board keys: frame and group, read back with tolerance', () => {
  assert.equal(boardKey('frame-2', '3'), 'frame-2/3')
  assert.equal(frameOfBoardKey('frame-2/3'), 'frame-2')
  assert.equal(frameOfBoardKey('nokey'), undefined)
  assert.deepEqual(readCollapsedBoards(['frame-1/1', 'frame-1/1', 7, 'bad', 'frame-2/', '/1', 'frame-3/2']), ['frame-1/1', 'frame-3/2'])
  assert.deepEqual(readCollapsedBoards(undefined), [])
  assert.deepEqual(readCollapsedBoards({ a: 1 }), [])
})

test('reopening: the size before collapsing, else an even share of the parent', () => {
  assert.equal(reopenSize(300, 900, 3), 300)
  assert.equal(reopenSize(undefined, 900, 3), 300)
  assert.equal(reopenSize(20, 900, 2), 450, 'a size no bigger than the strip is no size to go back to')
  assert.equal(reopenSize(1200, 900, 2), 450, 'nor one the parent no longer has')
  assert.equal(reopenSize(undefined, 50, 4), BOARD_STRIP_SIZE)
})

test('the builder pill maps each board as seen into its box, never thinner than 2 px', () => {
  const desk = { x: 100, y: 50, width: 1000, height: 600 }
  const map = pillMap(desk, [
    { x: 100, y: 50, width: 500, height: 600 }, // the left column
    { x: 600, y: 50, width: 500, height: 558 }, // the right one, open
    { x: 600, y: 608, width: 500, height: 42 }, // under it, collapsed to its strip
    { x: 1080, y: 50, width: 4, height: 600 }, // a sliver
  ], { width: 100, height: 60 })
  assert.deepEqual(map[0], { x: 0, y: 0, width: 50, height: 60 })
  assert.deepEqual(map[1], { x: 50, y: 0, width: 50, height: 56 })
  assert.deepEqual(map[2], { x: 50, y: 56, width: 50, height: 4 })
  assert.equal(map[3]!.width, 2)
  assert.deepEqual(pillMap({ x: 0, y: 0, width: 0, height: 0 }, [{ x: 0, y: 0, width: 10, height: 10 }], { width: 100, height: 60 })[0], { x: 0, y: 0, width: 2, height: 2 })
})

test('the builder pill counts boards and collapsed ones in Portuguese', () => {
  assert.equal(pillCount(1, 0), '1 quadro')
  assert.equal(pillCount(3, 0), '3 quadros')
  assert.equal(pillCount(3, 1), '3 quadros · 1 recolhido')
  assert.equal(pillCount(4, 2), '4 quadros · 2 recolhidos')
})

test('pillDodge: the pill steps down below a top "+" it would cover, and stays when none overlaps', () => {
  const pill = { x: 1000, y: 40, width: 250, height: 60 }
  assert.equal(pillDodge(pill, [], 6), 0)
  assert.equal(pillDodge(pill, [{ x: 700, y: 50, width: 20, height: 20 }], 6), 0)
  assert.equal(pillDodge(pill, [{ x: 0, y: 0, width: 0, height: 0 }], 6), 0)
  assert.equal(pillDodge(pill, [{ x: 1130, y: 50, width: 20, height: 20 }], 6), 36)
  assert.equal(pillDodge(pill, [{ x: 1130, y: 50, width: 20, height: 20 }, { x: 1240, y: 80, width: 20, height: 20 }], 6), 66)
})
