// The narrow window shows one way down the dockview splits and hides the others (narrow.css): the way to the board in front, or,
// on a desk with no board, the way to its empty state. Without it an empty desk is a blank screen.
import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { FakeElement, loadView } from './support/channel-dom.ts'

type WayToFront = (desk: unknown, board: FakeElement | undefined) => Set<FakeElement>
let wayToFront: WayToFront
before(async () => {
  Object.defineProperty(globalThis, 'matchMedia', { value: () => ({ matches: false, addEventListener() {} }), configurable: true })
  wayToFront = (await loadView<{ wayToFront: WayToFront }>('app/renderer/narrow.ts')).wayToFront
})

const inside = (parent: FakeElement, className: string): FakeElement => { const e = new FakeElement('div'); e.className = className; parent.append(e); return e }
/** A frame as dockview draws it: a split of the desk, the shell's own two, and the grid of the boards. */
function frameIn(desk: FakeElement): { element: FakeElement; splits: FakeElement[]; grid: FakeElement } {
  const outer = inside(desk, 'dv-view')
  const element = inside(outer, 'frame')
  const shell = inside(element, 'dv-view')
  const middle = inside(shell, 'dv-view')
  return { element, splits: [middle, shell, outer], grid: inside(middle, 'dv-grid-view dv-dockview') }
}

test('an empty desk: the way to the grid that holds its empty state, in the frame in front', () => {
  const element = new FakeElement('div')
  const one = frameIn(element), two = frameIn(element)
  for (const f of [one, two]) inside(f.grid, 'dv-watermark-container')
  const frames = new Map([['a', one], ['b', two]])
  assert.deepEqual([...wayToFront({ element, frames, activeFrame: two }, undefined)], two.splits)
  assert.deepEqual([...wayToFront({ element, frames, activeFrame: undefined }, undefined)], one.splits, 'no frame in front: the first')
})

test('a desk with a board: the way to the board, with its own split', () => {
  const element = new FakeElement('div')
  const f = frameIn(element)
  const split = inside(f.grid, 'dv-view')
  inside(f.grid, 'dv-view') // the board beside it
  assert.deepEqual([...wayToFront({ element, frames: new Map([['a', f]]), activeFrame: f }, inside(split, 'dv-groupview'))], [split, ...f.splits])
})

test('a desk with no frame yet has no way', () => {
  assert.equal(wayToFront({ element: new FakeElement('div'), frames: new Map(), activeFrame: undefined }, undefined).size, 0)
})
