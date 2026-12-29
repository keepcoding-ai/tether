// Backpressure on the house's ONE socket to the relay (RR3 debt B-7; limits.ts `relaySoftBytes`), with a socket that says
// what it holds unsent (its `bufferedAmount`). Proved here:
// - under the step everything goes as before;
// - over it, what can be remade waits and coalesces: a terminal's stream writes nothing (its own ceilings turn a flood into
//   a new screen), the `*.changed` events stay in their feeds, and the reads that are not the attention's (a photo of a tab
//   among them) wait in line (src/remoted/queue.ts); the session's own answers, the acts' and the attention's still go;
// - however far over it, nothing is refused and the link is never dropped;
// - once the socket drains, the streams resume at once and the last state of the events goes, once.
// - one device that takes its bytes slowly never has the relay's queue of a route (1 MiB) waiting for it, and gets everything.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { HOUSE_CODES } from '../../src/remote/afar/house.ts'
import { EVT, OP_CODES, RES_STATUS } from '../../src/remote/index.ts'
import type { PeekClosedWhy } from '../../src/remote/peek.ts'
import { SHOT_CHUNK_BYTES, SHOT_GAP_MS } from '../../src/remote/peek-browser.ts'
import { AttentionView } from '../../src/remoted/attention.ts'
import { LIMITS, type Limits } from '../../src/remoted/limits.ts'
import type { PipeReads } from '../../src/remoted/reads.ts'
import { TerminalPeek } from '../../src/remoted/terminal.ts'
import { ORIGIN, registerAndUnlock } from './remoted.authenticator.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { until, type DeviceReply, type DeviceSession } from './remoted.helpers.ts'
import { FakeClock, FakePanes, Screen, terminals, type DeviceTerm } from './remoted.peek-bench.ts'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const SOFT = LIMITS.relaySoftBytes

describe('the step of the backpressure', () => {
  test('under the relay\'s queue of the house socket', () => {
    assert.ok(SOFT > 0 && SOFT < LIMITS.houseQueueBytesMax)
  })
})

interface Owner { deviceId: string; barred?: PeekClosedWhy }

const SMALL: Partial<Limits> = {
  peekWindowBytes: 1000, peekFrameBytes: 300, peekPendingBytesMax: 4000, peekHousePendingBytesMax: 100_000, peekRingBytes: 1000,
  peekResyncGapMs: 2000, peekStallMs: 30_000, peekAttachTimeoutMs: 10_000, peekFlushMs: 50, peekPerDevice: 2, peekPerHouse: 8,
}
const line = (i: number): string => `linha ${String(i).padStart(5, '0')} ${'#'.repeat(20)}\r\n`

function peekBench() {
  const clock = new FakeClock()
  const panes = new FakePanes()
  const screen = new Screen()
  const state = { congested: false }
  const peek = new TerminalPeek<Owner>({
    pipe: panes, now: () => clock.now, timers: clock, limits: SMALL,
    deviceOf: (o) => o.deviceId,
    barred: (o) => o.barred,
    congested: () => state.congested,
    bin: (_o, _stream, bytes) => screen.bin(bytes),
    screen: (_o, e) => screen.screen(e),
    closed: (_o, e) => { screen.closed = e.why },
    audit: () => {},
    log: () => {},
  })
  panes.sink = peek
  return { clock, panes, peek, screen, state }
}

describe('a terminal\'s stream under backpressure', () => {
  test('held while the socket is over the first step, in order once it drains; nothing ends the stream', async () => {
    const b = peekBench()
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    const r = await b.peek.open(o, 's1', 'ab'.repeat(16))
    assert.equal(r.ok, true)
    const stream = r.ok ? r.stream : 0
    b.peek.start(o, stream)
    b.panes.write('s1', 'antes ')
    b.clock.advance(60)
    assert.equal(b.screen.text, 'antes ', 'under the step: as before')
    b.peek.ack(o, stream, b.screen.drawn)
    b.state.congested = true
    for (const part of ['um ', 'dois ', 'tres']) { b.panes.write('s1', part); b.clock.advance(60) }
    b.peek.tick()
    assert.equal(b.screen.text, 'antes ', 'over the step: nothing written')
    assert.ok((b.peek.load(o, stream)?.pending ?? 0) > 0, 'it waits at the house')
    assert.equal(b.screen.closed, undefined)
    b.state.congested = false
    b.peek.resume()
    assert.equal(b.screen.text, 'antes um dois tres', 'drained: what waited, in order, at once')
  })

  test('a flood while held stays within the stream\'s ceiling and comes back as a new screen ending in the pane\'s history', async () => {
    const b = peekBench()
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    const r = await b.peek.open(o, 's1', 'cd'.repeat(16))
    const stream = r.ok ? r.stream : 0
    b.peek.start(o, stream)
    b.state.congested = true
    for (let i = 0; i < 500; i++) {
      b.panes.write('s1', line(i))
      b.clock.advance(10)
      assert.ok(b.peek.pendingBytes <= SMALL.peekPendingBytesMax!, `held ${b.peek.pendingBytes}`)
    }
    assert.equal(b.screen.frames, 0, 'nothing left while held')
    b.clock.advance(3000)
    b.peek.tick()
    b.state.congested = false
    b.peek.resume()
    for (let i = 0; i < 100 && !b.screen.text.endsWith(line(499)); i++) { b.clock.advance(60); b.peek.ack(o, stream, b.screen.drawn); b.peek.tick() }
    assert.ok(b.screen.resets >= 2, 'a new screen')
    assert.ok(b.screen.text.endsWith(line(499)), 'the end of the pane\'s history')
    assert.equal(b.screen.closed, undefined)
  })
})

