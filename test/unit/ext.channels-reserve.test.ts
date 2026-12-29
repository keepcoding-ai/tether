// Reserved conversation (canais-surdo, step 5): the person talks with only part of the room. Over the real store and a fake
// core: who is left out gets nothing and speaks nothing while it lasts; one deafened on its own stays deafened after the end;
// one who joins meanwhile (by itself, or by its desk) hears nothing until the end; the person's speech carries the audience her
// screen showed and is refused `audience-changed` when it moved; who heard gets the lines marked `reserved`, and who was out
// gets the gap on its next delivery after the end, never at the start.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { DeliveryMessage } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { readVerb } from '../../extensions/channels/daemon/verbs/read.ts'
import type { VerbCaller } from '../../src/daemon/door/types.ts'
import { hears, moderateRefusal, outOf, reserveRefusal, sayRefusal, USER, visibleTo, type Channel } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

describe('reserve: the pure rules', () => {
  const ch = {
    name: 'obra', owner: { kind: 'agent', id: 'a', name: 'alfa' },
    members: { a: { name: 'alfa', from: 1 }, b: { name: 'bravo', from: 1 }, c: { name: 'charlie', from: 1, deafened: { since: 'x', by: 'user' } } },
    reserved: { since: 'x', by: 'user', heard: ['b', 'c'] },
  } as unknown as Channel
  test('only the heard hear; one deafened on its own stays deafened even when named; the owner left out commands nothing', () => {
    assert.equal(hears(ch, 'a'), false)
    assert.equal(hears(ch, 'b'), true)
    assert.equal(hears(ch, 'c'), false, 'deafened wins over heard')
    assert.equal(outOf(ch, 'a'), 'reserved')
    assert.equal(outOf(ch, 'c'), 'deafened')
    assert.equal(sayRefusal('a', ch), 'reserved')
    assert.equal(moderateRefusal('a', ch), 'reserved')
    assert.equal(sayRefusal(USER, ch), undefined)
    assert.equal(visibleTo('a', 5, ch), false, 'its open window is closed while it lasts')
    assert.equal(visibleTo('b', 5, ch), true)
  })
  test('only the person reserves, once at a time, with members only', () => {
    const hers = { ...ch, owner: { kind: 'user' } } as unknown as Channel
    const open = { ...hers, reserved: undefined } as unknown as Channel
    assert.equal(reserveRefusal('a', open, []), 'not-moderator')
    assert.equal(reserveRefusal(USER, { ...ch, reserved: undefined } as unknown as Channel, []), undefined, 'in a channel of another too')
    assert.equal(reserveRefusal(USER, hers, []), 'already-reserved')
    assert.equal(reserveRefusal(USER, open, ['z']), 'not-member')
    assert.equal(reserveRefusal(USER, open, []), undefined, 'she alone is a reserved conversation too')
  })
})

