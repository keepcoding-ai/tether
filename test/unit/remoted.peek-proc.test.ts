// A background process's record, peeked at from afar (RR6 6.4, fio-spec 20), through a real House with a fake tetherd: the
// record is a stream of the very flow of a terminal's (same window, same acknowledgements, same ceilings), read only.
// - the open answers and the ring (the run's output so far) and what follows reach the device with CR LF line breaks;
// - no key reaches a process, whatever the device may type: the input answers `read-only`, the pipe never sees it;
// - the ops are separate: a process key is no slot for `peek.terminal.open`, a slot's id is no name for `peek.proc.open`;
// - closing lets the process go at tetherd; the audit and the log carry the name and the result, never the output;
// - the same ceilings: a device that does not draw costs a constant, then a new screen that ends coherent.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, describe, test } from 'node:test'
import { OP_CODES, RES_STATUS } from '../../src/remote/index.ts'
import { procKey } from '../../src/remote/peek.ts'
import { actId, ORIGIN, present, registerAndUnlock, type SoftAuthenticator } from './remoted.authenticator.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { until, type DeviceSession } from './remoted.helpers.ts'
import { FakePanes, terminals } from './remoted.peek-bench.ts'

const OP = OP_CODES
const CANARY = `canario${randomBytes(8).toString('hex')}`
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe("a process's record through the house", () => {
  let bench: HouseBench
  let auth: SoftAuthenticator
  let s: DeviceSession
  const panes = new FakePanes()
  const logs: string[] = []
  const KEY = procKey('build')

  before(async () => {
    bench = await startHouseBench({
      origin: ORIGIN, peek: panes, log: (m) => { logs.push(m) },
      limits: { reqPerDevicePerMin: 10_000, gesturesPerDevicePerMin: 10_000, hsPerTicketPerMin: 1_000, typingPerDevicePerMin: 30 },
    })
    panes.sink = { output: (id, text) => bench.house.slotOutput(id, text), resized: (id, c, r) => bench.house.slotResized(id, c, r) }
    auth = await registerAndUnlock(bench.fresh, bench.device.kD.pub)
    s = bench.fresh
    panes.pane(KEY, { ring: `compilando ${CANARY}-anel\nok\n`, cols: 100, rows: 30 })
    panes.pane('s1')
  })
  after(async () => { await bench?.stop() })

  test('the open answers with the stream; the ring and the live output come with CR LF, and the process is observed under its key', async () => {
    const r = await s.request(OP['peek.proc.open'], { name: 'build' }, { actId: actId() })
    assert.deepEqual(r, { status: RES_STATUS.ok, body: { stream: 1, cols: 100, rows: 30, seq: 0 } })
    const t = terminals(s)(1)
    await until(() => t.text.endsWith('ok\r\n') || undefined, 5_000, 'the ring on the screen')
    assert.equal(t.text, `compilando ${CANARY}-anel\r\nok\r\n`)
    assert.equal(t.resets, 1)
    panes.write(KEY, 'passo 2\npasso 3\r\n')
    await until(() => t.text.endsWith('passo 2\r\npasso 3\r\n') || undefined, 5_000, 'live output')
    assert.deepEqual(panes.attaches, [KEY])
    assert.deepEqual(bench.house.peekLoad(), { streams: 1, pendingBytes: 0, watching: [KEY] })
    assert.deepEqual(bench.audits().filter((a) => a.act === 'peek.proc.open').map((a) => [a.result, a.target]), [['ok', KEY]])
  })

  test('no key reaches a process, with the write scope and the elevation window: `read-only`, nothing on the pipe', async () => {
    assert.equal((await present(s, auth, 'elevate')).status, RES_STATUS.ok)
    const r = await s.request(OP['peek.terminal.input'], { stream: 1, seq: 1, data: `rm -rf ${CANARY}\r` }, { actId: actId() })
    assert.deepEqual(r, { status: RES_STATUS.failed, body: { error: 'read-only' } })
    assert.deepEqual(panes.typed, [])
    assert.deepEqual(bench.audits().filter((a) => a.act === 'peek.terminal.input').map((a) => [a.result, a.target]), [['refused:read-only', KEY]])
    // No line of the process's ops takes keys, and a stray field is refused by the strict body.
    assert.equal((await s.request(OP['peek.proc.open'], { name: 'build', data: 'x' }, { actId: actId() })).status, RES_STATUS.badRequest)
  })

  test('the two ops do not cross: a process key is no slot, a slot is no process name; bad names and unknown processes are refused', async () => {
    for (const slotId of ['proc:build', 'proc:', 'proc:../x']) {
      assert.equal((await s.request(OP['peek.terminal.open'], { slotId }, { actId: actId() })).status, RES_STATUS.badRequest, slotId)
    }
    for (const name of ['Build', '../build', 'build x', '', 'x'.repeat(65), 7, 's1:a']) {
      assert.equal((await s.request(OP['peek.proc.open'], { name }, { actId: actId() })).status, RES_STATUS.badRequest, String(name))
    }
    assert.deepEqual((await s.request(OP['peek.proc.open'], { name: 'nao-existe' }, { actId: actId() })).body, { error: 'unknown-slot' })
    assert.equal(panes.attaches.filter((a) => a !== KEY).length, 1, 'only the unknown one reached the pipe, and it was refused there')
  })

  test('closing lets the process go at tetherd; closing twice is nothing; the audit and the log never saw the output', async () => {
    assert.deepEqual(await s.request(OP['peek.proc.close'], { stream: 1 }, { actId: actId() }), { status: RES_STATUS.ok, body: {} })
    await until(() => panes.detaches.includes(KEY) || undefined, 5_000, 'the process let go')
    assert.deepEqual(await s.request(OP['peek.proc.close'], { stream: 1 }, { actId: actId() }), { status: RES_STATUS.ok, body: {} })
    assert.deepEqual([bench.house.peekLoad().streams, [...panes.attached].includes(KEY)], [0, false])
    const said = JSON.stringify(bench.notes) + logs.join('\n')
    assert.equal(said.includes(CANARY), false)
    assert.equal(bench.relay.allBytes().includes(CANARY), false, 'nor in clear on the relay')
    for (const a of bench.audits().filter((x) => x.act.startsWith('peek.'))) {
      assert.match(a.result, /^[\w.:-]{1,64}$/)
      if (a.target !== undefined) assert.match(a.target, /^[\w.:-]{1,64}$/)
    }
  })
})

