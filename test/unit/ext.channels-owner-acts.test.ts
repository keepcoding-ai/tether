// What the agent that owns a channel does to its speeches (pin, unpin, pins) and to its polls, by the registered verbs over the
// real store and a fake core: only what it sees, never to a plain member's hand, and never the person's words.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import type { DeliveryMessage, VerbCaller, VerbResult } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { createChannels, type Channels } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import type { VerbApi, VerbDef } from '../../extensions/channels/daemon/verbs/common.ts'
import { registerVerbs } from '../../extensions/channels/daemon/verbs.ts'
import { USER } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

describe('what the owner does to speeches and polls', () => {
  let home: string
  let ch: Channels
  let obra: string
  let sent: Array<{ to: string; msg: DeliveryMessage }>
  let slots: Record<string, { slotId: string; kind: string; status: string; name: string; cwd: string }>
  let verbs: Map<string, VerbDef>

  beforeEach(async () => {
    home = tempHome()
    sent = []
    verbs = new Map()
    slots = {}
    for (const [id, name] of [['A', 'alfa'], ['B', 'bravo'], ['C', 'charlie'], ['X', 'xis']]) slots[id!] = { slotId: id!, kind: 'claude', status: 'running', name: name!, cwd: '/x' }
    const none = { dispose: () => {} }
    const api = {
      slots: { get: (s: string) => slots[s], list: () => Object.values(slots), onState: () => none, userTypedAt: () => undefined },
      delivery: {
        onDidDeliver: () => none, pending: () => [], cancel: () => false, routeOf: () => 'inside', hasTools: () => true,
        deliver: async (slotId: string, msg: DeliveryMessage) => { sent.push({ to: slotId, msg }); return { id: `r${sent.length}`, slotId, state: 'inside', at: '' } },
      },
      verbs: { register: (v: VerbDef) => { verbs.set(v.name, v); return none }, instructions: () => none },
      attention: { seen: () => {} }, events: { emit: () => {} }, settings: { get: () => undefined }, log: () => {},
    } as unknown as VerbApi
    ch = createChannels(api, await openStore(fsIo, home))
    registerVerbs(api, Promise.resolve(ch))
    const made = await ch.create('A', { name: 'obra' })
    assert.ok(made.ok)
    obra = made.channel.id
    for (const a of ['B', 'C']) assert.ok((await ch.join('A', obra, a)).ok)
    sent.length = 0
  })
  afterEach(async () => { ch.dispose(); await removeHome(home) })

  const run = (who: string, name: string, args: Record<string, unknown>): Promise<VerbResult> =>
    (verbs.get(name)!.run as unknown as (c: VerbCaller, a: Record<string, unknown>) => Promise<VerbResult>)({ slotId: who, state: slots[who], via: 'mcp', proven: true } as unknown as VerbCaller, args)
  const data = (r: VerbResult): any => r.data
  const told = (body: string): string[] => sent.filter((s) => s.msg.body.includes(body)).map((s) => s.to).sort()
  const say = async (who: string, body: string): Promise<number> => { const r = await ch.say(who, obra, { body }); assert.ok(r.ok); return r.line.seq }
  const codeOf = (r: VerbResult): unknown => (r.isError ? data(r).error : 'ok')
  const pinned = (): number[] => ch.store.get(obra)!.pins ?? []

  test('pin and unpin: the owner does it to anyone\'s speech, the person\'s too; the others are told, it is not', async () => {
    const hers = await say(USER, 'da pessoa')
    const r = await run('A', 'pin', { canal: 'obra', seq: hers })
    assert.equal(r.isError, undefined, r.text)
    assert.deepEqual(pinned(), [hers])
    assert.deepEqual(told(`alfa fixou a fala #${hers}`), ['B', 'C'])
    assert.equal((await run('A', 'unpin', { canal: 'obra', seq: hers })).isError, undefined)
    assert.deepEqual(pinned(), [])
    assert.deepEqual(told(`alfa desafixou a fala #${hers}`), ['B', 'C'])
  })

  test('pin, unpin and pins: a plain member and an outsider are refused and nothing changes', async () => {
    const one = await say('B', 'uma')
    const two = await say('B', 'duas')
    assert.ok((await ch.pin(USER, obra, one, true)).ok)
    const last = await ch.store.lastSeq(obra)
    assert.equal(codeOf(await run('B', 'pin', { canal: 'obra', seq: two })), 'not-owner')
    assert.equal(codeOf(await run('B', 'unpin', { canal: 'obra', seq: one })), 'not-owner')
    assert.equal(codeOf(await run('X', 'pin', { canal: 'obra', seq: two })), 'unknown-line', 'one outside sees no line')
    for (const who of ['B', 'X']) {
      const r = await run(who, 'pins', { canal: 'obra' })
      assert.equal(codeOf(r), 'not-owner')
      assert.ok(!r.text.includes('uma'))
    }
    assert.deepEqual(pinned(), [one])
    assert.equal(await ch.store.lastSeq(obra), last)
  })

  test('pins: seq, author and the beginning of the text, in the order they were pinned', async () => {
    assert.deepEqual(data(await run('A', 'pins', { canal: 'obra' })).pins, [])
    const one = await say('B', 'primeira linha\nsegunda')
    const two = await say(USER, 'outra')
    for (const seq of [two, one]) assert.equal(codeOf(await run('A', 'pin', { canal: 'obra', seq })), 'ok')
    const r = await run('A', 'pins', { canal: 'obra' })
    assert.deepEqual(data(r).pins.map((p: any) => [p.seq, p.author, p.text]), [[two, 'usuário', 'outra'], [one, 'bravo', 'primeira linha']])
    assert.equal(r.text, `Fixadas em #obra:\n${two} usuário: outra\n${one} bravo: primeira linha`)
  })

  test('what the owner did not see (a reserved conversation, while it was deafened) it neither pins, unpins nor finds in pins', async () => {
    const seen = await say('B', 'vista')
    assert.ok((await ch.reserve(USER, obra, ['B'])).ok)
    const reserved = await say(USER, 'segredo reservado')
    assert.ok((await ch.unreserve(USER, obra)).ok)
    assert.ok((await ch.deafen(USER, obra, 'A')).ok)
    const deaf = await say(USER, 'segredo da surdez')
    assert.equal(codeOf(await run('A', 'pin', { canal: 'obra', seq: seen })), 'deafened', 'it commands nothing while it is out')
    assert.equal(codeOf(await run('A', 'pins', { canal: 'obra' })), 'deafened')
    assert.ok((await ch.undeafen(USER, obra, 'A')).ok)

    for (const seq of [reserved, deaf]) assert.equal(codeOf(await run('A', 'pin', { canal: 'obra', seq })), 'unknown-line')
    assert.deepEqual(pinned(), [])
    for (const seq of [reserved, seen, deaf]) assert.ok((await ch.pin(USER, obra, seq, true)).ok)
    for (const seq of [reserved, deaf]) assert.equal(codeOf(await run('A', 'unpin', { canal: 'obra', seq })), 'unknown-line')
    const r = await run('A', 'pins', { canal: 'obra' })
    assert.deepEqual(data(r), { channel: { id: obra, name: 'obra' }, pins: data(r).pins })
    assert.equal(r.text, `Fixadas em #obra:\n${seen} bravo: vista`)
    assert.deepEqual(pinned(), [reserved, seen, deaf], 'the strip of the person is whole')
  })

  test('the person still pins and unpins, over the owner too; the owner is told', async () => {
    const seq = await say('A', 'da dona')
    assert.ok((await ch.pin(USER, obra, seq, true)).ok)
    assert.deepEqual(told(`usuário fixou a fala #${seq}`), ['A', 'B', 'C'])
    assert.ok((await ch.pin(USER, obra, seq, false)).ok)
    assert.deepEqual(pinned(), [])
  })

  test('the owner neither edits nor deletes a speech of the person', async () => {
    const seq = await say(USER, 'intocada')
    const edited = await ch.amend('A', obra, { seq, body: 'trocada' })
    const deleted = await ch.amend('A', obra, { seq, remove: true })
    assert.deepEqual([edited, deleted].map((r) => (r.ok ? 'ok' : r.error)), ['not-own', 'not-own'])
    const [line] = await ch.store.peek(obra, seq, seq)
    assert.equal(line?.body, 'intocada')
    assert.equal(line?.deletedAt, undefined)
  })

  const poll = async (who: string, to: string[]): Promise<number> => { const r = await ch.poll(who, obra, { question: 'Seguimos?', to }); assert.ok(r.ok); return r.poll.seq }
  const open = (seq: number): boolean => ch.store.get(obra)!.polls?.[String(seq)] !== undefined

  test('poll-close: the owner closes any poll, the person\'s too; the line says who, and an agent author gets the result', async () => {
    for (const author of [USER, 'C']) {
      const seq = await poll(author, ['B'])
      sent.length = 0
      const r = await run('A', 'poll-close', { canal: 'obra', poll: seq })
      assert.equal(r.isError, undefined, r.text)
      assert.equal(open(seq), false)
      const line = (await ch.store.history(obra)).at(-1)!
      assert.ok(line.body.startsWith(`Enquete obra#${seq} fechou: encerrada por alfa.`), line.body)
      assert.deepEqual([line.event, line.result?.closer], [{ type: 'poll-close', by: 'A' }, { id: 'A', name: 'alfa' }])
      assert.deepEqual(sent.map((s) => [s.to, s.msg.poll?.poll]), author === 'C' ? [['C', `obra#${seq}`]] : [], 'only an agent author is told')
    }
  })

  test('poll-close: a plain member is refused on a poll that is not its own, and closes its own; the person closes any', async () => {
    const hers = await poll(USER, ['B'])
    const own = await poll('C', ['B'])
    for (const seq of [hers, own]) assert.equal(codeOf(await run('B', 'poll-close', { canal: 'obra', poll: seq })), 'not-author')
    assert.equal(codeOf(await run('X', 'poll-close', { canal: 'obra', poll: hers })), 'unknown-poll', 'one outside sees no poll')
    assert.ok(open(hers) && open(own))
    assert.equal(codeOf(await run('C', 'poll-close', { canal: 'obra', poll: own })), 'ok')
    const ofOwner = await poll('A', ['B'])
    for (const seq of [hers, ofOwner]) assert.ok((await ch.pollClose(USER, obra, seq)).ok)
  })

  test('poll-close: a poll the owner does not see is no poll to it, and an owner out of the conversation closes none', async () => {
    assert.ok((await ch.reserve(USER, obra, ['B'])).ok)
    const hidden = await poll(USER, ['B'])
    assert.equal(codeOf(await run('A', 'poll-close', { canal: 'obra', poll: hidden })), 'reserved')
    assert.ok((await ch.unreserve(USER, obra)).ok)
    assert.equal(codeOf(await run('A', 'poll-close', { canal: 'obra', poll: hidden })), 'unknown-poll')
    const seen = await poll('C', ['B'])
    assert.ok((await ch.deafen(USER, obra, 'A')).ok)
    assert.equal(codeOf(await run('A', 'poll-close', { canal: 'obra', poll: seen })), 'deafened')
    assert.ok(open(hidden) && open(seen))
  })
})
