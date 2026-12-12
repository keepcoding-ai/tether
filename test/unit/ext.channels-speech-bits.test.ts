// The bits another extension draws inside a speech (embed.ts `provideSpeechBits`): the feed finds their places, asks the providers in
// order to draw a token, skips one that throws, and lets go when the handle is disposed. Fakes only: no DOM (the slot is an object).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createChannelEmbeds, type SpeechBitProvider } from '../../extensions/channels/renderer/embed.ts'

const slot = {} as HTMLElement
const word = (w: string, claims = true): SpeechBitProvider & { drawn: string[] } => {
  const drawn: string[] = []
  return {
    drawn,
    find: (text) => { const i = text.indexOf(w); return i < 0 ? [] : [{ start: i, end: i + w.length }] },
    draw: (token) => { drawn.push(token); return claims && token.startsWith(w) },
  }
}

describe('embed: speech bits', () => {
  test('without providers nothing is found and nothing is drawn', () => {
    const feed = createChannelEmbeds()
    assert.deepEqual(feed.findBits('issue#12'), [])
    assert.equal(feed.drawBit('issue#12', slot), false)
  })

  test('finds the ranges in order; the earlier provider wins an overlap', () => {
    const feed = createChannelEmbeds()
    feed.provideSpeechBits(word('aa#1'))
    feed.provideSpeechBits(word('bb#2'))
    feed.provideSpeechBits(word('a#1'))
    assert.deepEqual(feed.findBits('bb#2 e aa#1'), [{ start: 0, end: 4 }, { start: 7, end: 11 }])
  })

  test('draws with the first provider that claims the token; a refusal leaves the token to the next, then to the plain text', () => {
    const feed = createChannelEmbeds()
    const a = word('x', false), b = word('y')
    feed.provideSpeechBits(a)
    feed.provideSpeechBits(b)
    assert.equal(feed.drawBit('y#1', slot), true)
    assert.deepEqual(a.drawn, ['y#1'])
    assert.equal(feed.drawBit('z', slot), false)
  })

  test('a provider that throws is skipped, and disposing the handle takes the provider out', () => {
    const feed = createChannelEmbeds()
    const quiet = console.error
    console.error = () => {}
    try {
      feed.provideSpeechBits({ find: () => { throw new Error('boom') }, draw: () => { throw new Error('boom') } })
      const h = feed.provideSpeechBits(word('k'))
      assert.equal(feed.drawBit('k#1', slot), true)
      assert.equal(feed.findBits('k').length, 1)
      h.dispose()
      assert.equal(feed.drawBit('k#1', slot), false)
      assert.deepEqual(feed.findBits('k'), [])
    } finally { console.error = quiet }
  })
})
