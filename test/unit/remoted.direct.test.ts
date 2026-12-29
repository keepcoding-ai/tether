// The Direto from afar (tether de bolso). Proved here:
// - the arguments (src/remote/direct.ts): the strict values a device may send, rebuilt as the extension's request takes them;
// - the projectors (src/remote/projection.ts): a page and the feed without the machine's paths and with the text capped, the
//   card, and the extension's refusals of `send`/`answer` passed as they came;
// - DirectHolds (src/remoted/direct.ts): ONE reader at tetherd per (device, slot), whatever the device repeats; each close
//   sent once and never one without an open; an open that lands after the device let go (or after its deadline) is closed;
// - a real House: the gate by `direct` / `direct:write`, the pairs, the feed only to the sessions of the devices that opened
//   that slot, and the readers let go when the device closes, locks, loses the scope, ends its last session or is revoked.
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readDirectLog } from '../../src/agents/direct-log.ts'
import { OP_CODES, RES_STATUS, toHex } from '../../src/remote/index.ts'
import { DIRECT_OPEN_PER_DEVICE, DIRECT_PAGE_MAX, DIRECT_TEXT_MAX, directArgs } from '../../src/remote/direct.ts'
import { eventBody, LINE_BODY_MAX, resultBody } from '../../src/remote/projection.ts'
import { EVT } from '../../src/remote/scopes.ts'
import { DirectHolds, type DirectRequestFn } from '../../src/remoted/direct.ts'
import { pipeReads } from '../../src/remoted/reads.ts'
import { pipeWrites } from '../../src/remoted/writes.ts'
import { actId, ORIGIN, present, registerAndUnlock, type SoftAuthenticator } from './remoted.authenticator.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { until, type DeviceSession } from './remoted.helpers.ts'

const HOME = 'C:\\Users\\guga'
const json = (b: Uint8Array): unknown => JSON.parse(new TextDecoder().decode(b))
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** tetherd's half as the extension counts it: readers per slot of the portal's one connection; a close with none is a bug. */
class FakeTetherd {
  readonly readers = new Map<string, number>()
  readonly calls: { name: string; args: Record<string, unknown> }[] = []
  bad = 0
  gate: Promise<void> | undefined
  answers: Record<string, (args: Record<string, unknown>) => unknown> = {}
  request: DirectRequestFn = async (body) => {
    this.calls.push({ name: body.name, args: body.args })
    if (this.gate) await this.gate
    const slot = String(body.args.slot)
    if (slot === 'missing') throw Object.assign(new Error('não há'), { code: 'unknown-slot' })
    if (body.name === 'direct.open') { this.readers.set(slot, (this.readers.get(slot) ?? 0) + 1); return { result: { readers: 9, degraded: false, found: true } } }
    if (body.name === 'direct.close') {
      const n = (this.readers.get(slot) ?? 0) - 1
      if (n < 0) this.bad++
      if (n > 0) this.readers.set(slot, n)
      else this.readers.delete(slot)
      return { result: { readers: Math.max(0, n) } }
    }
    const f = this.answers[body.name]
    return { result: f ? f(body.args) : {} }
  }
  total(): number { let n = 0; for (const v of this.readers.values()) n += v; return n }
}

