// The digest of the house (src/remote/afar/digest.ts, src/remoted/afar/digest.ts), through a real House on a paired device, with
// the device's own half (DigestView) taking what comes. Proved here:
// - one request brings who needs the person, who stopped, who failed and what is new by channel and desk, and nothing of the quiet;
// - from then on only what changed, many changes of one item as its last; a device that was away asks once, with its marks;
// - a house of 1000 channels and 1000 agents costs one page, the rest by `next`, and nothing is lost between pages and events;
// - no speech but the first words of a call, no path and no member crosses, and no channel goes to a device that may not read them.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { DIGEST_CODES, DIGEST_EVT, DIGEST_PAGE_CHARS, DigestView, type DigestAnswer, type DigestEvent, type DigestNews, type DigestPage } from '../../src/remote/afar/digest.ts'
import { RES_STATUS, toHex } from '../../src/remote/index.ts'
import { digestFamily, Ledger } from '../../src/remoted/afar/digest.ts'
import type { AfarHouse } from '../../src/remoted/afar/kinds.ts'
import { AttentionView } from '../../src/remoted/attention.ts'
import { ReadError, type PipeReads } from '../../src/remoted/reads.ts'
import { ORIGIN, present, registerAndUnlock, type SoftAuthenticator } from './remoted.authenticator.ts'
import { until, type DeviceSession } from './remoted.helpers.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'

const HOME = 'C:\\Users\\ana'
const AT = '2026-12-29T10:00:00.000Z'
const slot = (id: string, o: Record<string, unknown> = {}): SlotState => ({
  slotId: id, kind: 'claude', cwd: `${HOME}\\segredo-dir`, folder: `${HOME}\\segredo-dir`, status: 'running', name: `Agente ${id}`, idleSince: AT, ...o,
} as unknown as SlotState)
type Mark = Record<string, unknown> & { channel: string }
const mark = (id: string, o: Record<string, unknown> = {}): Mark => ({ channel: id, name: `canal-${id}`, unread: 0, toMe: 0, seen: 4, asks: 0, owed: 0, members: ['a1', 'a2'], ...o })
const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v))

/** What tetherd would say of the questions and the channels. */
interface Daemon { reads: PipeReads; marks: Map<string, Mark>; asks: unknown[]; asked: string[]; off: boolean }
function daemon(): Daemon {
  const d: Daemon = {
    marks: new Map<string, Mark>(), asks: [] as unknown[], asked: [] as string[], off: false,
    reads: { async read(op: string) {
      d.asked.push(op)
      if (op === 'house.asks') return { items: d.asks }
      if (d.off) throw new ReadError('refused', 'unknown-request')
      return { channels: [...d.marks.values()] }
    } } as PipeReads,
  }
  return d
}

describe('the ledger of a part', () => {
  const ledger = (): Ledger<{ id: string; v: string }> => new Ledger('abcdefgh', (r) => r.id, (rows) => ({ n: [...rows].length }))

  test('many changes of one item are its last; a change back to what it was before the mark is still told', () => {
    const l = ledger()
    l.set('x', { id: 'x', v: '1' })
    const { mark: at } = l.read(undefined)
    for (const v of ['2', '3', '4']) l.set('x', { id: 'x', v })
    assert.deepEqual(l.read(at).rows, [{ id: 'x', v: '4' }])
    l.set('x', { id: 'x', v: '4' })
    assert.equal(l.read(at).mark, 'abcdefgh.4', 'the same row is no change')
    l.set('x', undefined)
    assert.deepEqual([l.read(at).rows, l.read(at).gone], [[], ['x']])
  })

  test('a mark of another run of the house, or older than what is remembered of who left, gets the whole', () => {
    const l = ledger()
    l.set('x', { id: 'x', v: '1' })
    assert.equal(l.read('zzzzzzzz.1').whole, true)
    assert.equal(l.read('abcdefgh.99').whole, true)
    assert.equal(l.read('nonsense').whole, true)
    const { mark: at } = l.read(undefined)
    for (let i = 0; i < 5000; i++) { l.set(`g${i}`, { id: `g${i}`, v: '' }); l.set(`g${i}`, undefined) }
    assert.equal(l.read(at).whole, true)
  })
})

