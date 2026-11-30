// A plain click on an effort (extensions/regency/effort-click-rules.ts): what the screen knows of its channel, and the one
// click that waits for it (the channel comes, the time runs out, the channel is not made, the person goes elsewhere).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { EFFORT_CLICK_MS, EffortClicks, effortChannelOf, type EffortChannel } from '../../extensions/regency/effort-click-rules.ts'

describe('the effort\'s channel as the screen knows it', () => {
  const listed = (id: string): boolean => id === 'c_open' || id === 'c_closed'
  test('known only once listed (the list brings the closed ones too); waiting while made or not listed yet', () => {
    assert.deepEqual(effortChannelOf({ channel: 'c_open' }, true, listed), { is: 'known', id: 'c_open' })
    assert.deepEqual(effortChannelOf({ channel: 'c_closed' }, true, listed), { is: 'known', id: 'c_closed' })
    assert.deepEqual(effortChannelOf({ channelPending: true }, true, listed), { is: 'waiting' }, 'being made')
    assert.deepEqual(effortChannelOf({ channel: 'c_new', channelPending: true }, true, listed), { is: 'waiting' })
    assert.deepEqual(effortChannelOf({ channel: 'c_new' }, true, listed), { is: 'waiting' }, 'made, not listed yet')
  })
  test('none without a channel and not pending (an old effort, a failure, an older daemon); off and gone are their own', () => {
    assert.deepEqual(effortChannelOf({}, true, listed), { is: 'none' })
    for (const e of [{}, { channel: 'c_open' }, { channelPending: true as const }]) assert.deepEqual(effortChannelOf(e, false, listed), { is: 'off' })
    assert.deepEqual(effortChannelOf(undefined, true, listed), { is: 'gone' })
  })
})

function setup(): {
  clicks: EffortClicks
  channels: Record<string, EffortChannel>
  did: string[]
  timers: Set<() => void>
  elapse(): void
  place: { here: boolean }
} {
  const channels: Record<string, EffortChannel> = {}
  const did: string[] = []
  const timers = new Set<() => void>()
  const place = { here: true }
  const clicks = new EffortClicks({
    channelOf: id => channels[id] ?? { is: 'gone' },
    openChannel: id => did.push(`channel ${id}`),
    openTab: id => did.push(`tab ${id}`),
    here: () => place.here,
    failed: why => did.push(why),
    changed: () => {},
    after: (ms, fn) => {
      assert.equal(ms, EFFORT_CLICK_MS)
      timers.add(fn)
      return () => { timers.delete(fn) }
    },
  })
  return { clicks, channels, did, timers, place, elapse: () => { for (const fn of [...timers]) { timers.delete(fn); fn() } } }
}

describe('a plain click on an effort', () => {
  test('at once: a known channel opens in the centre; with none, or channels off, the tab opens', () => {
    const s = setup()
    s.channels.a = { is: 'known', id: 'c_a' }
    s.channels.b = { is: 'none' }
    s.channels.c = { is: 'off' }
    for (const id of ['a', 'b', 'c']) s.clicks.click(id)
    assert.deepEqual(s.did, ['channel c_a', 'tab b', 'tab c'])
    assert.equal(s.clicks.waiting, undefined)
    assert.equal(s.timers.size, 0)
  })

  test('waiting: nothing opens until the channel is listed, then it opens once and no timer is left', () => {
    const s = setup()
    s.channels.a = { is: 'waiting' }
    s.clicks.click('a')
    s.clicks.check()
    assert.deepEqual(s.did, [])
    assert.equal(s.clicks.waiting, 'a')
    s.channels.a = { is: 'known', id: 'c_a' }
    s.clicks.check()
    s.clicks.check()
    s.elapse()
    assert.deepEqual(s.did, ['channel c_a'])
    assert.equal(s.clicks.waiting, undefined)
    assert.equal(s.timers.size, 0)
  })

  test('only the last click waits, with one timer; a click that opens something at once drops the one that waits', () => {
    const s = setup()
    s.channels.a = { is: 'waiting' }
    s.channels.b = { is: 'waiting' }
    s.clicks.click('a')
    s.clicks.click('b')
    s.clicks.click('b')
    assert.equal(s.timers.size, 1)
    s.channels.a = { is: 'known', id: 'c_a' }
    s.clicks.check()
    assert.deepEqual(s.did, [], 'the first click opens nothing any more')
    s.channels.c = { is: 'none' }
    s.clicks.click('c')
    s.channels.b = { is: 'known', id: 'c_b' }
    s.clicks.check()
    s.elapse()
    assert.deepEqual(s.did, ['tab c'])
  })

  test('the time runs out: the person is told and nothing opens, even when the channel comes later; the next click opens it', () => {
    const s = setup()
    s.channels.a = { is: 'waiting' }
    s.clicks.click('a')
    s.elapse()
    assert.deepEqual(s.did, ['late'])
    s.channels.a = { is: 'known', id: 'c_a' }
    s.clicks.check()
    assert.deepEqual(s.did, ['late'])
    s.clicks.click('a')
    assert.deepEqual(s.did, ['late', 'channel c_a'])
  })

  test('the channel is not made while the click waits: told, nothing opens; the next click opens the tab', () => {
    const s = setup()
    s.channels.a = { is: 'waiting' }
    s.clicks.click('a')
    s.channels.a = { is: 'none' }
    s.clicks.check()
    s.clicks.check()
    s.elapse()
    assert.deepEqual(s.did, ['none'])
    s.clicks.click('a')
    assert.deepEqual(s.did, ['none', 'tab a'])
  })

  test('channels is turned off while the click waits: told that it is not available', () => {
    const s = setup()
    s.channels.a = { is: 'waiting' }
    s.clicks.click('a')
    s.channels.a = { is: 'off' }
    s.clicks.check()
    assert.deepEqual(s.did, ['late'])
  })

  test('dropped in silence: the person went elsewhere, the effort went, or the place of the click is out of view', () => {
    const ways: Record<string, (s: ReturnType<typeof setup>) => void> = {
      cancelled: s => { s.clicks.cancel() },
      gone: s => { s.channels.a = { is: 'gone' }; s.clicks.check() },
      away: s => { s.place.here = false; s.clicks.check(); s.place.here = true },
      'away when the time runs out': s => { s.place.here = false; s.elapse(); s.place.here = true },
      'away as the channel comes': s => { s.place.here = false; s.channels.a = { is: 'known', id: 'c_a' }; s.clicks.check(); s.place.here = true },
    }
    for (const [how, go] of Object.entries(ways)) {
      const s = setup()
      s.channels.a = { is: 'waiting' }
      s.clicks.click('a')
      go(s)
      assert.equal(s.clicks.waiting, undefined, how)
      assert.equal(s.timers.size, 0, how)
      s.channels.a = { is: 'known', id: 'c_a' }
      s.clicks.check()
      s.elapse()
      assert.deepEqual(s.did, [], how)
    }
  })
})