describe('the Direto from afar: arguments and projectors', () => {
  test('directArgs: the slot by the ids rule, the page within its ceiling, the text and the choice by their rules', () => {
    assert.deepEqual(directArgs('direct.open', { slotId: 's1' }), { slot: 's1' })
    assert.equal(directArgs('direct.open', { slotId: '../x' }), 'bad-request')
    assert.equal(directArgs('direct.card', {}), 'bad-request')
    assert.deepEqual(directArgs('direct.read', { slotId: 's1' }), { slot: 's1', limit: DIRECT_PAGE_MAX })
    assert.deepEqual(directArgs('direct.read', { slotId: 's1', cursor: '1234', limit: 5 }), { slot: 's1', cursor: '1234', limit: 5 })
    assert.deepEqual(directArgs('direct.read', { slotId: 's1', cursor: null }), { slot: 's1', limit: DIRECT_PAGE_MAX })
    for (const bad of [{ cursor: 'abc' }, { cursor: 12 }, { limit: 0 }, { limit: DIRECT_PAGE_MAX + 1 }, { limit: 1.5 }])
      assert.equal(directArgs('direct.read', { slotId: 's1', ...bad }), 'bad-request', JSON.stringify(bad))
    assert.deepEqual(directArgs('direct.send', { slotId: 's1', text: 'oi' }), { slot: 's1', text: 'oi' })
    for (const text of ['', '   ', 'x'.repeat(DIRECT_TEXT_MAX + 1), 7]) assert.equal(directArgs('direct.send', { slotId: 's1', text }), 'bad-request')
    const id = '0a1b2c3d-4'
    for (const choice of ['yes', 'session', 'always', 'no', '1', '12']) assert.deepEqual(directArgs('direct.answer', { slotId: 's1', choice, id }), { slot: 's1', choice, id })
    for (const choice of ['0', '123', 'sim', 1, '']) assert.equal(directArgs('direct.answer', { slotId: 's1', choice, id }), 'bad-request')
    for (const bad of [undefined, '', 7, 'x', '0a1b2c3d', '0a1b2c3d-', '0A1B2C3D-4', '0a1b2c3d-1234567890']) assert.equal(directArgs('direct.answer', { slotId: 's1', choice: 'yes', id: bad }), 'bad-request', 'an answer names its question')
    assert.equal(DIRECT_TEXT_MAX, LINE_BODY_MAX, 'a text from afar is as long as a speech')
  })

  test('a page and the feed: the machine\'s paths out, unknown fields and kinds dropped, the text capped and marked cut', () => {
    const page = json(resultBody('direct.read', { home: HOME, answer: {
      events: [
        { id: 'u1', kind: 'me', text: `abre ${HOME}\\obra\\x.ts`, at: '2026-12-13T10:00:00.000Z', secret: 'no' },
        { id: 'a1', kind: 'agent', text: 'y'.repeat(9000), turn: 'end' },
        { id: 'z', kind: 'root', text: 'x' },
        { id: '../bad id', kind: 'me', text: 'x' },
        { id: 'k1', kind: 'activity', text: 'Bash', detail: `cd ${HOME}\\obra` },
      ],
      cursor: '4096', degraded: false, readers: 3,
    } })) as { events: Record<string, unknown>[]; cursor: string; degraded: boolean }
    assert.deepEqual(Object.keys(page).sort(), ['cursor', 'degraded', 'events'])
    assert.equal(page.cursor, '4096')
    assert.deepEqual(page.events.map((e) => e.id), ['u1', 'a1', 'k1'])
    assert.deepEqual(page.events[0], { id: 'u1', kind: 'me', text: 'abre ~\\obra\\x.ts', at: '2026-12-13T10:00:00.000Z' })
    assert.equal((page.events[1]!.text as string).length, 8000)
    assert.equal(page.events[1]!.cut, true)
    assert.equal(page.events[2]!.detail, 'cd ~\\obra')
    const fed = json(eventBody('direct.events', { home: HOME, payload: { slot: 's1', events: [{ id: 'a2', kind: 'agent', text: `em ${HOME}` }] } }))
    assert.deepEqual(fed, { slot: 's1', events: [{ id: 'a2', kind: 'agent', text: 'em ~' }] })
    assert.deepEqual(json(eventBody('direct.reset', { payload: { slot: 's1', degraded: true } })), { slot: 's1', degraded: true })
    assert.deepEqual(json(resultBody('direct.open', { answer: { readers: 4, degraded: false, found: true } })), { degraded: false, found: true }, 'never who else reads')
  })

  test('pos and epoch pass as the reader gave them; an odd pos or epoch is left out, the event kept', async () => {
    const file = join(resolve(fileURLToPath(new URL('.', import.meta.url)), '..', 'fixtures', 'direct-log'), 'claude-turns.jsonl')
    const real = await readDirectLog(file, 'claude', { limit: 4 })
    const page = json(resultBody('direct.read', { home: HOME, answer: real })) as { events: { id: string; pos: number }[]; epoch: string }
    assert.equal(page.epoch, real.epoch, 'the same epoch on the PC and on the phone')
    assert.deepEqual(page.events.map((e) => [e.id, e.pos]), real.events.map((e) => [e.id, e.pos]), 'the same pos on the PC and on the phone')
    const older = await readDirectLog(file, 'claude', { limit: 2, cursor: real.cursor })
    const next = json(resultBody('direct.read', { home: HOME, answer: older })) as { events: { id: string; pos: number }[] }
    assert.ok(real.cursor && next.events.length > 0 && next.events.every((e) => e.pos < page.events[0]!.pos), 'an older page is older by pos too')
    const odd = json(resultBody('direct.read', { answer: {
      events: [{ id: 'a', kind: 'me', text: 'x', pos: -1 }, { id: 'b', kind: 'me', text: 'x', pos: 1.5 }, { id: 'c', kind: 'me', text: 'x', pos: '7' }, { id: 'd', kind: 'me', text: 'x', pos: 2 ** 53 }],
      cursor: null, degraded: false, epoch: 'C:\\Users\\guga\\x.jsonl',
    } })) as { events: Record<string, unknown>[] }
    assert.deepEqual(Object.keys(odd).sort(), ['cursor', 'degraded', 'events'], 'an epoch that is not a hash does not go')
    assert.deepEqual(odd.events, ['a', 'b', 'c', 'd'].map((id) => ({ id, kind: 'me', text: 'x' })))
    const fed = json(eventBody('direct.events', { payload: { slot: 's1', events: [{ id: 'a2', kind: 'agent', text: 'cresceu', pos: 4096 }] } }))
    assert.deepEqual(fed, { slot: 's1', events: [{ id: 'a2', kind: 'agent', text: 'cresceu', pos: 4096 }] }, 'a line that grew keeps its pos in the feed')
  })

  test('an interrupt says whether the stop was seen, only as a boolean; a control never does', () => {
    const of = (op: 'talk.interrupt' | 'talk.control', answer: unknown): unknown => json(resultBody(op, { answer, home: undefined }))
    for (const proven of [true, false]) assert.deepEqual(of('talk.interrupt', { state: 'stopped', proven, screen: 'x' }), { state: 'stopped', proven })
    assert.deepEqual(of('talk.interrupt', { state: 'stopped', proven: 'yes' }), { state: 'stopped' })
    assert.deepEqual(of('talk.interrupt', { state: 'refused', reason: 'with-user' }), { state: 'refused', reason: 'with-user' })
    assert.deepEqual(of('talk.control', { state: 'done', proven: true }), { state: 'done' })
  })

  test('the card; the refusals of send and answer pass as they came', () => {
    const card = { state: 'question', card: { title: 'Qual cor?', text: 'escolha', options: [{ id: '1', label: 'Azul' }, { id: '2', label: 'Verde' }, { id: '<x>', label: 'no' }] } }
    assert.deepEqual(json(resultBody('direct.card', { answer: card })), { state: 'question', card: { title: 'Qual cor?', text: 'escolha', options: [{ id: '1', label: 'Azul' }, { id: '2', label: 'Verde' }] } })
    const said = { title: 'Trocar o modelo?', text: 'A conversa está em cache.', options: [{ id: '1', label: 'Sim, trocar', secret: 1 }, { id: '<x>', label: 'no' }] }
    assert.deepEqual(json(resultBody('direct.card', { answer: { state: 'dialog', id: '0a1b2c3d-4', card: { title: 'Switch model?', text: '', options: [{ id: '1', label: 'Yes' }], said, busy: true, view: { rows: ['x'], keys: [] }, ask: { id: 'abc', secret: 1, questions: [{ question: 'Qual?', header: 'Modelo', multiSelect: false, options: [{ label: 'Um', preview: 'x' }] }] } } } })),
      { state: 'dialog', id: '0a1b2c3d-4', card: { title: 'Switch model?', text: '', options: [{ id: '1', label: 'Yes' }], said: { ...said, options: [{ id: '1', label: 'Sim, trocar' }] }, ask: { id: 'abc', questions: [{ question: 'Qual?', header: 'Modelo', multiSelect: false, options: [{ label: 'Um' }] }] } } }, 'the name and the words go; the rows of the screen do not')
    assert.equal('id' in (json(resultBody('direct.card', { answer: { ...card, id: 'C:\\x' } })) as object), false, 'a name of another shape does not go')
    assert.deepEqual(json(resultBody('direct.card', { answer: { state: 'unknown', id: '0a1b2c3d-5', view: { rows: ['segredo'], keys: [] } } })), { state: 'unknown' })
    assert.deepEqual(json(resultBody('direct.card', { answer: { state: 'idle', card: { title: 'x' } } })), { state: 'idle' })
    assert.deepEqual(json(eventBody('direct.card', { payload: { slot: 's1', card: { state: 'weird' } } })), { slot: 's1', card: { state: 'unknown' } })
    for (const reason of ['with-user', 'busy', 'unsent', 'unsupported', 'conductor-failed'])
      assert.deepEqual(json(resultBody('direct.send', { answer: { ok: false, reason } })), { ok: false, reason })
    assert.deepEqual(json(resultBody('direct.send', { answer: { ok: true, proven: true } })), { ok: true, proven: true })
    assert.deepEqual(json(resultBody('direct.answer', { answer: { ok: false, reason: 'no-request' } })), { ok: false, reason: 'no-request' })
    assert.deepEqual(json(resultBody('direct.answer', { answer: { ok: true, card: 'Azul', proven: false } })), { ok: true, card: 'Azul', proven: false })
    assert.deepEqual(json(resultBody('direct.send', { answer: { ok: false, reason: 'Not A Code <b>' } })), { ok: false, reason: 'failed' })
  })
})