describe('the house under backpressure (a socket that says its bufferedAmount)', () => {
  let bench: HouseBench
  let s: DeviceSession
  let term: (stream: number) => DeviceTerm
  let buffered = 0
  const panes = new FakePanes()
  const attention = new AttentionView()
  const calls: string[] = []
  const reads: PipeReads = { read: async (op) => { calls.push(op); return { jpeg: '' } } }
  let stream = 0
  const SHOT = OP_CODES['peek.browser.shot']
  const PART = OP_CODES['peek.browser.part']
  // The house's clock runs ahead past the device's own pace of photos before each one (SHOT_GAP_MS).
  let skew = 0
  const shot = (paneId: string) => { skew += SHOT_GAP_MS + 100; return s.request(SHOT, { deskId: 'desk-1', paneId }) }
  const part = () => s.request(PART, { shot: '0123456789abcdef', offset: SHOT_CHUNK_BYTES })
  /** Asked while the socket was full, answered once it drained. */
  const waiting: Promise<DeviceReply>[] = []
  const changes = (): number => s.events.filter((e) => e.evt === EVT.attentionChanged.code).length

  before(async () => {
    bench = await startHouseBench({
      origin: ORIGIN, peek: panes, attention, reads, buffered: () => buffered, now: () => Date.now() + skew,
      limits: { hsPerTicketPerMin: 1_000 },
    })
    panes.sink = { output: (id, text) => bench.house.slotOutput(id, text), resized: (id, c, r) => bench.house.slotResized(id, c, r) }
    await registerAndUnlock(bench.fresh, bench.device.kD.pub)
    s = bench.fresh
    term = terminals(s)
    panes.pane('s1', { ring: 'PS> ' })
    assert.equal((await s.request(OP_CODES['attention.watch'])).status, RES_STATUS.ok)
    const r = await s.request(OP_CODES['peek.terminal.open'], { slotId: 's1' }, { actId: new Uint8Array(16).fill(7) })
    assert.equal(r.status, RES_STATUS.ok)
    stream = r.body.stream as number
    await until(() => term(stream).text === 'PS> ' || undefined, 5_000, 'the first screen')
  })
  after(async () => { await bench?.stop() })

  test('under the step: the stream, the events and the photos go as before', async () => {
    panes.write('s1', 'livre\r\n')
    await until(() => term(stream).text.endsWith('livre\r\n') || undefined, 5_000, 'live output')
    const before = changes()
    attention.state({ slotId: 's_1', name: 'conferente', kind: 'agent', attention: 'waiting' } as never)
    await until(() => changes() > before || undefined, 5_000, 'attention.changed')
    calls.length = 0
    await shot('web:t1')
    assert.deepEqual(calls, ['peek.browser.shot'], 'the photo reaches the pipe')
    assert.equal((await part()).status, RES_STATUS.notFound)
  })

  test('over it: the stream, the events and a photo wait; the answers and the attention\'s reads go', async () => {
    buffered = SOFT
    await sleep(250) // ticks see the socket full
    const before = changes()
    const drawn = term(stream).text
    panes.write('s1', 'preso-1 ')
    attention.state({ slotId: 's_2', name: 'revisor', kind: 'agent', attention: 'waiting' } as never)
    await sleep(150)
    panes.write('s1', 'preso-2 ')
    attention.state({ slotId: 's_3', name: 'terceiro', kind: 'agent', attention: 'waiting' } as never)
    await sleep(400)
    assert.equal(term(stream).text, drawn, 'no frame of the stream')
    assert.equal(changes(), before, 'no attention.changed')
    assert.equal((await s.request(OP_CODES['session.info'])).status, RES_STATUS.ok, 'an answer goes')
    assert.equal((await s.request(OP_CODES['attention.list'])).status, RES_STATUS.ok, 'so does who waits for her')
    calls.length = 0
    waiting.push(shot('web:t2'))
    await sleep(250)
    assert.deepEqual(calls, [], 'the pipe was asked nothing')
    assert.equal(bench.relay.linkUp, true)
  })

  test('four times over it: still nothing is refused nor audited as such, and the link stays', async () => {
    buffered = 4 * SOFT
    const audits = bench.audits().length
    waiting.push(part())
    let answered = 0
    for (const w of waiting) void w.then(() => { answered++ })
    await sleep(250)
    assert.equal(answered, 0, 'neither answered nor refused')
    assert.deepEqual(calls, [])
    assert.deepEqual(bench.audits().slice(audits), [])
    assert.equal((await s.request(OP_CODES['session.info'])).status, RES_STATUS.ok, 'an answer goes')
    assert.equal(term(stream).closed, undefined, 'the stream is not ended')
    assert.equal(bench.relay.linkUp, true, 'the house never drops its own link for it')
  })

  test('drained: the held output in order, ONE attention.changed with the last state, and the photo that waited', async () => {
    const before = changes()
    buffered = 0
    await until(() => term(stream).text.endsWith('preso-1 preso-2 ') || undefined, 5_000, 'the held output')
    await until(() => changes() > before || undefined, 5_000, 'attention.changed')
    await sleep(300)
    assert.equal(changes(), before + 1, 'coalesced: one event')
    const last = s.events.filter((e) => e.evt === EVT.attentionChanged.code).at(-1)!
    assert.deepEqual((last.body.items as { id: string }[]).map((i) => i.id).sort(), ['s_1', 's_2', 's_3'])
    const [photo, chunk] = await Promise.all(waiting)
    assert.deepEqual(calls, ['peek.browser.shot'], 'the photo reached the pipe')
    for (const w of [photo!, chunk!]) assert.notEqual(w.status, RES_STATUS.limit)
    calls.length = 0
    await shot('web:t4')
    assert.deepEqual(calls, ['peek.browser.shot'], 'the photos again')
  })
})

