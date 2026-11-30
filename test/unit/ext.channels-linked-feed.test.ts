// The `linked` mark: another extension tells the channels feed which channels belong to its records (embed.ts `provideLinked`),
// the efforts extension tells it from the feed it keeps (efforts/renderer/linked.ts), and the Regency publishes the mark.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createChannelEmbeds, type ChannelEmbedSource, type LinkedChannels } from '../../extensions/channels/renderer/embed.ts'
import type { ChannelSummary } from '../../extensions/channels/daemon/requests.ts'
import { createLinkedChannels } from '../../extensions/efforts/renderer/linked.ts'
import type { Change } from '../../extensions/efforts/renderer/client.ts'
import type { Summary } from '../../extensions/efforts/rules.ts'
import { TreeKeeper } from '../../extensions/regency/daemon.ts'
import type { RegencyInput } from '../../extensions/regency/model.ts'
import { publishedTreeOf } from '../../extensions/regency/publish-rules.ts'
import { TreePublisher } from '../../extensions/regency/renderer/publish.ts'
import { regencyTree } from '../../src/remote/projection.ts'

const ch = (id: string, extra: Partial<ChannelSummary> = {}): ChannelSummary => ({
  id, name: id, title: id, owner: { kind: 'user' }, members: 0, seenByUser: 0, createdAt: '2026-11-25T10:00:00Z', ...extra,
})

function source(channels: ChannelSummary[]): ChannelEmbedSource {
  return {
    list: () => channels, marksOf: () => ({ unread: 0, toMe: 0, asks: 0, owed: 0 }), onDidChange: () => ({ dispose() {} }),
    mount: () => undefined, create: async () => ({ ok: true, id: 'x' }), join: async () => ({ ok: true }), star: async () => ({ ok: true }), openOn: () => ({ ok: true }),
  }
}

function provider(initial: string[]) {
  const ids = new Set(initial)
  const listeners = new Set<() => void>()
  const p: LinkedChannels = { has: id => ids.has(id), onDidChange: l => { listeners.add(l); return { dispose: () => { listeners.delete(l) } } } }
  return { p, ids, fire: () => { for (const l of [...listeners]) l() }, count: () => listeners.size }
}

describe('embed: linked channels', () => {
  test('a provider that comes BEFORE the publish marks the list', () => {
    const feed = createChannelEmbeds()
    feed.provideLinked(provider(['b']).p)
    const dir = [ch('a'), ch('b')]
    feed.publish(source(dir))
    assert.deepEqual(feed.list().map(c => c.linked), [undefined, true])
    assert.equal(dir[1]!.linked, undefined, 'the directory is not mutated')
  })

  test('a provider that comes AFTER the publish marks the list and notifies the readers', () => {
    const feed = createChannelEmbeds()
    feed.publish(source([ch('a'), ch('b')]))
    let heard = 0
    feed.onDidChange(() => { heard++ })
    feed.provideLinked(provider(['a']).p)
    assert.equal(heard, 1)
    assert.deepEqual(feed.list().map(c => c.linked), [true, undefined])
  })

  test('a change of the provider notifies; dispose undoes the mark and notifies', () => {
    const feed = createChannelEmbeds()
    feed.publish(source([ch('a'), ch('b')]))
    const pv = provider([])
    const handle = feed.provideLinked(pv.p)
    let heard = 0
    feed.onDidChange(() => { heard++ })
    pv.ids.add('b')
    pv.fire()
    assert.equal(heard, 1)
    assert.deepEqual(feed.list().map(c => c.linked), [undefined, true])
    handle.dispose()
    handle.dispose()
    assert.equal(heard, 2)
    assert.equal(pv.count(), 0)
    assert.deepEqual(feed.list().map(c => c.linked), [undefined, undefined])
  })

  test('markLinked marks any list with copies, leaves the rest as they are and the same array when nothing is linked', () => {
    const feed = createChannelEmbeds()
    const list = [ch('a'), ch('b')]
    assert.equal(feed.markLinked(list), list)
    feed.provideLinked(provider(['b']).p)
    const out = feed.markLinked(list)
    assert.notEqual(out, list)
    assert.equal(out[0], list[0])
    assert.notEqual(out[1], list[1])
    assert.equal(out[1]!.linked, true)
    assert.equal(list[1]!.linked, undefined)
  })

  test('off, the feed is empty even with a provider', () => {
    const feed = createChannelEmbeds()
    feed.provideLinked(provider(['a']).p)
    assert.deepEqual(feed.list(), [])
  })
})

