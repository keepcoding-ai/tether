import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canMove, emulateBeforePlace, emulationFor, fitRect, focusOnPress, followedSize, hiddenBounds, isCoreDebuggerMethod, isPageSize, isRect, LOCKED_PREFERENCES, metricsOverride, pageSizeNow, parkedBounds, remoteShotAllowed, shieldVisible, surfaceFit, surfacePreferences } from '../../app/main/surface-rules.ts'

const PAGE = { width: 1280, height: 800 }

test('fitRect: wide rectangle → fitted by height, centred horizontally', () => {
  const f = fitRect({ x: 100, y: 50, width: 1000, height: 400 }, PAGE)
  assert.equal(f.scale, 0.5)
  assert.deepEqual(f.rect, { x: 280, y: 50, width: 640, height: 400 })
})

test('fitRect: tall rectangle → fitted by width, centred vertically', () => {
  const f = fitRect({ x: 0, y: 0, width: 500, height: 600 }, PAGE)
  assert.equal(f.scale, 500 / 1280)
  assert.deepEqual(f.rect, { x: 0, y: 144, width: 500, height: 313 })
})

test('fitRect: never enlarges; a bigger rectangle keeps the page 1:1 in the centre', () => {
  const f = fitRect({ x: 10, y: 20, width: 1440, height: 900 }, PAGE)
  assert.equal(f.scale, 1)
  assert.deepEqual(f.rect, { x: 90, y: 70, width: 1280, height: 800 })
  assert.equal(fitRect({ x: 0, y: 0, width: 1280, height: 800 }, PAGE).scale, 1)
})

test('fitRect: without a page size the view takes the rectangle (rounded)', () => {
  assert.deepEqual(fitRect({ x: 1.4, y: 2.6, width: 300.5, height: 200 }, undefined), { rect: { x: 1, y: 3, width: 301, height: 200 }, scale: 1 })
})

test('fitRect: an empty rectangle gives an empty view at scale 0', () => {
  const f = fitRect({ x: 5, y: 5, width: 0, height: 400 }, PAGE)
  assert.equal(f.scale, 0)
  assert.equal(f.rect.width, 0)
})

test('hidden and parked bounds sit in the bottom-right corner with one pixel inside', () => {
  assert.deepEqual(hiddenBounds({ width: 1000, height: 700 }), { x: 999, y: 699, width: 1, height: 1 })
  assert.deepEqual(parkedBounds({ width: 1000, height: 700 }, { width: 640, height: 400 }), { x: 999, y: 699, width: 640, height: 400 })
  assert.deepEqual(parkedBounds({ width: 0, height: 0 }, { width: 0, height: 0 }), { x: 0, y: 0, width: 1, height: 1 })
})

test('canMove: shown needs a rect; parked only from shown; staying is fine', () => {
  assert.deepEqual(canMove('hidden', 'shown', true), { ok: true })
  assert.equal(canMove('hidden', 'shown', false).ok, false)
  assert.equal(canMove('hidden', 'parked', true).ok, false)
  assert.deepEqual(canMove('shown', 'parked', true), { ok: true })
  assert.deepEqual(canMove('parked', 'shown', true), { ok: true })
  assert.deepEqual(canMove('parked', 'hidden', true), { ok: true })
  assert.deepEqual(canMove('shown', 'hidden', true), { ok: true })
  assert.deepEqual(canMove('hidden', 'hidden', false), { ok: true })
})

test('shieldVisible: only over a shown surface with the shield on', () => {
  assert.equal(shieldVisible('shown', true), true)
  assert.equal(shieldVisible('shown', false), false)
  assert.equal(shieldVisible('hidden', true), false)
  assert.equal(shieldVisible('parked', true), false)
})

test('remoteShotAllowed: a photo from afar never captures a hidden surface (a capture would make the page see itself visible)', () => {
  assert.equal(remoteShotAllowed('hidden'), false)
  assert.equal(remoteShotAllowed('shown'), true)
  assert.equal(remoteShotAllowed('parked'), true)
})