describe('DirectHolds: one reader per (device, slot) at tetherd', () => {
  test('a repeat of the open is balanced; a close goes once; a close of nothing sends nothing', async () => {
    const t = new FakeTetherd()
    const h = new DirectHolds({ request: t.request, log: () => {} })
    assert.equal((await h.open('d1', 's1', () => true)).ok, true)
    assert.equal((await h.open('d1', 's1', () => true)).ok, true)
    await tick()
    assert.deepEqual([t.readers.get('s1'), h.size], [1, 1])
    assert.equal((await h.open('d2', 's1', () => true)).ok, true)
    assert.deepEqual([t.readers.get('s1'), [...h.holders('s1')].sort()], [2, ['d1', 'd2']])
    assert.equal(h.release('d1', 's1'), true)
    assert.equal(h.release('d1', 's1'), false)
    assert.equal(h.release('d1', 'nope'), false)
    await tick()
    assert.deepEqual([t.readers.get('s1'), t.bad], [1, 0])
    assert.equal(h.releaseDevice('d2'), 1)
    await tick()
    assert.deepEqual([t.total(), h.size, t.bad], [0, 0, 0])
  })

  test('an open in flight when the device lets go, or answered after its deadline, or no longer wanted, is closed when it lands', async () => {
    const t = new FakeTetherd()
    const h = new DirectHolds({ request: t.request, log: () => {}, timeoutMs: 50 })
    let release!: () => void
    t.gate = new Promise((r) => { release = r })
    const a = h.open('d1', 's1', () => true)
    h.releaseDevice('d1')
    const b = h.open('d2', 's2', () => true)
    const c = h.open('d3', 's3', () => false)
    assert.deepEqual((await b), { ok: false, why: 'timeout' })
    t.gate = undefined
    release()
    assert.equal((await a).ok, false)
    assert.equal((await c).ok, false)
    await until(() => t.calls.filter((x) => x.name === 'direct.close').length === 3 || undefined, 2_000, 'three closes')
    await tick()
    assert.deepEqual([t.total(), h.size, t.bad], [0, 0, 0])
  })

  test('a device holds at most DIRECT_OPEN_PER_DEVICE; a refusal of tetherd keeps nothing; a forgotten slot sends no close', async () => {
    const t = new FakeTetherd()
    const h = new DirectHolds({ request: t.request, log: () => {} })
    for (let i = 0; i < DIRECT_OPEN_PER_DEVICE; i++) assert.equal((await h.open('d1', `s${i}`, () => true)).ok, true)
    assert.deepEqual(await h.open('d1', 's0', () => true), { ok: true, answer: { readers: 9, degraded: false, found: true } }, 'a repeat of one held lets none go')
    assert.deepEqual(await h.open('d2', 'missing', () => true), { ok: false, why: 'refused', code: 'unknown-slot' })
    const closes = t.calls.filter((x) => x.name === 'direct.close').length
    h.slotGone('s1')
    assert.equal(h.holds('d1', 's1'), false)
    assert.equal(t.calls.filter((x) => x.name === 'direct.close').length, closes)
    h.releaseDevice('d1')
    await tick()
    assert.deepEqual([t.total(), t.bad], [1, 0], 'only the forgotten slot\'s reader stays (tetherd dropped it there)')
  })
})

