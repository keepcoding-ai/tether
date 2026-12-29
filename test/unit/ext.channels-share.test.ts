// Share (canais-surdo, step 6): the person shares a speech (or a stretch) with an agent that did not see it. Over the real store
// and a fake core: the stretch joins the agent's windows (it reads the speech and the reactions on it, never the neighbor, which
// stays `unknown-line`), ONE line in the channel says so, and the speech is delivered marked `sharedBy`. One deafened, out of a
// reserved conversation or not running gets it when it hears and runs again, the gap riding along. Only the person shares.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { DeliveryMessage } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { lineVisibleTo, shareRefusal, USER, type Channel } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

describe('share: the pure rule', () => {
  const ch = { name: 'obra', owner: { kind: 'user' }, members: { a: { name: 'alfa' } } } as unknown as Channel
  test('only the person, with a member, a stretch of lines that exist, on an open channel', () => {
    assert.equal(shareRefusal(USER, ch, 'a', 2, 3, 5), undefined)
    assert.equal(shareRefusal('a', ch, 'a', 2, 3, 5), 'not-moderator')
    assert.equal(shareRefusal(USER, { ...ch, owner: { kind: 'agent', id: 'a', name: 'alfa' } } as Channel, 'a', 2, 3, 5), undefined, 'in a channel of another too')
    assert.equal(shareRefusal(USER, ch, 'z', 2, 3, 5), 'not-member')
    assert.equal(shareRefusal(USER, ch, 'a', 0, 3, 5), 'unknown-line')
    assert.equal(shareRefusal(USER, ch, 'a', 4, 3, 5), 'unknown-line')
    assert.equal(shareRefusal(USER, ch, 'a', 5, 6, 5), 'unknown-line')
    assert.equal(shareRefusal(USER, { ...ch, closed: { at: 'x', by: USER } } as Channel, 'a', 2, 3, 5), 'closed')
  })
})

