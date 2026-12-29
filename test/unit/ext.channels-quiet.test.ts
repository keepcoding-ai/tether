// Quiet (mute the whole channel): the rule (rules.ts sayRefusal), the fan-out `quiet` over the real store and a fake core, the verb
// and the request. Only the person speaks while it is on; members still hear; the owner toggles it, she in a channel of hers.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { DeliveryMessage } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { quietVerb } from '../../extensions/channels/daemon/verbs/quiet.ts'
import { sayVerb } from '../../extensions/channels/daemon/verbs/say.ts'
import { sayRefusal, USER, type Channel } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

describe('quiet: the rule', () => {
  const base = { name: 'obra', owner: { kind: 'agent', id: 'a', name: 'alfa' }, members: { a: { name: 'alfa' }, b: { name: 'bravo', muted: { since: 'x', by: 'user' } } } }
  const quiet = { ...base, quiet: { since: 'x', by: 'user' } } as unknown as Channel
  test('everyone but the person is refused as quiet, the owner too; the person speaks; closed still comes first', () => {
    assert.equal(sayRefusal('a', quiet), 'quiet')
    assert.equal(sayRefusal('b', quiet), 'quiet', 'before the member checks')
    assert.equal(sayRefusal('z', quiet), 'quiet', 'a stranger too')
    assert.equal(sayRefusal(USER, quiet), undefined)
    assert.equal(sayRefusal('a', { ...base } as unknown as Channel), undefined)
    assert.equal(sayRefusal(USER, { ...quiet, closed: { at: 'x', by: 'user' } } as Channel), 'closed')
  })
})

describe('quiet: the fan-out, the verb and the request over the real store', () => {
  let home: string
  let ch: Channels
  const sent: Array<{ to: string; msg: DeliveryMessage }> = []
  const slot = (id: string, name: string) => ({ slotId: id, kind: 'claude', status: 'running', name, cwd: '/x' })
  const SLOTS: Record<string, ReturnType<typeof slot>> = { A: slot('A', 'alfa'), B: slot('B', 'bravo'), C: slot('C', 'charlie') }
  let obra: string
  const deps = (): never => ({ channels: ch, api: { slots: { get: (s: string) => SLOTS[s], list: () => Object.values(SLOTS) } } }) as never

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
      attention: { seen: () => {} }, events: { emit: () => {} }, settings: { get: () => undefined }, log: () => {},
    } as unknown as ChannelsApi
    ch = createChannels(api, await openStore(fsIo, home))
    const made = await ch.create('A', { name: 'obra' })
    assert.ok(made.ok)
    obra = made.channel.id
    for (const a of ['B', 'C']) assert.ok((await ch.join(a, obra)).ok)
  })
  after(async () => { ch?.dispose(); await removeHome(home) })

  const lastLine = async () => (await ch.store.page(obra, 'all', {}, 1)).lines[0]!

  test('a non-owner is refused; the owner quiets with one system line; the agent is refused with the cause; the person speaks; members hear', async () => {
    const refused = await ch.quiet('B', obra, true)
    assert.equal(refused.ok ? 'ok' : refused.error, 'not-owner')
    assert.equal(ch.store.get(obra)!.quiet, undefined)

    const q = await ch.quiet('A', obra, true)
    assert.ok(q.ok && q.changed)
    assert.equal(ch.store.get(obra)!.quiet?.by, 'A')
    assert.equal((await lastLine()).body, 'Canal calado por alfa: só a pessoa fala.')
    const again = await ch.quiet('A', obra, true)
    assert.ok(again.ok && !again.changed, 'nothing changes, no new line')

    for (const who of ['A', 'B']) {
      const said = await ch.say(who, obra, { body: 'posso?' })
      assert.equal(said.ok ? 'ok' : said.error, 'quiet', who)
    }
    const before = sent.length
    const person = await ch.say(USER, obra, { body: 'só eu falo' })
    assert.ok(person.ok)
    assert.ok(sent.slice(before).some((s) => s.to === 'B' && s.msg.body.includes('só eu falo')), 'members still hear')
  })

  test('the refusal an agent reads names the cause and the next step; the verb quiets and unquiets', async () => {
    await assert.rejects(sayVerb.run(deps(), { slotId: 'B' } as never, { canal: 'obra', text: 'oi' }), (e: any) => e.code === 'quiet' && /o canal está calado; fale com a pessoa ou espere ela reabrir/.test(e.message))
    await assert.rejects(quietVerb.run(deps(), { slotId: 'B' } as never, { canal: 'obra', on: false }), (e: any) => e.code === 'not-owner')
    const off = await quietVerb.run(deps(), { slotId: 'A' } as never, { canal: 'obra', on: false })
    assert.equal((off.data as any).already, false)
    assert.equal(ch.store.get(obra)!.quiet, undefined)
    assert.equal((await lastLine()).body, 'O canal volta a aceitar falas.')
    assert.ok((await ch.say('B', obra, { body: 'voltei' })).ok)
    const on = await quietVerb.run(deps(), { slotId: 'A' } as never, { canal: 'obra' })
    assert.equal((on.data as any).quiet, true)
    assert.ok(ch.store.get(obra)!.quiet)
  })

  test('the person quiets and unquiets any channel, from the app or from afar; the summary carries quiet', async () => {
    const handlers = new Map<string, (args: unknown, ctx: unknown) => Promise<any>>()
    const reqApi = { requests: { handle: (name: string, fn: any) => { handlers.set(name, fn); return { dispose: () => {} } } }, slots: { get: () => undefined }, delivery: { routeOf: () => 'inside' } }
    const disposables = registerChannelRequests(reqApi as never, Promise.resolve(ch))
    assert.equal(ch.store.get(obra)!.owner.kind, 'agent')
    assert.equal((await handlers.get('quiet')!({ channel: obra, on: false }, { client: 'app' })).already, false, 'a channel of another')
    assert.ok((await ch.give(USER, obra, USER)).ok)
    for (const client of ['cli', 'test']) await assert.rejects(handlers.get('quiet')!({ channel: obra, on: true }, { client }), (e: any) => e.code === 'not-moderator', client)
    await assert.rejects(handlers.get('quiet')!({ channel: obra }, { client: 'app' }), (e: any) => e.code === 'bad-request')
    const r = await handlers.get('quiet')!({ channel: obra, on: true }, { client: 'app' })
    assert.equal(r.channel.quiet.by, USER)
    assert.equal(r.already, false)
    assert.equal((await handlers.get('quiet')!({ channel: obra, on: false }, { client: 'remote' })).channel.quiet, undefined)
    disposables.forEach((d) => d.dispose())
  })
})