describe('over the ceiling, the device\'s own Direto used longest ago gives its place', () => {
  const full = async (h: DirectHolds, device = 'd1'): Promise<void> => {
    for (let i = 0; i < DIRECT_OPEN_PER_DEVICE; i++) assert.equal((await h.open(device, `s${i}`, () => true)).ok, true)
  }
  const released = async (h: DirectHolds, slot: string): Promise<string | undefined> => {
    const o = await h.open('d1', slot, () => true)
    assert.ok(o.ok)
    return o.released
  }

  test('closed once at tetherd and named in the answer; a use, or an open again, keeps one; another device\'s never goes', async () => {
    const t = new FakeTetherd()
    const h = new DirectHolds({ request: t.request, log: () => {} })
    await full(h, 'd2')
    await full(h)
    h.touch('d1', 's0')
    h.touch('d1', 'nope')
    assert.equal(await released(h, 's1'), undefined)
    assert.equal(await released(h, 'n1'), 's2')
    assert.equal(await released(h, 'n2'), 's3')
    await tick()
    assert.deepEqual(['s0', 's1', 's2', 's3', 'n1', 'n2'].map((s) => h.holds('d1', s)), [true, true, false, false, true, true])
    assert.deepEqual([t.readers.get('s2'), t.readers.get('s3'), h.size, t.total(), t.bad], [1, 1, 2 * DIRECT_OPEN_PER_DEVICE, 2 * DIRECT_OPEN_PER_DEVICE, 0])
  })

  test('an open that fails lets none go', async () => {
    const t = new FakeTetherd()
    const h = new DirectHolds({ request: t.request, log: () => {} })
    await full(h)
    assert.deepEqual(await h.open('d1', 'missing', () => true), { ok: false, why: 'refused', code: 'unknown-slot' })
    assert.deepEqual(await h.open('d1', 'late', () => false), { ok: false, why: 'gone' })
    await tick()
    assert.deepEqual([h.size, h.holds('d1', 's0'), t.total(), t.bad], [DIRECT_OPEN_PER_DEVICE, true, DIRECT_OPEN_PER_DEVICE, 0])
  })

  test('pending opens at the ceiling: the oldest is cancelled, and closed when it lands', async () => {
    const t = new FakeTetherd()
    const h = new DirectHolds({ request: t.request, log: () => {} })
    let land!: () => void
    t.gate = new Promise((r) => { land = r })
    const theirs = h.open('d2', 'x', () => true)
    const all = Array.from({ length: DIRECT_OPEN_PER_DEVICE + 2 }, (_, i) => h.open('d1', `p${i}`, () => true))
    t.gate = undefined
    land()
    const got = await Promise.all(all)
    assert.deepEqual(got.map((o) => (o.ok ? 'ok' : o.why)), ['gone', 'gone', ...Array.from({ length: DIRECT_OPEN_PER_DEVICE }, () => 'ok')])
    assert.equal((await theirs).ok, true)
    await tick()
    assert.deepEqual([h.size, t.total(), t.bad], [DIRECT_OPEN_PER_DEVICE + 1, DIRECT_OPEN_PER_DEVICE + 1, 0])
  })

  test('the name goes to the page only when the house says it, and only as a slot id', () => {
    const answer = { degraded: false, found: true, released: 'from-tetherd' }
    assert.deepEqual(json(resultBody('direct.open', { answer })), { degraded: false, found: true })
    assert.deepEqual(json(resultBody('direct.open', { answer, released: 's1' })), { degraded: false, found: true, released: 's1' })
    assert.deepEqual(json(resultBody('direct.open', { answer, released: 'C:\\x y' })), { degraded: false, found: true })
  })
})

