// The bits an extension draws inside a text to read (the core's registry, app/renderer/link-bits.ts, `ui.links.provideBits`; a
// channel's speech, `ui.links.linkify` and the corner card ask it): it finds their places, asks the providers in order to draw a
// token, skips one that throws, and lets go when the handle is disposed. Fakes only: no DOM (the slot is an object).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createLinkBits, type LinkBitProvider } from '../../app/renderer/link-bits.ts'

const slot = {} as HTMLElement
const word = (w: string, claims = true): LinkBitProvider & { drawn: string[] } => {
  const drawn: string[] = []
  return {
    drawn,
    find: (text) => { const i = text.indexOf(w); return i < 0 ? [] : [{ start: i, end: i + w.length }] },
    draw: (token) => { drawn.push(token); return claims && token.startsWith(w) },
  }
}

describe('link bits', () => {
  test('without providers nothing is found and nothing is drawn', () => {
    const bits = createLinkBits()
    assert.deepEqual(bits.find('issue#12'), [])
    assert.equal(bits.draw('issue#12', slot), false)
  })

  test('finds the ranges in order; the earlier provider wins an overlap', () => {
    const bits = createLinkBits()
    bits.provide(word('aa#1'))
    bits.provide(word('bb#2'))
    bits.provide(word('a#1'))
    assert.deepEqual(bits.find('bb#2 e aa#1'), [{ start: 0, end: 4 }, { start: 7, end: 11 }])
  })

  test('draws with the first provider that claims the token; a refusal leaves the token to the next, then to the plain text', () => {
    const bits = createLinkBits()
    const a = word('x', false), b = word('y')
    bits.provide(a)
    bits.provide(b)
    assert.equal(bits.draw('y#1', slot), true)
    assert.deepEqual(a.drawn, ['y#1'])
    assert.equal(bits.draw('z', slot), false)
  })

  test('a provider that throws is skipped, and disposing the handle takes the provider out', () => {
    const bits = createLinkBits()
    const quiet = console.error
    console.error = () => {}
    try {
      bits.provide({ find: () => { throw new Error('boom') }, draw: () => { throw new Error('boom') } })
      const h = bits.provide(word('k'))
      assert.equal(bits.draw('k#1', slot), true)
      assert.equal(bits.find('k').length, 1)
      h.dispose()
      assert.equal(bits.draw('k#1', slot), false)
      assert.deepEqual(bits.find('k'), [])
    } finally { console.error = quiet }
  })
})
