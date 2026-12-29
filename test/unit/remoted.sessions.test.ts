// The sessions per device in the portal (RR2.2b): the status and the notes say, per device, since when it is live and one
// word of what it does (never content); `endSessions` closes the live sessions of one device with CLOSE(0x01) and nothing
// else (no deny, no revocation), so the device connects again. A House in this process (remoted.house-bench.ts).
import assert from 'node:assert/strict'
import { after, afterEach, before, describe, test } from 'node:test'
import { CLOSE, decodeOuter, HB_INTERVAL_MS, RES_STATUS, toHex } from '../../src/remote/index.ts'
import { LIMITS, type Limits } from '../../src/remoted/limits.ts'
import { LIVE_DOING, type PortalNote } from '../../src/remoted/ipc.ts'
import { PortalError } from '../../src/remoted/house.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { until, type DeviceSession } from './remoted.helpers.ts'

const OP = { info: 0x0001, visible: 0x0009, watch: 0x0101 }

describe('sessions per device', () => {
  let bench: HouseBench
  let id: string
  before(async () => {
    bench = await startHouseBench()
    id = toHex(bench.device.result!.deviceId)
    // The pairing left its own session open: the tests start from none.
    await bench.house.endSessions(id)
    await until(() => bench.house.status().sessions === 0 || undefined, 5_000, 'the pairing session gone')
  })
  after(async () => { await bench.stop() })

  const lastLive = (): Extract<PortalNote, { note: 'sessions' }>['live'] | undefined =>
    bench.notes.filter((n): n is Extract<PortalNote, { note: 'sessions' }> => n.note === 'sessions').at(-1)?.live

  test('the status and the notes say the device is live, since its oldest session; a watching session says `watching`', async () => {
    const t0 = Date.now()
    const a = await bench.connect()
    const b = await bench.connect()
    await until(() => bench.house.status().sessions >= 2 || undefined, 5_000, 'two sessions')
    const st = bench.house.status()
    assert.equal(st.live.length, 1, 'one device, however many sessions')
    assert.equal(st.live[0]!.deviceId, id)
    const since = Date.parse(st.live[0]!.since)
    assert.ok(since >= t0 && since <= Date.now(), 'since the oldest live session: opened after t0, before now')
    assert.equal(st.live[0]!.doing, undefined)
    assert.deepEqual(Object.keys(st.live[0]!).sort(), ['deviceId', 'since'], 'nothing else of the session')
    assert.equal((await b.request(OP.watch)).status, RES_STATUS.ok)
    assert.equal(bench.house.status().live[0]!.doing, 'watching')
    assert.equal(lastLive()?.[0]?.doing, 'watching', 'the change of what it does is noted too')
    assert.ok((LIVE_DOING as readonly string[]).includes('watching'))
    a.leg.close()
    b.leg.close()
    await until(() => bench.house.status().sessions === 0 || undefined, 5_000, 'both gone')
    assert.deepEqual(bench.house.status().live, [])
    assert.deepEqual(lastLive(), [])
  })

  test('endSessions closes every live session of the device with CLOSE(0x01), leaves a line each, and the device comes back', async () => {
    const a = await bench.connect()
    const b = await bench.connect()
    await until(() => bench.house.status().sessions === 2 || undefined, 5_000, 'two sessions')
    const before = bench.audits().length
    assert.deepEqual(await bench.house.endSessions(id), { deviceId: id, ended: 2 })
    await until(() => (a.closed && b.closed) || undefined, 3_000, 'both closed by the house')
    assert.deepEqual([a.closed, b.closed], [{ by: 'peer', code: 0x01 }, { by: 'peer', code: 0x01 }])
    assert.deepEqual(bench.house.status().live, [])
    const lines = bench.audits().slice(before)
    assert.deepEqual(lines.map((l) => [l.act, l.result, l.deviceId]), [['session.end', 'closed by the house', id], ['session.end', 'closed by the house', id]])
    // Not revoked, not denied: the same device connects again and is served.
    const again: DeviceSession = await bench.connect()
    assert.equal((await again.request(OP.info)).status, RES_STATUS.ok)
    await until(() => bench.house.status().live.length === 1 || undefined, 3_000, 'live again')
    assert.deepEqual(await bench.house.endSessions(id), { deviceId: id, ended: 1 })
    assert.deepEqual(await bench.house.endSessions(id), { deviceId: id, ended: 0 }, 'nothing live: nothing to end')
  })

  test('a device the house does not know is refused', async () => {
    await assert.rejects(bench.house.endSessions('00'.repeat(16)), (e: unknown) => e instanceof PortalError && e.code === 'not-found')
  })
})

