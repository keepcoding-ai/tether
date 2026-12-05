// WebglSlot (the WebGL lifecycle behind TerminalAddons): WebGL only while the terminal is in view, and only a
// loss by the browser marks it lost. A fake terminal and a fake loader stand in for xterm and the GPU.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Terminal } from '@xterm/xterm'
import { WebglSlot, xtermRenderGate, type WebglHandle, type WebglLoader } from '../../app/renderer/webgl-slot.ts'

function bench() {
  const refreshes: Array<[number, number]> = []
  const term = { element: {}, rows: 24, refresh: (a: number, b: number) => { refreshes.push([a, b]) } } as unknown as Terminal
  const loaded: Array<{ handle: WebglHandle & { disposed: boolean }; lose: () => void }> = []
  const loader: WebglLoader = (_t, onLost) => {
    const handle = { disposed: false, dispose() { this.disposed = true } }
    loaded.push({ handle, lose: onLost })
    return handle
  }
  return { slot: new WebglSlot(term, loader), loaded, refreshes }
}

test('start: WebGL loads when in view', () => {
  const { slot, loaded } = bench()
  slot.start()
  assert.equal(loaded.length, 1)
  assert.equal(slot.active, true)
})

test('setVisible(false) releases WebGL; setVisible(true) loads it again and repaints', () => {
  const { slot, loaded, refreshes } = bench()
  slot.start()
  slot.setVisible(false)
  assert.equal(loaded[0]!.handle.disposed, true)
  assert.equal(slot.active, false)
  slot.setVisible(true)
  assert.equal(loaded.length, 2)
  assert.equal(slot.active, true)
  assert.deepEqual(refreshes, [[0, 23]])
})

test('start while hidden loads no WebGL; showing it loads', () => {
  const { slot, loaded } = bench()
  slot.setVisible(false)
  slot.start()
  assert.equal(loaded.length, 0)
  assert.equal(slot.active, false)
  slot.setVisible(true)
  assert.equal(loaded.length, 1)
})

test('showing before start loads nothing (the terminal is not open yet)', () => {
  const { slot, loaded } = bench()
  slot.setVisible(false)
  slot.setVisible(true)
  assert.equal(loaded.length, 0)
})

test('a loss event arriving after our own release does not mark lost', () => {
  const { slot, loaded } = bench()
  slot.start()
  slot.setVisible(false)
  loaded[0]!.lose() // the context-loss event the release provoked, delivered late
  slot.setVisible(true)
  assert.equal(loaded.length, 2)
  assert.equal(slot.active, true)
})

test('a loss by the browser marks lost: DOM from then on, no reload when shown again', () => {
  const { slot, loaded } = bench()
  slot.start()
  loaded[0]!.lose()
  assert.equal(slot.active, false)
  slot.setVisible(false)
  slot.setVisible(true)
  assert.equal(loaded.length, 1)
  assert.equal(slot.active, false)
})

test('drop + load (an appearance change) reloads in view and stays off while hidden', () => {
  const { slot, loaded } = bench()
  slot.start()
  assert.equal(slot.drop(), true)
  slot.load()
  assert.equal(loaded.length, 2)
  slot.setVisible(false)
  assert.equal(slot.drop(), false)
  slot.load()
  assert.equal(loaded.length, 2)
})

// ---- the render gate: out of view xterm's rendering is held, so releasing WebGL draws no DOM rows ----

test('out of view the gate holds before WebGL goes; back in view WebGL loads before the gate releases', () => {
  const log: string[] = []
  const term = { element: {}, rows: 24, refresh: () => { log.push('refresh') } } as unknown as Terminal
  const loader: WebglLoader = () => { log.push('load'); return { dispose: () => { log.push('dispose') } } }
  const gate = { hold: () => { log.push('hold') }, release: () => { log.push('release') } }
  const slot = new WebglSlot(term, loader, gate)
  slot.start()
  slot.setVisible(false)
  slot.setVisible(true)
  assert.deepEqual(log, ['load', 'hold', 'dispose', 'load', 'release', 'refresh'])
  log.length = 0
  slot.dispose()
  assert.deepEqual(log, ['hold', 'dispose'])
})

test('back in view the gate paints at once when it can (no wait for the next animation frame)', () => {
  const log: string[] = []
  const term = { element: {}, rows: 24, refresh: () => { log.push('refresh') } } as unknown as Terminal
  const gate = { hold: () => { log.push('hold') }, release: () => { log.push('release') }, paint: () => { log.push('paint') } }
  const slot = new WebglSlot(term, () => { log.push('load'); return { dispose() {} } }, gate)
  slot.start()
  slot.setVisible(false)
  log.length = 0
  slot.setVisible(true)
  assert.deepEqual(log, ['load', 'release', 'paint'])
})

test('a terminal opened out of view is held from start', () => {
  const log: string[] = []
  const term = { element: {}, rows: 24, refresh: () => {} } as unknown as Terminal
  const slot = new WebglSlot(term, () => { log.push('load'); return { dispose() {} } }, { hold: () => { log.push('hold') }, release: () => { log.push('release') } })
  slot.setVisible(false)
  slot.start()
  assert.deepEqual(log, ['hold', 'hold']) // idempotent in the gate: before open there is nothing to hold yet
})