describe("a process's record under the same ceilings", () => {
  test('a device that does not draw: the house within its ceiling, then a new screen and a coherent end', async () => {
    const panes = new FakePanes()
    const KEY = procKey('flood')
    const WINDOW = 8 * 1024
    const PENDING = 32 * 1024
    const bench = await startHouseBench({
      origin: ORIGIN, peek: panes,
      limits: { peekWindowBytes: WINDOW, peekFrameBytes: 2048, peekPendingBytesMax: PENDING, peekRingBytes: WINDOW, peekResyncGapMs: 200 },
    })
    try {
      panes.sink = { output: (id, text) => bench.house.slotOutput(id, text), resized: (id, c, r) => bench.house.slotResized(id, c, r) }
      panes.pane(KEY)
      await registerAndUnlock(bench.fresh, bench.device.kD.pub)
      const s = bench.fresh
      const term = terminals(s)
      const r = await s.request(OP['peek.proc.open'], { name: 'flood' }, { actId: actId() })
      assert.equal(r.status, RES_STATUS.ok)
      const t = term(1)
      await until(() => t.resets === 1 || undefined, 5_000, 'the first screen')
      t.auto = false
      const line = (i: number): string => `enxurrada ${String(i).padStart(6, '0')} ${'='.repeat(60)}\n`
      for (let i = 0; i < 10; i++) panes.write(KEY, line(i))
      await until(() => t.drawn > 0 || undefined, 5_000, 'bytes on their way')
      let worst = 0
      for (let i = 10; i < 2000; i++) {
        panes.write(KEY, line(i))
        worst = Math.max(worst, bench.house.peekLoad().pendingBytes)
        if (i % 200 === 0) await sleep(5)
      }
      assert.ok(worst > PENDING / 2 && worst <= PENDING, `what waited stayed within the ceiling (${worst})`)
      await sleep(300)
      assert.ok(t.drawn <= WINDOW, `the device was written the window and no more (${t.drawn})`)
      assert.deepEqual(panes.attaches, [KEY], 'tetherd asked nothing while the device did not draw')
      t.auto = true
      await t.ack()
      await until(() => t.resets === 2 || undefined, 5_000, 'the screen remade')
      for (let i = 2000; i < 2005; i++) panes.write(KEY, line(i))
      await until(() => t.text.endsWith(line(2004).replace('\n', '\r\n')) || undefined, 5_000, 'the end of the flood on the screen')
      assert.match(t.text, /^enxurrada \d{6} =/, 'and it starts on a whole line')
    } finally { await bench.stop() }
  })
})
