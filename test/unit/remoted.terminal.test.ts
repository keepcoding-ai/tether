// Peeking at a terminal, the portal's flow (RR6 6.2, fio-spec 19; src/remoted/terminal.ts), with a fake clock, fake panes and
// the screen a device would draw (remoted.peek-bench.ts). Proved here:
// - output written in a burst leaves in one frame, at the flush;
// - a flood with a device that does not draw: what waits at the house never passes its ceiling, what is written and not
//   acknowledged never passes the window, tetherd is asked nothing meanwhile; once the device draws, a new screen (`reset`,
//   the ring's tail) and then exactly what the pane wrote after it: what the device shows is the end of the pane's history;
// - the same with a device that draws slowly: bounded all along, the ring asked at most once per gap;
// - two devices on one pane: one observer on the pipe, each stream its own window; the slow one is dropped alone;
// - the house's ceiling drops the stream that holds the most;
// - every way a peek ends lets the pane go at tetherd: the device closes, the session ends, the device locks, loses its
//   scope, is revoked, stops drawing, the pane ends, tetherd does not answer;
// - keys are numbered in the terminal session: a repeat types nothing, a gap is refused, a reconnection goes on counting;
//   a paste of any size is taken; the audit says how many, the log nothing, neither ever the keys nor the output.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { describe, test } from 'node:test'
import type { PeekClosedWhy } from '../../src/remote/peek.ts'
import { ringTail } from '../../src/remote/peek.ts'
import type { Limits } from '../../src/remoted/limits.ts'
import { ITEM_COST, pipePeek, TerminalPeek, type PeekOpenResult } from '../../src/remoted/terminal.ts'
import { FakeClock, FakePanes, Screen } from './remoted.peek-bench.ts'

interface Owner { deviceId: string; barred?: PeekClosedWhy }

const SMALL: Partial<Limits> = {
  peekWindowBytes: 1000, peekFrameBytes: 300, peekPendingBytesMax: 4000, peekHousePendingBytesMax: 100_000, peekRingBytes: 1000,
  peekResyncGapMs: 2000, peekStallMs: 30_000, peekAttachTimeoutMs: 10_000, peekFlushMs: 50, peekPerDevice: 2, peekPerHouse: 8,
}
const term = (): string => randomBytes(16).toString('hex')
const line = (i: number): string => `linha ${String(i).padStart(5, '0')} ${'#'.repeat(20)}\r\n`

function bench(limits: Partial<Limits> = {}) {
  const clock = new FakeClock()
  const panes = new FakePanes()
  const screens = new Map<Owner, Map<number, Screen>>()
  const audits: { act: string; result: string; deviceId: string; slotId: string }[] = []
  const logs: string[] = []
  const screenOf = (o: Owner, stream: number): Screen => {
    let mine = screens.get(o)
    if (!mine) { mine = new Map(); screens.set(o, mine) }
    let s = mine.get(stream)
    if (!s) { s = new Screen(); mine.set(stream, s) }
    return s
  }
  const peek = new TerminalPeek<Owner>({
    pipe: panes, now: () => clock.now, timers: clock, limits: { ...SMALL, ...limits },
    deviceOf: (o) => o.deviceId,
    barred: (o) => o.barred,
    bin: (o, stream, bytes) => screenOf(o, stream).bin(bytes),
    screen: (o, e) => screenOf(o, e.stream).screen(e),
    closed: (o, e) => { screenOf(o, e.stream).closed = e.why },
    audit: (act, result, deviceId, slotId) => { audits.push({ act, result, deviceId, slotId }) },
    log: (m) => { logs.push(m) },
  })
  panes.sink = peek
  /** Opens and, as the house does, lets the stream go once the answer is "written". */
  const open = async (o: Owner, slotId: string, t = term()): Promise<{ r: PeekOpenResult; stream: number; screen: Screen }> => {
    const r = await peek.open(o, slotId, t)
    if (!r.ok) return { r, stream: 0, screen: new Screen() }
    peek.start(o, r.stream)
    return { r, stream: r.stream, screen: screenOf(o, r.stream) }
  }
  /** The device draws and acknowledges until nothing waits for it. */
  const drain = (o: Owner, stream: number): void => {
    for (let i = 0; i < 2000; i++) {
      clock.advance(60)
      peek.ack(o, stream, screenOf(o, stream).drawn)
      const l = peek.load(o, stream)
      if (!l || (l.pending === 0 && l.inFlight === 0 && l.state === 'live')) return
    }
    assert.fail('the stream never drained')
  }
  return { clock, panes, peek, audits, logs, open, drain, screenOf }
}

