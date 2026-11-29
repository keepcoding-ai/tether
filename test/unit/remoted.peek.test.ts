// Peeking at a terminal through a real House (RR6 6.2, fio-spec 19): the three ops, the stream's frames and the device's
// acknowledgements over the real session cipher and the fake relay, with fake panes in place of tetherd
// (remoted.peek-bench.ts). The flow itself is proved with a fake clock in remoted.terminal.test.ts; here:
// - the open's answer, then the screen (`reset`) and the ring, in that order on the wire; live output; the size;
// - typing: without the elevation window `presenceRequired` and nothing typed; with it, typed; a repeat types nothing;
//   after a reconnection the same terminal session goes on counting; a gap, a long message and a stream of nobody refused;
// - the peek ends and the pane is let go when the person locks, the session's presence locks by idleness, the device
//   disconnects, loses the scope or is revoked; a device without the write scope does not type;
// - typing has its own rate, apart from the requests' and the gestures';
// - a flood with a device that does not draw: the house's memory within the ceiling, then a new screen that ends coherent;
// - the audit says device, pane, result and bytes; neither it, the log, the notes nor the relay ever see keys or output.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, describe, test } from 'node:test'
import { CLOSE, EVT, OP_CODES, RES_STATUS, toHex, type Bytes } from '../../src/remote/index.ts'
import { encodePeekAck, PEEK_INPUT_MAX_BYTES, PEEK_INPUT_PAD_MAX, peekInputBody } from '../../src/remote/peek.ts'
import { DeviceLimiter } from '../../src/remoted/limits.ts'
import { actId, ORIGIN, present, registerAndUnlock, type SoftAuthenticator } from './remoted.authenticator.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { until, type DeviceSession } from './remoted.helpers.ts'
import { FakePanes, terminals, type DeviceTerm } from './remoted.peek-bench.ts'

