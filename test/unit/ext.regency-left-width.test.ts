// The width of the Regency's left column (extensions/regency/renderer/left-width.ts): what shows, the gestures, the guard.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  LEFT_MAX, LEFT_MIN, LEFT_WIDTH_KEY, createLeftWidthStore, leftDragEnd, leftDragMoved, leftKeyStep, leftTierOf, leftWidthOf,
  type LeftWidthStorage,
} from '../../extensions/regency/renderer/left-width.ts'

function fakeStorage(initial?: string): LeftWidthStorage & { data: Map<string, string>; reads: number } {
  const data = new Map<string, string>()
  if (initial !== undefined) data.set(LEFT_WIDTH_KEY, initial)
  return {
    data,
    reads: 0,
    getItem(k) { this.reads++; return data.get(k) ?? null },
    setItem(k, v) { data.set(k, v) },
    removeItem(k) { data.delete(k) },
  }
}

describe('what shows', () => {
  test('only the desktop and the TV, in "Gerir", can be adjusted', () => {
    assert.equal(leftTierOf('desktop', 'manage'), 'desktop')
    assert.equal(leftTierOf('wide', 'manage'), 'wide')
    for (const t of ['mobile', 'tablet'] as const) assert.equal(leftTierOf(t, 'manage'), undefined)
    for (const t of ['mobile', 'tablet', 'desktop', 'wide'] as const) assert.equal(leftTierOf(t, 'immersion'), undefined)
  })

  test('with no choice each tier has its default; a choice is the same on both', () => {
    assert.equal(leftWidthOf(undefined, 'desktop', 1280).shown, 214)
    assert.equal(leftWidthOf(undefined, 'wide', 2560).shown, 300)
    assert.equal(leftWidthOf(400, 'desktop', 1600).shown, 400)
    assert.equal(leftWidthOf(400, 'wide', 2560).shown, 400)
  })

  test('the limits: the minimum, the maximum and the space the other columns leave', () => {
    assert.deepEqual(leftWidthOf(10, 'desktop', 1920), { shown: LEFT_MIN, max: LEFT_MAX })
    assert.deepEqual(leftWidthOf(9999, 'desktop', 1920), { shown: LEFT_MAX, max: LEFT_MAX })
    assert.deepEqual(leftWidthOf(9999, 'desktop', 1280), { shown: 460, max: 460 })
    assert.deepEqual(leftWidthOf(9999, 'wide', 2560), { shown: LEFT_MAX, max: LEFT_MAX })
    assert.deepEqual(leftWidthOf(9999, 'wide', 2400), { shown: 500, max: 500 })
    // With no space left, the minimum holds.
    assert.deepEqual(leftWidthOf(undefined, 'desktop', 900), { shown: LEFT_MIN, max: LEFT_MIN })
  })

  test('a narrow pane shrinks what shows, keeps the choice, and the choice comes back with space', () => {
    const storage = fakeStorage()
    const store = createLeftWidthStore(() => storage)
    store.set(600)
    assert.equal(leftWidthOf(store.get(), 'desktop', 1300).shown, 480)
    assert.equal(store.get(), 600)
    assert.equal(storage.data.get(LEFT_WIDTH_KEY), '600')
    assert.equal(leftWidthOf(store.get(), 'desktop', 1600).shown, 600)
  })
})

