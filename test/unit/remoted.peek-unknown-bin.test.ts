// RR6 B-8: a BIN for a stream that is not open is dropped, but counted per session; a flood of them closes the session
// (CLOSE protocol), while the few that cross a stream's close on the way (a normal race) close nothing.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { CLOSE, OP_CODES, RES_STATUS } from '../../src/remote/index.ts'
import { encodePeekAck } from '../../src/remote/peek.ts'
import { actId, ORIGIN, registerAndUnlock } from './remoted.authenticator.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { until, type DeviceSession } from './remoted.helpers.ts'
import { FakePanes, terminals } from './remoted.peek-bench.ts'

const OP = OP_CODES

describe('BIN for a stream that is not open', () => {
  let bench: HouseBench
  let s: DeviceSession
  let term: ReturnType<typeof terminals>
  const panes = new FakePanes()

  before(async () => {
    bench = await startHouseBench({ origin: ORIGIN, peek: panes, limits: { reqPerDevicePerMin: 10_000, gesturesPerDevicePerMin: 10_000 } })
    panes.sink = { output: (id, text) => bench.house.slotOutput(id, text), resized: (id, c, r) => bench.house.slotResized(id, c, r) }
    await registerAndUnlock(bench.fresh, bench.device.kD.pub)
    s = bench.fresh
    term = terminals(s)
    panes.pane('s1', { ring: 'PS> ' })
  })
  after(async () => { await bench?.stop() })

  const open = async (): Promise<number> => {
    const r = await s.request(OP['peek.terminal.open'], { slotId: 's1' }, { actId: actId() })
    assert.equal(r.status, RES_STATUS.ok)
    return r.body.stream as number
  }

  test('a few late BIN after a stream closed (a normal race) close nothing', async () => {
    const stream = await open()
    await until(() => term(stream).text.endsWith('PS> ') || undefined, 5_000, 'the screen')
    assert.equal((await s.request(OP['peek.terminal.close'], { stream }, { actId: actId() })).status, RES_STATUS.ok)
    for (let i = 0; i < 5; i++) await s.bin(stream, encodePeekAck(4))
    assert.equal((await s.request(OP['session.info'])).status, RES_STATUS.ok, 'the session goes on')
    assert.equal(s.closed, undefined)
  })

  test('acknowledgements of an open stream do not count in the bucket of unknown streams', async () => {
    const stream = await open()
    // 60 acks and 50 strays (plus the 5 of the test before) stay under 64 in each bucket; one shared bucket would pass it.
    const t = term(stream)
    await until(() => t.text.endsWith('PS> ') && t.acked === t.drawn || undefined, 5_000, 'the screen, acknowledged')
    for (let i = 0; i < 60; i++) await s.bin(stream, encodePeekAck(t.drawn))
    for (let i = 0; i < 50; i++) await s.bin(999, new Uint8Array(4))
    assert.equal((await s.request(OP['session.info'])).status, RES_STATUS.ok)
    assert.equal(s.closed, undefined)
  })

  test('1000 BIN of 4 bytes for stream 999 close the session', async () => {
    const odd = await bench.connect()
    for (let i = 0; i < 1000 && !odd.closed; i++) await odd.bin(999, new Uint8Array(4)).catch(() => undefined)
    await until(() => odd.closed || undefined, 5_000, 'the session closed')
    assert.equal(odd.closed?.code, CLOSE.protocol)
  })
})