describe('the Direto through a real House', () => {
  let bench: HouseBench
  let s: DeviceSession
  let auth: SoftAuthenticator
  const t = new FakeTetherd()
  const allScopes: string[] = []
  const deviceId = (): string => toHex(bench.device.result!.deviceId)
  const scopes = (list: readonly string[]): void => {
    const d = bench.registry.get(deviceId())!
    d.scopes = [...list]
    bench.house.upsertDevice(structuredClone(d))
  }
  const OP = (n: keyof typeof OP_CODES): number => OP_CODES[n]

  before(async () => {
    t.answers['direct.read'] = (a) => ({ events: [{ id: 'u1', kind: 'me', text: `oi ${a.limit}`, pos: 2048 }], cursor: '10', degraded: false, epoch: '0123456789abcdef' })
    t.answers['direct.card'] = () => ({ state: 'idle' })
    t.answers['direct.send'] = (a) => (a.text === 'ocupado' ? { ok: false, reason: 'with-user' } : { ok: true, proven: true })
    t.answers['direct.answer'] = () => ({ ok: false, reason: 'no-request' })
    bench = await startHouseBench({
      origin: ORIGIN, directRequest: t.request, reads: pipeReads(t.request), writes: pipeWrites(t.request),
      limits: { hsPerTicketPerMin: 1_000 },
    })
    allScopes.push(...bench.registry.get(deviceId())!.scopes)
    auth = await registerAndUnlock(bench.fresh, bench.device.kD.pub)
    s = bench.fresh
  })
  after(async () => { await bench?.stop() })

  test('a new pairing holds direct and direct:write; open, a page, the card, send and answer reach the pairs, refusals unchanged', async () => {
    assert.ok(allScopes.includes('direct') && allScopes.includes('direct:write'))
    t.calls.length = 0
    assert.deepEqual(await s.request(OP('direct.open'), { slotId: 's1' }), { status: RES_STATUS.ok, body: { degraded: false, found: true } })
    assert.deepEqual(await s.request(OP('direct.read'), { slotId: 's1', limit: 3 }), { status: RES_STATUS.ok, body: { events: [{ id: 'u1', kind: 'me', text: 'oi 3', pos: 2048 }], cursor: '10', degraded: false, epoch: '0123456789abcdef' } })
    assert.deepEqual(await s.request(OP('direct.card'), { slotId: 's1' }), { status: RES_STATUS.ok, body: { state: 'idle' } })
    assert.deepEqual(await s.request(OP('direct.send'), { slotId: 's1', text: 'olá' }, { actId: actId() }), { status: RES_STATUS.ok, body: { ok: true, proven: true } })
    assert.deepEqual(await s.request(OP('direct.send'), { slotId: 's1', text: 'ocupado' }, { actId: actId() }), { status: RES_STATUS.ok, body: { ok: false, reason: 'with-user' } })
    assert.deepEqual(await s.request(OP('direct.answer'), { slotId: 's1', choice: 'yes', id: '0a1b2c3d-4' }, { actId: actId() }), { status: RES_STATUS.ok, body: { ok: false, reason: 'no-request' } })
    assert.deepEqual(t.calls.map((c) => [c.name, c.args]), [
      ['direct.open', { slot: 's1' }], ['direct.read', { slot: 's1', limit: 3 }], ['direct.card', { slot: 's1' }],
      ['direct.send', { slot: 's1', text: 'olá' }], ['direct.send', { slot: 's1', text: 'ocupado' }], ['direct.answer', { slot: 's1', choice: 'yes', id: '0a1b2c3d-4' }],
    ], 'the slot as `slot`, nothing else of the body')
    assert.deepEqual((await s.request(OP('direct.open'), { slotId: 'missing' })).status, RES_STATUS.notFound)
    assert.equal((await s.request(OP('direct.read'), { slotId: 's1', extra: 1 })).status, RES_STATUS.badRequest)
    assert.ok(bench.notes.some((n) => n.note === 'audit' && (n as { act?: string; result?: string }).act === 'direct.send' && (n as { result?: string }).result === 'refused:with-user'))
    assert.equal(JSON.stringify(bench.notes).includes('ocupado'), false, 'the text never reaches the audit')
  })

  test('the feed goes only to the devices that hold that slot open; another slot\'s says nothing', async () => {
    const from = s.events.length
    bench.house.extEvent('for-agents', 'direct.events', { slot: 'other', events: [{ id: 'x', kind: 'agent', text: 'não' }] })
    bench.house.extEvent('for-agents', 'direct.events', { slot: 's1', events: [{ id: 'a9', kind: 'agent', text: 'sim', pos: 5120 }] })
    bench.house.extEvent('for-agents', 'direct.card', { slot: 's1', card: { state: 'busy' } })
    const got = await until(() => (s.events.slice(from).length >= 2 ? s.events.slice(from) : undefined), 3_000, 'the feed')
    await tick(100)
    assert.deepEqual(s.events.slice(from).map((e) => [e.evt, e.body]), [
      [EVT.directEvents.code, { slot: 's1', events: [{ id: 'a9', kind: 'agent', text: 'sim', pos: 5120 }] }],
      [EVT.directCard.code, { slot: 's1', card: { state: 'busy' } }],
    ])
    assert.equal(got.length, 2)
    // A burst too large for one record goes as a reset: read the page again.
    const big = Array.from({ length: 200 }, (_, i) => ({ id: `b${i}`, kind: 'agent', text: 'z'.repeat(8000) }))
    const mark = s.events.length
    bench.house.extEvent('for-agents', 'direct.events', { slot: 's1', events: big })
    const ev = await until(() => s.events.slice(mark)[0], 3_000, 'the reset')
    assert.deepEqual([ev.evt, ev.body], [EVT.directReset.code, { slot: 's1', degraded: false }])
  })

  test('without direct every line is 0x03 and nothing is fed; without direct:write only the writes are', async () => {
    scopes(allScopes.filter((x) => x !== 'direct:write'))
    assert.equal((await s.request(OP('direct.send'), { slotId: 's1', text: 'x' }, { actId: actId() })).status, RES_STATUS.noScope)
    assert.equal((await s.request(OP('direct.answer'), { slotId: 's1', choice: '1', id: '0a1b2c3d-4' }, { actId: actId() })).status, RES_STATUS.noScope)
    assert.equal((await s.request(OP('direct.read'), { slotId: 's1' })).status, RES_STATUS.ok)
    scopes(allScopes.filter((x) => x !== 'direct' && x !== 'direct:write'))
    await until(() => bench.house.directLoad().held === 0 || undefined, 2_000, 'the scope gone lets the reader go')
    for (const n of ['direct.open', 'direct.close', 'direct.read', 'direct.card'] as const)
      assert.equal((await s.request(OP(n), { slotId: 's1' })).status, RES_STATUS.noScope, n)
    const from = s.events.length
    bench.house.extEvent('for-agents', 'direct.events', { slot: 's1', events: [{ id: 'q', kind: 'agent', text: 'q' }] })
    await tick(200)
    assert.equal(s.events.length, from)
    scopes(allScopes)
    await tick(50)
    assert.deepEqual([t.total(), t.bad], [0, 0])
  })

  test('the ninth opens and says which one it let go; what the device reads or writes stays', async () => {
    for (let i = 0; i < DIRECT_OPEN_PER_DEVICE; i++) assert.equal((await s.request(OP('direct.open'), { slotId: `n${i}` })).status, RES_STATUS.ok)
    await s.request(OP('direct.read'), { slotId: 'n0' })
    await s.request(OP('direct.card'), { slotId: 'n1' })
    await s.request(OP('direct.send'), { slotId: 'n2', text: 'x' }, { actId: actId() })
    await s.request(OP('direct.answer'), { slotId: 'n3', choice: '1', id: '0a1b2c3d-4' }, { actId: actId() })
    await s.request(OP('talk.interrupt'), { slotId: 'n4' }, { actId: actId() })
    assert.deepEqual(await s.request(OP('direct.open'), { slotId: 'n8' }), { status: RES_STATUS.ok, body: { degraded: false, found: true, released: 'n5' } })
    await tick(50)
    assert.deepEqual([t.readers.get('n5'), bench.house.directLoad().held, t.bad], [undefined, DIRECT_OPEN_PER_DEVICE, 0])
    for (let i = 0; i <= DIRECT_OPEN_PER_DEVICE; i++) await s.request(OP('direct.close'), { slotId: `n${i}` })
    await tick(50)
    assert.equal(t.total(), 0)
  })

  test('the readers go when the device closes, locks, ends its last session, or is revoked; never one close too many', async () => {
    const open = async (ss: DeviceSession, slotId: string): Promise<void> => assert.equal((await ss.request(OP('direct.open'), { slotId })).status, RES_STATUS.ok)
    await open(s, 's1')
    await open(s, 's1')
    await open(s, 's2')
    await tick(50)
    assert.deepEqual([t.readers.get('s1'), t.readers.get('s2'), bench.house.directLoad().held], [1, 1, 2])
    assert.equal((await s.request(OP('direct.close'), { slotId: 's1' })).status, RES_STATUS.ok)
    await tick(50)
    assert.deepEqual([t.readers.get('s1'), t.readers.get('s2')], [undefined, 1])
    // Lock: every Direto of the device goes.
    assert.equal((await s.request(OP_CODES['session.lock'], {}, { actId: actId() })).status, RES_STATUS.ok)
    await tick(50)
    assert.equal(t.total(), 0)
    assert.equal((await s.request(OP('direct.open'), { slotId: 's1' })).status, RES_STATUS.locked)
    assert.equal((await present(s, auth)).status, RES_STATUS.ok)
    // Two sessions of the device: one ending keeps them; the last one ending lets them go.
    await open(s, 's1')
    const s2 = await bench.connect()
    await open(s2, 's3')
    s.leg.close()
    await until(() => !bench.house.status().live.some((l) => l.deviceId === deviceId()) || bench.house.status().sessions === 1 || undefined, 3_000, 'the first session ends')
    await tick(100)
    assert.deepEqual([t.readers.get('s1'), t.readers.get('s3')], [1, 1], 'another session of the device is still open')
    s2.leg.close()
    await until(() => t.total() === 0 || undefined, 3_000, 'the last session ended')
    // Revoked: what it held goes.
    const s3 = await bench.connect()
    await present(s3, auth)
    await open(s3, 's4')
    assert.equal(t.readers.get('s4'), 1)
    await bench.house.revoke(deviceId(), [])
    await until(() => t.total() === 0 || undefined, 3_000, 'the revocation')
    assert.deepEqual([bench.house.directLoad().held, t.bad], [0, 0])
  })
})