const OP = OP_CODES
const CANARY = `canario${randomBytes(8).toString('hex')}`
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('peeking at a terminal through the house', () => {
  let bench: HouseBench
  let auth: SoftAuthenticator
  let s: DeviceSession
  let term: (stream: number) => DeviceTerm
  const panes = new FakePanes()
  const logs: string[] = []
  const TERM = actId()
  let stream = 0

  const call = (op: number, body: Record<string, unknown>, id: Bytes = actId(), on: DeviceSession = s) => on.request(op, body, { actId: id })
  const audits = (act: string) => bench.audits().filter((a) => a.act === act).map((a) => [a.result, a.target])

  before(async () => {
    bench = await startHouseBench({
      origin: ORIGIN, peek: panes, log: (m) => { logs.push(m) },
      limits: { reqPerDevicePerMin: 10_000, gesturesPerDevicePerMin: 10_000, hsPerTicketPerMin: 1_000, typingPerDevicePerMin: 30, peekResyncGapMs: 300 },
    })
    panes.sink = { output: (id, text) => bench.house.slotOutput(id, text), resized: (id, c, r) => bench.house.slotResized(id, c, r) }
    auth = await registerAndUnlock(bench.fresh, bench.device.kD.pub)
    s = bench.fresh
    term = terminals(s)
    panes.pane('s1', { ring: `PS> echo ${CANARY}-anel\r\n${CANARY}-anel\r\nPS> `, cols: 100, rows: 25 })
    panes.pane('s2')
  })
  after(async () => { await bench?.stop() })

  test('the open answers with the stream and the size; then, in this order, the screen and the ring; then what the pane writes', async () => {
    const r = await call(OP['peek.terminal.open'], { slotId: 's1' }, TERM)
    assert.deepEqual(r, { status: RES_STATUS.ok, body: { stream: 1, cols: 100, rows: 25, seq: 0 } })
    stream = r.body.stream as number
    const t = term(stream)
    await until(() => t.text.endsWith('PS> ') || undefined, 5_000, 'the ring on the screen')
    assert.equal(t.text, `PS> echo ${CANARY}-anel\r\n${CANARY}-anel\r\nPS> `)
    assert.deepEqual([t.resets, t.cols, t.rows], [1, 100, 25])
    const at = s.wire.findLastIndex((e) => e.t === 'res')
    assert.deepEqual(s.wire.slice(at + 1, at + 3).map((e) => (e.t === 'evt' ? [e.evt, e.body.reset] : [e.t])), [[EVT.peekScreen.code, true], ['bin']], 'the answer, the screen, the bytes')
    panes.write('s1', `dir\r\n${CANARY}-vivo\r\nPS> `)
    await until(() => t.text.endsWith(`${CANARY}-vivo\r\nPS> `) || undefined, 5_000, 'live output')
    panes.resize('s1', 90, 20)
    await until(() => t.cols === 90 || undefined, 5_000, 'the new size')
    assert.deepEqual([t.rows, t.resets], [20, 1], 'a size is no new screen')
    assert.deepEqual(panes.attaches, ['s1'])
    assert.deepEqual(bench.house.peekLoad(), { streams: 1, pendingBytes: 0, watching: ['s1'] })
    assert.deepEqual(audits('peek.terminal.open'), [['ok', 's1']])
    assert.deepEqual((await call(OP['peek.terminal.open'], { slotId: 'nao_existe' })).body, { error: 'unknown-slot' })
    assert.equal((await call(OP['peek.terminal.open'], { slotId: '../s1' })).status, RES_STATUS.badRequest)
  })

  test('typing needs the elevation window: without it presenceRequired and nothing typed; with it the keys reach the pane once', async () => {
    const keys = `echo ${CANARY}-tecla\r`
    const refused = await call(OP['peek.terminal.input'], { stream, seq: 1, data: keys })
    assert.equal(refused.status, RES_STATUS.presenceRequired)
    assert.deepEqual(panes.typed, [])
    assert.equal((await present(s, auth, 'elevate')).status, RES_STATUS.ok)
    assert.deepEqual(await call(OP['peek.terminal.input'], { stream, seq: 1, data: keys }), { status: RES_STATUS.ok, body: { seq: 1 } })
    assert.deepEqual(panes.typed, [{ slotId: 's1', data: keys }])
    assert.deepEqual(await call(OP['peek.terminal.input'], { stream, seq: 1, data: keys }), { status: RES_STATUS.ok, body: { seq: 1 } }, 'the same number again')
    assert.equal(panes.typed.length, 1, 'typed once')
    assert.deepEqual(await call(OP['peek.terminal.input'], { stream, seq: 3, data: 'x' }), { status: RES_STATUS.failed, body: { error: 'out-of-order', expect: 2 } })
    assert.deepEqual(await call(OP['peek.terminal.input'], { stream, seq: 2, data: 'x'.repeat(PEEK_INPUT_MAX_BYTES + 1) }), { status: RES_STATUS.badRequest, body: { error: 'too-long' } })
    assert.deepEqual(await call(OP['peek.terminal.input'], { stream: 99, seq: 2, data: 'x' }), { status: RES_STATUS.notFound, body: { error: 'unknown-stream' } })
    assert.equal((await call(OP['peek.terminal.input'], { stream, seq: 2, data: 'x', cols: 80 })).status, RES_STATUS.badRequest, 'a field outside the line')
    assert.equal((await s.request(OP['peek.terminal.input'], { stream, seq: 2, data: 'x' })).status, RES_STATUS.badRequest, 'no actId')
    assert.equal(panes.typed.length, 1)
    assert.deepEqual(audits('peek.terminal.input').map((a) => a[0]), ['presenceRequired', 'ok', 'replay', 'refused:out-of-order', 'badRequest', 'refused:unknown-stream', 'badRequest', 'badRequest'])
  })

  test('the device disconnects: the pane is let go; it comes back, opens the same terminal session and a resend types nothing', async () => {
    s.leg.close()
    await until(() => panes.detaches.includes('s1') || undefined, 5_000, 'the pane let go at tetherd')
    // (`nao_existe`: the attach of the open refused above was followed by its detach.)
    assert.deepEqual([panes.detaches, [...panes.attached], bench.house.peekLoad().streams], [['nao_existe', 's1'], [], 0])
    s = await bench.connect()
    term = terminals(s)
    assert.equal((await present(s, auth, 'elevate')).status, RES_STATUS.ok)
    const r = await call(OP['peek.terminal.open'], { slotId: 's1' }, TERM)
    assert.deepEqual([r.status, r.body.seq], [RES_STATUS.ok, 1], 'the open says the first keys were taken')
    stream = r.body.stream as number
    assert.deepEqual(await call(OP['peek.terminal.input'], { stream, seq: 1, data: `echo ${CANARY}-tecla\r` }), { status: RES_STATUS.ok, body: { seq: 1 } })
    assert.equal(panes.typed.length, 1, 'the resend typed nothing')
    assert.deepEqual(await call(OP['peek.terminal.input'], { stream, seq: 2, data: 'ls\r' }), { status: RES_STATUS.ok, body: { seq: 2 } })
    assert.deepEqual(panes.typed.map((k) => k.data), [`echo ${CANARY}-tecla\r`, 'ls\r'])
    await until(() => term(stream).resets === 1 || undefined, 5_000, 'the screen of the new stream')
    assert.ok(term(stream).text.includes(`${CANARY}-vivo`), 'the ring as it is now')
  })

  test('keys padded to one step (temper O-4): the house takes them, drops the pad and refuses a pad over its ceiling or of another type', async () => {
    const auditsBefore = audits('peek.terminal.input').length
    const padded = peekInputBody(stream, 3, 'pwd\r')
    assert.equal(typeof padded.pad, 'string')
    assert.deepEqual(await call(OP['peek.terminal.input'], padded), { status: RES_STATUS.ok, body: { seq: 3 } })
    assert.deepEqual(await call(OP['peek.terminal.input'], { stream, seq: 4, data: 'cd\r', pad: '' }), { status: RES_STATUS.ok, body: { seq: 4 } })
    assert.deepEqual(await call(OP['peek.terminal.input'], { stream, seq: 5, data: 'x', pad: '.'.repeat(PEEK_INPUT_PAD_MAX + 1) }), { status: RES_STATUS.badRequest, body: { error: 'bad-request' } })
    assert.deepEqual(await call(OP['peek.terminal.input'], { stream, seq: 5, data: 'x', pad: 64 }), { status: RES_STATUS.badRequest, body: { error: 'bad-request' } })
    assert.deepEqual(panes.typed.slice(-2), [{ slotId: 's1', data: 'pwd\r' }, { slotId: 's1', data: 'cd\r' }], 'the keys alone reach the pipe')
    assert.equal(panes.typed.some((k) => k.data.includes('.'.repeat(8))), false)
    const lines = bench.audits().filter((a) => a.act === 'peek.terminal.input').slice(auditsBefore)
    assert.deepEqual(lines.map((a) => [a.result, a.target]), [['ok', 's1'], ['ok', 's1'], ['badRequest', undefined], ['badRequest', undefined]])
    assert.equal(JSON.stringify(lines).includes('pad'), false, 'nor the audit')
  })

  test('a second look at the same pane is a stream of its own on the one observer; closing one keeps the pane, closing both lets it go', async () => {
    const before = panes.detaches.length
    const other = await call(OP['peek.terminal.open'], { slotId: 's1' })
    assert.equal(other.status, RES_STATUS.ok)
    assert.deepEqual([bench.house.peekLoad().streams, [...panes.attached]], [2, ['s1']])
    assert.equal((await call(OP['peek.terminal.open'], { slotId: 's2' })).body.error, 'too-many', 'two terminals per device')
    panes.write('s1', 'aos dois\r\n')
    await until(() => (term(stream).text.endsWith('aos dois\r\n') && term(other.body.stream as number).text.endsWith('aos dois\r\n')) || undefined, 5_000, 'both streams')
    assert.deepEqual(await call(OP['peek.terminal.close'], { stream: other.body.stream }), { status: RES_STATUS.ok, body: {} })
    assert.equal(panes.detaches.length, before)
    assert.deepEqual(await call(OP['peek.terminal.close'], { stream: other.body.stream }), { status: RES_STATUS.ok, body: {} }, 'closing twice is nothing')
    assert.deepEqual(audits('peek.terminal.close').slice(-2), [['ok', 's1'], ['ok', undefined]])
  })

  test('a BIN that is no acknowledgement ends the session; one for a stream that is not open is dropped', async () => {
    await s.bin(77, encodePeekAck(0))
    assert.equal((await s.request(OP['session.info'])).status, RES_STATUS.ok, 'the session goes on')
    const odd = await bench.connect()
    await odd.bin(1, new Uint8Array(3))
    await until(() => odd.closed || undefined, 5_000, 'the session closed')
    assert.equal(odd.closed?.code, CLOSE.protocol)
  })

  test('the person locks: the stream closes, told why, the pane is let go; a locked session neither sees nor types', async () => {
    const before = panes.detaches.length
    assert.equal((await call(OP['session.lock'], {})).status, RES_STATUS.ok)
    await until(() => term(stream).closed === 'locked' || undefined, 5_000, 'the close, told')
    assert.deepEqual([panes.detaches.length, [...panes.attached], bench.house.peekLoad().streams], [before + 1, [], 0])
    assert.equal((await call(OP['peek.terminal.input'], { stream, seq: 3, data: 'x' })).status, RES_STATUS.presenceRequired)
    assert.equal((await call(OP['peek.terminal.open'], { slotId: 's1' })).status, RES_STATUS.locked)
    assert.equal(panes.typed.length, 4)
    assert.deepEqual(audits('peek.terminal.end').at(-1), ['locked', 's1'])
    // The second stream typed 'ls\r', 'pwd\r' (padded) and 'cd\r': 10 bytes, the pads counted nowhere.
    assert.deepEqual(audits('peek.terminal.typed'), [[`bytes:${`echo ${CANARY}-tecla\r`.length}`, 's1'], ['bytes:10', 's1']], 'the bytes typed, said when each stream ended')
  })

  test('a device without the write scope sees and does not type; without the read scope its peek ends and nothing more opens', async () => {
    const other = await bench.pair('Só de ver')
    const a2 = await registerAndUnlock(other.fresh, other.device.kD.pub)
    const id = toHex(other.device.result!.deviceId)
    const row = bench.registry.get(id)!
    const o = other.fresh
    const t2 = terminals(o)
    bench.house.upsertDevice({ ...row, scopes: row.scopes.filter((x) => x !== 'peek:terminal:write') })
    const opened = await o.request(OP['peek.terminal.open'], { slotId: 's2' }, { actId: actId() })
    assert.equal(opened.status, RES_STATUS.ok)
    assert.equal((await present(o, a2, 'elevate')).status, RES_STATUS.ok)
    assert.equal((await o.request(OP['peek.terminal.input'], { stream: opened.body.stream, seq: 1, data: 'x' }, { actId: actId() })).status, RES_STATUS.noScope)
    panes.write('s2', 'visto\r\n')
    await until(() => t2(opened.body.stream as number).text === 'visto\r\n' || undefined, 5_000, 'it sees')
    const detached = panes.detaches.length
    bench.house.upsertDevice({ ...row, scopes: row.scopes.filter((x) => !x.startsWith('peek:')) })
    await until(() => panes.detaches.length === detached + 1 || undefined, 5_000, 'the pane let go at the next tick')
    panes.write('s2', `${CANARY}-depois\r\n`)
    await sleep(200)
    assert.equal(t2(opened.body.stream as number).text, 'visto\r\n', 'nothing more of the pane reaches it')
    assert.equal((await o.request(OP['peek.terminal.open'], { slotId: 's2' }, { actId: actId() })).status, RES_STATUS.noScope)
    assert.deepEqual(panes.typed.filter((k) => k.slotId === 's2'), [])

    // Revoked while it looks: its terminals go at once.
    bench.house.upsertDevice(row)
    assert.equal((await o.request(OP['peek.terminal.open'], { slotId: 's2' }, { actId: actId() })).status, RES_STATUS.ok)
    assert.deepEqual(bench.house.peekLoad().watching, ['s2'])
    const revoking = bench.house.revoke(id, [])
    assert.deepEqual(bench.house.peekLoad(), { streams: 0, pendingBytes: 0, watching: [] }, 'before its sessions finish closing')
    await revoking
    assert.deepEqual([...panes.attached], [])
  })

  test('typing has a rate of its own: over it `slow-down`, and it takes nothing from the requests nor the gestures', async () => {
    const lim = new DeviceLimiter({ reqPerDevicePerMin: 2, gesturesPerDevicePerMin: 1, strikesMax: 5, typingPerDevicePerMin: 3 })
    assert.deepEqual([lim.typing(0), lim.typing(1), lim.typing(2), lim.typing(3)], ['ok', 'ok', 'ok', 'limit'])
    assert.deepEqual([lim.request(4), lim.request(5), lim.gesture(6)], ['ok', 'ok', 'ok'], 'the other rates are untouched')
    assert.equal(lim.typing(60_001), 'ok', 'the minute slides')

    const other = await bench.pair('Que digita muito')
    const a3 = await registerAndUnlock(other.fresh, other.device.kD.pub)
    const o = other.fresh
    assert.equal((await present(o, a3, 'elevate')).status, RES_STATUS.ok)
    const opened = await o.request(OP['peek.terminal.open'], { slotId: 's2' }, { actId: actId() })
    assert.equal(opened.status, RES_STATUS.ok)
    const typedBefore = panes.typed.length
    for (let seq = 1; seq <= 30; seq++) assert.equal((await o.request(OP['peek.terminal.input'], { stream: opened.body.stream, seq, data: 'k' }, { actId: actId() })).status, RES_STATUS.ok, `keys ${seq}`)
    assert.deepEqual(await o.request(OP['peek.terminal.input'], { stream: opened.body.stream, seq: 31, data: 'k' }, { actId: actId() }), { status: RES_STATUS.limit, body: { error: 'slow-down' } })
    assert.equal(panes.typed.length, typedBefore + 30)
    assert.equal((await o.request(OP['session.info'])).status, RES_STATUS.ok, 'the requests still pass')
    assert.ok(bench.audits().some((a) => a.act === 'limit.typing' && a.target === 'peek.terminal.input'))
    o.leg.close()
    await until(() => !bench.house.peekLoad().watching.includes('s2') || undefined, 5_000, 'its pane let go')
  })

  test('neither the audit, the notes, the log nor the relay ever saw keys or output', () => {
    const said = JSON.stringify(bench.notes) + logs.join('\n')
    assert.equal(said.includes(CANARY), false, 'no key and no output in what the house says to the machine')
    assert.equal(bench.relay.allBytes().includes(CANARY), false, 'nor in clear on the relay')
    for (const a of bench.audits().filter((x) => x.act.startsWith('peek.'))) {
      assert.match(a.result, /^[\w.:-]{1,64}$/)
      if (a.target !== undefined) assert.match(a.target, /^[\w.:-]{1,64}$/)
    }
  })
})

