// The verbs by which the owner acts on one or several members (mute, unmute, remove, deafen, undeafen) share one batch: names
// resolved among the members before the first act, each answered on its own. By the registered verbs, over the real store and a
// fake core.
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

describe('the batch of the owner', () => {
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
    for (const [id, name] of [['A', 'alfa'], ['B', 'bravo'], ['C', 'charlie'], ['S', 'claude · sierra'], ['G', 'golfe'], ['X', 'xis']]) slots[id!] = { slotId: id!, kind: 'claude', status: 'running', name: name!, cwd: '/x' }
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
    for (const a of ['B', 'C', 'S', 'G']) assert.ok((await ch.join('A', obra, a)).ok)
    slots.S!.status = 'stopped'
    // The pane of G is gone, and the channel still has it as a member.
    delete slots.G
    sent.length = 0
  })
  afterEach(async () => { ch.dispose(); await removeHome(home) })

  const run = (who: string, name: string, args: Record<string, unknown>): Promise<VerbResult> =>
    (verbs.get(name)!.run as unknown as (c: VerbCaller, a: Record<string, unknown>) => Promise<VerbResult>)({ slotId: who, state: slots[who], via: 'mcp', proven: true } as unknown as VerbCaller, args)
  const data = (r: VerbResult): any => r.data
  const ids = (l: Array<{ id: string }>): string[] => l.map((x) => x.id)
  const member = (id: string) => ch.store.get(obra)!.members[id]
  const told = (who: string, body: RegExp): boolean => sent.some((s) => s.to === who && body.test(s.msg.body))

  const CASES = [
    { verb: 'mute', is: (id: string) => member(id)?.muted !== undefined, before: async (_id: string) => {} },
    { verb: 'unmute', is: (id: string) => member(id) !== undefined && member(id)!.muted === undefined, before: async (id: string) => { assert.ok((await ch.mute(USER, obra, id)).ok) } },
    { verb: 'remove', is: (id: string) => member(id) === undefined, before: async (_id: string) => {} },
    { verb: 'deafen', is: (id: string) => member(id)?.deafened !== undefined, before: async (_id: string) => {} },
    { verb: 'undeafen', is: (id: string) => member(id) !== undefined && member(id)!.deafened === undefined, before: async (id: string) => { assert.ok((await ch.deafen(USER, obra, id)).ok) } },
  ]
  for (const { verb, is, before } of CASES) {
    const prepare = async (...l: string[]): Promise<void> => { for (const id of l) { await before(id); assert.equal(is(id), false) } }

    test(`${verb}: the owner does it to several, answered one by one; a failure does not stop the others and a repeated one counts once`, async () => {
      await prepare('B', 'C')
      const r = await run('A', verb, { canal: 'obra', agents: ['bravo', 'ninguem', 'B', 'charlie'] })
      assert.equal(r.isError, undefined, r.text)
      assert.deepEqual([ids(data(r).changed), data(r).already], [['B', 'C'], []])
      assert.deepEqual(data(r).failed.map((f: any) => [f.agent, f.error]), [['ninguem', 'unknown-member']])
      assert.ok(r.text.includes('bravo, charlie') && r.text.includes(data(r).failed[0].message))
      assert.ok(is('B') && is('C'))
    })

    test(`${verb}: a member that is not the owner and an outsider are refused, and nothing changes`, async () => {
      await prepare('C')
      const last = await ch.store.lastSeq(obra)
      for (const who of ['B', 'X']) {
        const r = await run(who, verb, { canal: 'obra', agents: ['ninguem', 'charlie'] })
        assert.deepEqual([r.isError, data(r).error], [true, 'not-owner'], who)
      }
      assert.equal(is('C'), false)
      assert.equal(await ch.store.lastSeq(obra), last)
    })

    test(`${verb}: the person is never a target`, async () => {
      const last = await ch.store.lastSeq(obra)
      const r = await run('A', verb, { canal: 'obra', agents: ['usuário'] })
      assert.deepEqual([r.isError, data(r).error], [true, 'bad-request'])
      assert.match(r.text, /a pessoa nunca é/)
      assert.equal(await ch.store.lastSeq(obra), last)
    })

    test(`${verb}: an empty or absent list is refused, never everyone`, async () => {
      const last = await ch.store.lastSeq(obra)
      for (const args of [{}, { agents: [] }, { agent: '' }]) assert.equal(data(await run('A', verb, { canal: 'obra', ...args })).error, 'bad-request')
      assert.equal(await ch.store.lastSeq(obra), last)
    })

    test(`${verb}: a stopped member and one whose pane is gone are reached by name`, async () => {
      await prepare('S', 'G')
      const r = await run('A', verb, { canal: 'obra', agents: ['sierra', 'golfe'] })
      assert.deepEqual([ids(data(r).changed), data(r).failed], [['S', 'G'], []])
      assert.ok(is('S') && is('G'))
    })

    test(`${verb}: the old call, one name in \`agent\`, still works`, async () => {
      await prepare('B')
      const r = await run('A', verb, { canal: 'obra', agent: 'bravo' })
      assert.equal(r.isError, undefined, r.text)
      assert.deepEqual(data(r).changed, [{ id: 'B', name: 'bravo' }])
      assert.ok(is('B'))
    })
  }

  test('mute and unmute say apart who already was so', async () => {
    assert.deepEqual(ids(data(await run('A', 'unmute', { canal: 'obra', agents: ['B'] })).already), ['B'])
    await run('A', 'mute', { canal: 'obra', agents: ['B'] })
    const r = await run('A', 'mute', { canal: 'obra', agents: ['B', 'C'] })
    assert.deepEqual([ids(data(r).changed), ids(data(r).already)], [['C'], ['B']])
  })

  test('remove: the one taken out is told by whom, and members shows it as removed', async () => {
    await run('A', 'remove', { canal: 'obra', agents: ['bravo'] })
    assert.ok(told('B', /^você foi tirado de #obra por alfa$/))
    const m = data(await run('C', 'members', { canal: 'obra' }))
    assert.deepEqual(m.removed, [{ id: 'B', name: 'bravo' }])
    assert.equal(m.members.some((x: any) => x.id === 'B'), false)
  })

  test('remove: the owner is not taken out by itself, even among others, and keeps the channel', async () => {
    const r = await run('A', 'remove', { canal: 'obra', agents: ['alfa', 'bravo'] })
    assert.deepEqual([ids(data(r).changed), data(r).failed.map((f: any) => [f.agent, f.error])], [['B'], [['alfa', 'bad-request']]])
    assert.match(r.text, /channels leave/)
    assert.ok(member('A'))
    assert.equal(data(await run('C', 'members', { canal: 'obra' })).owner.id, 'A')
  })

  test('remove: a name means who it meant when asked, whatever was removed before it in the batch', async () => {
    slots.C!.name = 'bravo'
    const r = await run('A', 'remove', { canal: 'obra', agents: ['B', 'bravo'] })
    assert.deepEqual(ids(data(r).changed), ['B'])
    assert.deepEqual(data(r).failed.map((f: any) => f.error), ['ambiguous'])
    assert.ok(member('C'), 'the namesake stays')
  })
})