describe('the digest of the house, on a device', () => {
  let bench: HouseBench, s: DeviceSession, key: SoftAuthenticator
  const attention = new AttentionView()
  const d = daemon()
  let view = new DigestView()
  let asked = 0
  const ask = async (body: Record<string, string>): Promise<DigestAnswer> => {
    asked++
    const r = await s.request(DIGEST_CODES['digest.read'], body)
    assert.equal(r.status, RES_STATUS.ok, JSON.stringify(r))
    const text = JSON.stringify(r.body)
    for (const w of ['segredo-dir', 'Users', 'segredo-fala', 'members']) assert.equal(text.includes(w), false, w)
    return r.body as DigestAnswer
  }
  const say = (x: SlotState): void => { attention.state(x); bench.house.afarNews({ t: 'slot', slotId: x.slotId }) }
  const room = (m: Mark): void => { d.marks.set(m.channel, m); bench.house.extEvent('channels', 'line', { channelId: m.channel }) }
  const events = (from: number): DigestEvent[] => s.events.slice(from).filter((e) => e.evt === DIGEST_EVT.digest.code || e.evt === DIGEST_EVT.digestRooms.code).map((e) => e.body as DigestEvent)

  before(async () => {
    attention.reset([
      slot('a1', { attention: 'waiting', desk: { id: 'd1', name: 'Obra' } }), slot('a2', { status: 'error', error: { code: 'spawn-failed', message: HOME }, endedAt: AT, desk: { id: 'd1', name: 'Obra' } }),
      slot('a3', { attention: 'done', desk: { id: 'd2', name: 'Casa' } }), slot('a4', { turn: 'busy' }), slot('a5', { status: 'exited', want: 'run', endedAt: AT }),
      slot('a6', { status: 'exited', want: 'asleep' }), slot('a7'),
    ])
    d.asks.push({ id: 'q1', kind: 'question', slotId: 'a7', title: 'segredo-fala' }, { id: 'n1', kind: 'notice', slotId: 'a4', title: 'x' })
    for (const m of [mark('c1', { unread: 3, toMe: 1, firstCall: { why: 'mention', text: 'ana: pode?' }, last: 'segredo-fala' }), mark('c2', { unread: 9 }), mark('c3')]) d.marks.set(m.channel, m)
    bench = await startHouseBench({ attention, reads: d.reads, origin: ORIGIN, userHome: HOME })
    key = await registerAndUnlock(bench.fresh, bench.device.kD.pub)
    s = bench.fresh
  })
  after(async () => { await bench?.stop() })

  test('one request: who waits, who failed, who stopped, the desks and the channels with news; the quiet ones are not there', async () => {
    const a = await ask(view.ask() as Record<string, string>)
    assert.equal(view.answer(a), false)
    assert.deepEqual([...view.agents.rows.values()].map((r) => [r.id, r.state, r.code, r.asks]), [
      ['a1', 'waiting', undefined, undefined], ['a7', 'waiting', undefined, 1], ['a2', 'error', 'spawn-failed', undefined], ['a5', 'error', 'interrupted', undefined], ['a3', 'stopped', undefined, undefined],
    ])
    assert.deepEqual(view.agents.totals, { waiting: 2, error: 2, stopped: 1 })
    assert.deepEqual([...view.desks.rows.values()], [{ id: 'd1', name: 'Obra', waiting: 1, error: 1 }, { id: 'd2', name: 'Casa', stopped: 1 }])
    assert.deepEqual([...view.rooms.rows.values()], [{ id: 'c1', name: 'canal-c1', unread: 3, toMe: 1, why: 'mention', text: 'ana: pode?' }, { id: 'c2', name: 'canal-c2', unread: 9 }])
    assert.deepEqual(view.rooms.totals, { rooms: 2, calls: 1 })
  })

  test('from then on only what changed, the last of each, and nothing to ask', async () => {
    const from = s.events.length, before = asked
    say(slot('a4', { attention: 'done' })); say(slot('a4', { attention: 'waiting' })); say(slot('a1', { turn: 'busy' }))
    room(mark('c3', { unread: 1 })); room(mark('c3', { unread: 2 }))
    await until(() => (events(from).some((e) => e.agents) && events(from).some((e) => e.rooms)) || undefined, 6_000, 'the events')
    const got = events(from)
    assert.deepEqual(got.flatMap((e) => e.agents?.rows ?? []).map((r) => [r.id, r.state]), [['a4', 'waiting']])
    assert.deepEqual(got.flatMap((e) => e.agents?.gone ?? []), ['a1'])
    assert.deepEqual(got.flatMap((e) => e.rooms?.rows ?? []), [{ id: 'c3', name: 'canal-c3', unread: 2 }])
    for (const e of got) assert.equal(view.event(e), false)
    assert.equal(asked, before)
    assert.deepEqual([view.agents.rows.has('a1'), view.agents.rows.get('a4')?.state, view.rooms.rows.get('c3')?.unread], [false, 'waiting', 2])
  })

  test('back after a while away: one request with the marks brings only what changed', async () => {
    s.leg.close()
    say(slot('a4', { turn: 'busy' })); say(slot('a3', { attention: 'waiting', desk: { id: 'd2', name: 'Casa' } }))
    room(mark('c2'))
    s = await bench.connect()
    await present(s, key)
    const a = await ask(view.ask() as Record<string, string>)
    const agents = a.agents as DigestPage<{ id: string }>, rooms = a.rooms as DigestPage<{ id: string }>
    assert.deepEqual([agents.whole, agents.rows.map((r) => r.id), agents.gone], [undefined, ['a3'], ['a4']])
    assert.deepEqual([rooms.whole, rooms.rows, rooms.gone], [undefined, [], ['c2']])
    assert.equal(view.answer(a), false)
    const whole = new DigestView()
    whole.answer(await ask({}))
    for (const p of ['agents', 'desks', 'rooms'] as const) assert.deepEqual(new Map([...view[p].rows].sort()), new Map([...whole[p].rows].sort()), p)
  })

  test('without `attention`: no question to the person nor a wait for one, in the answer, by a mark of before, nor in an event; the rest goes on', async () => {
    const dv = bench.registry.get(toHex(bench.device.result!.deviceId))!, all = [...dv.scopes]
    const wear = (scopes: string[]): void => { dv.scopes = scopes; bench.house.upsertDevice(structuredClone(dv)) }
    const question = (slotId: string): void => { d.asks.push({ id: `q-${slotId}`, kind: 'question', slotId, title: 'segredo-fala' }); bench.house.extEvent('core', 'ask:items', { items: d.asks }) }
    say(slot('a7', { desk: { id: 'd3', name: 'Só pergunta' } }))
    const full = await ask({}) as Record<string, DigestPage<{ id: string; asks?: number }>>
    assert.equal(full.agents!.rows.find((r) => r.id === 'a7')?.asks, 1)
    assert.ok(full.desks!.rows.some((r) => r.id === 'd3'))
    wear(all.filter((x) => x !== 'attention'))
    const a = await ask({ agents: full.agents!.mark, desks: full.desks!.mark, rooms: full.rooms!.mark }) as Record<string, DigestPage<{ id: string; asks?: number }>>
    assert.deepEqual([a.agents!.whole, a.desks!.whole], [true, true], 'what it held of the questions is replaced')
    assert.deepEqual([a.agents!.rows.map((r) => r.id).sort(), a.agents!.totals], [['a2', 'a3', 'a5'], { waiting: 1, error: 2, stopped: 0 }])
    assert.equal(a.desks!.rows.some((r) => r.id === 'd3'), false)
    assert.ok(a.agents!.rows.every((r) => r.asks === undefined))
    // What changed before this read is told first.
    await new Promise((r) => setTimeout(r, 600))
    let from = s.events.length
    question('a6'); question('a3')
    await new Promise((r) => setTimeout(r, 600))
    assert.deepEqual(events(from).filter((e) => e.agents || e.desks), [], 'a new question says nothing')
    say(slot('a4', { attention: 'done' }))
    await until(() => events(from).some((e) => e.agents) || undefined, 6_000, 'the event')
    assert.deepEqual(events(from).flatMap((e) => e.agents?.rows ?? []).map((r) => [r.id, r.state, r.asks]), [['a4', 'stopped', undefined]])
    wear(all)
    await ask({})
    from = s.events.length
    question('a5')
    await until(() => events(from).some((e) => e.agents) || undefined, 6_000, 'the event with the question')
    assert.deepEqual(events(from).flatMap((e) => e.agents?.rows ?? []).map((r) => [r.id, r.state, r.asks]), [['a5', 'waiting', 1]])
  })
})

