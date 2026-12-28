// Deafen (canais-surdo, step 3): the person puts a member out of the conversation and calls it back. Over the real store and
// a fake core: a muted member stays muted through it; a deafened owner commands nothing and never brings itself back; a poll
// closes without the deafened one, its default `to` leaves it out, naming it is refused, and a deafened author's result waits
// for its return; what waited in the queue for it is cancelled (a line and a poll's request, asked again on the return); and
// while it is out not one delivery reaches it, until the return notice with the gap.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { DeliveryMessage } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { deafenRefusal, isCalled, moderateRefusal, pollResult, sayRefusal, USER, type Channel, type OpenPoll } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

describe('deafen: the pure rules', () => {
  const ch = {
    name: 'obra', owner: { kind: 'agent', id: 'a', name: 'alfa' },
    members: { a: { name: 'alfa', deafened: { since: 'x', by: 'user' } }, b: { name: 'bravo', deafened: { since: 'x', by: 'user' }, muted: { since: 'x', by: 'user' } }, c: { name: 'charlie' } },
  } as unknown as Channel
  test('a deafened member does not speak (deafened before muted), a deafened owner does not command, only the person deafens', () => {
    assert.equal(sayRefusal('b', ch), 'deafened')
    assert.equal(sayRefusal('c', ch), undefined)
    assert.equal(moderateRefusal('a', ch), 'deafened')
    assert.equal(moderateRefusal('c', ch), 'not-owner')
    const hers = { ...ch, owner: { kind: 'user' } } as unknown as Channel
    assert.equal(moderateRefusal(USER, ch), 'not-owner')
    assert.equal(moderateRefusal(USER, hers), undefined)
    assert.equal(deafenRefusal('a', ch, 'a'), 'not-moderator', 'never the agent itself, owner or not')
    assert.equal(deafenRefusal(USER, ch, 'b'), 'not-owner', 'nor the person in a channel of another')
    assert.equal(deafenRefusal(USER, hers, 'z'), 'not-member')
    assert.equal(deafenRefusal(USER, hers, 'b'), undefined)
  })
  test('a deafened called is not called and comes out of the result as deafened', () => {
    const p: OpenPoll = {
      seq: 3, author: { id: USER, name: 'Guga' }, type: 'ok', question: 'q', options: ['ok', 'não ok'], closesAt: '2026-12-08T10:10:00Z',
      to: [{ id: 'b', name: 'bravo' }, { id: 'c', name: 'charlie' }], votes: { c: { option: 1, at: 'x', name: 'charlie' } },
    }
    assert.equal(isCalled(ch, p, 'b'), false)
    assert.deepEqual(pollResult(ch, p, { by: 'all-voted' }, () => 'no-answer').missing, [{ id: 'b', name: 'bravo', why: 'deafened' }])
  })
})

