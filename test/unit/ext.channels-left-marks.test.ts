// Leaving is no way out of a mute or a deafening: who leaves (or is removed) marked comes back marked, whoever brings it back, and
// only who commands the channel takes the marks away. By the registered verbs over the real store and a fake core.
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

describe('a mute and a deafening outlive the leaving', () => {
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
  const member = (id: string) => ch.store.get(obra)!.members[id]
  const say = async (body: string): Promise<void> => { assert.ok((await ch.say(USER, obra, { body })).ok) }
  const codeOf = (r: VerbResult): unknown => (r.isError ? data(r).error : 'ok')
  const kept = () => ch.store.get(obra)!.leftMarks
  const to = (who: string): string[] => sent.filter((s) => s.to === who).map((s) => s.msg.body)
  const reads = async (who: string): Promise<string[]> => data(await run(who, 'read', { canal: 'obra' })).lines.map((l: any) => l.body)
  const leave = async (who: string): Promise<void> => { assert.equal(codeOf(await run(who, 'leave', { canal: 'obra' })), 'ok') }

  test('deafened: leaves, comes back by itself and is still out: it gets and reads nothing, not even its own entry, and is told so', async () => {
    await say('antes')
    assert.ok((await ch.deafen('A', obra, 'B')).ok)
    await say('segredo um')
    const was = member('B')!.deafened!
    await leave('B')
    assert.deepEqual(kept(), { B: { deafened: { since: was.since, by: 'A' } } })
    await say('segredo dois')
    sent.length = 0
    const audRev = ch.store.get(obra)!.audRev
    const r = await run('B', 'join', { canal: 'obra' })
    assert.equal(codeOf(r), 'ok')
    assert.deepEqual(data(r).deafened, { by: 'alfa' })
    assert.match(r.text, /segue ensurdecido por alfa/)
    assert.equal(ch.store.get(obra)!.audRev, audRev, 'who hears did not change')
    assert.deepEqual(to('B'), ['você voltou a #obra, mas segue ensurdecido por alfa: não recebe nem lê o que for dito, e não fala, até ser chamado de volta'])
    assert.equal(kept(), undefined, 'the marks are the member\'s again')
    await say('segredo três')
    assert.equal(to('B').length, 1)
    const seen = await reads('B')
    assert.ok(seen.includes('antes'))
    assert.ok(seen.every((b) => !b.includes('segredo')), JSON.stringify(seen))
    assert.equal(seen.filter((b) => b === 'bravo entrou em #obra').length, 1, 'only its first entry, never the one of the return')
    assert.equal(codeOf(await run('B', 'say', { canal: 'obra', text: 'oi' })), 'deafened')
  })

  test('undeafen after the return opens its window from there on, and leaves no mark behind', async () => {
    assert.ok((await ch.deafen('A', obra, 'B')).ok)
    await leave('B')
    await run('B', 'join', { canal: 'obra' })
    await say('segredo')
    assert.ok((await ch.undeafen('A', obra, 'B')).ok)
    await say('depois')
    const seen = await reads('B')
    assert.ok(seen.includes('depois') && !seen.includes('segredo'))
    await leave('B')
    assert.equal(kept(), undefined)
    const back = await run('B', 'join', { canal: 'obra' })
    assert.equal(data(back).deafened, undefined)
    assert.equal(member('B')!.deafened, undefined)
  })

  test('muted: leaves and comes back muted, hears and does not speak, and is told by whom; unmute gives the voice back for good', async () => {
    assert.ok((await ch.mute(USER, obra, 'B')).ok)
    await leave('B')
    sent.length = 0
    const r = await run('B', 'join', { canal: 'obra' })
    assert.deepEqual(data(r).muted, { by: 'usuário' })
    assert.match(r.text, /segue calado por usuário/)
    assert.match(to('B')[0]!, /^você entrou em #obra .* · você segue calado por usuário: ouve, mas não fala$/)
    await say('ouve')
    assert.ok(to('B').includes('ouve'))
    assert.equal(codeOf(await run('B', 'say', { canal: 'obra', text: 'oi' })), 'muted')
    assert.ok((await ch.unmute('A', obra, 'B')).ok)
    await leave('B')
    assert.equal(kept(), undefined)
    await run('B', 'join', { canal: 'obra' })
    assert.equal(codeOf(await run('B', 'say', { canal: 'obra', text: 'oi' })), 'ok')
  })

  test('both marks, brought back by the owner, by the person, or given the channel: it comes back marked', async () => {
    assert.ok((await ch.mute('A', obra, 'B')).ok)
    assert.ok((await ch.deafen('A', obra, 'B')).ok)
    const marked = (): boolean => member('B')?.muted !== undefined && member('B')?.deafened !== undefined
    await leave('B')
    const r = await run('A', 'join', { canal: 'obra', agent: 'B' })
    assert.match(r.text, /segue calado por alfa.*segue ensurdecido por alfa/)
    assert.ok(marked())
    await leave('B')
    assert.ok((await ch.join(USER, obra, 'B')).ok)
    assert.ok(marked())
    await leave('B')
    sent.length = 0
    assert.ok((await ch.give(USER, obra, 'B')).ok)
    assert.ok(marked())
    assert.equal(to('B').length, 1)
    assert.match(to('B')[0]!, /segue ensurdecido/)
    assert.equal(codeOf(await run('B', 'undeafen', { canal: 'obra', agents: ['C'] })), 'deafened')
  })

  test('removed and called back: still deafened', async () => {
    assert.ok((await ch.deafen('A', obra, 'B')).ok)
    assert.equal(codeOf(await run('A', 'remove', { canal: 'obra', agents: ['B'] })), 'ok')
    assert.equal(codeOf(await run('B', 'join', { canal: 'obra' })), 'removed')
    assert.ok((await ch.join('A', obra, 'B')).ok)
    assert.equal(member('B')?.deafened?.by, 'A')
  })

  test('an owner that leaves deafened gives the channel up and comes back a deafened member', async () => {
    assert.ok((await ch.deafen(USER, obra, 'A')).ok)
    await leave('A')
    await run('A', 'join', { canal: 'obra' })
    assert.ok(member('A')?.deafened)
    assert.equal(codeOf(await run('A', 'undeafen', { canal: 'obra', agents: ['A'] })), 'not-owner')
  })

  test('the desk brings it back deafened too', async () => {
    const opened = await ch.desk.open('m1', { name: 'mesa', title: 'Mesa', owner: 'A', panes: ['B'] })
    assert.ok(opened.ok)
    const id = opened.channel.id
    assert.ok((await ch.deafen('A', id, 'B')).ok)
    assert.ok((await ch.desk.exit(id, 'B')).ok)
    sent.length = 0
    assert.ok((await ch.desk.enter(id, 'B')).ok)
    assert.ok(ch.store.get(id)!.members.B?.deafened)
    assert.equal(to('B').length, 1)
    assert.match(to('B')[0]!, /segue ensurdecido por alfa/)
  })

  test('closing and reopening keeps the marks of who left, and of who is still a member', async () => {
    for (const id of ['B', 'C']) assert.ok((await ch.deafen('A', obra, id)).ok)
    assert.ok((await ch.mute('A', obra, 'B')).ok)
    await leave('B')
    const was = kept()
    assert.ok(was?.B?.muted && was.B.deafened)
    assert.ok((await ch.close('A', obra)).ok)
    assert.deepEqual(kept(), was)
    assert.ok((await ch.reopen('A', obra)).ok)
    assert.equal(codeOf(await run('B', 'join', { canal: 'obra' })), 'ok')
    assert.ok(member('B')?.muted)
    assert.ok(member('B')?.deafened)
    assert.equal(kept(), undefined)
    assert.ok(member('C')?.deafened)
  })

  test('a pane forgotten while the channel is closed takes its kept marks away', async () => {
    assert.ok((await ch.deafen('A', obra, 'B')).ok)
    await leave('B')
    assert.ok((await ch.close('A', obra)).ok)
    await ch.forgotten('B')
    assert.equal(kept(), undefined)
  })

  test('a forgotten pane takes its kept marks away, in or out of the channel', async () => {
    for (const id of ['B', 'C']) assert.ok((await ch.deafen('A', obra, id)).ok)
    await leave('B')
    await ch.forgotten('B')
    assert.equal(kept(), undefined)
    await ch.forgotten('C')
    assert.equal(kept(), undefined)
    assert.equal(member('C'), undefined)
  })

  test('the kept marks survive a reopen of the store', async () => {
    assert.ok((await ch.deafen('A', obra, 'B')).ok)
    await leave('B')
    const again = await openStore(fsIo, home)
    const j = await again.join(obra, 'B', 'bravo', 'self')
    assert.ok(j.ok)
    assert.equal(j.channel.members.B?.deafened?.by, 'A')
    assert.equal((await openStore(fsIo, home)).get(obra)!.leftMarks, undefined)
  })

  test('who leaves with no mark comes back clean, and nothing is kept of it', async () => {
    await leave('B')
    assert.equal(kept(), undefined)
    const r = await run('B', 'join', { canal: 'obra' })
    assert.deepEqual([data(r).muted, data(r).deafened], [undefined, undefined])
    await say('ouve')
    assert.ok(to('B').includes('ouve'))
  })
})
