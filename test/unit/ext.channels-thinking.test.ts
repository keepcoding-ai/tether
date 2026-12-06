// "Fulano está pensando…" (extensions/channels): the label, who counts, and the board that reads the busy panes from the tree.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stillSpoke, thinkingLabel, thinkingNames } from '../../extensions/channels/renderer/thinking-rules.ts'
import { createBusyBoard } from '../../extensions/channels/renderer/busy-board.ts'

const m = (id: string, name: string, muted = false) => ({ id, name, muted })

test('the label: one, two, three or more, none', () => {
  assert.equal(thinkingLabel([]), '')
  assert.equal(thinkingLabel(['Knot']), 'Knot está pensando…')
  assert.equal(thinkingLabel(['Knot', 'Clara']), 'Knot e Clara estão pensando…')
  assert.equal(thinkingLabel(['Knot', 'Clara', 'Loom']), '3 agentes estão pensando…')
  assert.equal(thinkingLabel(['a', 'b', 'c', 'd']), '4 agentes estão pensando…')
})

test('members to names: busy only, muted and already-spoke left out, in the members order', () => {
  const members = [m('1', 'Knot'), m('2', 'Clara'), m('3', 'Loom', true), m('4', 'Ink')]
  const busy = new Set(['1', '3', '4', '9'])
  assert.deepEqual(thinkingNames(members, id => busy.has(id)), ['Knot', 'Ink'])
  assert.deepEqual(thinkingNames(members, id => busy.has(id), new Set(['1'])), ['Ink'])
  assert.deepEqual(thinkingNames(members, () => false), [])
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