describe('deafen: the fan-out over the real store', () => {
  let home: string
  let ch: Channels
  /** Every delivery, in order: to whom and what. */
  const sent: Array<{ to: string; msg: DeliveryMessage; id: string }> = []
  /** The core's queue: what a `queued` delivery left waiting (the slot Q always queues). */
  const queue: Array<{ id: string; slotId: string }> = []
  const cancelled: string[] = []
  const slot = (id: string, name: string) => ({ slotId: id, kind: 'claude', status: 'running', name, cwd: '/x' })
  const SLOTS: Record<string, ReturnType<typeof slot>> = { A: slot('A', 'alfa'), B: slot('B', 'bravo'), C: slot('C', 'charlie'), Q: slot('Q', 'quebec') }
  const to = (who: string) => sent.filter((s) => s.to === who)
  const flush = async (): Promise<void> => { await new Promise((r) => setTimeout(r, 20)) }
  let obra: string

  before(async () => {
    home = tempHome()
    const none = { dispose: () => {} }
    const api = {
      slots: { get: (s: string) => SLOTS[s], list: () => Object.values(SLOTS), onState: () => none, userTypedAt: () => undefined },
      delivery: {
        onDidDeliver: () => none,
        deliver: async (slotId: string, msg: DeliveryMessage) => {
          const id = `r${sent.length + 1}`
          sent.push({ to: slotId, msg, id })
          if (slotId === 'Q') { queue.push({ id, slotId }); return { id, slotId, state: 'queued', at: '' } }
          return { id, slotId, state: 'inside', at: '' }
        },
        pending: (slotId: string) => queue.filter((p) => p.slotId === slotId),
        cancel: (id: string) => {
          const i = queue.findIndex((p) => p.id === id)
          if (i < 0) return false
          queue.splice(i, 1)
          cancelled.push(id)
          return true
        },
        routeOf: (s: string) => (s === 'Q' ? 'wait' : 'inside'), hasTools: () => true,
      },
      attention: { seen: () => {} },
      events: { emit: () => {} },
      settings: { get: () => undefined }, log: () => {},
    } as unknown as ChannelsApi
    ch = createChannels(api, await openStore(fsIo, home))
    const made = await ch.create('A', { name: 'obra' })
    assert.ok(made.ok)
    obra = made.channel.id
    for (const a of ['B', 'C', 'Q']) assert.ok((await ch.join(a, obra)).ok)
    // The person commands here: the room is hers.
    await ch.store.setOwner(obra, { kind: 'user' })
    await flush()
  })
  after(async () => { ch?.dispose(); await removeHome(home) })

  const member = (id: string) => ch.store.get(obra)!.members[id]!

  test('muted before stays muted after: deafen and undeafen never touch `muted`; out, it is refused as deafened; back, as muted', async () => {
    assert.ok((await ch.mute(USER, obra, 'B')).ok)
    const muted = member('B').muted
    const d = await ch.deafen(USER, obra, 'B')
    assert.ok(d.ok && d.changed)
    assert.deepEqual(member('B').muted, muted)
    assert.ok(member('B').deafened)
    assert.equal(sayRefusal('B', ch.store.get(obra)!), 'deafened')
    const said = await ch.say('B', obra, { body: 'oi' })
    assert.equal(said.ok ? 'ok' : said.error, 'deafened')
    const reacted = await ch.react('B', obra, { seq: 1, reaction: 'agree' })
    assert.equal(reacted.ok ? 'ok' : reacted.error, 'deafened')
    const again = await ch.deafen(USER, obra, 'B')
    assert.ok(again.ok && !again.changed, 'already out: nothing changes')

    const last = await ch.store.lastSeq(obra)
    const u = await ch.undeafen(USER, obra, 'B')
    assert.ok(u.ok && u.changed)
    assert.deepEqual(member('B').muted, muted, 'still muted')
    assert.equal(member('B').deafened, undefined)
    assert.equal(member('B').from, last + 1, 'its new window opens after the last line')
    const after = await ch.say('B', obra, { body: 'oi' })
    assert.equal(after.ok ? 'ok' : after.error, 'muted')
    assert.ok((await ch.unmute(USER, obra, 'B')).ok)
  })

  test('a deafened owner commands nothing and never brings itself back; neither does any agent nor a cli client', async () => {
    assert.ok((await ch.deafen(USER, obra, 'A')).ok)
    assert.ok((await ch.give(USER, obra, 'A')).ok)
    const back = await ch.undeafen('A', obra, 'A')
    assert.equal(back.ok ? 'ok' : back.error, 'not-moderator')
    const byOther = await ch.undeafen('C', obra, 'A')
    assert.equal(byOther.ok ? 'ok' : byOther.error, 'not-moderator')
    for (const r of [await ch.mute('A', obra, 'C'), await ch.remove('A', obra, 'C'), await ch.close('A', obra), await ch.rename('A', obra, 'outra'), await ch.say('A', obra, { body: 'mando eu' })]) {
      assert.equal(r.ok ? 'ok' : r.error, 'deafened')
    }
    // The pipe: only the app asks for it.
    const handlers = new Map<string, (args: unknown, ctx: unknown) => Promise<any>>()
    const reqApi = { requests: { handle: (name: string, fn: any) => { handlers.set(name, fn); return { dispose: () => {} } } }, slots: { get: () => undefined }, delivery: { routeOf: () => 'inside' } }
    const disposables = registerChannelRequests(reqApi as never, Promise.resolve(ch))
    for (const client of ['cli', 'test', 'remote']) {
      await assert.rejects(handlers.get('undeafen')!({ channel: obra, agent: 'A' }, { client }), (e: any) => e.code === 'not-moderator', client)
    }
    assert.ok(member('A').deafened, 'still out')
    await assert.rejects(handlers.get('undeafen')!({ channel: obra, agent: 'A' }, { client: 'app' }), (e: any) => e.code === 'not-owner' && /só o dono do canal/.test(e.message))
    assert.ok((await ch.give(USER, obra, USER)).ok, 'she takes the channel, and commands it')
    const r = await handlers.get('undeafen')!({ channel: obra, agent: 'A' }, { client: 'app' })
    assert.equal(r.already, false)
    assert.match(r.gap, /^\d\d:\d\d a \d\d:\d\d$/)
    disposables.forEach((d) => d.dispose())
    assert.equal(member('A').deafened, undefined)
  })

  test('a poll closes without the deafened one; its default to leaves it out; naming it is refused; it votes on nothing', async () => {
    const p = await ch.poll(USER, obra, { question: 'Seguimos?', to: ['B', 'C'] })
    assert.ok(p.ok)
    const seq = p.line.seq
    const voted = await ch.vote('C', obra, { poll: seq, vote: 1 })
    assert.ok(voted.ok && !voted.closed, 'bravo still owes')
    assert.ok((await ch.deafen(USER, obra, 'B')).ok)
    await flush()
    assert.equal(ch.store.get(obra)!.polls?.[String(seq)], undefined, 'it closed: bravo was the last one called')
    const [closeLine] = (await ch.store.since(obra, seq)).filter((l) => l.event?.type === 'poll-close')
    assert.equal(closeLine?.result?.by, 'all-voted')
    assert.deepEqual(closeLine?.result?.missing, [{ id: 'B', name: 'bravo', why: 'deafened' }])

    const named = await ch.poll(USER, obra, { question: 'E agora?', to: ['B'] })
    assert.equal(named.ok ? 'ok' : named.error, 'deafened')
    const dflt = await ch.poll('C', obra, { question: 'Sem o bravo?' })
    assert.ok(dflt.ok)
    assert.deepEqual(dflt.poll.to.map((t) => t.id).sort(), ['A', 'Q'], 'the default calls who hears, never the deafened one')
    const vote = await ch.vote('B', obra, { poll: dflt.line.seq, vote: 1 })
    assert.equal(vote.ok ? 'ok' : vote.error, 'deafened')
    assert.ok((await ch.pollClose(USER, obra, dflt.line.seq)).ok)
    assert.ok((await ch.undeafen(USER, obra, 'B')).ok)
  })

  test('a deafened author gets its result only when it hears again, after the return notice with the gap', async () => {
    const p = await ch.poll('C', obra, { question: 'Topa?', to: ['A'] })
    assert.ok(p.ok)
    assert.ok((await ch.deafen(USER, obra, 'C')).ok)
    const mark = to('C').length
    const v = await ch.vote('A', obra, { poll: p.line.seq, vote: 1 })
    assert.ok(v.ok && v.closed)
    assert.equal(to('C').length, mark, 'nothing reaches the deafened author: its result is held')
    assert.deepEqual(member('C').deafened?.results, [v.closed.line.seq])
    assert.ok((await ch.undeafen(USER, obra, 'C')).ok)
    const got = to('C').slice(mark)
    assert.equal(got.length, 2)
    assert.match(got[0]!.msg.body, /você esteve fora de \d\d:\d\d a \d\d:\d\d/)
    assert.match(got[0]!.msg.gap ?? '', /^\d\d:\d\d a \d\d:\d\d$/)
    assert.equal(got[1]!.msg.poll?.poll, `obra#${p.line.seq}`, 'then the result it was owed')
  })

  test('what waited in the queue for it is cancelled (a line and a poll request); out, it gets nothing; back, the request is asked again', async () => {
    // Q's pane is with the person: everything to it waits in the queue.
    const said = await ch.say(USER, obra, { body: 'antes' })
    assert.ok(said.ok)
    assert.equal(said.receipts.Q, 'queued')
    const lineReceipt = to('Q').at(-1)!.id
    const p = await ch.poll(USER, obra, { question: 'Vale?', to: ['Q', 'A'] })
    assert.ok(p.ok)
    const requestReceipt = to('Q').at(-1)!.id
    assert.equal(to('Q').at(-1)!.msg.kind, 'request')

    assert.ok((await ch.deafen(USER, obra, 'Q')).ok)
    assert.ok(cancelled.includes(lineReceipt), 'the waiting line was taken out of the queue')
    assert.ok(cancelled.includes(requestReceipt), 'and the waiting request')
    assert.equal(ch.store.get(obra)!.polls?.[String(p.line.seq)]?.asked?.Q, undefined, 'it leaves `asked`: asked again on the return')
    assert.match(to('Q').at(-1)!.msg.body, /você está fora da conversa de #obra até ser chamado de volta/)

    const mark = to('Q').length
    for (const body of ['segredo um', 'segredo dois']) assert.ok((await ch.say(USER, obra, { body })).ok)
    assert.ok((await ch.say('A', obra, { body: 'segredo três' })).ok)
    assert.equal(to('Q').length, mark, 'zero deliveries while it is out')

    assert.ok((await ch.undeafen(USER, obra, 'Q')).ok)
    const got = to('Q').slice(mark)
    assert.equal(got[0]!.msg.kind, 'notice')
    assert.ok(got[0]!.msg.gap, 'the next delivery carries the gap')
    assert.ok(got.every((g) => !/segredo/.test(g.msg.body)), 'never a word of what was said')
    assert.ok(got.some((g) => g.msg.kind === 'request' && g.msg.ref === `obra#${p.line.seq}`), 'the open poll asks it again')
  })
})
