// The hold the Issues pad keeps on its drawing while a row is dragged (renderer/drag-hold.ts), with the document's events injected.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { dragHold, dragIssue, type DragEvents } from '../../extensions/issues/renderer/drag-hold.ts'

type Fn = (ev: Event) => void
function fakeDoc(): DragEvents & { fire(type: string, ev?: object): void; heard(): string[] } {
  const on = new Map<string, Set<Fn>>()
  return {
    addEventListener(type, fn) { (on.get(type) ?? on.set(type, new Set()).get(type)!).add(fn) },
    removeEventListener(type, fn) { on.get(type)?.delete(fn) },
    fire(type, ev = {}) { for (const fn of [...(on.get(type) ?? [])]) fn(ev as Event) },
    heard: () => [...on.entries()].filter(([, s]) => s.size > 0).map(([t]) => t).sort(),
  }
}
const rig = () => {
  const doc = fakeDoc()
  let released = 0
  const hold = dragHold(doc, () => { released++ })
  return { doc, hold, released: () => released }
}

describe('dragHold', () => {
  test('rests with no listener and holds from begin until the end, drawing once', () => {
    const r = rig()
    assert.deepEqual(r.doc.heard(), [])
    assert.equal(r.hold.active, false)
    r.hold.begin()
    assert.equal(r.hold.active, true)
    assert.deepEqual(r.doc.heard(), ['dragend', 'mousemove'])
    assert.equal(r.released(), 0)
    r.doc.fire('dragend')
    r.doc.fire('dragend')
    assert.equal(r.hold.active, false)
    assert.equal(r.released(), 1)
    assert.deepEqual(r.doc.heard(), [])
  })

  test('each way of ending lets go', () => {
    for (const [type, ev] of [['dragend', {}], ['mousemove', { buttons: 0 }]] as const) {
      const r = rig()
      r.hold.begin()
      r.doc.fire(type, ev)
      assert.equal(`${type} ${r.hold.active} ${r.released()}`, `${type} false 1`)
      assert.deepEqual(r.doc.heard(), [])
    }
  })

  test('a drop does not let go and draws nothing; the dragend after it lets go and draws once', () => {
    const r = rig()
    r.hold.begin()
    assert.equal(r.doc.heard().includes('drop'), false, 'no drop listener is ever added')
    r.doc.fire('drop')
    assert.equal(r.hold.active, true)
    assert.equal(r.released(), 0)
    r.doc.fire('dragend')
    assert.equal(r.hold.active, false)
    assert.equal(r.released(), 1)
  })

  test('a mouse move with a button pressed does not end it', () => {
    const r = rig()
    r.hold.begin()
    r.doc.fire('mousemove', { buttons: 1 })
    assert.equal(r.hold.active, true)
    assert.equal(r.released(), 0)
  })

  test('a second drag right after the first is held on its own', () => {
    const r = rig()
    r.hold.begin()
    r.doc.fire('dragend')
    r.hold.begin()
    assert.equal(r.hold.active, true)
    assert.deepEqual(r.doc.heard(), ['dragend', 'mousemove'])
    r.doc.fire('dragend')
    assert.equal(r.released(), 2)
  })

  test('a drag begun while another is on does not leave listeners twice nor draw twice', () => {
    const r = rig()
    r.hold.begin()
    r.hold.begin()
    r.doc.fire('dragend')
    assert.equal(r.released(), 1)
    assert.deepEqual(r.doc.heard(), [])
  })

  test('end lets go by hand and is a no-op at rest', () => {
    const r = rig()
    r.hold.end()
    assert.equal(r.released(), 0)
    r.hold.begin()
    r.hold.end()
    assert.equal(r.released(), 1)
    assert.equal(r.hold.active, false)
  })

  test('disposed in the middle: no listener left and nothing drawn', () => {
    const r = rig()
    r.hold.begin()
    r.hold.dispose()
    assert.equal(r.hold.active, false)
    assert.deepEqual(r.doc.heard(), [])
    r.doc.fire('dragend')
    assert.equal(r.released(), 0)
  })
})

describe('dragIssue', () => {
  const base = { element: true, field: false, link: false, id: 'i-1' }
  test('a row of an issue carries its id', () => {
    assert.equal(dragIssue(base), 'i-1')
  })
  test('a field, a link, a text selection or no row is not ours', () => {
    assert.equal(dragIssue({ ...base, field: true }), undefined)
    assert.equal(dragIssue({ ...base, link: true }), undefined)
    assert.equal(dragIssue({ ...base, element: false }), undefined)
    assert.equal(dragIssue({ ...base, id: undefined }), undefined)
    assert.equal(dragIssue({ ...base, id: '' }), undefined)
  })
})