describe('the output of a pane, grouped and in order', () => {
  test('the open answers with the pane\'s size and gives the ring as the first screen, after the answer', async () => {
    const b = bench()
    b.panes.pane('s1', { ring: 'antes\r\n$ ', history: 'antes\r\n$ ', cols: 100, rows: 25 })
    const o: Owner = { deviceId: 'd1' }
    const r = await b.peek.open(o, 's1', term())
    assert.deepEqual(r, { ok: true, stream: 1, cols: 100, rows: 25, seq: 0, reopened: false })
    assert.equal(b.screenOf(o, 1).order.length, 0, 'nothing of the stream goes before the open\'s answer is written')
    b.panes.write('s1', 'x')
    b.clock.advance(200)
    assert.equal(b.screenOf(o, 1).order.length, 0, 'still held')
    b.peek.start(o, 1)
    assert.deepEqual(b.screenOf(o, 1).order, ['reset', 'bin:10'])
    assert.equal(b.screenOf(o, 1).text, 'antes\r\n$ x')
    assert.deepEqual([b.screenOf(o, 1).cols, b.screenOf(o, 1).rows], [100, 25])
    assert.deepEqual(b.panes.attaches, ['s1'])
  })

  test('what the pane writes in a burst leaves in one frame, at the flush', async () => {
    const b = bench()
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    const { screen } = await b.open(o, 's1')
    assert.deepEqual(screen.order, ['reset'], 'an empty ring is a screen with nothing')
    for (const part of ['a', 'bc', 'def', 'ghij']) { b.panes.write('s1', part); b.clock.advance(10) }
    assert.equal(screen.frames, 0, 'nothing leaves before the flush')
    b.clock.advance(10)
    assert.deepEqual(screen.order, ['reset', 'bin:10'])
    assert.equal(screen.text, 'abcdefghij')
    b.panes.write('s1', 'k')
    b.clock.advance(49)
    assert.equal(screen.frames, 1)
    b.clock.advance(1)
    assert.equal(screen.frames, 2)
    assert.equal(b.clock.timers, 0, 'no timer runs while the pane is quiet')
  })

  test('a frame never carries more than its ceiling, and a character split between two frames is drawn whole', async () => {
    const b = bench()
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    const { screen, stream } = await b.open(o, 's1')
    const text = 'x' + 'ação😀'.repeat(60) // 601 bytes of 1, 2 and 4 byte characters: the 300th falls inside one
    b.panes.write('s1', text)
    b.drain(o, stream)
    assert.ok(screen.frames >= 2 && screen.order.filter((x) => x.startsWith('bin:')).every((x) => Number(x.slice(4)) <= 300))
    assert.equal(screen.text, text)
  })

  test('a change of size goes in the order of the output; sizes in a row are one', async () => {
    const b = bench()
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    const { screen } = await b.open(o, 's1')
    b.panes.write('s1', 'a')
    b.panes.resize('s1', 90, 20)
    b.panes.resize('s1', 100, 30)
    b.panes.write('s1', 'b')
    b.clock.advance(50)
    assert.deepEqual(screen.order, ['reset', 'bin:1', 'size:100x30', 'bin:1'])
    assert.deepEqual([screen.cols, screen.rows, screen.resets], [100, 30, 1])
  })
})

