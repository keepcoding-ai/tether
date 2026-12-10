// The accordion in a pad's frame (group-view-rules.ts, tab-strip.ts, main.ts): the rules without the DOM, and the choice
// of a pad's desk kept by GroupViews like a desk's.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GroupViews } from '../../app/renderer/group-views.ts'
import { readGroupViews, stripView, viewOwner } from '../../app/renderer/group-view-rules.ts'

test('the accordion holds with a board or a pad, never with neither', () => {
  for (const v of ['tabs', 'vertical', 'horizontal'] as const) {
    assert.equal(stripView(v, { board: true, pad: false }, false), v)
    assert.equal(stripView(v, { board: false, pad: true }, false), v)
    assert.equal(stripView(v, { board: false, pad: false }, false), 'tabs')
  }
})

test('only a board collapses: collapsed shows tabs with a board, a pad has no collapsed', () => {
  assert.equal(stripView('vertical', { board: true, pad: false }, true), 'tabs')
  assert.equal(stripView('horizontal', { board: false, pad: true }, true), 'horizontal')
})

test('the menu row has an owner with a pad host (and none for a strip without board or pad)', () => {
  const view = (): undefined => undefined
  assert.ok(viewOwner({ pad: { view } }))
  assert.ok(viewOwner({ board: { view } }))
  assert.equal(viewOwner({ pad: {} }), undefined)
  assert.equal(viewOwner({}), undefined)
})

/** A pad's desk stand-in: one frame, one group, a classList as GroupViews paints it. */
function padDesk(): GroupViews {
  const set = new Set<string>()
  const group = { id: '2', element: { classList: { contains: (c: string) => set.has(c), toggle: (c: string, on: boolean) => { if (on) set.add(c); else set.delete(c) } } } }
  return new GroupViews({ frames: () => [{ id: 'frame-1', dock: { groups: [group] } }], changed: () => {} })
}

test('a pad desk remembers the choice per group and restores it', () => {
  const a = padDesk()
  a.set('frame-1', '2', 'vertical')
  assert.equal(a.viewOf('frame-1', '2'), 'vertical')
  const saved = a.saved()
  assert.deepEqual(saved, { 'frame-1/2': 'vertical' })
  const b = padDesk()
  b.restore(readGroupViews(saved))
  assert.equal(b.viewOf('frame-1', '2'), 'vertical')
  b.set('frame-1', '2', 'tabs')
  assert.equal(b.saved(), undefined)
})