describe('a device that takes its bytes slowly', () => {
  test('a house of 1000 agents and pages of 200 KB, asked at once: under the relay\'s 1 MiB all the way, and everything arrives', async () => {
    const attention = new AttentionView()
    attention.reset(Array.from({ length: 1000 }, (_, i) => ({ slotId: `a${String(i).padStart(4, '0')}`, kind: 'claude', cwd: 'C:\\p\\obra', status: 'running', title: `agente ${i} ${'t'.repeat(180)}`, name: `agente ${i} ${'n'.repeat(180)}` }) as unknown as SlotState))
    const events = Array.from({ length: 30 }, (_, i) => ({ id: `e${i}`, kind: 'agent', text: 'x'.repeat(6800), pos: i }))
    const bench = await startHouseBench({ origin: ORIGIN, attention, reads: { read: async () => { await sleep(80); return { events, cursor: null, degraded: false } } } })
    try {
      await registerAndUnlock(bench.fresh, bench.device.kD.pub)
      const s = bench.fresh
      // Its end of the relay: what was written to it and it has not taken yet.
      let queued = 0, most = 0, taken = 0
      const push = s.leg.push.bind(s.leg), next = s.leg.next.bind(s.leg)
      s.leg.push = (bytes) => { queued += bytes.length; most = Math.max(most, queued); push(bytes) }
      s.leg.next = async (ms) => {
        const f = await next(ms)
        const n = f.type === 'DATA' ? f.inner.length + 1 : 0
        await sleep(n / 1000)
        queued -= n; taken += n
        return f
      }
      const slots = async (): Promise<number> => {
        let n = 0
        for (let after: string | undefined, more = true; more;) {
          const { body } = await s.request(HOUSE_CODES['house.slots'], after === undefined ? {} : { after })
          const page = body.slots as { slotId: string }[]
          n += page.length; after = page.at(-1)!.slotId; more = body.more === true
        }
        return n
      }
      const pages = Array.from({ length: 8 }, (_, i) => s.request(OP_CODES['direct.read'], { slotId: `a000${i}` }))
      const [agents, ...got] = await Promise.all([slots(), ...pages])
      assert.equal(agents, 1000)
      for (const r of got) assert.equal((r.body.events as unknown[]).length, 30)
      assert.ok(taken > 1_700_000, `${taken} bytes in all`)
      assert.ok(most < 1024 * 1024, `${most} bytes waited at the relay`)
      assert.equal(s.closed, undefined)
      console.log(`slow device: ${taken} bytes in all, at most ${most} waiting at the relay`)
    } finally { await bench.stop() }
  })
})