describe('a flood, and a device that does not draw', () => {
  test('memory stays within the ceilings and tetherd is asked nothing; when the device draws, a new screen and a coherent end', async () => {
    const b = bench()
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    const { screen, stream } = await b.open(o, 's1')
    let worst = 0
    for (let i = 0; i < 3000; i++) {
      b.panes.write('s1', line(i))
      if (i % 4 === 0) b.clock.advance(10)
      worst = Math.max(worst, b.peek.pendingBytes)
      assert.ok(b.peek.pendingBytes <= 4000, `what waits never passes the ceiling (${b.peek.pendingBytes} at line ${i})`)
      assert.ok(b.peek.load(o, stream)!.inFlight <= 1000, 'what is written and not acknowledged never passes the window')
    }
    assert.ok(worst > 3000, 'the ceiling was reached')
    assert.ok(screen.drawn <= 1000, `the device was sent the window and no more (${screen.drawn})`)
    assert.deepEqual(b.peek.load(o, stream), { pending: 0, inFlight: 1000, state: 'sync' }, 'dropped whole, keeping nothing')
    assert.deepEqual(b.panes.attaches, ['s1'], 'no ring is asked for a device that does not draw')
    b.clock.advance(5_000)
    assert.deepEqual(b.panes.attaches, ['s1'])
    assert.equal(screen.resets, 1)

    // The device draws what it had and says so: now the pane's ring is asked, once, and is the new screen.
    const history = b.panes.history('s1')
    b.peek.ack(o, stream, screen.drawn)
    assert.deepEqual(b.panes.attaches, ['s1', 's1'])
    assert.equal(screen.resets, 2, 'the device was told the screen was remade')
    assert.equal(screen.text, new TextDecoder().decode(ringTail(history, 1000)), 'the new screen is the tail of the ring, aligned, written whole at once')
    assert.match(screen.text, /^linha \d{5} /, 'it starts on a whole line')
    b.drain(o, stream)
    assert.equal(screen.text, new TextDecoder().decode(ringTail(history, 1000)))

    // What the pane writes from here on follows with no gap and nothing twice.
    for (let i = 3000; i < 3010; i++) b.panes.write('s1', line(i))
    b.drain(o, stream)
    assert.ok(history.length < b.panes.history('s1').length && b.panes.history('s1').endsWith(screen.text), 'the screen is the end of the pane\'s history')
    assert.ok(screen.text.endsWith(line(3009)))
    assert.equal(screen.resets, 2)
    assert.equal(b.peek.pendingBytes, 0)
    assert.equal(b.logs.length > 0 && b.logs.every((l) => !/linha|#{5}/.test(l)), true, 'the log says a stream was dropped, never what the pane wrote')
  })

  test('a device that draws slowly: bounded all along, the ring asked at most once per gap, the end coherent', async () => {
    const b = bench()
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    const { screen, stream } = await b.open(o, 's1')
    const t0 = b.clock.now
    let n = 0
    for (let step = 0; step < 600; step++) { // 6 s of a pane writing 10 lines every 10 ms
      for (let k = 0; k < 10; k++) b.panes.write('s1', line(n++))
      b.clock.advance(10)
      if (step % 20 === 19) b.peek.ack(o, stream, screen.drawn) // the device draws every 200 ms
      assert.ok(b.peek.pendingBytes <= 4000 && b.peek.load(o, stream)!.inFlight <= 1000)
    }
    const elapsed = b.clock.now - t0
    assert.ok(b.panes.attaches.length >= 3, `the screen was remade while the flood went on (${b.panes.attaches.length})`)
    assert.ok(b.panes.attaches.length <= 1 + Math.ceil(elapsed / 2000) + 1, `at most one ring per gap (${b.panes.attaches.length} in ${elapsed} ms)`)
    b.drain(o, stream)
    b.clock.advance(3_000)
    b.drain(o, stream)
    assert.ok(b.panes.history('s1').endsWith(screen.text) && screen.text.endsWith(line(n - 1)), 'after the flood the screen is the end of the history')
    assert.equal(screen.resets, b.panes.attaches.length, 'each ring asked became one new screen')
  })

  test('output that arrives while the ring is on its way is in the ring: never drawn twice, never missing', async () => {
    const b = bench()
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    const { screen, stream } = await b.open(o, 's1')
    for (let i = 0; i < 200; i++) b.panes.write('s1', line(i))
    b.clock.advance(50)
    assert.equal(b.peek.load(o, stream)!.state, 'sync')
    b.panes.hold = true
    b.clock.advance(2_000) // nothing was on its way to the device, so the ring is asked as soon as the gap allows
    assert.equal(b.panes.attaches.length, 2, 'the ring is asked')
    for (let i = 200; i < 210; i++) b.panes.write('s1', line(i)) // tetherd wrote these before it answered
    b.panes.release()
    b.panes.hold = false
    for (let i = 210; i < 215; i++) b.panes.write('s1', line(i)) // and these after
    b.drain(o, stream)
    assert.ok(b.panes.history('s1').endsWith(screen.text) && screen.text.endsWith(line(214)))
    assert.equal(screen.text.split(line(205)).length, 2, 'a line written while the ring travelled appears once')
    assert.equal(screen.text.split(line(212)).length, 2)
  })
})

describe('several devices and the house\'s ceiling', () => {
  test('two devices on one pane: one observer on the pipe; the one that does not draw is dropped alone', async () => {
    const b = bench()
    b.panes.pane('s1')
    const slow: Owner = { deviceId: 'd1' }
    const quick: Owner = { deviceId: 'd2' }
    const a = await b.open(slow, 's1')
    for (let i = 0; i < 5; i++) b.panes.write('s1', line(i))
    const q = await b.open(quick, 's1')
    assert.deepEqual([b.peek.streams, b.peek.watching, [...b.panes.attached]], [2, ['s1'], ['s1']])
    assert.equal(q.screen.text, b.panes.history('s1'), 'the second device starts from the ring as it is then')
    for (let i = 5; i < 400; i++) {
      b.panes.write('s1', line(i))
      b.clock.advance(10)
      if (i % 5 === 0) b.peek.ack(quick, q.stream, q.screen.drawn)
    }
    b.drain(quick, q.stream)
    assert.equal(q.screen.text, b.panes.history('s1'), 'the device that draws got every byte, in order')
    assert.equal(q.screen.resets, 1)
    assert.equal(b.peek.load(slow, a.stream)!.state, 'sync')
    assert.ok(a.screen.drawn <= 1000)
    assert.equal(b.panes.attaches.length, 2, 'one attach per first screen, none for the device that does not draw')
    assert.equal(b.peek.close(slow, a.stream), 's1')
    assert.deepEqual(b.panes.detaches, [], 'the pane stays observed while a device looks at it')
    assert.equal(b.peek.close(quick, q.stream), 's1')
    assert.deepEqual([b.panes.detaches, b.peek.watching, b.peek.streams, [...b.panes.attached]], [['s1'], [], 0, []])
    assert.equal(b.peek.close(quick, q.stream), undefined, 'closing twice is nothing')
    assert.deepEqual(b.panes.detaches, ['s1'])
  })

  test('the ceiling of the house: with every queue together over it, the stream that holds the most is dropped', async () => {
    const b = bench({ peekHousePendingBytesMax: 6000 })
    const owners: Owner[] = [{ deviceId: 'd1' }, { deviceId: 'd2' }, { deviceId: 'd3' }]
    const streams: number[] = []
    for (const [i, o] of owners.entries()) { b.panes.pane(`s${i}`); streams.push((await b.open(o, `s${i}`)).stream) }
    for (let i = 0; i < 400; i++) {
      for (let k = 0; k < 3; k++) b.panes.write(`s${k}`, line(i))
      if (i % 3 === 0) b.clock.advance(10)
      assert.ok(b.peek.pendingBytes <= 6000, `the house holds ${b.peek.pendingBytes}`)
    }
    assert.ok(owners.some((o, i) => b.peek.load(o, streams[i]!)!.state === 'sync'))
  })

  test('over its few streams the device\'s own one used longest ago gives its place, told `replaced`; an open or a key is a use', async () => {
    const b = bench()
    for (const s of ['s1', 's2', 's3', 's4']) b.panes.pane(s)
    const o: Owner = { deviceId: 'd1' }
    const again: Owner = { deviceId: 'd1' } // another session of the same device
    const other = await b.open({ deviceId: 'd2' }, 's1')
    const one = await b.open(o, 's1')
    b.clock.advance(10)
    const two = await b.open(o, 's2')
    b.clock.advance(10)
    assert.equal(b.peek.input(o, one.stream, 1, 'x', 1).ok, true)
    const three = await b.open(again, 's3')
    assert.equal(three.r.ok, true)
    assert.deepEqual([two.screen.closed, one.screen.closed, other.screen.closed], ['replaced', undefined, undefined], 'the first was typed in after the second was opened')
    assert.deepEqual([b.peek.streams, b.panes.detaches], [3, ['s2']], 'its pane is let go')
    b.clock.advance(10)
    assert.equal((await b.open(o, 's4')).r.ok, true)
    assert.deepEqual([one.screen.closed, three.screen.closed], ['replaced', undefined])
    assert.deepEqual(b.audits.filter((a) => a.act === 'peek.terminal.end').map((a) => [a.result, a.slotId, a.deviceId]), [['replaced', 's2', 'd1'], ['replaced', 's1', 'd1']])
  })

  test('an open still waiting for tetherd counts as one of the device\'s: the one that gives its place is answered, and leaves no observer', async () => {
    const b = bench({ peekPerDevice: 1 })
    b.panes.pane('s2')
    const attach = b.panes.attach.bind(b.panes)
    b.panes.attach = (slotId, done) => { if (slotId !== 's1') attach(slotId, done) } // s1's attach is never answered
    const o: Owner = { deviceId: 'd1' }
    const first = b.peek.open(o, 's1', term())
    assert.equal((await b.open(o, 's2')).r.ok, true)
    assert.deepEqual(await first, { ok: false, why: 'too-many' })
    assert.deepEqual([b.peek.streams, b.panes.detaches], [1, ['s1']])
  })

  test('at the house\'s ceiling a device gives up one of its own, or is refused: another device\'s stream is never cut', async () => {
    const b = bench({ peekPerHouse: 2 })
    for (const s of ['s1', 's2', 's3']) b.panes.pane(s)
    const a = await b.open({ deviceId: 'd1' }, 's1')
    const mine: Owner = { deviceId: 'd2' }
    const c = await b.open(mine, 's2')
    assert.deepEqual((await b.open({ deviceId: 'd3' }, 's3')).r, { ok: false, why: 'too-many' }, 'it has none to give')
    assert.deepEqual([a.screen.closed, c.screen.closed], [undefined, undefined])
    assert.equal((await b.open(mine, 's3')).r.ok, true)
    assert.deepEqual([a.screen.closed, c.screen.closed, b.peek.streams], [undefined, 'replaced', 2])
  })

  test('the same terminal session opened again replaces its stream, and a terminal session is of one pane', async () => {
    const b = bench()
    for (const s of ['s1', 's2']) b.panes.pane(s)
    const o: Owner = { deviceId: 'd1' }
    const again: Owner = { deviceId: 'd1' } // another session of the same device
    const t1 = term()
    const first = await b.open(o, 's1', t1)
    assert.equal((await b.open(o, 's2')).r.ok, true)
    const second = await b.open(again, 's1', t1)
    assert.equal(second.r.ok, true, 'opening the same terminal session again is not one more')
    assert.equal(first.screen.closed, 'replaced')
    assert.equal(b.peek.load(o, first.stream), undefined)
    assert.equal(b.peek.streams, 2)
    assert.deepEqual((await b.open(again, 's2', t1)).r, { ok: false, why: 'bad-request' })
    assert.equal(b.peek.streams, 2, 'and a malformed open ends nothing')
  })
})

describe('every way a peek ends lets the pane go at tetherd', () => {
  const opened = async () => {
    const b = bench()
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    const v = await b.open(o, 's1')
    return { b, o, ...v }
  }
  const gone = (b: ReturnType<typeof bench>): void => {
    assert.deepEqual([b.peek.streams, b.peek.watching, b.panes.detaches, [...b.panes.attached], b.peek.pendingBytes], [0, [], ['s1'], [], 0])
  }

  test('the session ends (route closed, link down, revoked): no word to it, the pane let go', async () => {
    const { b, o, screen } = await opened()
    b.panes.write('s1', 'x')
    b.peek.closeOwner(o)
    gone(b)
    assert.equal(screen.closed, undefined)
    b.clock.advance(1000)
    assert.equal(screen.frames, 0, 'what waited is not written to a session that ended')
    b.peek.closeOwner(o) // twice is nothing
    gone(b)
  })

  test('the person locks the device: told `locked`', async () => {
    const { b, screen } = await opened()
    b.peek.closeDevice('d1', 'locked')
    gone(b)
    assert.equal(screen.closed, 'locked')
    assert.deepEqual(b.audits.map((a) => [a.act, a.result, a.deviceId, a.slotId]), [['peek.terminal.end', 'locked', 'd1', 's1']])
  })

  test('the session locks by idleness or the device loses its scope with the pane quiet: the next tick closes it', async () => {
    for (const why of ['locked', 'scope'] as const) {
      const { b, o, screen } = await opened()
      b.clock.advance(60_000)
      b.peek.tick()
      assert.equal(b.peek.streams, 1)
      o.barred = why
      b.peek.tick()
      gone(b)
      assert.equal(screen.closed, why)
    }
  })

  test('barred with output waiting: the write itself closes it, and nothing of the pane goes', async () => {
    const { b, o, screen } = await opened()
    o.barred = 'locked'
    b.panes.write('s1', 'segredo')
    b.clock.advance(50)
    gone(b)
    assert.deepEqual([screen.frames, screen.closed], [0, 'locked'])
  })

  test('the pane\'s process ends or the pane is forgotten: told `ended`', async () => {
    const { b, screen } = await opened()
    b.peek.slotEnded('s1')
    gone(b)
    assert.equal(screen.closed, 'ended')
    b.peek.slotEnded('s1')
    b.peek.slotEnded('outro')
  })

  test('the device stops drawing with bytes on their way: closed `stalled` after the wait, not before', async () => {
    const { b, o, screen, stream } = await opened()
    b.panes.write('s1', 'x'.repeat(100))
    b.clock.advance(50)
    assert.equal(screen.drawn, 100)
    b.clock.advance(29_000)
    b.peek.tick()
    assert.equal(b.peek.streams, 1)
    b.clock.advance(1_500)
    b.peek.tick()
    gone(b)
    assert.equal(screen.closed, 'stalled')
    assert.equal(b.peek.ack(o, stream, 100), false, 'an acknowledgement that crossed the close is for no stream')
  })

  test('a device that acknowledges is never stalled, however long the pane is quiet', async () => {
    const { b, o, screen, stream } = await opened()
    b.panes.write('s1', 'x'.repeat(100))
    b.clock.advance(50)
    b.peek.ack(o, stream, screen.drawn)
    b.clock.advance(3_600_000)
    b.peek.tick()
    assert.equal(b.peek.streams, 1)
  })

  test('the device is revoked or forgotten: its streams go and its count of keys is forgotten', async () => {
    const b = bench()
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    const t = term()
    const { stream } = await b.open(o, 's1', t)
    assert.equal(b.peek.input(o, stream, 1, 'a', 1).ok, true)
    b.peek.forgetDevice('d1')
    gone(b)
    const again = await b.open({ deviceId: 'd1' }, 's1', t)
    assert.equal(again.r.ok && again.r.seq, 0, 'the same terminal session id counts from the start')
  })

  test('the portal leaves: every pane is let go', async () => {
    const { b } = await opened()
    b.peek.shutdown()
    gone(b)
    assert.equal(b.clock.timers, 0)
  })

  test('a pane that does not exist, or has no process: the open is refused and nothing stays observed', async () => {
    const b = bench()
    b.panes.pane('parado', { status: 'exited' })
    const o: Owner = { deviceId: 'd1' }
    assert.deepEqual((await b.open(o, 'nao_existe')).r, { ok: false, why: 'unknown-slot' })
    assert.deepEqual((await b.open(o, 'parado')).r, { ok: false, why: 'not-running' })
    assert.deepEqual([b.peek.streams, b.peek.watching, [...b.panes.attached]], [0, [], []])
    assert.deepEqual(b.panes.detaches, ['nao_existe', 'parado'], 'each attach is followed by its detach')
  })

  test('tetherd does not answer the attach: the open fails by its deadline, and a late answer finds nobody', async () => {
    const b = bench()
    b.panes.pane('s1')
    b.panes.hold = true
    const o: Owner = { deviceId: 'd1' }
    const pending = b.peek.open(o, 's1', term())
    b.clock.advance(9_999)
    assert.equal(b.peek.streams, 1)
    b.clock.advance(1)
    assert.deepEqual(await pending, { ok: false, why: 'timeout' })
    assert.deepEqual([b.peek.streams, b.panes.detaches], [0, ['s1']])
    b.panes.release() // the answer comes after all: tetherd already has the detach that followed it
    b.panes.write('s1', 'x')
    b.clock.advance(100)
    assert.equal(b.peek.pendingBytes, 0)
  })

  test('a pane whose ring cannot be read again ends for the device that was waiting for it', async () => {
    const { b, o, screen, stream } = await opened()
    for (let i = 0; i < 200; i++) b.panes.write('s1', line(i))
    b.clock.advance(50)
    assert.equal(b.peek.load(o, stream)!.state, 'sync')
    b.panes.remove('s1')
    b.clock.advance(2_000)
    assert.equal(screen.closed, 'ended')
    assert.equal(b.peek.streams, 0)
  })

  test('an acknowledgement of more than was written, or a flood of them, closes the stream', async () => {
    const one = await opened()
    one.b.panes.write('s1', 'abc')
    one.b.clock.advance(50)
    one.b.peek.ack(one.o, one.stream, 4)
    assert.equal(one.screen.closed, 'protocol')
    const two = await opened()
    for (let i = 0; i < 64; i++) two.b.peek.ack(two.o, two.stream, 0)
    assert.equal(two.b.peek.streams, 1, 'a handful a second is honest')
    two.b.peek.ack(two.o, two.stream, 0)
    assert.equal(two.screen.closed, 'protocol')
    assert.equal(two.b.peek.ack(two.o, 99, 0), false)
  })

  test('the total acknowledged wraps at 2^32 like the wire\'s number', async () => {
    const b = bench({ peekWindowBytes: 2 ** 31, peekFrameBytes: 2 ** 30, peekPendingBytesMax: 2 ** 33, peekHousePendingBytesMax: 2 ** 34 })
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    const { stream, screen } = await b.open(o, 's1')
    screen.keep = false
    const chunk = 'x'.repeat(2 ** 24)
    let sent = 0
    // 4 GiB and a little, acknowledged as they go: the fake screen only counts.
    for (let i = 0; i < 260; i++) {
      b.peek.output('s1', chunk)
      b.clock.advance(50)
      sent += chunk.length
      assert.equal(b.peek.ack(o, stream, sent % 2 ** 32), true)
      b.clock.advance(1000)
    }
    assert.ok(sent > 2 ** 32)
    assert.deepEqual(b.peek.load(o, stream), { pending: 0, inFlight: 0, state: 'live' })
  })
})

describe('the person\'s keys', () => {
  const CANARY = `tecla${randomBytes(6).toString('hex')}`

  test('numbered in the terminal session: a repeat types nothing, a gap is refused with the number expected', async () => {
    const b = bench()
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    const { stream } = await b.open(o, 's1')
    assert.deepEqual(b.peek.input(o, stream, 1, 'ls\r', 3), { ok: true, seq: 1, slotId: 's1', repeat: false })
    assert.deepEqual(b.peek.input(o, stream, 2, 'pwd\r', 4), { ok: true, seq: 2, slotId: 's1', repeat: false })
    assert.deepEqual(b.peek.input(o, stream, 2, 'pwd\r', 4), { ok: true, seq: 2, slotId: 's1', repeat: true })
    assert.deepEqual(b.peek.input(o, stream, 1, 'ls\r', 3), { ok: true, seq: 2, slotId: 's1', repeat: true })
    assert.deepEqual(b.peek.input(o, stream, 4, 'x', 1), { ok: false, why: 'out-of-order', expect: 3, slotId: 's1' })
    assert.deepEqual(b.peek.input(o, 77, 3, 'x', 1), { ok: false, why: 'unknown-stream' })
    assert.deepEqual(b.panes.typed, [{ slotId: 's1', data: 'ls\r' }, { slotId: 's1', data: 'pwd\r' }], 'each number typed once, in order')
  })

  test('a reconnection opens the same terminal session again: the open says what was taken, and a resend types nothing', async () => {
    const b = bench()
    b.panes.pane('s1')
    const t = term()
    const before: Owner = { deviceId: 'd1' }
    const first = await b.open(before, 's1', t)
    b.peek.input(before, first.stream, 1, 'echo um\r', 8)
    b.peek.input(before, first.stream, 2, 'echo dois\r', 10) // its answer was lost with the connection
    b.peek.closeOwner(before)
    assert.deepEqual(b.panes.detaches, ['s1'])
    const after: Owner = { deviceId: 'd1' }
    const second = await b.open(after, 's1', t)
    assert.deepEqual(second.r, { ok: true, stream: 1, cols: 120, rows: 30, seq: 2, reopened: true }, 'the device learns its second keys were taken')
    assert.equal(b.peek.input(after, second.stream, 2, 'echo dois\r', 10).ok, true)
    assert.equal(b.peek.input(after, second.stream, 3, 'echo tres\r', 10).ok, true)
    assert.deepEqual(b.panes.typed.map((x) => x.data), ['echo um\r', 'echo dois\r', 'echo tres\r'])
    // Another terminal session of the same pane counts from the start, apart.
    const other = await b.open(after, 's1')
    assert.equal(other.r.ok && other.r.seq, 0)
    assert.equal(b.peek.input(after, other.stream, 1, 'x', 1).ok, true)
  })

  test('a paste of any size is taken: the bytes of keys have no rate', async () => {
    const b = bench()
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    const { stream } = await b.open(o, 's1')
    assert.equal(b.peek.input(o, stream, 1, '123456', 6).ok, true)
    const part = 'x'.repeat(4096)
    for (let seq = 2; seq <= 100; seq++) assert.deepEqual(b.peek.input(o, stream, seq, part, 4096), { ok: true, seq, slotId: 's1', repeat: false })
    assert.equal(b.panes.typed.length, 100)
  })

  test('keys only into a stream that is open and whose owner may still see', async () => {
    const b = bench()
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    const r = await b.peek.open(o, 's1', term())
    assert.equal(r.ok, true)
    const { stream, screen } = { stream: 1, screen: b.screenOf(o, 1) }
    b.peek.start(o, stream)
    o.barred = 'locked'
    assert.deepEqual(b.peek.input(o, stream, 1, 'x', 1), { ok: false, why: 'unknown-stream' })
    assert.equal(screen.closed, 'locked')
    assert.deepEqual([b.panes.typed, b.panes.detaches], [[], ['s1']])
  })

  test('the audit says who, which pane and how many bytes, at a pace; the log nothing; neither ever the keys nor the output', async () => {
    const b = bench({ typingAuditEveryMs: 10_000 })
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    const { stream } = await b.open(o, 's1')
    b.panes.write('s1', `saida ${CANARY}\r\n`)
    b.peek.input(o, stream, 1, `echo ${CANARY}\r`, 6 + CANARY.length)
    b.clock.advance(5_000)
    b.peek.input(o, stream, 2, 'abc', 3)
    b.peek.tick()
    assert.equal(b.audits.length, 0, 'not a line per key')
    b.clock.advance(5_000)
    b.peek.tick()
    assert.equal(JSON.stringify(b.audits), JSON.stringify([{ act: 'peek.terminal.typed', result: `bytes:${9 + CANARY.length}`, deviceId: 'd1', slotId: 's1' }]))
    b.peek.input(o, stream, 3, 'z', 1)
    b.peek.closeDevice('d1', 'locked')
    assert.deepEqual(b.audits.slice(1).map((a) => [a.act, a.result]), [['peek.terminal.typed', 'bytes:1'], ['peek.terminal.end', 'locked']], 'what was typed is said when the stream ends')
    assert.equal(JSON.stringify([b.audits, b.logs]).includes(CANARY), false)
    for (const a of b.audits) for (const v of Object.values(a)) assert.match(v, /^[\w.:-]{1,64}$/)
  })

  test('what is remembered of a terminal session nobody uses is forgotten; a device keeps only a few', async () => {
    const b = bench({ typingLaneTtlMs: 60_000, typingLanesPerDevice: 2, peekPerDevice: 1 })
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    const terms = [term(), term(), term()]
    for (const t of terms) {
      const v = await b.open(o, 's1', t)
      assert.equal(b.peek.input(o, v.stream, 1, 'x', 1).ok, true)
      b.peek.close(o, v.stream)
      b.clock.advance(1_000)
    }
    const kept = await b.open(o, 's1', terms[2]!)
    assert.equal(kept.r.ok && kept.r.seq, 1, 'closing a stream does not forget its terminal session: the newest is remembered')
    b.peek.close(o, kept.stream)
    const first = await b.open(o, 's1', terms[0]!)
    assert.equal(first.r.ok && first.r.seq, 0, 'the oldest gave its place to the third')
    b.peek.close(o, first.stream)
    b.clock.advance(61_000)
    b.peek.tick()
    const late = await b.open(o, 's1', terms[2]!)
    assert.equal(late.r.ok && late.r.seq, 0, 'past its time, forgotten')
  })
})

describe('the pipe\'s three messages are those tetherd takes from the portal', () => {
  test('attach as an observer with the slot alone, detach, and input with the slot and the keys; nothing outside the rule is written', () => {
    const sent: Record<string, unknown>[] = []
    const typed: [string, string][] = []
    const pipe = pipePeek({
      ask: (body, done) => { sent.push(body); done(undefined, { scrollback: '', cols: 80, rows: 24 }) },
      request: async (body) => { sent.push(body) },
      input: (slotId, data) => { typed.push([slotId, data]) },
    })
    let answered = 0
    pipe.attach('s1', () => { answered++ })
    pipe.detach('s1')
    pipe.input('s1', 'ls\r')
    pipe.input('s1', '')
    pipe.input('s1', 'x'.repeat(4097))
    assert.deepEqual(sent, [{ t: 'attach', slotId: 's1', observe: true }, { t: 'detach', slotId: 's1' }])
    assert.deepEqual([typed, answered], [[['s1', 'ls\r']], 1])
  })

  test('the cost of a piece is counted: a pane that writes a byte at a time holds no more than one that writes in blocks', async () => {
    const b = bench()
    b.panes.pane('s1')
    const o: Owner = { deviceId: 'd1' }
    await b.open(o, 's1')
    let pieces = 0
    for (let i = 0; i < 20_000; i++) { b.panes.write('s1', 'x'); pieces = Math.max(pieces, Math.floor(b.peek.pendingBytes / (ITEM_COST + 1))); assert.ok(b.peek.pendingBytes <= 4000) }
    assert.ok(pieces <= Math.floor(4000 / (ITEM_COST + 1)), `at most ${pieces} pieces waited`)
  })
})
