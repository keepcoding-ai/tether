// A forgotten process ends the streams that peek at its record (P-5), through a real House with a fake tetherd:
// - `proc-removed` closes the stream with `ended` (what a pane whose process ended gets) and the audit says so;
// - tetherd already dropped its observers: no `proc-detach` goes;
// - a late acknowledgement for the closed stream is dropped without hurting the session;
// - a new process of the same name can be peeked at again.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { OP_CODES, RES_STATUS } from '../../src/remote/index.ts'
import { encodePeekAck, procKey } from '../../src/remote/peek.ts'
import { actId, ORIGIN, registerAndUnlock } from './remoted.authenticator.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { until, type DeviceSession } from './remoted.helpers.ts'
import { FakePanes, terminals } from './remoted.peek-bench.ts'

const OP = OP_CODES

describe('a forgotten process ends its peeks', () => {
  let bench: HouseBench
  let s: DeviceSession
  const panes = new FakePanes()
  const KEY = procKey('build')

  before(async () => {
    bench = await startHouseBench({
      origin: ORIGIN, peek: panes,
      limits: { reqPerDevicePerMin: 10_000, gesturesPerDevicePerMin: 10_000, hsPerTicketPerMin: 1_000 },
    })
    panes.sink = { output: (id, text) => bench.house.slotOutput(id, text), resized: (id, c, r) => bench.house.slotResized(id, c, r) }
    await registerAndUnlock(bench.fresh, bench.device.kD.pub)
    s = bench.fresh
    panes.pane(KEY, { ring: 'compilando\n', cols: 100, rows: 30 })
  })
  after(async () => { await bench?.stop() })

  test('proc-removed: the stream closes `ended`, the audit says so, no detach is sent, a late ack is harmless, a new process of the name opens', async () => {
    const r = await s.request(OP['peek.proc.open'], { name: 'build' }, { actId: actId() })
    assert.equal(r.status, RES_STATUS.ok)
    const t = terminals(s)(1)
    await until(() => t.text.endsWith('compilando\r\n') || undefined, 5_000, 'the ring on the screen')

    panes.remove(KEY)
    bench.house.procRemoved('build')
    await until(() => t.closed || undefined, 5_000, 'the stream told it ended')
    assert.equal(t.closed, 'ended')
    assert.deepEqual(bench.audits().filter((a) => a.act === 'peek.terminal.end').map((a) => [a.result, a.target]), [['ended', KEY]])
    assert.deepEqual(panes.detaches, [], 'tetherd already let go: nothing to detach')
    assert.deepEqual(bench.house.peekLoad(), { streams: 0, pendingBytes: 0, watching: [] })

    // A frame that crossed the close: dropped, and the session goes on.
    await s.bin(1, encodePeekAck(5)).catch(() => undefined)
    assert.equal((await s.request(OP['peek.proc.close'], { stream: 1 }, { actId: actId() })).status, RES_STATUS.ok)

    // The same name again, a new process.
    panes.pane(KEY, { ring: 'novo\n', cols: 100, rows: 30 })
    const again = await s.request(OP['peek.proc.open'], { name: 'build' }, { actId: actId() })
    assert.equal(again.status, RES_STATUS.ok)
    const t2 = terminals(s)((again.body as { stream: number }).stream)
    await until(() => t2.text.endsWith('novo\r\n') || undefined, 5_000, 'the new ring')
  })
})