describe('share: the fan-out over the real store', () => {
  let home: string
  let ch: Channels
  const sent: Array<{ to: string; msg: DeliveryMessage }> = []
  const slot = (id: string, name: string) => ({ slotId: id, kind: 'claude', status: 'running', name, cwd: '/x' })
  const SLOTS: Record<string, ReturnType<typeof slot>> = { A: slot('A', 'alfa'), B: slot('B', 'bravo'), C: slot('C', 'charlie'), D: slot('D', 'delta'), E: slot('E', 'eco') }
  const to = (who: string) => sent.filter((s) => s.to === who)
  let obra: string
  let secret: number
  let neighbor: number

  before(async () => {
    home = tempHome()
    const none = { dispose: () => {} }
    const api = {
      slots: { get: (s: string) => SLOTS[s], list: () => Object.values(SLOTS), onState: () => none, userTypedAt: () => undefined },
      delivery: {
        onDidDeliver: () => none,
        deliver: async (slotId: string, msg: DeliveryMessage) => { sent.push({ to: slotId, msg }); return { id: `r${sent.length}`, slotId, state: 'inside', at: '' } },
        pending: () => [], cancel: () => false, routeOf: () => 'inside', hasTools: () => true,
      },
      attention: { seen: () => {} },
      events: { emit: () => {} },
      settings: { get: () => undefined }, log: () => {},
    } as unknown as ChannelsApi
    ch = createChannels(api, await openStore(fsIo, home))
    const made = await ch.create('A', { name: 'obra' })
    assert.ok(made.ok)
    obra = made.channel.id
    assert.ok((await ch.join('B', obra)).ok)
    // The person commands here: the room is hers.
    await ch.store.setOwner(obra, { kind: 'user' })
    const s1 = await ch.say(USER, obra, { body: 'a fala compartilhada' })
    const s2 = await ch.say('B', obra, { body: 'a fala vizinha' })
    assert.ok(s1.ok && s2.ok)
    secret = s1.line.seq
    neighbor = s2.line.seq
    assert.ok((await ch.react('B', obra, { seq: secret, reaction: 'agree' })).ok)
    assert.ok((await ch.react('A', obra, { seq: neighbor, reaction: 'seen' })).ok)
    // C, D and E join after: they see nothing of before.
    for (const a of ['C', 'D', 'E']) assert.ok((await ch.join(a, obra)).ok)
  })
  after(async () => { ch?.dispose(); await removeHome(home) })

  const member = (id: string) => ch.store.get(obra)!.members[id]!

  test('only the person shares; a stretch that does not exist is unknown-line', async () => {
    const byAgent = await ch.share('A', obra, 'C', secret, secret)
    assert.equal(byAgent.ok ? 'ok' : byAgent.error, 'not-moderator')
    const far = await ch.share(USER, obra, 'C', secret, 9999)
    assert.equal(far.ok ? 'ok' : far.error, 'unknown-line')
    const stranger = await ch.share(USER, obra, 'Z', secret, secret)
    assert.equal(stranger.ok ? 'ok' : stranger.error, 'not-member')
  })

  test('C gets the speech marked sharedBy, reads it and its reaction, never the neighbor; one line in the channel', async () => {
    const before = await ch.store.page(obra, 'C', { since: 0 }, 100)
    assert.ok(!before.lines.some((l) => l.seq === secret), 'C did not see it before')
    const n = to('C').length
    const r = await ch.share(USER, obra, 'C', secret, secret)
    assert.ok(r.ok, JSON.stringify(r))
    assert.equal(r.delivered, 1)
    assert.equal(r.line.event?.type, 'share')
    assert.match(r.line.body, /compartilhou com charlie a fala #\d+/)
    const got = to('C').slice(n)
    assert.equal(got.length, 1, 'only the shared speech is delivered')
    assert.equal(got[0]!.msg.body.startsWith('a fala compartilhada'), true)
    assert.ok(got[0]!.msg.sharedBy, 'marked sharedBy')
    assert.equal(member('C').shared, undefined, 'nothing owed after delivery')
    assert.deepEqual((await ch.store.audience(obra))['C'], [[secret, secret]])

    const page = await ch.store.page(obra, 'C', { since: 0 }, 100)
    assert.ok(page.lines.some((l) => l.seq === secret), 'C reads the shared speech')
    assert.ok(!page.lines.some((l) => l.seq === neighbor), 'never the neighbor')
    // The reactions follow their target (a read shows them on the speech it shows).
    const spans = (await ch.store.audience(obra))['C'] ?? []
    const seen = (await ch.store.history(obra, undefined, 100)).filter((l) => lineVisibleTo('C', l, ch.store.get(obra)!, spans))
    assert.ok(seen.some((l) => l.kind === 'reaction' && l.react?.seq === secret), 'it sees the reaction on it')
    assert.ok(!seen.some((l) => l.kind === 'reaction' && l.react?.seq === neighbor), 'never the reaction on the neighbor')
    const onNeighbor = await ch.react('C', obra, { seq: neighbor, reaction: 'agree' })
    assert.equal(onNeighbor.ok ? 'ok' : onNeighbor.error, 'unknown-line')
    assert.ok((await ch.react('C', obra, { seq: secret, reaction: 'seen' })).ok, 'it may react to what was shared')
    assert.ok(!to('B').some((s) => s.msg.sharedBy), 'nobody else gets a shared delivery')
  })

  test('a deafened one gets it when called back, after the notice with the gap', async () => {
    assert.ok((await ch.deafen(USER, obra, 'D')).ok)
    const n = to('D').length
    const r = await ch.share(USER, obra, 'D', secret, secret)
    assert.ok(r.ok)
    assert.equal(r.delivered, 0)
    assert.equal(to('D').length, n, 'nothing while it is out')
    assert.deepEqual(member('D').shared, [[secret, secret]], 'owed')
    assert.ok((await ch.undeafen(USER, obra, 'D')).ok)
    const got = to('D').slice(n)
    assert.ok(got[0]!.msg.gap, 'first the notice with the gap')
    const shared = got.find((s) => s.msg.sharedBy)
    assert.ok(shared && shared.msg.body.startsWith('a fala compartilhada'), 'then the shared speech')
    assert.equal(member('D').shared, undefined)
  })

  test('one out of a reserved conversation gets it at the end, with the gap', async () => {
    assert.ok((await ch.reserve(USER, obra, ['B'])).ok)
    const n = to('E').length
    const r = await ch.share(USER, obra, 'E', neighbor, neighbor)
    assert.ok(r.ok)
    assert.equal(r.delivered, 0)
    assert.equal(r.line.reserved, true, 'the share line in a reserved conversation is marked')
    assert.equal(to('E').length, n)
    assert.ok((await ch.unreserve(USER, obra)).ok)
    const got = to('E').slice(n)
    assert.equal(got.length, 1)
    assert.ok(got[0]!.msg.sharedBy)
    assert.equal(got[0]!.msg.body.startsWith('a fala vizinha'), true)
    assert.match(got[0]!.msg.gap ?? '', /^\d\d:\d\d a \d\d:\d\d$/, 'the gap rides on it')
    assert.equal(member('E').gap, undefined)
  })

  test('one that does not run gets it when it runs again', async () => {
    SLOTS.C!.status = 'stopped'
    const n = to('C').length
    const r = await ch.share(USER, obra, 'C', neighbor, neighbor)
    assert.ok(r.ok)
    assert.equal(r.delivered, 0)
    assert.equal(to('C').length, n)
    SLOTS.C!.status = 'running'
    await ch.spawned('C')
    const got = to('C').slice(n).filter((s) => s.msg.sharedBy)
    assert.equal(got.length, 1)
    assert.equal(got[0]!.msg.body.startsWith('a fala vizinha'), true)
    assert.deepEqual((await ch.store.audience(obra))['C']![0], [secret, neighbor], 'touching spans merge')
  })
})
