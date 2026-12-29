// The digest on the page (remote/web/src/afar/digest.ts) under `window.tether`, against the portal's own families and with no
// network between. Proved here:
// - the marks of every channel and the bell cost one request at first and one after a cut, and no request for each channel;
// - what changes comes by the event; a channel with a reaction or a poll since is asked about to the house;
// - a house of before is asked as it was; one slow with the channels does not hold back who needs the person, and one that fails to
//   give them leaves what the screen has and says when they come.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { Reply, SlotState } from '../../src/daemon/protocol.ts'
import type { AfarOp } from '../../src/remote/afar/index.ts'
import { EVT, opByCode, RES_STATUS } from '../../src/remote/index.ts'
import { eventBody, resultBody } from '../../src/remote/projection.ts'
import { pipeActs } from '../../src/remoted/acts.ts'
import { afarFamilies, type AfarEvtName, type AfarFamily } from '../../src/remoted/afar/index.ts'
import type { PipeReads } from '../../src/remoted/reads.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { afarApi, type AfarApi, type AfarSession } from '../../remote/web/src/afar/api.ts'

globalThis.matchMedia ??= (() => ({ matches: true, addEventListener: () => {} })) as never
const AT = '2026-12-29T10:00:00.000Z'
const N = 1000
const SCOPES = ['regency:read', 'attention', 'channels']
const json = (b: Uint8Array): Record<string, unknown> => JSON.parse(new TextDecoder().decode(b)) as Record<string, unknown>
type Row = Record<string, unknown> & { channel: string }

let slots: Map<string, SlotState>, marks: Map<string, Row>
let house: AfarFamily, api: AfarApi, session: AfarSession
let wire: string[], follows: Set<AfarEvtName>, old: boolean, now: number
let gate: Promise<void> | undefined, broken: boolean
const events: Record<string, any>[] = []

beforeEach(() => {
  slots = new Map(['s1', 's2', 's3'].map((id) => [id, { slotId: id, kind: 'claude', cwd: 'C:\\x', status: 'running', name: `Agente ${id}`, idleSince: AT, ...(id === 's1' ? { attention: 'waiting' } : {}) } as unknown as SlotState]))
  marks = new Map(Array.from({ length: N }, (_, i) => [`c${i}`, { channel: `c${i}`, name: `canal ${i}`, unread: i % 2, toMe: i === 7 ? 1 : 0, asks: 0, owed: 0, seen: 3, ...(i === 7 ? { firstCall: { why: 'to-you', text: 'ana: pode?' } } : {}) }]))
  wire = []; follows = new Set(); old = false; gate = undefined; broken = false; now = Date.now(); events.length = 0
  house = afarFamilies({
    acts: pipeActs(async () => ({})), slots: () => slots.values(), extensions: [], home: undefined, now: () => now, log: () => {},
    reads: { async read(op: string) { if (op !== 'digest.read') return {}; await gate; if (broken) throw new Error('tetherd is slow'); return { channels: [...marks.values()].map((r) => ({ ...r })) } } } as PipeReads,
  })
  session = {
    ended: undefined, sessionId: new Uint8Array(16) as AfarSession['sessionId'],
    async request(code, body) {
      const name = opByCode(code)!.name
      wire.push(name)
      if (name === 'talk.list') return { status: RES_STATUS.ok, body: { channels: [...marks.values()].map((r) => ({ id: r.channel, name: r.name, title: '', members: 1, seenByUser: 3 })), moderator: 'ana' } }
      if (name === 'channels.marks') return { status: RES_STATUS.ok, body: { channels: [], more: 0 } }
      if (name === 'talk.asks') return { status: RES_STATUS.ok, body: { asks: [{ seq: 9 }], polls: [] } }
      if (old && name === 'digest.read') return { status: RES_STATUS.unknownOp, body: { error: 'unknown-op' } }
      const a = await house.serve(name as AfarOp, body as Record<string, unknown>, () => false, SCOPES, 'd1')
      if (!a.ok) return { status: a.status, body: { error: a.code } }
      for (const f of a.follow ?? []) follows.add(f)
      return { status: RES_STATUS.ok, body: json(resultBody(name, a.src as never)) }
    },
  }
  api = afarApi({ house: 'h', kept: {}, save: async () => {}, manifests, active: [], houseName: 'Casa', prover: {} as never, onLocked: () => {}, reconnect: () => {} } as never)
  api.tether.onEvent((e) => { events.push(e as never) })
})
const tick = async (): Promise<void> => {
  now += 3_000
  // Once for the marks to be read again, once for what they changed.
  for (let i = 0; i < 2; i++) { for (const e of house.take(now, (n) => follows.has(n))) if (!e.only || e.only(SCOPES)) api.event(e.line.code, json(eventBody(e.line.name, e.src as never))); await new Promise((r) => setTimeout(r, 5)) }
}
const ext = async (name: string, args = {}): Promise<Record<string, any>> => { const r = await api.tether.request({ t: 'ext-request', ext: 'channels', name, args } as never) as Reply & { result?: unknown }; assert.equal(r.t, 'ok', JSON.stringify(r)); return r.result as Record<string, any> }
const said = (channelId: string, what: string): void => { api.event(EVT.talkLines.code, { said: [{ what, channelId, room: 'r', line: { seq: 9, kind: 'reaction' } }] }) }
const reads = (): string[] => wire.filter((w) => w !== 'talk.list' && w !== 'session.info')