/** A stand-in for xterm 6.0.0's RenderService: the members the gate drives, with xterm's paused semantics. */
function renderService() {
  const calls: string[] = []
  class RenderService {
    _isPaused = false
    _needsFullRefresh = false
    renderer = 'dom'
    _handleIntersectionChange(e: { isIntersecting: boolean }): void {
      this._isPaused = !e.isIntersecting
      if (!this._isPaused && this._needsFullRefresh) { calls.push(`flush+refresh on ${this.renderer}`); this._needsFullRefresh = false }
    }
    handleResize(cols: number, rows: number): void {
      if (this._isPaused) { calls.push(`idle resize ${cols}x${rows}`); this._needsFullRefresh = true } else calls.push(`resize ${cols}x${rows} on ${this.renderer}`)
    }
    _renderRows(start: number, end: number): void { calls.push(`render ${start}-${end} on ${this.renderer}`) }
    handleSelectionChanged(start: [number, number] | undefined, _end?: [number, number], _column?: boolean): void { calls.push(`selection ${start ? start.join(',') : 'none'} on ${this.renderer}`) }
    handleFocus(): void { calls.push(`focus on ${this.renderer}`) }
    handleBlur(): void { calls.push(`blur on ${this.renderer}`) }
  }
  const rs = new RenderService()
  const term = { cols: 80, rows: 24, _core: { _renderService: rs } } as unknown as Terminal
  return { rs, term, calls }
}

test('xtermRenderGate: held, the fallback resize and a queued frame draw nothing; released, one full paint on the renderer in view', () => {
  const { rs, term, calls } = renderService()
  const gate = xtermRenderGate(term)
  gate.hold()
  assert.equal(rs._isPaused, true)
  rs.handleResize(80, 24) // the WebGL addon's dispose: DOM renderer in, resized
  rs._renderRows(0, 23) // a frame queued before the hide
  assert.deepEqual(calls, [])
  rs.renderer = 'webgl' // back in view: WebGL loaded while held
  gate.release()
  assert.equal(rs._isPaused, false)
  assert.deepEqual(calls, ['idle resize 80x24', 'flush+refresh on webgl'])
  assert.equal(Object.hasOwn(rs, 'handleResize') || Object.hasOwn(rs, '_renderRows'), false, 'the shadows are gone')
  gate.release() // idempotent
  assert.equal(calls.length, 2)
})

test('xtermRenderGate.paint: every row now on the renderer in view; held or paused, xterm refreshes in its own frame', () => {
  const { rs, term, calls } = renderService()
  const refreshes: Array<[number, number]> = []
  ;(term as unknown as { refresh: (a: number, b: number) => void }).refresh = (a, b) => { refreshes.push([a, b]) }
  const gate = xtermRenderGate(term)
  rs.renderer = 'webgl'
  gate.paint!()
  assert.deepEqual(calls, ['render 0-23 on webgl'])
  gate.hold()
  gate.paint!()
  assert.equal(calls.length, 1, 'held: nothing drawn')
  gate.release()
  calls.length = 0
  rs._isPaused = true // xterm's own observer paused it
  gate.paint!()
  assert.deepEqual(calls, [])
  assert.deepEqual(refreshes, [[0, 23], [0, 23]])
})

test('xtermRenderGate: resumed by xterm itself while held, the shadows call through', () => {
  const { rs, term, calls } = renderService()
  const gate = xtermRenderGate(term)
  gate.hold()
  rs._handleIntersectionChange({ isIntersecting: true }) // xterm's own observer
  rs.handleResize(100, 30)
  rs._renderRows(0, 29)
  assert.deepEqual(calls, ['resize 100x30 on dom', 'render 0-29 on dom'])
  gate.release()
})

test('xtermRenderGate: nothing to hold before open or on an xterm without the members (inert)', () => {
  const gate = xtermRenderGate({} as unknown as Terminal)
  gate.hold()
  gate.release()
  const odd = { _core: { _renderService: { handleResize() {} } } } as unknown as Terminal
  xtermRenderGate(odd).hold()
  assert.equal(Object.hasOwn((odd as unknown as { _core: { _renderService: object } })._core._renderService, '_renderRows'), false)
})

test('xtermRenderGate: a selection change and focus/blur while held are kept (the latest) and replayed on release', () => {
  const { rs, term, calls } = renderService()
  const gate = xtermRenderGate(term)
  gate.hold()
  rs.handleSelectionChanged([1, 2], [3, 4], false)
  rs.handleSelectionChanged(undefined, undefined, false)
  rs.handleFocus()
  rs.handleBlur()
  assert.deepEqual(calls, [])
  rs.renderer = 'webgl'
  gate.release()
  assert.deepEqual(calls, ['selection none on webgl', 'blur on webgl', 'flush+refresh on webgl'])
})