describe('reserve: the fan-out over the real store', () => {
  let home: string
  let ch: Channels
  const sent: Array<{ to: string; msg: DeliveryMessage }> = []
  const slot = (id: string, name: string) => ({ slotId: id, kind: 'claude', status: 'running', name, cwd: '/x' })
  const SLOTS: Record<string, ReturnType<typeof slot>> = { A: slot('A', 'alfa'), B: slot('B', 'bravo'), C: slot('C', 'charlie'), D: slot('D', 'delta'), E: slot('E', 'eco'), F: slot('F', 'foxtrot') }
  const to = (who: string) => sent.filter((s) => s.to === who)
  let obra: string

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
    for (const a of ['B', 'C']) assert.ok((await ch.join(a, obra)).ok)
    // The person commands here: the room is hers.
    await ch.store.setOwner(obra, { kind: 'user' })
    assert.ok((await ch.say(USER, obra, { body: 'linha de antes' })).ok)
  })
  after(async () => { ch?.dispose(); await removeHome(home) })

  const member = (id: string) => ch.store.get(obra)!.members[id]!
  const rev = () => ch.store.get(obra)!.audRev ?? 0

  test('a deafened one stays deafened after the end; who was out hears again from the line after, the gap on its next delivery', async () => {
    assert.ok((await ch.deafen(USER, obra, 'C')).ok)
    const before = sent.length
    const r = await ch.reserve(USER, obra, ['B'])
    assert.ok(r.ok, JSON.stringify(r))
    assert.deepEqual(r.out, ['A'], 'C was already out on its own')
    assert.equal(sent.length, before, 'starting delivers nothing, not even to who is left out (decision 5)')
    assert.equal(hears(ch.store.get(obra)!, 'A'), false)

    // Inside: only B gets the line, marked reserved; A is refused, C too (as deafened).
    const said = await ch.say(USER, obra, { body: 'segredo' })
    assert.ok(said.ok)
    assert.equal(said.line.reserved, true)
    assert.deepEqual(Object.keys(said.receipts), ['B'])
    assert.equal(to('B').at(-1)!.msg.reserved, true)
    const a = await ch.say('A', obra, { body: 'oi' })
    assert.equal(a.ok ? 'ok' : a.error, 'reserved')
    const close = await ch.close('A', obra)
    assert.equal(close.ok ? 'ok' : close.error, 'not-owner')
    const pageA = await ch.store.page(obra, 'A', { since: 0 }, 100)
    assert.ok(!pageA.lines.some((l) => l.body.includes('segredo') || l.event?.type === 'reserve'), 'A reads neither the speech nor the start line')

    // The end: A back with a new window, C still deafened.
    const last = await ch.store.lastSeq(obra)
    const u = await ch.unreserve(USER, obra)
    assert.ok(u.ok && u.changed)
    assert.equal(sent.length > 0 && to('A').some((s) => s.msg.body.includes('segredo')), false)
    assert.equal(member('A').from, last + 1)
    assert.ok(member('A').gap, 'A owes the gap')
    assert.ok(member('C').deafened, 'C stays deafened after the end')
    assert.equal(member('C').gap, undefined, 'C gets its gap when it is called back, not here')
    assert.equal(hears(ch.store.get(obra)!, 'C'), false)

    const n = to('A').length
    assert.ok((await ch.say(USER, obra, { body: 'depois' })).ok)
    const next = to('A').slice(n)
    assert.equal(next.length, 1)
    assert.match(next[0]!.msg.gap ?? '', /^\d\d:\d\d a \d\d:\d\d$/, 'the gap rides on the next delivery')
    assert.equal(next[0]!.msg.reserved, undefined)
    assert.equal(member('A').gap, undefined, 'and only once')
    assert.equal(to('C').some((s) => s.msg.body === 'depois'), false)
    assert.ok((await ch.undeafen(USER, obra, 'C')).ok)
  })

  test('one who joins during the reservation (by itself, or by its desk) hears nothing until the end', async () => {
    assert.ok((await ch.reserve(USER, obra, ['B'])).ok)
    const j = await ch.join('D', obra)
    assert.ok(j.ok && !j.already)
    assert.equal(hears(ch.store.get(obra)!, 'D'), false)
    assert.equal(to('D').length, 0, 'not even its join notice while it lasts')

    // The desk's channel: its owner reserves with nobody, then a pane enters the desk.
    const opened = await ch.desk.open('mesa1', { name: 'mesa', title: 'Mesa', owner: 'E', panes: [] })
    assert.ok(opened.ok)
    const desk = opened.channel.id
    assert.ok((await ch.reserve(USER, desk, [])).ok)
    const entered = await ch.desk.enter(desk, 'F')
    assert.ok(entered.ok && entered.joined)
    assert.equal(hears(ch.store.get(desk)!, 'F'), false)
    const fBefore = to('F').length
    assert.ok((await ch.say(USER, desk, { body: 'só eu' })).ok)
    assert.equal(to('F').length, fBefore, 'F hears nothing')
    assert.equal(to('E').some((s) => s.msg.body === 'só eu'), false, 'nor the desk owner left out')
    const sayF = await ch.say('F', desk, { body: 'oi' })
    assert.equal(sayF.ok ? 'ok' : sayF.error, 'reserved')

    // Closing the channel ends it: the close line reaches them, with the gap.
    const closed = await ch.close(USER, obra)
    assert.ok(closed.ok)
    assert.equal(ch.store.get(obra)!.reserved, undefined)
    const dClose = to('D').find((s) => s.msg.ref === `obra#${closed.line.seq}`)
    assert.ok(dClose, 'D gets the close line')
    assert.ok(dClose.msg.gap, 'with the gap')
    assert.ok((await ch.unreserve(USER, desk)).ok)
    assert.equal(hears(ch.store.get(desk)!, 'F'), true)
  })

  test('audience-changed: the person\'s speech carries the audRev her screen showed; a change of who hears refuses it', async () => {
    const made = await ch.create(USER, { name: 'sala' })
    assert.ok(made.ok)
    const sala = made.channel.id
    for (const a of ['B', 'C']) assert.ok((await ch.join(USER, sala, a)).ok)
    const r = await ch.reserve(USER, sala, ['B'])
    assert.ok(r.ok)
    const shown = r.channel.audRev ?? 0
    assert.ok((await ch.say(USER, sala, { body: 'um', audRev: shown })).ok, 'the same audience: said')
    // B leaves the reserved conversation's room: who hears changed.
    assert.ok((await ch.leave('B', sala)).ok)
    const stale = await ch.say(USER, sala, { body: 'dois', audRev: shown })
    assert.equal(stale.ok ? 'ok' : stale.error, 'audience-changed')
    // Back by itself during the reservation, B is a joiner: it does not hear, and who hears is the same.
    const now = ch.store.get(sala)!.audRev
    assert.ok((await ch.join('B', sala)).ok)
    assert.equal(hears(ch.store.get(sala)!, 'B'), false)
    assert.equal(ch.store.get(sala)!.audRev, now, 'a joiner who does not hear does not move audRev')
    assert.ok((await ch.unreserve(USER, sala)).ok)
    const ended = await ch.say(USER, sala, { body: 'três', audRev: now })
    assert.equal(ended.ok ? 'ok' : ended.error, 'audience-changed', 'the screen thought it reserved and it is not')
    assert.ok(rev() >= 0)
  })
})

