// term-grid.ts: the terminal's grid for its box, measured with the cell of the renderer in view (out of view, the kept one).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gridFor, measuringCell, type TermBox } from '../../app/renderer/term-grid.ts'

const box = (width: number, height: number): TermBox => ({ width, height, padLeft: 4, padRight: 4, padTop: 2, padBottom: 2, scrollbar: 14 })

test('gridFor: same arithmetic as the fit addon (padding and scrollbar off the box, floor, minimums)', () => {
  assert.deepEqual(gridFor(box(1118, 700), { width: 8, height: 18.75 }), { cols: 137, rows: 37 })
  assert.deepEqual(gridFor(box(10, 10), { width: 8, height: 18 }), { cols: 2, rows: 1 })
})

test('gridFor: no grid without a box height or a cell (not laid out, font not measured)', () => {
  assert.equal(gridFor(box(800, 0), { width: 8, height: 18 }), undefined)
  assert.equal(gridFor(box(Number.NaN, 600), { width: 8, height: 18 }), undefined)
  assert.equal(gridFor(box(800, 600), { width: 0, height: 18 }), undefined)
})

test('gridFor: the DOM renderer cell (unfloored) gives fewer columns than WebGL on the same box', () => {
  const webgl = gridFor(box(1118, 700), { width: 8, height: 18.75 })!
  const dom = gridFor(box(1118, 700), { width: 8.6, height: 18.75 })!
  assert.ok(dom.cols < webgl.cols)
})

test('measuringCell: in view the renderer cell measures and is kept; out of view the kept one measures', () => {
  const webgl = { width: 8, height: 18.75 }
  const dom = { width: 8.6, height: 18.75 }
  const inView = measuringCell(true, webgl, undefined)
  assert.deepEqual(inView, { cell: webgl, keep: webgl })
  assert.deepEqual(measuringCell(false, dom, inView.keep), { cell: webgl, keep: webgl })
})

test('measuringCell: out of view with nothing kept, nothing measures; in view without a valid cell, the kept one stays', () => {
  assert.deepEqual(measuringCell(false, { width: 8.6, height: 18 }, undefined), { cell: undefined, keep: undefined })
  const kept = { width: 8, height: 18 }
  assert.deepEqual(measuringCell(true, { width: 0, height: 0 }, kept), { cell: undefined, keep: kept })
})
