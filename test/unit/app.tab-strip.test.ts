// The pane tab strip: the overflow rules (app/renderer/tab-strip-rules.ts: fit, active stays, MRU pick) and the strip that
// measures (app/renderer/tab-strip.ts) on a simulated DOM. The widths are the test's: there is no layout here, so none of
// this proves styles.css; test/e2e/app.tab-gallery.test.ts measures it in the app.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { fitTabs, hiddenTabs, leastRecent, pickIndex, touchTab } from '../../app/renderer/tab-strip-rules.ts'
import { MORE, remeasureTabStrips, StripRig } from './support/tab-strip-rig.ts'

const order = ['a', 'b', 'c', 'd', 'e', 'f']
/** An oracle that fits up to `n` tabs. */
const upTo = (n: number) => (v: readonly string[]) => v.length <= n

describe('tab strip overflow', () => {
  test('everything fits: every tab, no "+N"', () => {
    const vis = fitTabs(order, 'a', new Map(), upTo(9))
    assert.deepEqual(vis, order)
    assert.deepEqual(hiddenTabs(order, vis), [])
  })

  test('does not fit: never-used tabs leave from the end, the active one stays', () => {
    assert.deepEqual(fitTabs(order, 'f', new Map([['f', 1]]), upTo(3)), ['a', 'b', 'f'])
    assert.deepEqual(hiddenTabs(order, ['a', 'b', 'f']), ['c', 'd', 'e'])
  })

  test('only the active tab when nothing else fits', () => {
    assert.deepEqual(fitTabs(order, 'd', new Map(), upTo(0)), ['d'])
  })

  test('the tab used longest ago leaves first', () => {
    const used = new Map([['a', 3], ['b', 1], ['c', 2]])
    assert.equal(leastRecent(order, ['a', 'b', 'c'], 'a', used), 'b')
    assert.deepEqual(fitTabs(['a', 'b', 'c'], 'a', used, upTo(2)), ['a', 'c'])
  })

  test('MRU pick: takes the place of the visible tab used longest ago; the others stay', () => {
    const used = new Map<string, number>([['a', 1], ['b', 2], ['c', 3]])
    const vis = fitTabs(order, 'c', used, upTo(3))
    assert.deepEqual(vis, ['a', 'b', 'c'])
    const idx = pickIndex(order, vis, 'e', 'c', used)
    assert.equal(idx, 0, 'goes where "a" was')
    // The host moves "e" there and activates it.
    const next = ['e', ...order.filter(id => id !== 'e')]
    touchTab(used, 'e')
    assert.deepEqual(fitTabs(next, 'e', used, upTo(3)), ['e', 'b', 'c'])
  })

  test('picking a visible tab moves nothing', () => {
    assert.equal(pickIndex(order, ['a', 'b'], 'a', 'b', new Map()), undefined)
  })

  test('touchTab stamps above every other', () => {
    const used = new Map([['a', 5]])
    touchTab(used, 'b')
    assert.equal(used.get('b'), 6)
  })
})