describe('a paired device that proves itself always gets its session', () => {
  let offsetMs = 0
  let bench: HouseBench
  const start = async (limits?: Partial<Limits>): Promise<void> => {
    bench = await startHouseBench({ now: () => Date.now() + offsetMs, ...(limits ? { limits } : {}) })
    await bench.house.endSessions(toHex(bench.device.result!.deviceId))
    await until(() => bench.house.status().sessions === 0 || undefined, 5_000, 'the pairing session gone')
  }
  afterEach(async () => { await bench.stop() })
  const open = (...all: DeviceSession[]): boolean[] => all.map((s) => s.closed === undefined)
  const closed = (s: DeviceSession): Promise<unknown> => until(() => s.closed, 5_000, 'the session that yields')
  /** The connection fell without a word: the page writes nothing more, and the relay does not know yet. */
  const silence = (s: DeviceSession): void => { s.leg.send = () => {} }
  const IDLE = { by: 'peer', code: CLOSE.idle }

  test('it drops and comes back 10 times in a row, its dead sessions still there: a session each time, three at most, no H_DENY', async () => {
    await start() // the limits of the portal
    const all: DeviceSession[] = []
    for (let i = 0; i < 10; i++) {
      const s = await bench.connect()
      assert.equal((await s.request(OP.info)).status, RES_STATUS.ok, `session ${i + 1}`)
      silence(s)
      all.push(s)
      await until(() => bench.house.status().sessions <= LIMITS.sessionsPerDevice || undefined, 5_000, 'three at most')
    }
    for (const s of all.slice(0, 7)) await closed(s)
    assert.deepEqual(all.slice(0, 7).map((s) => s.closed), Array(7).fill(IDLE), 'the code after which a page does not dial again by itself')
    assert.deepEqual(open(...all.slice(7)), [true, true, true])
    const denies = bench.relay.spy.filter((x) => x.dir === 'from-house').filter((x) => { try { return decodeOuter('house', 'end', x.bytes).type === 'H_DENY' } catch { return false } })
    assert.equal(denies.length, 0)
  })

  test('which one yields: a silent one, then a hidden one, then the one with the oldest request', async () => {
    await start()
    const a = await bench.connect(), b = await bench.connect(), c = await bench.connect()
    silence(b)
    offsetMs += HB_INTERVAL_MS + 5_000
    for (const s of [a, c]) assert.equal((await s.request(OP.info)).status, RES_STATUS.ok)
    const d = await bench.connect()
    assert.deepEqual(await closed(b), IDLE)
    assert.deepEqual(open(a, c, d), [true, true, true])
    assert.equal((await d.request(OP.visible, { visible: false })).status, RES_STATUS.ok)
    const e = await bench.connect()
    assert.deepEqual(await closed(d), IDLE, 'hidden, though its request is the newest')
    assert.equal((await a.request(OP.info)).status, RES_STATUS.ok)
    const f = await bench.connect()
    assert.deepEqual(await closed(c), IDLE)
    assert.deepEqual(open(a, e, f), [true, true, true])
  })

  test('at the ceiling of the house: the device that holds the most yields, never a device\'s only session; a silent one goes first', async () => {
    await start({ sessionsMax: 3 })
    const tv = await bench.pair('TV')
    await bench.house.endSessions(toHex(tv.device.result!.deviceId))
    const a1 = await bench.connect(), a2 = await bench.connect(), t1 = await bench.connect(tv.device)
    const t2 = await bench.connect(tv.device)
    assert.deepEqual(await closed(a1), IDLE)
    assert.deepEqual(open(a2, t1, t2), [true, true, true])
    silence(a2)
    offsetMs += HB_INTERVAL_MS + 5_000
    for (const s of [t1, t2]) assert.equal((await s.request(OP.info)).status, RES_STATUS.ok)
    const t3 = await bench.connect(tv.device)
    assert.deepEqual(await closed(a2), IDLE, 'silent, though it is the only one of its device')
    assert.deepEqual(open(t1, t2, t3), [true, true, true])
  })

  test('at the ceiling of the house, one live session per device: none can yield, and the new one is closed as before', async () => {
    await start({ sessionsMax: 2 })
    const tv = await bench.pair('TV')
    await bench.house.endSessions(toHex(tv.device.result!.deviceId))
    const a = await bench.connect(), t = await bench.connect(tv.device)
    const over = await bench.connect()
    assert.deepEqual(await closed(over), { by: 'peer', code: CLOSE.limit })
    assert.deepEqual(open(a, t), [true, true])
  })
})