test('remoteShotAllowed: a minimized window is never photographed from afar, shown or parked', () => {
  assert.equal(remoteShotAllowed('shown', true), false)
  assert.equal(remoteShotAllowed('parked', true), false)
  assert.equal(remoteShotAllowed('shown', false), true)
})

test('focusOnPress: only a press by the person on a shown page with the shield down', () => {
  assert.equal(focusOnPress('mouseDown', 'shown', false), true)
  assert.equal(focusOnPress('mouseDown', 'shown', true), false, 'the agent holds the page: the keyboard stays with the interface')
  assert.equal(focusOnPress('mouseDown', 'hidden', false), false)
  assert.equal(focusOnPress('mouseDown', 'parked', false), false)
  assert.equal(focusOnPress('mouseMove', 'shown', false), false)
  assert.equal(focusOnPress('keyDown', 'shown', false), false)
})

test('surfacePreferences: locked defaults always win; open keys pass', () => {
  const r = surfacePreferences({ partition: 'persist:browser', backgroundThrottling: false, sandbox: true })
  assert.ok(r.ok)
  assert.deepEqual(r.value, { partition: 'persist:browser', backgroundThrottling: false, ...LOCKED_PREFERENCES })
  const empty = surfacePreferences(undefined)
  assert.ok(empty.ok)
  assert.deepEqual(empty.value, { ...LOCKED_PREFERENCES })
})

test('surfacePreferences: refuses loosening, unknown keys, wrong types, preload', () => {
  for (const bad of [
    { nodeIntegration: true }, { sandbox: false }, { contextIsolation: false }, { webSecurity: false }, { webviewTag: true },
    { preload: '/x.js' }, { enableBlinkFeatures: 'X' }, { devTools: true }, { whatever: 1 }, { partition: 3 },
    { partition: 'a b' }, { partition: 'x', session: {} }, { session: null },
  ]) assert.equal(surfacePreferences(bad).ok, false, JSON.stringify(bad))
  assert.equal(surfacePreferences(null).ok, false)
  assert.equal(surfacePreferences([]).ok, false)
  assert.equal(surfacePreferences(JSON.parse('{"__proto__":{"nodeIntegration":true}}')).ok, false, 'an own __proto__ key is unknown')
})

test('page size, rect and debugger guards', () => {
  assert.ok(isPageSize({ width: 1280, height: 800 }))
  assert.ok(!isPageSize({ width: 0, height: 800 }))
  assert.ok(!isPageSize({ width: 1280.5, height: 800 }))
  assert.ok(!isPageSize({ width: 99999, height: 800 }))
  assert.ok(isRect({ x: -5, y: 0, width: 10, height: 0 }))
  assert.ok(!isRect({ x: 0, y: 0, width: -1, height: 10 }))
  assert.ok(!isRect({ x: Number.NaN, y: 0, width: 1, height: 1 }))
  assert.ok(isCoreDebuggerMethod('Emulation.setDeviceMetricsOverride'))
  assert.ok(isCoreDebuggerMethod('Emulation.setFocusEmulationEnabled'))
  assert.ok(!isCoreDebuggerMethod('Page.captureScreenshot'))
  assert.deepEqual(metricsOverride(PAGE, 0.5), { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false, scale: 0.5 })
})

// The automatic page size: the visible tab defines the page (as a browser window does), hidden keeps the last visible size.
test('followedSize: the rectangle in whole pixels, within the limit; no area → none', () => {
  assert.deepEqual(followedSize({ x: 3, y: 4, width: 900.6, height: 640.4 }), { width: 901, height: 640 })
  assert.deepEqual(followedSize({ x: 0, y: 0, width: 9000, height: 100 }), { width: 8192, height: 100 })
  assert.equal(followedSize({ x: 0, y: 0, width: 0, height: 500 }), undefined)
  assert.equal(followedSize({ x: 0, y: 0, width: 300, height: 0.4 }), undefined)
})

