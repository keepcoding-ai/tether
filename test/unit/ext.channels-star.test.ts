// The person's star on a channel (a favourite): the record (`Channel.starred`), the `star` request over the real fan-out and
// store (no daemon, no agent), and the summary and the published tree that carry it. The star writes no line, delivers nothing
// and opens no turn; only the `channel` event goes out, and only when the star changed.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { createChannels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { registerChannelRequests, summaryOf } from '../../extensions/channels/daemon/requests.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { starChannel } from '../../extensions/channels/renderer/commands.ts'
import { createChannelEmbeds } from '../../extensions/channels/renderer/embed.ts'
import { refusalWords } from '../../extensions/channels/renderer/texts.ts'
import { USER, type Channel } from '../../extensions/channels/rules.ts'
import { publishedTreeOf, signatureOf, treeJson } from '../../extensions/regency/publish-rules.ts'
import type { RegencyInput } from '../../extensions/regency/model.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })
const newHome = async (): Promise<string> => { const h = await mkdtemp(join(tmpdir(), 'tether-channels-star-')); homes.push(h); return h }

type Handler = (args: unknown, ctx: unknown) => Promise<any>
const code = (c: string) => (e: unknown): boolean => (e as { code?: string }).code === c
const APP = { client: 'app' }

async function bench(home: string) {
  const events: Array<{ name: string; payload: any }> = []
  const touched: string[] = []
  // Any use of the delivery (but its listener) or of the slots is a delivery or a turn: recorded, and the test says there is none.
  const spy = (what: string) => new Proxy({}, { get: (_t, k) => (...args: unknown[]) => { touched.push(`${what}.${String(k)}`); return args.length ? undefined : undefined } })
  const api = {
    slots: { get: () => undefined, onState: () => ({ dispose: () => {} }), userTypedAt: () => undefined, list: () => [], ...({} as object) },
    attention: spy('attention'),
    delivery: { onDidDeliver: () => ({ dispose: () => {} }), routeOf: () => 'away', hasTools: () => false, ...({} as object) },
    events: { emit: (name: string, payload: unknown) => { if (name !== 'read') events.push({ name, payload: JSON.parse(JSON.stringify(payload)) }) } },
    settings: { get: () => undefined }, log: () => {},
  } as unknown as ChannelsApi
  const store = await openStore(fsIo, home)
  const ch = createChannels(api, store)
  const handlers = new Map<string, Handler>()
  const reg = { requests: { handle: (name: string, fn: Handler) => { handlers.set(name, fn); return { dispose: () => {} } } } }
  const ds = registerChannelRequests(reg as never, Promise.resolve(ch), 1)
  const ask = (name: string, args: unknown, client = 'app'): Promise<any> => handlers.get(name)!(args, { client })
  return { store, ch, events, touched, ask, done: () => { ds.forEach((d) => d.dispose()); ch.dispose() } }
}

const diskOf = async (home: string): Promise<Record<string, Channel>> => JSON.parse(await fsIo.readText(join(home, 'channels', 'index.json'))).channels