describe('a peek and the clocks of the house', () => {
  test('the presence locks by idleness with the pane quiet: the stream closes `locked` at a tick and the pane is let go', async () => {
    const panes = new FakePanes()
    const bench = await startHouseBench({ origin: ORIGIN, peek: panes, presenceClock: { idleMs: 1_200 } })
    try {
      panes.sink = { output: (id, text) => bench.house.slotOutput(id, text), resized: (id, c, r) => bench.house.slotResized(id, c, r) }
      panes.pane('s1')
      await registerAndUnlock(bench.fresh, bench.device.kD.pub)
      const s = bench.fresh
      const term = terminals(s)
      const r = await s.request(OP['peek.terminal.open'], { slotId: 's1' }, { actId: actId() })
      assert.equal(r.status, RES_STATUS.ok)
      panes.write('s1', 'antes\r\n')
      await until(() => term(1).text === 'antes\r\n' || undefined, 5_000, 'output while unlocked')
      await until(() => term(1).closed === 'locked' || undefined, 5_000, 'closed by the idle lock')
      assert.deepEqual([panes.detaches, bench.house.peekLoad().streams], [['s1'], 0])
      panes.write('s1', 'depois\r\n')
      await sleep(200)
      assert.equal(term(1).text, 'antes\r\n')
    } finally { await bench.stop() }
  })

  test('a flood with a device that does not draw: the house within its ceiling; when it draws, a new screen and a coherent end', async () => {
    const panes = new FakePanes()
    const WINDOW = 8 * 1024
    const PENDING = 32 * 1024
    const bench = await startHouseBench({
      origin: ORIGIN, peek: panes,
      limits: { peekWindowBytes: WINDOW, peekFrameBytes: 2048, peekPendingBytesMax: PENDING, peekRingBytes: WINDOW, peekResyncGapMs: 200 },
    })
    try {
      panes.sink = { output: (id, text) => bench.house.slotOutput(id, text), resized: (id, c, r) => bench.house.slotResized(id, c, r) }
      panes.pane('s1')
      await registerAndUnlock(bench.fresh, bench.device.kD.pub)
      const s = bench.fresh
      const term = terminals(s)
      const r = await s.request(OP['peek.terminal.open'], { slotId: 's1' }, { actId: actId() })
      assert.equal(r.status, RES_STATUS.ok)
      const t = term(1)
      await until(() => t.resets === 1 || undefined, 5_000, 'the first screen')
      // From here the device stops drawing: a little output is written to it and stays unacknowledged, then the flood.
      t.auto = false
      const line = (i: number): string => `enxurrada ${String(i).padStart(6, '0')} ${'='.repeat(60)}\r\n`
      for (let i = 0; i < 10; i++) panes.write('s1', line(i))
      await until(() => t.drawn > 0 || undefined, 5_000, 'bytes on their way to a device that will not acknowledge them')
      let worst = 0
      for (let i = 10; i < 6000; i++) {
        panes.write('s1', line(i))
        worst = Math.max(worst, bench.house.peekLoad().pendingBytes)
        if (i % 200 === 0) await sleep(5)
      }
      assert.ok(worst > PENDING / 2 && worst <= PENDING, `what waited at the house stayed within the ceiling (${worst})`)
      await sleep(300)
      assert.ok(t.drawn <= WINDOW, `the device was written the window and no more (${t.drawn})`)
      assert.equal(t.resets, 1)
      assert.deepEqual(panes.attaches, ['s1'], 'tetherd asked nothing while the device did not draw')
      assert.equal(bench.house.peekLoad().pendingBytes, 0, 'and nothing is kept for it meanwhile')

      t.auto = true
      await t.ack()
      await until(() => t.resets === 2 || undefined, 5_000, 'the screen remade')
      for (let i = 6000; i < 6005; i++) panes.write('s1', line(i))
      await until(() => t.text.endsWith(line(6004)) || undefined, 5_000, 'the end of the flood on the screen')
      assert.ok(panes.history('s1').endsWith(t.text), 'the screen is the end of the pane\'s history: no gap, nothing twice')
      assert.match(t.text, /^enxurrada \d{6} =/, 'and it starts on a whole line')
    } finally { await bench.stop() }
  })
})
