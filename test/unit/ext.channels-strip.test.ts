// The strip another extension puts in a channel's header (embed.ts `provideStrip`, strip-rules.ts): the feed finds the strip of a
// channel, tells only the views of the channels a change names, and the view draws again only when what it shows changed.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createChannelEmbeds, type ChannelStrip, type ChannelStripProvider } from '../../extensions/channels/renderer/embed.ts'
import { stripKey, stripMore } from '../../extensions/channels/renderer/strip-rules.ts'

const strip = (title: string, extra: Partial<ChannelStrip> = {}): ChannelStrip => ({ flag: 'Issue', title, open: () => {}, ...extra })

function provider(table: Record<string, ChannelStrip>) {
  const listeners = new Set<(ids?: readonly string[]) => void>()
  const p: ChannelStripProvider = {
    stripOf: id => table[id],
    onDidChange: l => { listeners.add(l); return { dispose: () => { listeners.delete(l) } } },
  }
  return { p, table, fire: (ids?: string[]) => { for (const l of [...listeners]) l(ids) }, count: () => listeners.size }
}

describe('embed: the strip of a channel', () => {
  test('no provider: no strip, and a channel the provider does not name has none', () => {
    const feed = createChannelEmbeds()
    assert.equal(feed.stripOf('a'), undefined)
    feed.provideStrip(provider({ b: strip('B') }).p)
    assert.equal(feed.stripOf('a'), undefined)
    assert.equal(feed.stripOf('b')?.title, 'B')
  })

  test('works before the channels publish and needs no publish at all (the feed inactive)', () => {
    const feed = createChannelEmbeds()
    feed.provideStrip(provider({ a: strip('A') }).p)
    assert.equal(feed.active, false)
    assert.equal(feed.stripOf('a')?.title, 'A')
  })

  test('the first provider that has one wins; a provider that throws is passed over', () => {
    const feed = createChannelEmbeds()
    const err = console.error
    console.error = () => {}
    try {
      feed.provideStrip({ stripOf: () => { throw new Error('boom') } })
      feed.provideStrip(provider({ a: strip('first') }).p)
      feed.provideStrip(provider({ a: strip('second') }).p)
      assert.equal(feed.stripOf('a')?.title, 'first')
    } finally { console.error = err }
  })

  test('a change naming channels reaches only the views of those channels', () => {
    const feed = createChannelEmbeds()
    const prov = provider({ a: strip('A'), b: strip('B') })
    feed.provideStrip(prov.p)
    const told: string[] = []
    feed.onDidChangeStrip('a', () => told.push('a'))
    feed.onDidChangeStrip('b', () => told.push('b'))
    feed.onDidChangeStrip('c', () => told.push('c'))
    prov.fire(['b'])
    assert.deepEqual(told, ['b'])
    prov.fire(['a', 'a'])
    assert.deepEqual(told, ['b', 'a'], 'a channel named twice is told once')
  })

  test('a change naming none, and a provider coming or going, reach every view', () => {
    const feed = createChannelEmbeds()
    const told: string[] = []
    feed.onDidChangeStrip('a', () => told.push('a'))
    feed.onDidChangeStrip('b', () => told.push('b'))
    const prov = provider({ a: strip('A') })
    const handle = feed.provideStrip(prov.p)
    assert.deepEqual(told.sort(), ['a', 'b'])
    told.length = 0
    prov.fire()
    assert.deepEqual(told.sort(), ['a', 'b'])
    told.length = 0
    handle.dispose()
    assert.deepEqual(told.sort(), ['a', 'b'])
    assert.equal(feed.stripOf('a'), undefined)
    assert.equal(prov.count(), 0, 'the provider is no longer heard')
    told.length = 0
    handle.dispose()
    assert.deepEqual(told, [], 'a second dispose does nothing')
  })

  test('a view that goes stops listening, and the channel leaves the table when its last view goes', () => {
    const feed = createChannelEmbeds()
    const prov = provider({ a: strip('A') })
    feed.provideStrip(prov.p)
    let n = 0
    const sub = feed.onDidChangeStrip('a', () => n++)
    sub.dispose()
    sub.dispose()
    prov.fire(['a'])
    assert.equal(n, 0)
  })

  test('a listener that throws does not stop the others', () => {
    const feed = createChannelEmbeds()
    const prov = provider({})
    feed.provideStrip(prov.p)
    const err = console.error
    console.error = () => {}
    let n = 0
    try {
      feed.onDidChangeStrip('a', () => { throw new Error('boom') })
      feed.onDidChangeStrip('a', () => n++)
      prov.fire(['a'])
    } finally { console.error = err }
    assert.equal(n, 1)
  })
})

describe('strip rules', () => {
  test('the key: no strip is empty; the same strip with new acts is the same key; what shows changes the key', () => {
    assert.equal(stripKey(undefined), '')
    const a = strip('Seletor', { now: 'passo 2', others: [{ id: 'x', title: 'Som' }], switchTo: () => {}, discuss: () => {} })
    const sameShown = strip('Seletor', { now: 'passo 2', others: [{ id: 'x', title: 'Som' }], switchTo: () => {}, discuss: () => {} })
    assert.equal(stripKey(a), stripKey(sameShown))
    assert.notEqual(stripKey(a), stripKey({ ...a, now: 'passo 3' }))
    assert.notEqual(stripKey(a), stripKey({ ...a, others: [{ id: 'x', title: 'Som', hot: true }] }))
    assert.notEqual(stripKey(a), stripKey({ ...a, title: 'Outro' }))
    const { discuss: _d, ...noDiscuss } = a
    assert.notEqual(stripKey(a), stripKey(noDiscuss))
  })

  test('"+N": the count of the others and whether one has something for the person; none without others or without switchTo', () => {
    assert.equal(stripMore(strip('A')), undefined)
    assert.equal(stripMore(strip('A', { others: [{ id: 'x', title: 'X' }] })), undefined, 'nothing to switch with')
    assert.deepEqual(stripMore(strip('A', { others: [{ id: 'x', title: 'X' }, { id: 'y', title: 'Y' }], switchTo: () => {} })), { count: 2, hot: false })
    assert.deepEqual(stripMore(strip('A', { others: [{ id: 'x', title: 'X', hot: true }], switchTo: () => {} })), { count: 1, hot: true })
  })
})
