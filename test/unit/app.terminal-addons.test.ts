// WebglSlot (the WebGL lifecycle behind TerminalAddons): WebGL only while the terminal is in view, and only a
// loss by the browser marks it lost. A fake terminal and a fake loader stand in for xterm and the GPU.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Terminal } from '@xterm/xterm'
import { WebglSlot, type WebglHandle, type WebglLoader } from '../../app/renderer/webgl-slot.ts'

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
