// The embedded browser window's screen-scale arithmetic (extensions/browser/scale-rules.ts): CSS pixels times the scale, then whole pixels.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scaledRect, wholePixels } from '../../extensions/browser/scale-rules.ts'

const page = { x: 100, y: 40, width: 800, height: 600 }

test('scaledRect: x, y, width and height all follow the scale (100/125/150/200%)', () => {
  assert.deepEqual(scaledRect(page, 1), page)
  assert.deepEqual(scaledRect(page, 1.25), { x: 125, y: 50, width: 1000, height: 750 })
  assert.deepEqual(scaledRect(page, 1.5), { x: 150, y: 60, width: 1200, height: 900 })
  assert.deepEqual(scaledRect(page, 2), { x: 200, y: 80, width: 1600, height: 1200 })
})

test('scaledRect: does not round and does not touch its input', () => {
  const r = { x: 10.5, y: 3, width: 333, height: 201 }
  assert.deepEqual(scaledRect(r, 1.25), { x: 13.125, y: 3.75, width: 416.25, height: 251.25 })
  assert.deepEqual(r, { x: 10.5, y: 3, width: 333, height: 201 })
})

test('wholePixels: rounds half up, and size never drops below 1', () => {
  assert.deepEqual(wholePixels(scaledRect({ x: 10.5, y: 3, width: 333, height: 201 }, 1.25)), { x: 13, y: 4, width: 416, height: 251 })
  assert.deepEqual(wholePixels({ x: 0.49, y: 0.5, width: 0.4, height: 0 }), { x: 0, y: 1, width: 1, height: 1 })
  assert.deepEqual(wholePixels({ x: -0.5, y: -1.5, width: 10.5, height: 10.49 }), { x: -0, y: -1, width: 11, height: 10 })
})

test('a scale change re-places the same rectangle at the new scale', () => {
  const at = (s: number) => wholePixels(scaledRect(page, s))
  assert.deepEqual(at(1), page)
  assert.deepEqual(at(1.75), { x: 175, y: 70, width: 1400, height: 1050 })
  assert.notDeepEqual(at(1.25), at(1.5))
})