describe('a big house: the bytes and the requests', () => {
  /** The family alone, with the clock and tetherd of the test. */
  const house = (agents: number, channels: number): { f: ReturnType<typeof digestFamily>; slots: Map<string, SlotState>; d: ReturnType<typeof daemon>; clock: { now: number } } => {
    const d = daemon(), slots = new Map<string, SlotState>(), clock = { now: Date.parse(AT) }
    for (let i = 0; i < agents; i++) slots.set(`ag${i}`, slot(`ag${i}`, { desk: { id: `d${i % 43}`, name: `Mesa ${i % 43}` }, ...(i % 10 === 0 ? { attention: 'waiting' } : i % 10 === 1 ? { attention: 'done' } : { turn: 'busy' }) }))
    for (let i = 0; i < channels; i++) d.marks.set(`c${i}`, mark(`c${i}`, i % 3 === 0 ? { unread: i + 1, ...(i % 30 === 0 ? { toMe: 1 } : {}) } : {}))
    const h: AfarHouse = { reads: d.reads, slots: () => slots.values(), extensions: [], home: HOME, now: () => clock.now, log: () => {} }
    return { f: digestFamily(h), slots, d, clock }
  }
  const read = async (f: ReturnType<typeof digestFamily>, body: Record<string, unknown>, scopes = ['regency:read', 'attention', 'channels']): Promise<DigestAnswer> => {
    const a = await f.serve('digest.read', body, () => false, scopes, 'd1')
    assert.equal(a.ok, true)
    return (a as { src: DigestAnswer }).src
  }

  for (const n of [180, 1000]) test(`${n} channels and ${n} agents`, async (t) => {
    const { f, slots, d } = house(n, n)
    const view = new DigestView()
    const first = await read(f, view.ask())
    view.answer(first)
    let pages = 0, rest = 0
    for (const p of ['agents', 'desks', 'rooms'] as const) for (let m = view.more(p); m; m = view.more(p)) { const a = await read(f, m); pages++; rest += bytes(a); view.answer(a) }
    assert.deepEqual([view.agents.rows.size, view.desks.rows.size, view.rooms.rows.size], [Math.ceil(n / 10) * 2, new Set([...slots.values()].filter((x) => x.attention).map((x) => x.desk!.id)).size, Math.ceil(n / 3)])
    assert.ok(bytes(first) <= 3 * DIGEST_PAGE_CHARS + 1024)
    // Away: 5 agents and 5 channels move, each many times.
    for (let k = 0; k < 50; k++) for (let i = 2; i < 7; i++) {
      slots.set(`ag${i}`, slot(`ag${i}`, { desk: { id: `d${i}`, name: `Mesa ${i}` }, attention: k % 2 ? 'waiting' : 'done' }))
      f.news({ t: 'slot', slotId: `ag${i}` })
      d.marks.set(`c${i * 3}`, mark(`c${i * 3}`, { unread: 1000 + k }))
      f.news({ t: 'ext-event', ext: 'channels', name: 'line', payload: {} })
    }
    const back = await read(f, view.ask())
    view.answer(back)
    assert.equal((back.agents as DigestPage<unknown>).rows.length, 5)
    assert.equal((back.rooms as DigestPage<unknown>).rows.length, 5)
    const still = await read(f, view.ask())
    t.diagnostic(`${n}: digest 1 request, ${bytes(first)} bytes (the rest, if wanted: ${pages} requests, ${rest} bytes); back with 5 agents and 5 channels changed: 1 request, ${bytes(back)} bytes; back with nothing new: 1 request, ${bytes(still)} bytes`)
  })

  test('every agent waiting and every channel with news: still one page of each at first, who waits longest before the others', async (t) => {
    const { f, slots, d } = house(1000, 1000)
    for (const id of slots.keys()) slots.set(id, slot(id, { attention: 'waiting', idleSince: new Date(Date.parse(AT) - Number(id.slice(2)) * 1000).toISOString() }))
    for (const id of d.marks.keys()) d.marks.set(id, mark(id, { unread: 2 }))
    const a = await read(f, {})
    assert.ok(bytes(a) <= 3 * DIGEST_PAGE_CHARS + 1024)
    assert.equal((a.agents as DigestPage<{ id: string }>).rows[0]!.id, 'ag999')
    assert.deepEqual([(a.agents as DigestPage<unknown>).totals.waiting, (a.rooms as DigestPage<unknown>).totals.rooms], [1000, 1000])
    t.diagnostic(`worst case, 1000 and 1000 with news: 1 request, ${bytes(a)} bytes`)
  })

  test('a change between two pages is not lost, nor undone by an older page', async () => {
    const { f, slots } = house(4000, 0)
    const view = new DigestView()
    view.answer(await read(f, {}))
    const more = view.more('agents')!
    const late = await read(f, more)
    const last = (late.agents as DigestPage<{ id: string }>).rows[0]!.id
    slots.delete(last)
    f.news({ t: 'slot', slotId: last })
    for (const e of f.take(0, () => true)) if (!e.only || e.only(['regency:read', 'attention'])) assert.equal(view.event(e.src as DigestEvent), false)
    view.answer(late)
    assert.equal(view.agents.rows.has(last), false, 'the page made before it left does not bring it back')
    for (let m = view.more('agents'); m; m = view.more('agents')) view.answer(await read(f, m))
    assert.equal(view.agents.rows.size, 799)
  })

  test('an event that does not follow the mark, or too big to carry, makes the device ask; an old one is dropped', async () => {
    const { f, slots } = house(1000, 0)
    const view = new DigestView()
    view.answer(await read(f, {}))
    const move = (attention: string): DigestNews<{ id: string }> => {
      for (const id of slots.keys()) { slots.set(id, slot(id, { attention })); f.news({ t: 'slot', slotId: id }) }
      return (f.take(0, () => true)[0]!.src as DigestEvent).agents!
    }
    const big = move('waiting')
    assert.deepEqual([big.more, big.rows], [true, []])
    assert.equal(view.event({ agents: big as never }), true)
    view.answer(await read(f, view.ask()))
    assert.equal(view.agents.totals.waiting, 1000)
    assert.equal(view.event({ agents: big as never }), false)
  })

  test('tetherd slow with the channels: the agents go at once, and the channels by the event', async () => {
    const { slots } = house(10, 0)
    let let_go = (): void => {}
    const held = new Promise<void>((r) => { let_go = r })
    const reads = { read: async (op: string) => { if (op === 'house.asks') return { items: [] }; await held; return { channels: [mark('c1', { unread: 1 })] } } } as PipeReads
    const f = digestFamily({ reads, slots: () => slots.values(), extensions: [], home: HOME, now: () => 0, log: () => {} }, { waitMs: 20 })
    const view = new DigestView()
    const a = await read(f, {})
    view.answer(a)
    assert.deepEqual([a.rooms, view.agents.rows.size], [{ late: true }, 2])
    let_go()
    await new Promise((r) => setTimeout(r, 10))
    const [e] = f.take(0, () => true)
    assert.equal(view.event(e!.src as DigestEvent), true)
    view.answer(await read(f, view.ask()))
    assert.equal(view.rooms.rows.get('c1')?.unread, 1)
  })

  test('no channel to a device without the scope, nor from a house with the channels off', async () => {
    const { f, d } = house(10, 10)
    assert.deepEqual(Object.keys(await read(f, {}, ['regency:read'])), ['agents', 'desks'])
    assert.equal(d.asked.includes('digest.read'), false)
    d.off = true
    assert.deepEqual(Object.keys(await read(f, {})), ['agents', 'desks'])
    d.off = false
    f.news({ t: 'ext-event', ext: 'channels', name: 'channel', payload: {} })
    assert.deepEqual(Object.keys(await read(f, {})), ['agents', 'desks', 'rooms'])
  })
})
