// The devices icon's reading of panes afar (extensions/remote/renderer/afar-icon.ts): state, words and the click's target.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { AFAR_TYPING_MS } from '../../app/renderer/afar-rules.ts'
import { afarIcon, type AfarPane } from '../../extensions/remote/renderer/afar-icon.ts'

const NOW = 1_000_000
const pane = (paneId: string, title: string, desk: string, afar?: { typedAt?: number }): AfarPane => ({ paneId, title, desk, afar })

describe('afarIcon', () => {
  test('nobody afar: nothing to say', () => {
    assert.deepEqual(afarIcon([pane('a', 'shell', 'Casa')], NOW), { kind: 'none', tip: '' })
  })

  test('a pane typed into from afar on another desk: typing, with its name and desk, and the click target', () => {
    const r = afarIcon([pane('a', 'shell', 'Casa'), pane('b', 'build', 'Obra', { typedAt: NOW - 1000 })], NOW)
    assert.equal(r.kind, 'typing')
    assert.equal(r.tip, 'Digitando de longe em build (mesa Obra)')
    assert.equal(r.target, 'b')
    assert.equal(r.typingLeft, AFAR_TYPING_MS - 1000)
  })

  test('typing ends by the clock; the pane stays watched; closing the peek returns to normal', () => {
    const old = pane('b', 'build', 'Obra', { typedAt: NOW - AFAR_TYPING_MS - 1 })
    const r = afarIcon([old], NOW)
    assert.equal(r.kind, 'watched')
    assert.equal(r.tip, 'Vista de longe: build (mesa Obra)')
    assert.equal(r.target, 'b')
    assert.equal(afarIcon([{ ...old, afar: undefined }], NOW).kind, 'none')
  })

  test('two watched panes: a count, no single target', () => {
    const r = afarIcon([pane('a', 'um', 'Casa', {}), pane('b', 'dois', 'Obra', {})], NOW)
    assert.equal(r.kind, 'watched')
    assert.equal(r.tip, 'Vistas de longe: 2 guias (um (mesa Casa), dois (mesa Obra))')
    assert.equal(r.target, undefined)
  })

  test('typing wins over watched; two typing panes have no single target', () => {
    const one = afarIcon([pane('a', 'um', 'Casa', {}), pane('b', 'dois', 'Obra', { typedAt: NOW })], NOW)
    assert.equal(one.tip, 'Digitando de longe em dois (mesa Obra). Vistas de longe também: 1 guia')
    assert.equal(one.target, 'b')
    const two = afarIcon([pane('a', 'um', 'Casa', { typedAt: NOW }), pane('b', 'dois', 'Obra', { typedAt: NOW })], NOW)
    assert.equal(two.kind, 'typing')
    assert.equal(two.target, undefined)
    assert.match(two.tip, /^Digitando de longe em 2 guias: /)
  })
})