describe('the star in the record', () => {
  test('write, read again after reopening the store, take away (the field goes), and an old record has none', async () => {
    const home = await newHome()
    const store = await openStore(fsIo, home)
    const made = await store.create({ name: 'obra', owner: { kind: 'user' }, createdBy: USER })
    assert.ok(made.ok)
    const id = made.channel.id
    assert.equal(made.channel.starred, undefined)
    assert.equal((await store.setStarred(id, false) as any).changed, false, 'no star to take away')
    assert.deepEqual(await store.setStarred(id, true), { ok: true, channel: made.channel, changed: true })
    assert.equal((await store.setStarred(id, true) as any).changed, false)
    assert.equal((await diskOf(home))[id]!.starred, true, 'written at once')
    const again = await openStore(fsIo, home)
    assert.equal(again.get(id)!.starred, true, 'survives the reopening of the store')
    assert.equal((await again.setStarred(id, false) as any).changed, true)
    assert.equal(Object.hasOwn((await diskOf(home))[id]!, 'starred'), false, 'the field is removed, not false')
    assert.equal(Object.hasOwn(again.get(id)!, 'starred'), false)
    assert.deepEqual(await again.setStarred('c_none', true), { ok: false, error: 'unknown-channel' })
    // An old record, written before the field existed, is read as unstarred.
    assert.equal(summaryOf(again.get(id)!).starred, undefined)
  })

  test('close and reopen keep the star (a desk channel too), and a closed channel may gain or lose it', async () => {
    const home = await newHome()
    const store = await openStore(fsIo, home)
    const a = await store.create({ name: 'comum', owner: { kind: 'user' }, createdBy: USER })
    const d = await store.create({ name: 'mesa-desk', owner: { kind: 'user' }, createdBy: USER, desk: 'desk-1' })
    assert.ok(a.ok && d.ok)
    for (const c of [a.channel, d.channel]) {
      await store.setStarred(c.id, true)
      await store.close(c.id, USER)
      assert.equal(store.get(c.id)!.starred, true, 'closing keeps the star')
      assert.ok((await store.reopen(c.id)).ok)
      assert.equal(store.get(c.id)!.starred, true, 'reopening keeps the star')
    }
    await store.close(a.channel.id, USER)
    assert.equal((await store.setStarred(a.channel.id, false) as any).changed, true, 'a closed channel loses it')
    assert.equal((await store.setStarred(a.channel.id, true) as any).changed, true, 'and gains it')
    const again = await openStore(fsIo, home)
    assert.equal(again.get(a.channel.id)!.starred, true)
    assert.ok(again.get(a.channel.id)!.closed)
    assert.equal(again.get(d.channel.id)!.starred, true)
  })
})

describe('the `star` request', () => {
  test('app and remote may; any other client is refused; unknown channel and a non-boolean `on` are refused', async () => {
    const home = await newHome()
    const b = await bench(home)
    const c = (await b.ask('create', { name: 'obra' })).channel.id
    assert.deepEqual(await b.ask('star', { channel: c, on: true }, 'app'), { starred: true })
    assert.deepEqual(await b.ask('star', { channel: c, on: false }, 'remote'), { starred: false })
    for (const client of ['cli', 'test', 'portal']) await assert.rejects(b.ask('star', { channel: c, on: true }, client), code('not-moderator'), client)
    await assert.rejects(b.ask('star', { channel: 'ghost', on: true }), code('unknown-channel'))
    for (const on of [undefined, 'true', 1, null]) await assert.rejects(b.ask('star', { channel: c, on }), code('bad-request'), String(on))
    await assert.rejects(b.ask('star', { on: true }), code('bad-request'))
    assert.equal(b.store.get(c)!.starred, undefined, 'the refusals changed nothing')
    b.done()
  })

  test('idempotent; writes no line, delivers nothing, opens no turn; one `channel` event, only when it changes', async () => {
    const home = await newHome()
    const b = await bench(home)
    const c = (await b.ask('create', { name: 'obra' })).channel.id
    const last = await b.store.lastSeq(c)
    const before = b.events.length
    const touched = b.touched.length
    assert.deepEqual(await b.ask('star', { channel: c, on: false }), { starred: false })
    assert.equal(b.events.length, before, 'nothing changed: no event')
    assert.deepEqual(await b.ask('star', { channel: c, on: true }), { starred: true })
    assert.deepEqual(await b.ask('star', { channel: c, on: true }), { starred: true })
    const fresh = b.events.slice(before)
    assert.equal(fresh.length, 1, 'one event')
    assert.equal(fresh[0]!.name, 'channel')
    assert.equal(fresh[0]!.payload.channel.id, c)
    assert.equal(fresh[0]!.payload.channel.starred, true)
    assert.deepEqual(await b.ask('star', { channel: c, on: false }), { starred: false })
    assert.deepEqual(await b.ask('star', { channel: c, on: false }), { starred: false })
    assert.equal(b.events.length, before + 2, 'taking it away is one event too')
    assert.equal(b.events.slice(before).some((e) => e.name !== 'channel'), false, 'no line, reaction or poll event')
    assert.equal(await b.store.lastSeq(c), last, 'no line in the channel')
    assert.equal(b.touched.length, touched, 'no delivery, no attention')
    b.done()
  })

  test('the daemon-side fan-out refuses anyone but the person (an agent has no star verb)', async () => {
    const b = await bench(await newHome())
    const c = (await b.ask('create', { name: 'obra' })).channel.id
    assert.deepEqual(await b.ch.star('a1b2c3d4', c, true), { ok: false, error: 'not-owner' })
    assert.equal(b.store.get(c)!.starred, undefined)
    b.done()
  })

  test('the summary carries the star only when it is on, in the list and in the answers that carry a summary', async () => {
    const b = await bench(await newHome())
    const c = (await b.ask('create', { name: 'obra' })).channel.id
    assert.equal(Object.hasOwn((await b.ask('list', {})).channels[0], 'starred'), false)
    await b.ask('star', { channel: c, on: true })
    assert.equal((await b.ask('list', {})).channels[0].starred, true)
    await b.ask('close', { channel: c })
    assert.equal((await b.ask('list', { closed: true })).channels[0].starred, true, 'closed and starred')
    b.done()
  })
})