describe('efforts: the provider reads the feed already in memory', () => {
  const effort = (id: string, channel?: string): Summary => ({ id, ...(channel ? { channel } : {}) }) as unknown as Summary
  function fakeClient(initial: Summary[]) {
    let list = initial
    const ls = new Set<(c: Change) => void>()
    return {
      client: { list: () => list, onDidChange: (l: (c: Change) => void) => { ls.add(l); return { dispose: () => { ls.delete(l) } } } },
      set: (next: Summary[], c: Change) => { list = next; for (const l of [...ls]) l(c) },
      count: () => ls.size,
    }
  }

  test('has() follows Summary.channel; only a real change notifies; other kinds of change are ignored', () => {
    const f = fakeClient([effort('e1', 'c1'), effort('e2')])
    const linked = createLinkedChannels(f.client)
    assert.equal(linked.has('c1'), true)
    assert.equal(linked.has('c2'), false)
    let heard = 0
    linked.onDidChange!(() => { heard++ })
    f.set([effort('e1', 'c1'), effort('e2')], { kind: 'effort', id: 'e1' })
    assert.equal(heard, 0, 'same set: silence')
    f.set([effort('e1', 'c1'), effort('e2', 'c2')], { kind: 'labels' })
    assert.equal(heard, 0, 'a label change does not rebuild')
    f.set([effort('e1', 'c1'), effort('e2', 'c2')], { kind: 'effort', id: 'e2' })
    assert.equal(heard, 1)
    assert.equal(linked.has('c2'), true)
    f.set([effort('e2', 'c2')], { kind: 'all' })
    assert.equal(linked.has('c1'), false)
    linked.dispose()
    assert.equal(f.count(), 0)
  })

  test('end to end: the efforts set marks the channels feed', () => {
    const f = fakeClient([effort('e1', 'b')])
    const feed = createChannelEmbeds()
    const linked = createLinkedChannels(f.client)
    feed.publish(source([ch('a'), ch('b')]))
    const handle = feed.provideLinked(linked)
    let heard = 0
    feed.onDidChange(() => { heard++ })
    assert.deepEqual(feed.list().map(c => c.linked === true), [false, true])
    f.set([effort('e1', 'a')], { kind: 'effort', id: 'e1' })
    assert.equal(heard, 1)
    assert.deepEqual(feed.list().map(c => c.linked === true), [true, false])
    handle.dispose()
    assert.deepEqual(feed.list().map(c => c.linked === true), [false, false])
  })
})

describe('publication: the mark goes to the web', () => {
  const entry = (channels: ChannelSummary[]): RegencyInput => ({
    desks: { desks: [] }, owners: { desk: {}, pane: {} }, channels, channelMarks: {}, agents: [], since: {}, collapsed: [],
  })

  test('channel() copies linked only when it is true', () => {
    const tree = publishedTreeOf(entry([ch('a', { linked: true }), ch('b'), { ...ch('c'), linked: 'yes' } as unknown as ChannelSummary, { ...ch('d'), linked: false } as unknown as ChannelSummary]))
    assert.deepEqual(tree.channels.map(c => 'linked' in c ? c.linked : undefined), [true, undefined, undefined, undefined])
  })

  test('a change of the link publishes again, tetherd keeps it and the web projection carries it', async () => {
    let current = entry([ch('a'), ch('b')])
    const sent: string[] = []
    const keeper = new TreeKeeper({ now: () => Date.parse('2026-11-27T13:05:00.000Z'), live: () => ({ slots: [] }), setTimer: () => 0, clearTimer: () => {} })
    const pub = new TreePublisher({
      read: () => current, setInterval: () => 0, clearInterval: () => {}, log: () => {},
      send: async a => { if (a.tree) sent.push(a.sig); return keeper.publish(a, { client: 'app', conn: 1 }) },
    })
    await pub.flush()
    await pub.flush()
    assert.equal(sent.length, 1, 'the same tree is not sent twice')
    current = entry([ch('a'), ch('b', { linked: true })])
    await pub.flush()
    assert.equal(sent.length, 2, 'a changed link is a new signature')
    const view = keeper.read()
    assert.equal(view.input.channels.find(c => c.id === 'b')?.linked, true)
    assert.equal(view.input.channels.find(c => c.id === 'a')?.linked, undefined)
    const web = regencyTree({ view, channels: true })
    assert.equal(web.input.channels.find(c => c.id === 'b')?.linked, true)
    assert.equal('linked' in web.input.channels.find(c => c.id === 'a')!, false)
    keeper.dispose()
  })
})