test('pageSizeNow: born size until first on screen, the rectangle while on screen, the last one when hidden again', () => {
  const rect = { x: 10, y: 10, width: 900, height: 600 }
  assert.deepEqual(pageSizeNow(true, PAGE, 'hidden', undefined), PAGE, 'new tab, never seen: 1280×800')
  assert.deepEqual(pageSizeNow(true, PAGE, 'hidden', rect), PAGE, 'a rectangle while hidden changes nothing yet')
  const shown = pageSizeNow(true, PAGE, 'shown', rect)
  assert.deepEqual(shown, { width: 900, height: 600 }, 'shown: the tab\'s size')
  const resized = pageSizeNow(true, shown, 'shown', { ...rect, width: 700 })
  assert.deepEqual(resized, { width: 700, height: 600 }, 'follows each resize')
  assert.deepEqual(pageSizeNow(true, resized, 'hidden', { ...rect, width: 1200 }), { width: 700, height: 600 }, 'hidden: the last visible size, never back to 1280×800')
  assert.deepEqual(pageSizeNow(true, resized, 'parked', { ...rect, width: 650 }), { width: 650, height: 600 }, 'parked is on screen: it follows')
  assert.deepEqual(pageSizeNow(true, resized, 'shown', { ...rect, width: 0 }), resized, 'an empty rectangle leaves the page as it was')
})

test('pageSizeNow: a fixed size never moves', () => {
  const asked = { width: 1024, height: 768 }
  assert.deepEqual(pageSizeNow(false, asked, 'shown', { x: 0, y: 0, width: 500, height: 400 }), asked)
  assert.deepEqual(pageSizeNow(false, asked, 'hidden', undefined), asked)
})

test('surfaceFit: automatic is the rectangle at scale 1 (even when rounding would make the fit 0.999); fixed fits', () => {
  const want = { x: 1.4, y: 2.6, width: 900.6, height: 600 }
  assert.deepEqual(surfaceFit(want, { width: 901, height: 600 }, true), { rect: { x: 1, y: 3, width: 901, height: 600 }, scale: 1 })
  assert.deepEqual(surfaceFit({ x: 100, y: 50, width: 1000, height: 400 }, PAGE, false), fitRect({ x: 100, y: 50, width: 1000, height: 400 }, PAGE))
})

test('emulationFor: automatic is the size in force at scale 1 and the screen\'s density, on screen and hidden', () => {
  const size = { width: 900, height: 600 }
  const want = { width: 900, height: 600, deviceScaleFactor: 0, mobile: false, scale: 1 }
  assert.deepEqual(emulationFor(true, 'shown', size, 0.7), want, 'never the fit\'s scale')
  assert.deepEqual(emulationFor(true, 'parked', size, 1), want)
  assert.deepEqual(emulationFor(true, 'hidden', size, 1), want)
  assert.equal(emulationFor(true, 'hidden', undefined, 1), undefined)
})

test('emulationFor: fixed keeps the page at its size, the fit\'s scale on screen and 1 when hidden', () => {
  assert.deepEqual(emulationFor(false, 'shown', PAGE, 0.5), metricsOverride(PAGE, 0.5))
  assert.deepEqual(emulationFor(false, 'parked', PAGE, 0.5), metricsOverride(PAGE, 0.5))
  assert.deepEqual(emulationFor(false, 'hidden', PAGE, 0.5), metricsOverride(PAGE, 1))
  assert.equal(emulationFor(false, 'shown', undefined, 1), undefined)
})

test('emulateBeforePlace: the page never sees the 1×1 view (auto) nor shows cropped (fixed)', () => {
  assert.equal(emulateBeforePlace(true, true), true, 'auto → hidden: the size stays, then shrink')
  assert.equal(emulateBeforePlace(true, false), true, 'auto → shown: the new size first, then the view grows to it')
  assert.equal(emulateBeforePlace(false, true), false, 'fixed → hidden: shrink, then scale 1')
  assert.equal(emulateBeforePlace(false, false), true, 'fixed → shown: fitted scale, then grow')
})