describe('the app side', () => {
  const uiOf = (request: (name: string, args: unknown) => Promise<unknown>) => ({ daemon: { request } }) as unknown as Parameters<typeof starChannel>[0]

  test('starChannel asks `star` with the channel and `on`, and answers the state the daemon ended in', async () => {
    const asked: unknown[][] = []
    const ui = uiOf(async (name, args) => { asked.push([name, args]); return { starred: (args as { on: boolean }).on } })
    assert.deepEqual(await starChannel(ui, 'c1', true), { starred: true })
    assert.deepEqual(await starChannel(ui, 'c1', false), { starred: false })
    assert.deepEqual(asked, [['star', { channel: 'c1', on: true }], ['star', { channel: 'c1', on: false }]])
  })

  test('a refusal comes back with the code and the daemon\'s message, never as a throw', async () => {
    const ui = uiOf(async () => { throw Object.assign(new Error('não há canal com esse id'), { code: 'unknown-channel' }) })
    assert.deepEqual(await starChannel(ui, 'ghost', true), { code: 'unknown-channel', reason: 'não há canal com esse id' })
    assert.match(refusalWords('unknown-channel'), /\S/)
  })

  test('the feed\'s act goes to the source (and refuses in words while it is off)', async () => {
    const feed = createChannelEmbeds()
    assert.deepEqual(await feed.star('c1', true), { refusal: 'Os canais estão desligados.' })
    const seen: unknown[][] = []
    feed.publish({
      list: () => [], marksOf: () => ({ unread: 0, toMe: 0, asks: 0, owed: 0 }), onDidChange: () => ({ dispose() {} }), mount: () => undefined,
      create: async () => ({ ok: true, id: 'x' }), join: async () => ({ ok: true }), openOn: () => ({ ok: true }),
      star: async (id, on) => { seen.push([id, on]); return { ok: true } },
    })
    assert.deepEqual(await feed.star('c1', true), { ok: true })
    assert.deepEqual(seen, [['c1', true]])
  })
})

describe('the published tree', () => {
  const entry = (channels: RegencyInput['channels']): RegencyInput => ({
    desks: { desks: [] }, owners: { desk: {}, pane: {} }, channels, channelMarks: {}, agents: [], since: {}, collapsed: [],
  })
  const row = { id: 'c1', name: 'obra', title: 'Obra', owner: { kind: 'user' as const }, members: 0, seenByUser: 0, createdAt: 't' }

  test('`starred` is copied only when it is true, and a change of star changes the signature (a new publication)', () => {
    const plain = publishedTreeOf(entry([row]))
    const star = publishedTreeOf(entry([{ ...row, starred: true }]))
    const junk = publishedTreeOf(entry([{ ...row, starred: false as unknown as true }, { ...row, id: 'c2', starred: 'yes' as unknown as true }]))
    assert.equal(Object.hasOwn(plain.channels[0]!, 'starred'), false)
    assert.equal(star.channels[0]!.starred, true)
    assert.equal(junk.channels.some((c) => Object.hasOwn(c, 'starred')), false)
    assert.notEqual(signatureOf(treeJson(plain)), signatureOf(treeJson(star)))
  })
})