describe('the digest under window.tether', () => {
  test('the marks of 1000 channels: every page once, all the channels, and the call with its words', async () => {
    api.up(session)
    const { channels } = await ext('marks') as { channels: Row[] }
    assert.equal(channels.length, N)
    assert.equal(channels.filter((c) => c.unread === 1).length, N / 2)
    assert.deepEqual(channels[7], { channel: 'c7', name: 'canal 7', seen: 3, unread: 1, toMe: 1, asks: 0, owed: 0, firstCall: { why: 'to-you', text: 'ana: pode?' } })
    const cost = wire.length
    assert.ok(reads().every((w) => w === 'digest.read') && reads().length <= 4, reads().join())
    await ext('marks')
    for (let i = 0; i < 50; i++) assert.deepEqual(await ext('asks', { channel: `c${i}` }), { asks: [], polls: [] })
    assert.equal(wire.length, cost, 'asked again, and of 50 channels: nothing leaves')
  })

  test('how many wait comes in the first answer, before any list; and it follows the events', async () => {
    const waiting = api.tether.afar!.waiting!
    let told = 0
    let first: unknown
    waiting.onChange(() => { told++; first ??= { ...waiting.now(), asked: reads() } })
    assert.deepEqual(waiting.now(), {})
    for (let i = 100; i < 120; i++) marks.set(`c${i}`, { ...marks.get(`c${i}`)!, asks: 1 })
    slots.set('s2', { ...slots.get('s2')!, attention: 'done' } as SlotState)
    api.up(session)
    while (told === 0) await new Promise((r) => setTimeout(r, 1))
    assert.deepEqual(first, { agents: 1, rooms: 21, asked: ['digest.read'] })
    while (told < 2) await new Promise((r) => setTimeout(r, 1))
    assert.deepEqual(waiting.now(), { agents: 1, rooms: 21 }, 'every page here, the count is the same')
    slots.set('s3', { ...slots.get('s3')!, attention: 'waiting' } as SlotState); house.news({ t: 'slot', slotId: 's3' })
    await tick()
    assert.equal(waiting.now().agents, 2)
    api.down('caiu')
    assert.equal(waiting.now().agents, 2, 'with no connection the last said stands')
  })

  test('back after a cut: one request, with what changed; what changes later comes by the event', async () => {
    api.up(session)
    await ext('marks')
    api.down('caiu')
    marks.set('c4', { ...marks.get('c4')!, unread: 5 }); house.news({ t: 'ext-event', ext: 'channels', name: 'line', payload: {} } as never)
    wire = []
    api.up(session)
    assert.equal((await ext('marks')).channels[4].unread, 5)
    assert.deepEqual(reads(), ['digest.read'])
    marks.set('c4', { ...marks.get('c4')!, unread: 0 }); house.news({ t: 'ext-event', ext: 'channels', name: 'seen', payload: {} } as never)
    await tick()
    assert.equal((await ext('marks')).channels[4].unread, 0)
    assert.deepEqual(reads(), ['digest.read'])
  })

  test('the bell rings before the slots are read, and loses who needs nothing any more', async () => {
    api.up(session)
    await ext('marks')
    assert.deepEqual((await api.tether.attentionGet()).items.map((i) => [i.slotId, i.kind]), [['s1', 'waiting']])
    assert.equal(wire.includes('house.slots'), false)
    slots.set('s1', { ...slots.get('s1')!, attention: undefined } as SlotState); slots.set('s2', { ...slots.get('s2')!, attention: 'done' } as SlotState)
    for (const slotId of ['s1', 's2']) house.news({ t: 'slot', slotId })
    await tick()
    assert.deepEqual((await api.tether.attentionGet()).items.map((i) => [i.slotId, i.kind]), [['s2', 'done']])
  })

  test('a reaction since: the house is asked; one nobody told of, seen by the digest, makes the view read the channel again', async () => {
    api.up(session)
    await ext('marks')
    said('c1', 'reaction')
    assert.equal((await ext('asks', { channel: 'c1' })).asks.length, 1)
    await ext('asks', { channel: 'c2' })
    marks.set('c2', { ...marks.get('c2')!, asks: 1 }); house.news({ t: 'ext-event', ext: 'channels', name: 'reaction', payload: {} } as never)
    await tick()
    assert.deepEqual(events.filter((e) => e.name === 'stale').map((e) => e.payload), [{ channelId: 'c2' }])
    assert.equal((await ext('asks', { channel: 'c2' })).asks.length, 1)
  })

  test('a house of before: the digest is asked once a session, and the rest as it was', async () => {
    old = true
    api.up(session)
    await ext('marks'); await ext('marks'); await ext('asks', { channel: 'c1' })
    assert.deepEqual(reads(), ['digest.read', 'channels.marks', 'channels.marks', 'talk.asks'])
    old = false; wire = []
    api.down('')
    api.up(session)
    assert.equal((await ext('marks')).channels.length, N, 'the PC was updated meanwhile')
  })

  test('slow with the channels: who needs the person comes without them, and they as soon as the house has them, with no event', async () => {
    let open!: () => void
    gate = new Promise((r) => { open = r })
    api.up(session)
    const asked = ext('marks')
    await new Promise((r) => setTimeout(r, 1_100))
    assert.deepEqual((await api.tether.attentionGet()).items.map((i) => i.slotId), ['s1'])
    open()
    assert.equal((await asked).channels[7].toMe, 1)
    assert.ok(reads().filter((w) => w === 'digest.read').length <= 5, reads().join())
  })

  test('the channels fail: the marks are not answered, so the screen keeps its own; they come, and the view is told to ask', async () => {
    broken = true
    api.up(session)
    await ext('list')
    const r = await api.tether.request({ t: 'ext-request', ext: 'channels', name: 'marks', args: {} } as never) as Reply
    assert.equal(r.t, 'error')
    assert.equal(events.length, 0)
    broken = false
    await tick()
    await new Promise((r2) => setTimeout(r2, 20))
    assert.deepEqual(events.map((e) => [e.name, e.payload.channel?.id]), [['channel', 'c0']])
    assert.equal((await ext('marks')).channels[7].toMe, 1)
  })
})
