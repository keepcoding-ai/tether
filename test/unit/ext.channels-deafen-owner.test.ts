// The agent that owns a channel deafens members and calls them back (`channels deafen` / `channels undeafen`), by the registered
// verbs over the real store and a fake core: who may, who is reached, what the room and the one deafened are told, the answer
// one by one of a batch, and what stays only the person's (share).
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import type { DeliveryMessage, VerbCaller, VerbResult } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { createChannels, type Channels } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import type { VerbApi, VerbDef } from '../../extensions/channels/daemon/verbs/common.ts'
import { registerVerbs } from '../../extensions/channels/daemon/verbs.ts'
import { shareRefusal, USER } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

describe('deafen by the owner', () => {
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
    for (const [id, name] of [['A', 'alfa'], ['B', 'bravo'], ['C', 'charlie'], ['S', 'claude · sierra'], ['X', 'xis']]) slots[id!] = { slotId: id!, kind: 'claude', status: 'running', name: name!, cwd: '/x' }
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
    for (const a of ['B', 'C', 'S']) assert.ok((await ch.join('A', obra, a)).ok)
    slots.S!.status = 'stopped'
    sent.length = 0
  })
  afterEach(async () => { ch.dispose(); await removeHome(home) })

  const run = (who: string, name: string, args: Record<string, unknown>): Promise<VerbResult> =>
    (verbs.get(name)!.run as unknown as (c: VerbCaller, a: Record<string, unknown>) => Promise<VerbResult>)({ slotId: who, state: slots[who], via: 'mcp', proven: true } as unknown as VerbCaller, args)
  const data = (r: VerbResult): any => r.data
  const ids = (l: Array<{ id: string }>): string[] => l.map((x) => x.id)
  const member = (id: string) => ch.store.get(obra)!.members[id]
  const lines = (after = 0) => ch.store.since(obra, after)
  const got = (who: string, body: string): boolean => sent.some((s) => s.to === who && s.msg.body.includes(body))
  const say = async (body: string): Promise<void> => { assert.ok((await ch.say(USER, obra, { body })).ok) }

  test('a) the owner deafens a member: it gets no more speech and stays a member', async () => {
    const r = await run('A', 'deafen', { canal: 'obra', agents: ['bravo'] })
    assert.equal(r.isError, undefined, r.text)
    assert.deepEqual(data(r).changed, [{ id: 'B', name: 'bravo' }])
    assert.equal(member('B')?.deafened?.by, 'A')
    await say('segredo')
    assert.equal(got('B', 'segredo'), false)
    assert.equal(got('C', 'segredo'), true)
  })

  test('b) the owner calls it back: it gets speech again', async () => {
    await run('A', 'deafen', { canal: 'obra', agents: ['B'] })
    const r = await run('A', 'undeafen', { canal: 'obra', agents: ['B'] })
    assert.deepEqual(ids(data(r).changed), ['B'])
    assert.equal(member('B')?.deafened, undefined)
    await say('de novo')
    assert.equal(got('B', 'de novo'), true)
  })

  test('c) a plain member and an outsider are refused at once in both verbs, whatever the names, and nothing changes', async () => {
    assert.ok((await ch.deafen(USER, obra, 'C')).ok)
    const last = await ch.store.lastSeq(obra)
    for (const who of ['B', 'X']) for (const name of ['deafen', 'undeafen']) {
      const r = await run(who, name, { canal: 'obra', agents: ['ninguem', 'charlie', 'alfa'] })
      assert.equal(r.isError, true)
      assert.equal(data(r).error, 'not-owner', `${who} ${name}`)
    }
    assert.ok(member('C')?.deafened)
    assert.equal(member('A')?.deafened, undefined)
    assert.equal(await ch.store.lastSeq(obra), last)
  })

  test('d) the person still deafens and calls back anyone, the owner too, and is never a target', async () => {
    for (const id of ['B', 'A']) {
      assert.ok((await ch.deafen(USER, obra, id)).ok)
      assert.equal(member(id)?.deafened?.by, USER)
      assert.ok((await ch.undeafen(USER, obra, id)).ok)
      assert.equal(member(id)?.deafened, undefined)
    }
    const r = await run('A', 'deafen', { canal: 'obra', agents: ['usuário'] })
    assert.equal(r.isError, true)
    assert.equal(data(r).error, 'bad-request')
    assert.match(r.text, /a pessoa nunca é ensurdecida/)
    const direct = await ch.deafen('A', obra, USER)
    assert.equal(direct.ok ? 'ok' : direct.error, 'not-member')
  })

  test('e) the member is told by whom and the room gets the line, out of its window; the return line is in it; nobody else is delivered anything', async () => {
    const last = await ch.store.lastSeq(obra)
    await run('A', 'deafen', { canal: 'obra', agents: ['B'] })
    assert.equal(sent.length, 1)
    assert.equal(sent[0]!.to, 'B')
    assert.match(sent[0]!.msg.body, /^você foi ensurdecido em #obra por alfa: /)
    await run('A', 'undeafen', { canal: 'obra', agents: ['B'] })
    assert.deepEqual([...new Set(sent.map((s) => s.to))], ['B'])
    const added = await lines(last)
    assert.deepEqual(added.map((l) => [l.body, l.event]), [
      ['bravo foi ensurdecido em #obra por alfa', { type: 'deafen', who: 'B', by: 'A' }],
      ['bravo voltou a ouvir em #obra, por alfa', { type: 'undeafen', who: 'B', by: 'A' }],
    ])
    const page = await ch.store.page(obra, 'B', { since: last }, 100)
    assert.deepEqual(page.lines.map((l) => l.event?.type), ['undeafen'])
    const byPerson = await ch.deafen(USER, obra, 'C')
    assert.ok(byPerson.ok)
    assert.equal(byPerson.line?.body, 'charlie foi ensurdecido em #obra por usuário')
  })

  test('several at once: each name on its own, a repeated one counts once, who already was is said apart and gets no new line', async () => {
    await run('A', 'deafen', { canal: 'obra', agents: ['C'] })
    const last = await ch.store.lastSeq(obra)
    const r = await run('A', 'deafen', { canal: 'obra', agents: ['bravo', 'B', 'charlie'] })
    assert.deepEqual([ids(data(r).changed), ids(data(r).already), data(r).failed], [['B'], ['C'], []])
    assert.match(r.text, /Deixou de ouvir: bravo\. Já não ouvia: charlie\./)
    assert.equal(await ch.store.lastSeq(obra), last + 1)
  })

  test('a wrong name does not stop the others and is reported; with nobody reached the answer is an error with its code', async () => {
    const r = await run('A', 'deafen', { canal: 'obra', agents: ['ninguem', 'bravo', 'alfa'] })
    assert.equal(r.isError, undefined)
    assert.deepEqual(ids(data(r).changed), ['B'])
    assert.deepEqual(data(r).failed.map((f: any) => [f.agent, f.error]), [['ninguem', 'unknown-member'], ['alfa', 'bad-request']])
    assert.ok(data(r).failed.every((f: any) => typeof f.message === 'string' && f.message !== '' && r.text.includes(f.message)))
    const none = await run('A', 'deafen', { canal: 'obra', agents: ['ninguem'] })
    assert.equal(none.isError, true)
    assert.equal(data(none).error, 'unknown-member')
    assert.equal(data(none).failed.length, 1)
  })

  test('an empty or absent list is bad-request, never everyone', async () => {
    for (const name of ['deafen', 'undeafen']) for (const args of [{ canal: 'obra' }, { canal: 'obra', agents: [] }]) {
      const r = await run('A', name, args)
      assert.equal(r.isError, true)
      assert.equal(data(r).error, 'bad-request')
    }
    assert.ok(Object.values(ch.store.get(obra)!.members).every((m) => m.deafened === undefined))
  })

  test('the owner does not deafen itself', async () => {
    const r = await run('A', 'deafen', { canal: 'obra', agents: ['A'] })
    assert.equal(data(r).error, 'bad-request')
    assert.match(r.text, /a si mesmo/)
    assert.equal(member('A')?.deafened, undefined)
  })

  test('a deafened owner commands nothing: neither others nor its own return', async () => {
    assert.ok((await ch.deafen(USER, obra, 'A')).ok)
    for (const [name, agent] of [['deafen', 'B'], ['undeafen', 'A']] as const) assert.equal(data(await run('A', name, { canal: 'obra', agents: [agent] })).error, 'deafened')
    assert.equal(member('B')?.deafened, undefined)
    assert.ok(member('A')?.deafened)
  })

  test('the owner calls back one the person deafened', async () => {
    assert.ok((await ch.deafen(USER, obra, 'B')).ok)
    assert.deepEqual(ids(data(await run('A', 'undeafen', { canal: 'obra', agents: ['B'] })).changed), ['B'])
  })

  test('sharing speech stays only the person\'s: the owner is refused', async () => {
    await say('uma fala')
    const last = await ch.store.lastSeq(obra)
    assert.equal(shareRefusal('A', ch.store.get(obra)!, 'B', last, last, last), 'not-moderator')
    const r = await ch.share('A', obra, 'B', last, last)
    assert.equal(r.ok ? 'ok' : r.error, 'not-moderator')
    assert.equal(shareRefusal(USER, ch.store.get(obra)!, 'B', last, last, last), undefined)
  })

  test('what was said while it was out is not in its `channels read`, out or back', async () => {
    await say('antes')
    await run('A', 'deafen', { canal: 'obra', agents: ['B'] })
    await say('segredo')
    const bodies = async (): Promise<string[]> => data(await run('B', 'read', { canal: 'obra' })).lines.map((l: any) => l.body)
    const out = await bodies()
    assert.ok(out.includes('antes') && !out.includes('segredo'))
    await run('A', 'undeafen', { canal: 'obra', agents: ['B'] })
    await say('depois')
    const back = await bodies()
    assert.ok(back.includes('antes') && back.includes('depois') && !back.includes('segredo'))
  })

  test('a stopped member is found by its name, or a segment of it', async () => {
    assert.deepEqual(ids(data(await run('A', 'deafen', { canal: 'obra', agents: ['sierra'] })).changed), ['S'])
    assert.deepEqual(ids(data(await run('A', 'undeafen', { canal: 'obra', agents: ['claude · sierra'] })).changed), ['S'])
  })

  test('members says who is muted, deafened and removed, and nothing of a reserved conversation', async () => {
    const before = await run('C', 'members', { canal: 'obra' })
    assert.deepEqual(data(before).removed, [])
    assert.doesNotMatch(before.text, /Tirados/)
    await run('A', 'deafen', { canal: 'obra', agents: ['B'] })
    assert.ok((await ch.mute('A', obra, 'B')).ok)
    assert.ok((await ch.remove('A', obra, 'S')).ok)
    const r = await run('C', 'members', { canal: 'obra' })
    const row = (id: string): any => data(r).members.find((m: any) => m.id === id)
    assert.deepEqual([row('B').muted, row('B').deafened, row('C').muted, row('C').deafened], [true, true, false, false])
    assert.match(r.text, /- bravo \(B\) calado ensurdecido,/)
    assert.deepEqual(data(r).removed, [{ id: 'S', name: 'claude · sierra' }])
    assert.match(r.text, /Tirados: claude · sierra \(S\)/)
    assert.ok((await ch.reserve(USER, obra, ['C'])).ok)
    const during = await run('C', 'members', { canal: 'obra' })
    assert.deepEqual([during.text, data(during).members], [r.text, data(r).members])
  })
})