describe('reserve: what is owed on return (stopped pane, poll author out) and the read', () => {
  let home: string
  let ch: Channels
  const sent: Array<{ to: string; msg: DeliveryMessage }> = []
  const slot = (id: string, name: string) => ({ slotId: id, kind: 'claude', status: 'running', name, cwd: '/x' })
  const SLOTS: Record<string, ReturnType<typeof slot>> = { A: slot('A', 'alfa'), B: slot('B', 'bravo') }
  const to = (who: string) => sent.filter((s) => s.to === who)
  let obra: string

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
  })
  after(async () => { ch?.dispose(); await removeHome(home) })

  const member = (id: string) => ch.store.get(obra)!.members[id]!
  /** The author A opens a poll for B, the person reserves with only B, B votes: the poll closes while A is out. */
  async function closedWhileOut(): Promise<number> {
    const p = await ch.poll('A', obra, { question: 'Topa?', to: ['B'] })
    assert.ok(p.ok)
    assert.ok((await ch.reserve(USER, obra, ['B'])).ok)
    const mark = to('A').length
    const v = await ch.vote('B', obra, { poll: p.line.seq, vote: 1 })
    assert.ok(v.ok && v.closed)
    assert.equal(to('A').length, mark, 'nothing reaches the author while it is out')
    assert.deepEqual(member('A').owed?.results, [v.closed.line.seq], 'its result is held')
    return p.line.seq
  }

  test('a poll author out of the reservation gets its result when it ends, with the gap', async () => {
    const seq = await closedWhileOut()
    const mark = to('A').length
    assert.ok((await ch.unreserve(USER, obra)).ok)
    const got = to('A').slice(mark)
    assert.equal(got.length, 1)
    assert.equal(got[0]!.msg.poll?.poll, `obra#${seq}`)
    assert.match(got[0]!.msg.gap ?? '', /^\d\d:\d\d a \d\d:\d\d$/, 'the gap rides on it')
    assert.equal(member('A').owed, undefined, 'owed once')
    assert.equal(member('A').gap, undefined)
  })

  test('a pane stopped at the end of the reservation gets the notice with the gap and its kept result when it runs again', async () => {
    const seq = await closedWhileOut()
    SLOTS.A!.status = 'stopped'
    const mark = to('A').length
    assert.ok((await ch.unreserve(USER, obra)).ok)
    assert.equal(to('A').length, mark, 'a stopped pane gets nothing now')
    assert.equal(member('A').owed?.notice, 'unreserve')
    SLOTS.A!.status = 'running'
    await ch.spawned('A')
    const got = to('A').slice(mark)
    assert.equal(got.length, 2)
    assert.match(got[0]!.msg.body, /conversa reservada .* encerrada/)
    assert.match(got[0]!.msg.gap ?? '', /^\d\d:\d\d a \d\d:\d\d$/)
    assert.equal(got[1]!.msg.poll?.poll, `obra#${seq}`)
    assert.equal(member('A').owed, undefined)
    assert.equal(member('A').gap, undefined)
  })

  test('a pane stopped when it is undeafened gets the return notice with the gap and its kept result when it runs again', async () => {
    const p = await ch.poll('A', obra, { question: 'Fecha?', to: ['B'] })
    assert.ok(p.ok)
    assert.ok((await ch.deafen(USER, obra, 'A')).ok)
    const v = await ch.vote('B', obra, { poll: p.line.seq, vote: 1 })
    assert.ok(v.ok && v.closed)
    assert.deepEqual(member('A').deafened?.results, [v.closed.line.seq])
    SLOTS.A!.status = 'stopped'
    const mark = to('A').length
    assert.ok((await ch.undeafen(USER, obra, 'A')).ok)
    assert.equal(to('A').length, mark)
    SLOTS.A!.status = 'running'
    await ch.spawned('A')
    const got = to('A').slice(mark)
    assert.equal(got.length, 2)
    assert.match(got[0]!.msg.body, /você esteve fora de \d\d:\d\d a \d\d:\d\d/)
    assert.match(got[0]!.msg.gap ?? '', /^\d\d:\d\d a \d\d:\d\d$/)
    assert.equal(got[1]!.msg.poll?.poll, `obra#${p.line.seq}`)
    assert.equal(member('A').owed, undefined)
  })

  test('the read text marks the speech said in a reserved conversation "(reservada)", and only that one', async () => {
    assert.ok((await ch.reserve(USER, obra, ['B'])).ok)
    assert.ok((await ch.say(USER, obra, { body: 'só entre nós' })).ok)
    assert.ok((await ch.unreserve(USER, obra)).ok)
    assert.ok((await ch.say(USER, obra, { body: 'para todos' })).ok)
    const caller = { slotId: 'B', state: SLOTS.B, via: 'mcp', proven: true } as unknown as VerbCaller
    const r = await readVerb.run({ api: {}, channels: ch } as never, caller, { canal: 'obra' })
    const rows = r.text.split('\n')
    assert.match(rows.find((l) => l.includes('só entre nós')) ?? '', /\(reservada\)$/)
    assert.doesNotMatch(rows.find((l) => l.includes('para todos')) ?? '', /reservada/)
  })
})
