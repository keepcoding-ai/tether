// "Fulano está pensando…" (extensions/channels): who counts, how the chips fit their one line, and the board that reads the busy panes from the tree.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fitChips, stillSpoke, thinkingMembers } from '../../extensions/channels/renderer/thinking-rules.ts'
import { createBusyBoard } from '../../extensions/channels/renderer/busy-board.ts'

const m = (id: string, name: string, muted = false) => ({ id, name, muted })

test('who is at work: busy only, muted and already-spoke left out, in the members order, with the id', () => {
  const members = [m('1', 'Knot'), m('2', 'Clara'), m('3', 'Loom', true), m('4', 'Ink')]
  const busy = new Set(['1', '3', '4', '9'])
  assert.deepEqual(thinkingMembers(members, id => busy.has(id)), [m('1', 'Knot'), m('4', 'Ink')])
  assert.deepEqual(thinkingMembers(members, id => busy.has(id), new Set(['1'])), [m('4', 'Ink')])
  assert.deepEqual(thinkingMembers(members, () => false), [])
})

test('the chips in one line: the words go first, then the last chips, and the general stop always has its room', () => {
  const three = [{ full: 180, bare: 80 }, { full: 160, bare: 60 }, { full: 170, bare: 70 }]
  const parts = { gap: 6, more: 26, all: 24 }
  // 180 + 160 + 170 + 2 gaps + the general stop and its gap = 552.
  assert.deepEqual(fitChips(three, 552, parts), { words: true, shown: 3 })
  assert.deepEqual(fitChips(three, 551, parts), { words: false, shown: 3 })
  // 80 + 60 + 70 + 12 + 30 = 252.
  assert.deepEqual(fitChips(three, 252, parts), { words: false, shown: 3 })
  // 80 + 60 + 6 + (6 + 26) + 30 = 208.
  assert.deepEqual(fitChips(three, 251, parts), { words: false, shown: 2 })
  assert.deepEqual(fitChips(three, 208, parts), { words: false, shown: 2 })
  assert.deepEqual(fitChips(three, 207, parts), { words: false, shown: 1 })
  assert.deepEqual(fitChips(three, 10, parts), { words: false, shown: 1 }, 'one chip always stays')
  assert.deepEqual(fitChips(three, 522, { ...parts, all: 0 }), { words: true, shown: 3 }, 'no stops: their room is the chips\'')
})

test('one chip alone: whole, then the name, never "+N"', () => {
  const one = [{ full: 180, bare: 80 }]
  assert.deepEqual(fitChips(one, 180, { gap: 6, more: 0, all: 0 }), { words: true, shown: 1 })
  assert.deepEqual(fitChips(one, 100, { gap: 6, more: 0, all: 0 }), { words: false, shown: 1 })
  assert.deepEqual(fitChips(one, 40, { gap: 6, more: 0, all: 0 }), { words: false, shown: 1 })
})

test('who spoke is forgiven when its turn ends', () => {
  const busy = new Set(['1'])
  assert.deepEqual([...stillSpoke(new Set(['1', '2']), id => busy.has(id))], ['1'])
})

test('the board: reads the tree once per burst, tells only a real change, listens to the tree only while listened to', async () => {
  let reads = 0
  let panes: Array<{ id: string; busy?: true }> = []
  let treeListener: (() => void) | undefined
  let subs = 0
  const ui = {
    agents: { get: (id: string) => ({ paneId: `p-${id}` }) },
    desks: {
      tree: () => { reads++; return { desks: [{ panes }] } },
      onDidChangeTree: (l: () => void) => { subs++; treeListener = l; return { dispose: () => { treeListener = undefined } } },
    },
  }
  const board = createBusyBoard(ui as never, 5)
  assert.equal(subs, 0, 'nothing is heard before a view listens')
  let told = 0
  const sub = board.onDidChange(() => { told++ })
  assert.equal(subs, 1)
  assert.equal(board.is('a'), false)
  panes = [{ id: 'p-a', busy: true }]
  for (let i = 0; i < 20; i++) treeListener!()
  await new Promise(r => setTimeout(r, 30))
  assert.equal(reads, 2, 'one read at the start, one for the whole burst')
  assert.equal(told, 1)
  assert.equal(board.is('a'), true)
  treeListener!() // the tree changed but nobody's busy state did
  await new Promise(r => setTimeout(r, 30))
  assert.equal(told, 1)
  panes = []
  treeListener!()
  await new Promise(r => setTimeout(r, 30))
  assert.equal(told, 2)
  assert.equal(board.is('a'), false)
  sub.dispose()
  assert.equal(treeListener, undefined, 'the last listener leaves: the tree is not heard')
})