describe('tab strip on a simulated DOM (the widths are given, not laid out)', () => {
  test('everything fits: no "+N", nobody may shrink, and measuring again writes nothing', async () => {
    const s = await StripRig.open(400, 'a', [['a', 200, 112], ['b', 150, 112]])
    assert.deepEqual(s.shown, { a: 200, b: 150 })
    assert.deepEqual(s.strip.hiddenIds(), [])
    assert.deepEqual(s.mayShrink, [])
    assert.ok(s.sameSize() > 0, 'it did measure')
    assert.deepEqual(s.writes, [])
    s.close()
  })

  test('does not fit: a tab goes to the "+N" and the ones that stay keep their width', async () => {
    const s = await StripRig.open(400, 'a', [['a', 200, 112], ['b', 150, 112], ['c', 130, 112]])
    assert.deepEqual(s.shown, { a: 200, b: 150 })
    assert.deepEqual(s.strip.hiddenIds(), ['c'])
    assert.deepEqual(s.mayShrink, [])
    s.close()
  })

  test('only the active tab stays, and it fits: it has its whole width', async () => {
    const s = await StripRig.open(300, 'b', [['a', 200, 112], ['b', 250, 112]])
    assert.deepEqual(s.shown, { b: 250 })
    assert.deepEqual(s.strip.hiddenIds(), ['a'])
    s.close()
  })

  test('only the active tab stays, and it does not fit: it shrinks to the room, down to its least', async () => {
    const s = await StripRig.open(200, 'b', [['a', 200, 112], ['b', 300, 120]])
    assert.deepEqual(s.shown, { b: 200 - MORE })
    s.resize(100)
    assert.deepEqual(s.shown, { b: 120 }, 'never under its least: the strip cuts the rest')
    s.close()
  })

  test('the only tab of a strip shrinks too, and comes back with the room, with no write', async () => {
    const s = await StripRig.open(200, 'a', [['a', 300, 120]])
    assert.deepEqual(s.shown, { a: 200 })
    s.resize(400)
    assert.deepEqual(s.shown, { a: 300 })
    s.resize(200)
    assert.deepEqual(s.shown, { a: 200 })
    assert.deepEqual(s.writes, [])
    s.close()
  })

  test('with more room, but not enough for another tab: the squeezed one opens up first, the other stays in the "+N"', async () => {
    const s = await StripRig.open(200, 'a', [['a', 300, 120], ['b', 112, 112]])
    assert.deepEqual(s.shown, { a: 200 - MORE })
    s.reset()
    s.resize(380)
    assert.deepEqual(s.shown, { a: 300 }, 'a squeezed "a" would have made room for "b"')
    assert.ok(s.measured.length > 0)
    assert.deepEqual(s.measured.flat(), [], 'nobody could shrink while the strip measured')
    s.close()
  })

  test('with room for both, the other comes back and nobody may shrink', async () => {
    const s = await StripRig.open(200, 'a', [['a', 300, 120], ['b', 112, 112]])
    assert.deepEqual(s.mayShrink, ['a'])
    s.resize(412)
    assert.deepEqual(s.shown, { a: 300, b: 112 })
    assert.deepEqual(s.mayShrink, [])
    s.close()
  })

  test('changing the active tab: the new one takes the place and shrinks, the old one no longer may', async () => {
    const s = await StripRig.open(200, 'a', [['a', 300, 120], ['b', 280, 120]])
    assert.deepEqual([s.shown, s.mayShrink], [{ a: 200 - MORE }, ['a']])
    s.reset()
    s.activate('b')
    assert.deepEqual([s.shown, s.mayShrink], [{ b: 200 - MORE }, ['b']])
    assert.deepEqual(s.measured.flat(), [])
    s.close()
  })

  test('a squeezed tab that measures again ends as it was, and what it writes does not start another measure', async () => {
    const s = await StripRig.open(200, 'a', [['a', 300, 120], ['b', 112, 112]])
    assert.equal(s.sameSize(), 1, 'one measure, and no other after it')
    assert.deepEqual([s.shown, s.mayShrink], [{ a: 200 - MORE }, ['a']])
    assert.deepEqual(s.measured.flat(), [])
    s.close()
  })

  test('a tab that grows sends another to the "+N" instead of shrinking; when it gets smaller, the other returns', async () => {
    const s = await StripRig.open(400, 'a', [['a', 200, 112], ['b', 150, 112]])
    s.grow('a', 300)
    assert.deepEqual(s.shown, { a: 300 })
    s.grow('a', 200)
    assert.deepEqual(s.shown, { a: 200, b: 150 })
    s.close()
  })

  test('hibernated tabs take no room; the active one shows and, alone beside them, may shrink', async () => {
    const s = await StripRig.open(400, 'a', [['a', 300, 120], ['z', 300, 120]])
    s.asleep.add('z')
    s.sameSize()
    assert.deepEqual(s.shown, { a: 300 })
    assert.deepEqual(s.strip.hiddenIds(), [], 'the moon lists it, not the "+N"')
    s.resize(200)
    assert.deepEqual(s.shown, { a: 200 })
    s.asleep.delete('z')
    s.resize(700)
    assert.deepEqual([s.shown, s.mayShrink], [{ a: 300, z: 300 }, []])
    s.asleep.add('z')
    s.activate('z')
    assert.deepEqual(s.shown, { a: 300, z: 300 }, 'the active one shows, even hibernated')
    s.close()
  })

  test('a rule of the window that widens every tab (the × comes back) measures the open strips again, and no closed one', async () => {
    const closed = await StripRig.open(400, 'a', [['a', 200, 112], ['b', 150, 112]])
    closed.close()
    const s = await StripRig.open(400, 'a', [['a', 200, 112], ['b', 190, 112]])
    s.widen('a', 224)
    s.widen('b', 214)
    remeasureTabStrips()
    assert.equal(s.settle(), 1)
    assert.deepEqual(s.shown, { a: 224 })
    s.close()
  })
})