describe('the gestures', () => {
  const key = (k: string, mod: object = {}) => ({ key: k, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...mod })

  test('arrows, Home, End and Enter, from what shows', () => {
    const now = { shown: 300, max: 460 }
    assert.deepEqual(leftKeyStep(key('ArrowLeft'), now), { type: 'set', width: 284 })
    assert.deepEqual(leftKeyStep(key('ArrowRight'), now), { type: 'set', width: 316 })
    assert.deepEqual(leftKeyStep(key('Home'), now), { type: 'set', width: LEFT_MIN })
    assert.deepEqual(leftKeyStep(key('End'), now), { type: 'set', width: 460 })
    assert.deepEqual(leftKeyStep(key('Enter'), now), { type: 'clear' })
    assert.deepEqual(leftKeyStep(key('ArrowRight'), { shown: 455, max: 460 }), { type: 'set', width: 460 })
  })

  test('at the limit the key keeps the choice', () => {
    for (const k of ['ArrowRight', 'End']) assert.deepEqual(leftKeyStep(key(k), { shown: 460, max: 460 }), { type: 'keep' })
    for (const k of ['ArrowLeft', 'Home']) assert.deepEqual(leftKeyStep(key(k), { shown: LEFT_MIN, max: 460 }), { type: 'keep' })
  })

  test('other keys, and any with a modifier, are not the divider\'s', () => {
    for (const k of ['ArrowUp', 'ArrowDown', 'Tab', ' ', 'a']) assert.equal(leftKeyStep(key(k), { shown: 300, max: 460 }), undefined)
    for (const m of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey']) {
      for (const k of ['ArrowRight', 'Enter']) assert.equal(leftKeyStep(key(k, { [m]: true }), { shown: 300, max: 460 }), undefined)
    }
  })

  test('a press is a drag past the slack, and stays one when the pointer comes back', () => {
    assert.equal(leftDragMoved(false, 0), false)
    assert.equal(leftDragMoved(false, -2), false)
    assert.equal(leftDragMoved(false, -3), true)
    assert.equal(leftDragMoved(true, 0), true)
  })

  test('the release keeps what shows; a click, or a drag that changed nothing, keeps nothing', () => {
    assert.equal(leftDragEnd(true, 214, 330), 330)
    assert.equal(leftDragEnd(false, 214, 330), undefined)
    assert.equal(leftDragEnd(true, 460, 460), undefined)
  })
})

describe('the guard', () => {
  test('the saved width comes back in a new guard, and so does clear', () => {
    const storage = fakeStorage()
    createLeftWidthStore(() => storage).set(377)
    const second = createLeftWidthStore(() => storage)
    assert.equal(second.get(), 377)
    second.clear()
    assert.equal(second.get(), undefined)
    assert.equal(createLeftWidthStore(() => storage).get(), undefined)
  })

  test('the storage is asked for only when needed, and read once', () => {
    const storage = fakeStorage('350')
    let asked = 0
    const store = createLeftWidthStore(() => { asked++; return storage })
    assert.equal(asked, 0)
    assert.equal(store.get(), 350)
    assert.equal(store.get(), 350)
    assert.equal(storage.reads, 1)
  })

  test('what is read is validated: invalid is no choice, out of the limits is brought to them', () => {
    for (const bad of ['', 'x', 'null', '"300"', '[300]', '{}', 'true', '1e999', 'NaN']) {
      assert.equal(createLeftWidthStore(() => fakeStorage(bad)).get(), undefined, bad)
    }
    assert.equal(createLeftWidthStore(() => fakeStorage('5')).get(), LEFT_MIN)
    assert.equal(createLeftWidthStore(() => fakeStorage('5000')).get(), LEFT_MAX)
  })

  test('set brings to the limits and ignores what is not a finite number', () => {
    const store = createLeftWidthStore(() => fakeStorage())
    store.set(300)
    for (const bad of [NaN, Infinity]) store.set(bad)
    assert.equal(store.get(), 300)
    store.set(5000)
    assert.equal(store.get(), LEFT_MAX)
  })

  test('with no storage, or one that throws, the choice lives in memory', () => {
    const boom = (): never => { throw new Error('no storage') }
    const throwing: LeftWidthStorage = { getItem: boom, setItem: boom, removeItem: boom }
    for (const storage of [() => undefined, boom, () => throwing]) {
      const store = createLeftWidthStore(storage)
      assert.equal(store.get(), undefined)
      store.set(420)
      assert.equal(store.get(), 420)
      store.clear()
      assert.equal(store.get(), undefined)
    }
  })

  test('a clear the storage refuses still holds in memory', () => {
    const storage = fakeStorage('500')
    storage.removeItem = () => { throw new Error('refused') }
    const store = createLeftWidthStore(() => storage)
    assert.equal(store.get(), 500)
    store.clear()
    assert.equal(store.get(), undefined)
  })
})
