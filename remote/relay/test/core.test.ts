// Relay core (fio-spec 5, passo 1.2), with no socket: admission, routing between houses and devices, the limits
// and the shutdown. Negative tests of spec 9.2 are named with their number; the socket-level ones (timing, ws
// options, real backpressure) are in wire.timing.test.ts.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { CLOCK_SKEW_S, DENY_MAX, encodeOuter, randomBytes, toHex, type OuterFrame } from '../../../src/remote/index.ts'
import { RelayCore, type Clock, type Peer, type Timers } from '../src/core.ts'
import { RELAY_LIMITS, type RelayLimits } from '../src/limits.ts'
import { benchLimits, FRAMES_PER_SECOND_MEASURED, framesPerSecond } from '../bench/limits.ts'
import {
  data, deviceAdmit, dPair, FakeConn, houseAuth, makeDevice, makeHome, routeData, sleep, until, type Device, type Home,
} from './fixtures.ts'

const AUD = 'relay.test:8443'
type Frame<T extends OuterFrame['type']> = Extract<OuterFrame, { type: T }>

function relay(limits: Partial<RelayLimits> = {}): { core: RelayCore; logs: string[] } {
  const logs: string[] = []
  // The uniform refusal goes at arrival + failDelayMs even for a verdict not ready yet: on a busy machine the real
  // signatures of a valid D_ADMIT can take tens of milliseconds, so the margin is a few times that.
  const core = new RelayCore({ aud: AUD, limits: { failDelayMs: 150, ...limits }, log: (e, f) => logs.push(JSON.stringify({ e, ...f })) })
  return { core, logs }
}

let ipSeq = 0
const nextIp = (): string => `10.0.${(++ipSeq >> 8) & 255}.${ipSeq & 255}`

/** `contesting`: the live house of the same key, which gets LINK_PING while this one waits for no verdict. */
async function house(core: RelayCore, h: Home, contesting?: FakeConn): Promise<{ conn: FakeConn; peer: Peer }> {
  const conn = new FakeConn()
  const peer = core.attach(conn, 'house', nextIp())!
  const ch = conn.frames('house')[0]!
  assert.equal(ch.type, 'R_CHALLENGE')
  core.message(peer, await houseAuth(h, (ch as Frame<'R_CHALLENGE'>).r, AUD), true)
  if (contesting) await until(() => contesting.last('house')?.type === 'LINK_PING', 3000, 'LINK_PING to the live house')
  else await until(() => conn.sent.length >= 2, 3000, 'house verdict')
  return { conn, peer }
}

async function device(core: RelayCore, d: Device, o: { ip?: string } = {}): Promise<{ conn: FakeConn; peer: Peer; reply: string }> {
  const conn = new FakeConn()
  const peer = core.attach(conn, 'device', o.ip ?? nextIp())!
  const hello = conn.frames('device')[0] as Frame<'R_HELLO'>
  assert.equal(hello.type, 'R_HELLO')
  core.message(peer, await deviceAdmit(d, hello.nR, AUD), true)
  await until(() => conn.sent.length >= 2, 3000, 'device verdict')
  return { conn, peer, reply: conn.frames('device')[1]!.type }
}

const routeOpens = (conn: FakeConn): Frame<'ROUTE_OPEN'>[] =>
  conn.frames('house').filter((f): f is Frame<'ROUTE_OPEN'> => f.type === 'ROUTE_OPEN')

describe('relay core: admission', () => {
  test('a house proves its key; a device with a ticket of that house gets R_OK and a route', async () => {
    const { core } = relay()
    const h = await makeHome()
    const hs = await house(core, h)
    assert.equal(hs.conn.last('house')?.type, 'R_AUTH_OK')
    const d = await makeDevice(h, AUD)
    const dv = await device(core, d)
    assert.equal(dv.reply, 'R_OK')
    const open = routeOpens(hs.conn)
    assert.equal(open.length, 1)
    assert.equal(open[0]!.kind, 0x01)
    assert.equal(toHex(open[0]!.hint), toHex(d.ticketId), 'the hint of an admission route is the ticketId')
    assert.deepEqual({ houses: core.stats().houses, routes: core.stats().routes }, { houses: 1, routes: 1 })
    core.shutdown()
  })

  test('a house whose H_AUTH does not verify gets the constant R_AUTH_FAIL and a close 1000', async () => {
    const { core } = relay()
    const h = await makeHome()
    const conn = new FakeConn()
    const peer = core.attach(conn, 'house', nextIp())!
    core.message(peer, await houseAuth(h, randomBytes(32), AUD), true) // the answer to another challenge
    await until(() => conn.closedWith !== undefined)
    assert.deepEqual(conn.last('house'), { type: 'R_AUTH_FAIL', code: 0 })
    assert.equal(conn.closedWith, 1000)
    assert.equal(core.stats().houses, 0)
    core.shutdown()
  })

  test('28: D_ADMIT with no proof, a proof of another key, or the n_R of another socket: R_FAIL and close 1000', async () => {
    const { core } = relay()
    const h = await makeHome()
    await house(core, h)
    const d = await makeDevice(h, AUD)
    const other = await makeDevice(h, AUD)
    const cases: [string, (nR: Uint8Array) => Promise<Uint8Array>][] = [
      ['no proof', async nR => { const b = await deviceAdmit(d, nR, AUD); b.fill(0, b.length - 64); return b }],
      ['proof by another key', async nR => {
        const b = await deviceAdmit(other, nR, AUD)
        const mine = await deviceAdmit(d, nR, AUD)
        return Uint8Array.from([...mine.subarray(0, mine.length - 64), ...b.subarray(b.length - 64)])
      }],
      ['n_R of another socket', async () => deviceAdmit(d, randomBytes(32), AUD)],
    ]
    for (const [name, build] of cases) {
      const conn = new FakeConn()
      const peer = core.attach(conn, 'device', nextIp())!
      const hello = conn.frames('device')[0] as Frame<'R_HELLO'>
      core.message(peer, await build(hello.nR), true)
      await until(() => conn.closedWith !== undefined, 3000, name)
      assert.deepEqual(conn.types('device'), ['R_HELLO', 'R_FAIL'], name)
      assert.equal(conn.closedWith, 1000, name)
    }
    assert.equal(core.stats().routes, 0)
    core.shutdown()
  })

  test('before admission only one D_ADMIT or D_PAIR: text, oversize, a DATA or a second frame closes', async () => {
    const { core } = relay({ failDelayMs: 200 })
    const h = await makeHome()
    await house(core, h)
    const d = await makeDevice(h, AUD)
    const open = (): { conn: FakeConn; peer: Peer; nR: Uint8Array } => {
      const conn = new FakeConn()
      const peer = core.attach(conn, 'device', nextIp())!
      return { conn, peer, nR: (conn.frames('device')[0] as Frame<'R_HELLO'>).nR }
    }
    const a = open(); core.message(a.peer, new Uint8Array([1, 3, ...randomBytes(16)]), false)
    assert.equal(a.conn.closedWith, 1003, 'a text frame closes')
    const b = open(); core.message(b.peer, new Uint8Array(4097), true)
    assert.equal(b.conn.closedWith, 1009, 'above MAX_PRE_AUTH')
    const c = open(); core.message(c.peer, data(randomBytes(10)), true)
    assert.equal(c.conn.closedWith, 1008, 'DATA before admission')
    const e = open()
    core.message(e.peer, await deviceAdmit(d, e.nR, AUD), true)
    core.message(e.peer, data(randomBytes(10)), true)
    assert.equal(e.conn.closedWith, 1008, 'anything after the one D_ADMIT, before the verdict')
    await sleep(250)
    assert.deepEqual(e.conn.types('device'), ['R_HELLO'], 'no verdict reaches a dropped socket')
    const hc = new FakeConn()
    const hp = core.attach(hc, 'house', nextIp())!
    core.message(hp, encodeOuter({ type: 'LINK_PING', echo: randomBytes(8) }), true)
    assert.equal(hc.closedWith, 1008, 'a house frame other than H_AUTH before authentication')
    core.shutdown()
  })

  test('33 (core): no request within the auth deadline closes; the default deadline is AUTH_DEADLINE', async () => {
    assert.equal(RELAY_LIMITS.authDeadlineMs, 10_000)
    const { core } = relay({ authDeadlineMs: 60 })
    const dc = new FakeConn(); core.attach(dc, 'device', nextIp())
    const hc = new FakeConn(); core.attach(hc, 'house', nextIp())
    await until(() => dc.closedWith !== undefined && hc.closedWith !== undefined, 2000)
    assert.equal(dc.closedWith, 1008)
    assert.equal(core.stats().peers, 0)
    core.shutdown()
  })
})

describe('relay core: routing and isolation', () => {
  test('two houses, two devices: each DATA reaches only its own house, each ROUTE_DATA only its own device', async () => {
    const { core } = relay()
    const [hA, hB] = [await makeHome(), await makeHome()]
    const A = await house(core, hA)
    const B = await house(core, hB)
    const dA = await device(core, await makeDevice(hA, AUD))
    const dB = await device(core, await makeDevice(hB, AUD))
    assert.equal(dA.reply, 'R_OK')
    assert.equal(dB.reply, 'R_OK')
    const rA = routeOpens(A.conn)[0]!.routeId
    const rB = routeOpens(B.conn)[0]!.routeId
    core.message(dA.peer, data(Uint8Array.of(0x20, 0xaa)), true)
    core.message(dB.peer, data(Uint8Array.of(0x20, 0xbb)), true)
    assert.deepEqual(A.conn.last('house'), { type: 'ROUTE_DATA', routeId: rA, inner: Uint8Array.of(0x20, 0xaa) })
    assert.deepEqual(B.conn.last('house'), { type: 'ROUTE_DATA', routeId: rB, inner: Uint8Array.of(0x20, 0xbb) })
    core.message(A.peer, routeData(rA, Uint8Array.of(0x20, 0x01)), true)
    core.message(B.peer, routeData(rB, Uint8Array.of(0x20, 0x02)), true)
    assert.deepEqual(dA.conn.last('device'), { type: 'DATA', inner: Uint8Array.of(0x20, 0x01) })
    assert.deepEqual(dB.conn.last('device'), { type: 'DATA', inner: Uint8Array.of(0x20, 0x02) })
    assert.equal(dA.conn.types('device').filter(t => t === 'DATA').length, 1)
    assert.equal(dB.conn.types('device').filter(t => t === 'DATA').length, 1)
    core.shutdown()
  })

  test('30: ROUTE_DATA or ROUTE_CLOSE to a routeId of another house is dropped and counted; three close that house', async () => {
    const { core, logs } = relay()
    const [hA, hB] = [await makeHome(), await makeHome()]
    const A = await house(core, hA)
    const B = await house(core, hB)
    const dA = await device(core, await makeDevice(hA, AUD))
    const rA = routeOpens(A.conn)[0]!.routeId
    // House B has no routes, so a guess at A's routeId (both start at 1) is exactly the IDOR of M-2.
    core.message(B.peer, routeData(rA, Uint8Array.of(0x20, 0x66)), true)
    core.message(B.peer, encodeOuter({ type: 'ROUTE_CLOSE', routeId: rA }), true)
    assert.equal(B.conn.closedWith, undefined, 'two discards keep the socket')
    core.message(B.peer, routeData(rA + 7, Uint8Array.of(0x20, 0x66)), true)
    assert.equal(B.conn.closedWith, 1008, 'the third closes the house socket')
    assert.deepEqual(dA.conn.types('device'), ['R_HELLO', 'R_OK'], 'nothing of B reached the device of A')
    assert.equal(dA.conn.closedWith, undefined, 'and its route is still open')
    assert.equal(logs.filter(l => l.includes('route.discard')).length, 3)
    assert.equal(core.stats().houses, 1)
    core.shutdown()
  })

  test('the device closing sends ROUTE_CLOSE to its house; ROUTE_CLOSE from the house closes the device with 1000', async () => {
    const { core } = relay()
    const h = await makeHome()
    const H = await house(core, h)
    const d1 = await device(core, await makeDevice(h, AUD))
    const d2 = await device(core, await makeDevice(h, AUD))
    const [r1, r2] = routeOpens(H.conn).map(f => f.routeId)
    assert.notEqual(r1, r2)
    core.closed(d1.peer)
    assert.deepEqual(H.conn.last('house'), { type: 'ROUTE_CLOSE', routeId: r1 })
    core.message(H.peer, encodeOuter({ type: 'ROUTE_CLOSE', routeId: r2! }), true)
    assert.equal(d2.conn.closedWith, 1000)
    assert.equal(core.stats().routes, 0)
    core.shutdown()
  })

  test('the house going down closes its routes and forgets its listen and deny list', async () => {
    const { core } = relay()
    const h = await makeHome()
    const H = await house(core, h)
    const d = await device(core, await makeDevice(h, AUD))
    core.message(H.peer, encodeOuter({ type: 'H_PAIR_LISTEN', ttl: 60, rvs: [randomBytes(16)] }), true)
    assert.equal(core.stats().listens, 1)
    core.closed(H.peer)
    assert.equal(d.conn.closedWith, 1001)
    assert.deepEqual(
      { houses: core.stats().houses, routes: core.stats().routes, listens: core.stats().listens, peers: core.stats().peers },
      { houses: 0, routes: 0, listens: 0, peers: 0 },
    )
    core.shutdown()
  })

  test(`a house has at most ROUTES_PER_HOUSE routes; one more gets the uniform R_FAIL`, async () => {
    const { core } = relay({ routesPerHouse: 3 })
    const h = await makeHome()
    await house(core, h)
    for (let i = 0; i < 3; i++) assert.equal((await device(core, await makeDevice(h, AUD))).reply, 'R_OK')
    const extra = await device(core, await makeDevice(h, AUD))
    assert.equal(extra.reply, 'R_FAIL')
    assert.equal(extra.conn.closedWith, 1000)
    assert.equal(RELAY_LIMITS.routesPerHouse, 32)
    core.shutdown()
  })
})

describe('relay core: queues', () => {
  test('35 (core): a device whose queue is above 1 MiB loses its route at once; the house and the other route stay', async () => {
    const { core } = relay()
    const h = await makeHome()
    const H = await house(core, h)
    const slow = await device(core, await makeDevice(h, AUD))
    const fast = await device(core, await makeDevice(h, AUD))
    const [rSlow, rFast] = routeOpens(H.conn).map(f => f.routeId)
    slow.conn.bufferedBytes = RELAY_LIMITS.routeQueueBytes - 100
    core.message(H.peer, routeData(rSlow!, new Uint8Array(200).fill(0x20)), true)
    assert.equal(slow.conn.closedWith, 'terminate', 'dropped, not queued')
    assert.deepEqual(H.conn.last('house'), { type: 'ROUTE_CLOSE', routeId: rSlow })
    // Frames the house still had in flight to its own dropped route are the race of a closing route, not a probe.
    for (let i = 0; i < 5; i++) core.message(H.peer, routeData(rSlow!, new Uint8Array(200).fill(0x20)), true)
    core.message(H.peer, encodeOuter({ type: 'ROUTE_CLOSE', routeId: rSlow! }), true)
    core.message(H.peer, routeData(rFast!, new Uint8Array(200).fill(0x20)), true)
    assert.equal(fast.conn.last('device')?.type, 'DATA')
    assert.equal(H.conn.closedWith, undefined)
    core.shutdown()
  })

  test('a route that writes into a house queue above 8 MiB is dropped; the relay does not hold its bytes', async () => {
    const { core } = relay()
    const h = await makeHome()
    const H = await house(core, h)
    const d = await device(core, await makeDevice(h, AUD))
    const before = H.conn.sent.length
    H.conn.bufferedBytes = RELAY_LIMITS.houseQueueBytes
    core.message(d.peer, data(new Uint8Array(1000).fill(0x20)), true)
    assert.equal(d.conn.closedWith, 'terminate')
    assert.deepEqual(H.conn.sent.slice(before).map(b => b[1]), [0x32], 'only the ROUTE_CLOSE went to the house')
    assert.equal(H.conn.closedWith, undefined)
    core.shutdown()
  })
})

describe('relay core: deny list and revocation', () => {
  test('37 (core): H_DENY with the ticket of a live route closes it now; the next D_ADMIT of that ticket gets R_FAIL', async () => {
    const { core } = relay()
    const h = await makeHome()
    const H = await house(core, h)
    const d = await makeDevice(h, AUD)
    const live = await device(core, d)
    assert.equal(live.reply, 'R_OK')
    const exp = Math.floor(Date.now() / 1000) + 3600
    core.message(H.peer, encodeOuter({ type: 'H_DENY', entries: [{ ticketId: d.ticketId, exp }], overflow: false }), true)
    assert.equal(live.conn.closedWith, 1000)
    assert.equal(H.conn.last('house')?.type, 'ROUTE_CLOSE')
    const again = await device(core, d)
    assert.equal(again.reply, 'R_FAIL')
    core.shutdown()
  })

  test('51 (relay): H_DENY that would pass DENY_MAX gets R_NOTICE 0x02 and the list stays at its ceiling', async () => {
    const { core } = relay()
    const h = await makeHome()
    const H = await house(core, h)
    const exp = Math.floor(Date.now() / 1000) + 3600
    const batch = (n: number) => Array.from({ length: n }, () => ({ ticketId: randomBytes(16), exp }))
    core.message(H.peer, encodeOuter({ type: 'H_DENY', entries: batch(DENY_MAX), overflow: false }), true)
    assert.notEqual(H.conn.last('house')?.type, 'R_NOTICE')
    core.message(H.peer, encodeOuter({ type: 'H_DENY', entries: batch(1), overflow: false }), true)
    assert.deepEqual(H.conn.last('house'), { type: 'R_NOTICE', code: 0x02 })
    // A frame announcing more than DENY_MAX is recognised by its size, never materialised.
    const n = DENY_MAX + 1
    const big = new Uint8Array(4 + n * 24)
    big.set([0x01, 0x27, n >> 8, n & 255])
    core.message(H.peer, big, true)
    assert.deepEqual(H.conn.last('house'), { type: 'R_NOTICE', code: 0x02 })
    assert.equal(H.conn.closedWith, undefined)
    core.shutdown()
  })
})

describe('relay core: second house with the same key (31)', () => {
  test('the first answers LINK_PING: the second is refused and the first gets R_NOTICE 0x01', async () => {
    const { core } = relay({ secondHousePingMs: 300 })
    const h = await makeHome()
    const first = await house(core, h)
    const second = await house(core, h, first.conn)
    const ping = first.conn.last('house') as Frame<'LINK_PING'>
    assert.equal(ping.type, 'LINK_PING')
    assert.equal(second.conn.types('house').length, 1, 'the second waits')
    core.message(first.peer, encodeOuter({ type: 'LINK_PONG', echo: ping.echo }), true)
    assert.deepEqual(second.conn.last('house'), { type: 'R_AUTH_FAIL', code: 0 })
    assert.equal(second.conn.closedWith, 1000)
    assert.deepEqual(first.conn.last('house'), { type: 'R_NOTICE', code: 0x01 })
    assert.equal(first.conn.closedWith, undefined)
    core.shutdown()
  })

  test('the first does not answer: it is closed and the second takes its place', async () => {
    const { core } = relay({ secondHousePingMs: 100 })
    const h = await makeHome()
    const first = await house(core, h)
    const d = await device(core, await makeDevice(h, AUD))
    const second = await house(core, h, first.conn)
    core.message(first.peer, encodeOuter({ type: 'LINK_PONG', echo: randomBytes(8) }), true) // a wrong echo is no answer
    await until(() => second.conn.sent.length >= 2, 2000)
    assert.equal(first.conn.closedWith, 1001)
    assert.equal(d.conn.closedWith, 1001, 'the routes of the first go with it')
    assert.equal(second.conn.last('house')?.type, 'R_AUTH_OK')
    assert.equal((await device(core, await makeDevice(h, AUD))).reply, 'R_OK', 'devices now reach the second')
    assert.equal(routeOpens(second.conn).length, 1)
    core.shutdown()
  })

  test('the first closes during the contest: the second is accepted at once', async () => {
    const { core } = relay({ secondHousePingMs: 5000 })
    const h = await makeHome()
    const first = await house(core, h)
    const second = await house(core, h, first.conn)
    core.closed(first.peer)
    assert.equal(second.conn.last('house')?.type, 'R_AUTH_OK')
    assert.equal(core.stats().houses, 1)
    core.shutdown()
  })
})

describe('relay core: pairing rendezvous', () => {
  test('H_PAIR_LISTEN answers 0x00; D_PAIR on that rv opens a pairing route; an rv another house holds answers 0x01', async () => {
    const { core } = relay()
    const [hA, hB] = [await makeHome(), await makeHome()]
    const A = await house(core, hA)
    const B = await house(core, hB)
    const rv = randomBytes(16)
    core.message(A.peer, encodeOuter({ type: 'H_PAIR_LISTEN', ttl: 60, rvs: [rv] }), true)
    assert.deepEqual(A.conn.last('house'), { type: 'R_PAIR_STATE', code: 0x00 })
    core.message(B.peer, encodeOuter({ type: 'H_PAIR_LISTEN', ttl: 60, rvs: [randomBytes(16), rv] }), true)
    assert.deepEqual(B.conn.last('house'), { type: 'R_PAIR_STATE', code: 0x01 })
    const conn = new FakeConn()
    const peer = core.attach(conn, 'device', nextIp())!
    core.message(peer, dPair(rv), true)
    assert.deepEqual(conn.types('device'), ['R_HELLO', 'R_OK'])
    const open = routeOpens(A.conn)[0]!
    assert.equal(open.kind, 0x02)
    assert.equal(toHex(open.hint), toHex(rv))
    assert.equal(routeOpens(B.conn).length, 0)
    core.message(A.peer, encodeOuter({ type: 'H_PAIR_CANCEL' }), true)
    assert.equal(core.stats().listens, 0)
    core.shutdown()
  })

  test('a listen expires with R_PAIR_STATE 0x02; the eleventh listen in an hour gets R_NOTICE 0x02', async () => {
    // Room for eleven meeting points a minute from one IP: this test is about the listens of the hour.
    const { core } = relay({ pairMissPerIp: 20 })
    const h = await makeHome()
    const H = await house(core, h)
    core.message(H.peer, encodeOuter({ type: 'H_PAIR_LISTEN', ttl: 1, rvs: [randomBytes(16)] }), true)
    await until(() => H.conn.last('house')?.type === 'R_PAIR_STATE' && (H.conn.last('house') as Frame<'R_PAIR_STATE'>).code === 0x02, 2500)
    assert.equal(core.stats().listens, 0)
    for (let i = 1; i < 10; i++) core.message(H.peer, encodeOuter({ type: 'H_PAIR_LISTEN', ttl: 60, rvs: [randomBytes(16)] }), true)
    assert.equal(core.stats().listens, 1, 'one active listen per house: each new one replaced the previous')
    core.message(H.peer, encodeOuter({ type: 'H_PAIR_LISTEN', ttl: 60, rvs: [randomBytes(16)] }), true)
    assert.deepEqual(H.conn.last('house'), { type: 'R_NOTICE', code: 0x02 })
    core.shutdown()
  })

  test('five D_PAIR with no listen from one IP in a minute: the next D_PAIR of that IP is refused even on a live rv', async () => {
    const { core } = relay()
    const h = await makeHome()
    const H = await house(core, h)
    const rv = randomBytes(16)
    core.message(H.peer, encodeOuter({ type: 'H_PAIR_LISTEN', ttl: 60, rvs: [rv] }), true)
    const ip = nextIp()
    const tryPair = async (r: Uint8Array): Promise<string[]> => {
      const conn = new FakeConn()
      const peer = core.attach(conn, 'device', ip)!
      core.message(peer, dPair(r), true)
      await until(() => conn.sent.length >= 2, 1000)
      return conn.types('device')
    }
    for (let i = 0; i < 5; i++) assert.deepEqual(await tryPair(randomBytes(16)), ['R_HELLO', 'R_FAIL'])
    assert.deepEqual(await tryPair(rv), ['R_HELLO', 'R_FAIL'], 'the limit is a uniform refusal too')
    assert.deepEqual(await (async () => {
      const conn = new FakeConn()
      const peer = core.attach(conn, 'device', nextIp())!
      core.message(peer, dPair(rv), true)
      return conn.types('device')
    })(), ['R_HELLO', 'R_OK'], 'another IP still pairs')
    core.shutdown()
  })
})

describe('relay core: H_PAIR_LISTEN is no oracle of rvs in use (T8-5)', () => {
  test('six H_PAIR_LISTEN on an rv in use from one IP in a minute: the sixth gets R_NOTICE 0x02, and a D_PAIR of that IP is refused', async () => {
    const { core, logs } = relay()
    const A = await house(core, await makeHome())
    const rv = randomBytes(16)
    core.message(A.peer, listen(rv), true)
    const B = await house(core, await makeHome())
    for (let i = 0; i < 5; i++) {
      core.message(B.peer, listen(rv), true)
      assert.deepEqual(B.conn.last('house'), { type: 'R_PAIR_STATE', code: 0x01 }, `guess ${i + 1}`)
    }
    core.message(B.peer, listen(rv), true)
    assert.deepEqual(B.conn.last('house'), { type: 'R_NOTICE', code: 0x02 }, 'the sixth: the budget of guesses is spent')
    core.message(B.peer, listen(randomBytes(16)), true)
    assert.deepEqual(B.conn.last('house'), { type: 'R_NOTICE', code: 0x02 }, 'for any rv: the refusal tells nothing')
    const conn = new FakeConn()
    core.message(core.attach(conn, 'device', B.peer.ip)!, dPair(rv), true)
    await until(() => conn.sent.length >= 2, 1000)
    assert.deepEqual(conn.types('device'), ['R_HELLO', 'R_FAIL'], 'a D_PAIR of that IP, even on the live rv')
    assert.ok(logs.some(l => l.includes('"pair.rv-in-use"')))
    core.shutdown()
  })

  test('each rv in use spends a listen of the account', async () => {
    const { core } = relay({ listensPerHour: 2 })
    const A = await house(core, await makeHome())
    const rv = randomBytes(16)
    core.message(A.peer, listen(rv), true)
    const B = await house(core, await makeHome())
    core.message(B.peer, listen(rv), true)
    core.message(B.peer, listen(rv), true)
    core.message(B.peer, listen(randomBytes(16)), true)
    assert.deepEqual(B.conn.last('house'), { type: 'R_NOTICE', code: 0x02 }, 'two guesses spent the two listens of the hour')
    core.shutdown()
  })
})

describe('relay core: every meeting point tried counts, per key and per /48 (T8R-6)', () => {
  test('listens that collide with nothing still count: the sixth of a minute from one IP gets R_NOTICE 0x02', async () => {
    const { core } = relay()
    const H = await house(core, await makeHome())
    for (let i = 0; i < 5; i++) {
      core.message(H.peer, listen(), true)
      assert.deepEqual(H.conn.last('house'), { type: 'R_PAIR_STATE', code: 0x00 }, `listen ${i + 1}`)
    }
    core.message(H.peer, listen(), true)
    assert.deepEqual(H.conn.last('house'), { type: 'R_NOTICE', code: 0x02 }, 'a fresh account would buy nothing: the IP pays')
    core.shutdown()
  })

  test('a D_PAIR on a live rv counts too; a /48 spreads its keys in vain: past pairMissPer48 it is refused, the /48 next to it is not', async () => {
    const { core } = relay({ pairMissPer48: 8 })
    const A = await house(core, await makeHome())
    const rv = randomBytes(16)
    core.message(A.peer, listen(rv), true)
    const tryPair = async (ip: string, r: Uint8Array = randomBytes(16)): Promise<string[]> => {
      const conn = new FakeConn()
      core.message(core.attach(conn, 'device', ip)!, dPair(r), true)
      await until(() => conn.sent.length >= 2, 1000)
      return conn.types('device')
    }
    // Eight keys of one /48, one guess each: the /48 spent its eight.
    for (let i = 0; i < 8; i++) assert.deepEqual(await tryPair(v6(0xc0, i)), ['R_HELLO', 'R_FAIL'])
    assert.deepEqual(await tryPair(v6(0xc0, 0x99), rv), ['R_HELLO', 'R_FAIL'], 'a fresh /64 of that /48, even on the live rv')
    assert.deepEqual(await tryPair(v6(0xc1, 1), rv), ['R_HELLO', 'R_OK'], 'the /48 next to it pairs')
    // One IP, hits only: live rvs entered five times in a minute (two listens, three entries each) spend the five.
    const ip = nextIp()
    const [r1, r2] = [randomBytes(16), randomBytes(16)]
    core.message(A.peer, listen(r1), true)
    for (let i = 0; i < 3; i++) assert.deepEqual(await tryPair(ip, r1), ['R_HELLO', 'R_OK'], `hit ${i + 1}`)
    core.message(A.peer, listen(r2), true)
    for (let i = 3; i < 5; i++) assert.deepEqual(await tryPair(ip, r2), ['R_HELLO', 'R_OK'], `hit ${i + 1}`)
    assert.deepEqual(await tryPair(ip, r2), ['R_HELLO', 'R_FAIL'], 'the sixth, though it hits')
    assert.equal(RELAY_LIMITS.pairMissPer48, 50)
    core.shutdown()
  })
})

describe('relay core: an rv takes at most three entries (T8-7, spec 3.3 rule 3)', () => {
  test('three D_PAIR on one rv open routes; the fourth discards the listen: the house hears it ended, the device gets the uniform refusal', async () => {
    const { core, logs } = relay()
    const H = await house(core, await makeHome())
    const rv = randomBytes(16)
    core.message(H.peer, listen(rv), true)
    const tryPair = async (): Promise<string[]> => {
      const conn = new FakeConn()
      core.message(core.attach(conn, 'device', nextIp())!, dPair(rv), true)
      await until(() => conn.sent.length >= 2, 1000)
      return conn.types('device')
    }
    for (let i = 0; i < 3; i++) assert.deepEqual(await tryPair(), ['R_HELLO', 'R_OK'], `entry ${i + 1}`)
    assert.equal(routeOpens(H.conn).length, 3)
    assert.deepEqual(await tryPair(), ['R_HELLO', 'R_FAIL'], 'the fourth')
    assert.deepEqual(H.conn.last('house'), { type: 'R_PAIR_STATE', code: 0x02 }, 'the house hears its listen ended')
    assert.equal(routeOpens(H.conn).length, 3, 'no fourth route')
    assert.equal(core.stats().listens, 0)
    assert.equal(core.stats().routes, 3, 'the three routes open stay')
    assert.deepEqual(await tryPair(), ['R_HELLO', 'R_FAIL'], 'the rv is gone')
    assert.ok(logs.some(l => l.includes('"limit.pair-entries"')))
    core.shutdown()
  })
})

describe('relay core: ceilings, idleness and shutdown', () => {
  test('per IP: 20 sockets, 5 pending; the relay as a whole: maxConns', async () => {
    const { core } = relay({ maxConns: 30 })
    const ip = nextIp()
    for (let i = 0; i < 5; i++) assert.ok(core.attach(new FakeConn(), 'device', ip))
    assert.equal(core.canAccept(ip), false, 'a sixth pending socket of the same IP')
    const refused = new FakeConn()
    assert.equal(core.attach(refused, 'device', ip), undefined)
    assert.equal(refused.closedWith, 1008)
    for (let i = 0; i < 25; i++) core.attach(new FakeConn(), 'device', nextIp())
    assert.equal(core.stats().peers, 30)
    assert.equal(core.canAccept(nextIp()), true, 'a full maxConns makes room at the expense of the key with five (T8R-2)')
    assert.deepEqual([RELAY_LIMITS.connsPerIp, RELAY_LIMITS.pendingPerIp], [20, 5])
    core.shutdown()
    // Thirty keys with one each: nobody holds more than a newcomer, and maxConns refuses.
    const even = relay({ maxConns: 30 })
    for (let i = 0; i < 30; i++) even.core.attach(new FakeConn(), 'device', nextIp())
    assert.equal(even.core.canAccept(nextIp()), false, 'maxConns')
    even.core.shutdown()
  })

  test('a socket with no frame for the idle time closes', async () => {
    const { core } = relay({ idleMs: 120 })
    const h = await makeHome()
    const H = await house(core, h)
    const d = await device(core, await makeDevice(h, AUD))
    await until(() => H.conn.closedWith !== undefined && d.conn.closedWith !== undefined, 2000)
    assert.equal(core.stats().peers, 0)
    assert.equal(RELAY_LIMITS.idleMs, 90_000)
    core.shutdown()
  })

  test('the shared queues stay bounded under a churn of sockets that never send', async () => {
    const { core } = relay()
    for (let i = 0; i < 5000; i++) core.closed(core.attach(new FakeConn(), 'device', nextIp())!)
    assert.ok(core.stats().queued <= 1024 + 2, `queued ${core.stats().queued}`)
    assert.equal(core.stats().ips, 0)
    core.shutdown()
  })

  test('35 (core): shutdown closes every socket and empties every map', async () => {
    const { core } = relay()
    const h = await makeHome()
    const H = await house(core, h)
    const d = await device(core, await makeDevice(h, AUD))
    core.message(H.peer, encodeOuter({ type: 'H_PAIR_LISTEN', ttl: 60, rvs: [randomBytes(16)] }), true)
    core.attach(new FakeConn(), 'device', nextIp())
    core.shutdown()
    assert.deepEqual(core.stats(), {
      peers: 0, houses: 0, routes: 0, listens: 0, ips: 0, rateIps: 0, pending: 0, buffered: 0, queued: 0, peakBuffered: 0, banned: 0,
      accounts: 0, violations: 0, pairFailIps: 0,
    })
    assert.equal(H.conn.closedWith, 1001)
    assert.equal(d.conn.closedWith, 1001)
    assert.equal(core.canAccept(nextIp()), false)
  })
})

// ---------------------------------------------------------------------------------------------------------------
// Per-house limits and bans (RR8). A fake clock: the instants are exact, and the verifications (real crypto) finish
// in real time while the fake clock stands still.
// ---------------------------------------------------------------------------------------------------------------

class FakeTime implements Clock, Timers {
  now = 1_000_000
  /** Moves the wall clock alone, in seconds. */
  wallAheadS = 0
  #seq = 0
  readonly #queue = new Map<number, { at: number; fn: () => void }>()
  mono(): number { return this.now }
  /** Certificates and tickets are signed against the real wall clock. */
  wallS(): number { return Math.floor(Date.now() / 1000) + this.wallAheadS }
  set(fn: () => void, ms: number): unknown {
    const id = ++this.#seq
    this.#queue.set(id, { at: this.now + ms, fn })
    return id
  }
  clear(handle: unknown): void { this.#queue.delete(handle as number) }
  /** Runs every timer due within `ms`, in order, each at its own instant. */
  advance(ms: number): void {
    const end = this.now + ms
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | undefined
      for (const e of this.#queue) if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e
      if (!next) break
      this.#queue.delete(next[0])
      this.now = Math.max(this.now, next[1].at)
      next[1].fn()
    }
    this.now = end
  }
}

/** A FakeConn that keeps the fake instant of every frame and of the close. */
class TimedConn extends FakeConn {
  readonly time: FakeTime
  readonly at: number[] = []
  closedAt: number | undefined
  constructor(time: FakeTime) { super(); this.time = time }
  override send(frame: Uint8Array): void { super.send(frame); this.at.push(this.time.now) }
  override close(code: number): void { this.closedAt ??= this.time.now; super.close(code) }
  override terminate(): void { this.closedAt ??= this.time.now; super.terminate() }
}

const FAIL_MS = 500

function timed(limits: Partial<RelayLimits> = {}): { core: RelayCore; logs: string[]; time: FakeTime } {
  const time = new FakeTime()
  const logs: string[] = []
  const core = new RelayCore({
    aud: AUD, limits: { failDelayMs: FAIL_MS, ...limits }, clock: time, timers: time,
    log: (e, f) => logs.push(JSON.stringify({ e, ...f })),
  })
  return { core, logs, time }
}

/** What one refused attempt saw after its R_HELLO / R_CHALLENGE: bytes, instants from arrival, close and its instant. */
interface Seen { frames: string[]; at: number[]; closed: number | 'terminate' | undefined; closedAt: number | undefined }

/**
 * One pre-auth frame on a fresh socket: waits for the verdict to be logged (real time), then lets the fake clock pass
 * the refusal instant.
 */
async function attempt(
  t: ReturnType<typeof timed>, leg: 'house' | 'device', build: (nonce: Uint8Array) => Promise<Uint8Array> | Uint8Array,
  ip = nextIp(),
): Promise<Seen> {
  const conn = new TimedConn(t.time)
  const peer = t.core.attach(conn, leg, ip)!
  const first = conn.frames(leg)[0]!
  const nonce = first.type === 'R_CHALLENGE' ? first.r : (first as Frame<'R_HELLO'>).nR
  const bytes = await build(nonce)
  const n = t.logs.length
  const t0 = t.time.now
  t.core.message(peer, bytes, true)
  await until(() => t.logs.length > n, 3000, 'the verdict')
  t.time.advance(FAIL_MS + 100)
  return {
    frames: conn.sent.slice(1).map(toHex), at: conn.at.slice(1).map(x => x - t0),
    closed: conn.closedWith, closedAt: conn.closedAt === undefined ? undefined : conn.closedAt - t0,
  }
}

const listen = (rv: Uint8Array = randomBytes(16)): Uint8Array =>
  encodeOuter({ type: 'H_PAIR_LISTEN', ttl: 60, rvs: [Uint8Array.from(rv)] })
const denyOne = (ticketId: Uint8Array = randomBytes(16)): Uint8Array =>
  encodeOuter({ type: 'H_DENY', entries: [{ ticketId: Uint8Array.from(ticketId), exp: Math.floor(Date.now() / 1000) + 3600 }], overflow: false })
const notices = (conn: FakeConn): number => conn.types('house').filter(t => t === 'R_NOTICE').length

describe('relay core: per-house accounts survive reconnecting', () => {
  test('listens of the hour and discards persist after the house goes down and comes back', async () => {
    const { core } = relay({ pairMissPerIp: 20 })
    const h = await makeHome()
    let H = await house(core, h)
    for (let i = 0; i < 10; i++) core.message(H.peer, listen(), true)
    assert.deepEqual(H.conn.last('house'), { type: 'R_PAIR_STATE', code: 0x00 })
    core.closed(H.peer)
    H = await house(core, h)
    core.message(H.peer, listen(), true)
    assert.deepEqual(H.conn.last('house'), { type: 'R_NOTICE', code: 0x02 }, 'the eleventh listen of the hour, on a new socket')

    core.message(H.peer, routeData(99, Uint8Array.of(0x20, 0x66)), true)
    core.message(H.peer, routeData(98, Uint8Array.of(0x20, 0x66)), true)
    assert.equal(H.conn.closedWith, undefined)
    core.closed(H.peer)
    H = await house(core, h)
    core.message(H.peer, routeData(97, Uint8Array.of(0x20, 0x66)), true)
    assert.equal(H.conn.closedWith, 1008, 'the third discard closes, though it is the first of this socket')
    assert.equal(core.stats().violations, 1, 'and the ceiling is a violation')
    assert.equal(core.stats().accounts, 1)
    core.shutdown()
  })

  test('the account table keeps its ceiling, drops the oldest offline account first, and forgets after the TTL', async () => {
    const t = timed({ maxAccounts: 2, accountTtlMs: 5_000, pairMissPerIp: 20 })
    const { core } = t
    const [A, B, C] = [await makeHome(), await makeHome(), await makeHome()]
    let a = await house(core, A)
    for (let i = 0; i < 10; i++) core.message(a.peer, listen(), true)
    const b = await house(core, B)
    core.closed(b.peer)
    const c = await house(core, C)
    assert.equal(core.stats().accounts, 2, 'C came in by dropping B (offline), not A (online)')
    core.closed(a.peer)
    a = await house(core, A)
    core.message(a.peer, listen(), true)
    assert.deepEqual(a.conn.last('house'), { type: 'R_NOTICE', code: 0x02 }, 'A kept its account')

    core.closed(a.peer)
    t.time.advance(16_000) // past the TTL and at least one sweep
    assert.equal(core.stats().accounts, 1, 'A, offline, is forgotten; C, online, is kept')
    a = await house(core, A)
    core.message(a.peer, listen(), true)
    assert.deepEqual(a.conn.last('house'), { type: 'R_PAIR_STATE', code: 0x00 }, 'a forgotten account starts again')
    assert.ok(core.stats().accounts <= 2)
    assert.equal(c.conn.closedWith, undefined)
    core.shutdown()
  })
})

describe('relay core: pair failures count against the device IP, never the house (E-16)', () => {
  const P2 = (): Uint8Array => Uint8Array.of(0x12, ...randomBytes(162))
  const P4 = (): Uint8Array => Uint8Array.of(0x14, ...randomBytes(80))
  const HS_FAIL = (): Uint8Array => Uint8Array.of(0x0f)

  test('routes that end before a P4 lock that IP out of D_PAIR for the window; another IP of the same house pairs; a route that saw P4 does not count', async () => {
    assert.deepEqual([RELAY_LIMITS.pairFailPerIp, RELAY_LIMITS.pairFailWindowMs], [10, 3_600_000])
    // The house listens on a fresh rv for every pairing: room for that many meeting points from its IP.
    const t = timed({ pairFailPerIp: 3, pairFailWindowMs: 60_000, listensPerHour: 1_000, pairMissPerIp: 1_000 })
    const { core, time } = t
    const h = await makeHome()
    const H = await house(core, h)
    /** One D_PAIR from `ip` on a fresh live rv: the device socket and, when the relay opened one, the routeId. */
    const pair = (ip: string): { conn: FakeConn; peer: Peer; routeId: number | undefined } => {
      const rv = randomBytes(16)
      core.message(H.peer, listen(rv), true)
      const before = routeOpens(H.conn).length
      const conn = new FakeConn()
      const peer = core.attach(conn, 'device', ip)!
      core.message(peer, dPair(rv), true)
      time.advance(FAIL_MS + 100)
      const opens = routeOpens(H.conn)
      return { conn, peer, routeId: opens.length > before ? opens.at(-1)!.routeId : undefined }
    }
    const fromHouse = (routeId: number, inner: Uint8Array): void => core.message(H.peer, routeData(routeId, inner), true)
    const closeByHouse = (routeId: number): void => core.message(H.peer, encodeOuter({ type: 'ROUTE_CLOSE', routeId }), true)

    // A pairing the house ends before a P3 is not the device's failure (T8-7): a house could open routes on its own rv
    // and close them to lock a shared IP out of pairing. Four of them leave the IP as it was.
    const ipD = nextIp()
    for (let i = 0; i < 4; i++) {
      const d = pair(ipD)
      assert.notEqual(d.routeId, undefined, `house-closed route ${i + 1}`)
      fromHouse(d.routeId!, P2()); fromHouse(d.routeId!, HS_FAIL()); closeByHouse(d.routeId!)
    }
    assert.equal(core.stats().pairFailIps, 0, 'the house closing charges no IP')

    // Ways a pairing dies before the house opened a P3 that do count: the device goes after P2, or after HS_FAIL.
    const ipA = nextIp()
    const a1 = pair(ipA); fromHouse(a1.routeId!, P2()); core.closed(a1.peer)
    const a2 = pair(ipA); fromHouse(a2.routeId!, P2()); fromHouse(a2.routeId!, HS_FAIL()); core.closed(a2.peer)
    const a3 = pair(ipA); fromHouse(a3.routeId!, P2()); core.closed(a3.peer)
    assert.deepEqual([a1.conn.types('device')[1], a2.conn.types('device')[1], a3.conn.types('device')[1]], ['R_OK', 'R_OK', 'R_OK'])
    assert.equal(core.stats().pairFailIps, 1)
    const a4 = pair(ipA)
    assert.equal(a4.routeId, undefined, 'the fourth D_PAIR of that IP opens no route, though the rv is live')
    assert.deepEqual(a4.conn.types('device'), ['R_HELLO', 'R_FAIL'], 'the uniform refusal')
    assert.ok(t.logs.some(l => JSON.parse(l).e === 'limit.pair-fail'))

    // Another IP pairs with the same house at once; the house is untouched: no close, no notice, no violation.
    const b = pair(nextIp())
    assert.deepEqual(b.conn.types('device'), ['R_HELLO', 'R_OK'])
    assert.equal(H.conn.closedWith, undefined)
    assert.equal(notices(H.conn), 0)
    assert.equal(core.stats().violations, 0)

    // A route on which the house sent a P4 opened a P3: whatever ends it after, it never counts.
    const ipC = nextIp()
    for (let i = 0; i < 4; i++) {
      const c = pair(ipC)
      assert.notEqual(c.routeId, undefined, `route ${i + 1} of an IP whose routes all saw a P4`)
      fromHouse(c.routeId!, P2()); fromHouse(c.routeId!, P4())
      if (i % 2) closeByHouse(c.routeId!)
      else core.closed(c.peer)
    }
    assert.equal(core.stats().pairFailIps, 1, 'only ipA')

    // The window ends: ipA pairs again, and its entry is forgotten by the sweep.
    time.advance(60_000 + 20_000) // past the window and a sweep, under idleMs
    assert.equal(core.stats().pairFailIps, 0)
    assert.notEqual(pair(ipA).routeId, undefined)
    core.shutdown()
  })

  test('a house that goes away mid-pairing does not charge the device IP; the table keeps its ceiling', async () => {
    const t = timed({ pairFailPerIp: 1, maxPairFailIps: 2, listensPerHour: 1_000, pairMissPerIp: 1_000 })
    const { core, time } = t
    const h = await makeHome()
    let H = await house(core, h)
    const pairOn = (ip: string): { conn: FakeConn; peer: Peer } => {
      const rv = randomBytes(16)
      core.message(H.peer, listen(rv), true)
      const conn = new FakeConn()
      const peer = core.attach(conn, 'device', ip)!
      core.message(peer, dPair(rv), true)
      time.advance(FAIL_MS + 100)
      return { conn, peer }
    }
    const ip = nextIp()
    assert.equal(pairOn(ip).conn.types('device')[1], 'R_OK')
    core.closed(H.peer)
    assert.equal(core.stats().pairFailIps, 0, 'the house went down: not the device failure')
    H = await house(core, h)
    assert.equal(pairOn(ip).conn.types('device')[1], 'R_OK', 'and that IP still pairs')

    // Three IPs fail once each with a ceiling of two: the oldest window is forgotten, the table stays at two.
    for (let i = 0; i < 3; i++) {
      const p = pairOn(nextIp())
      assert.equal(p.conn.types('device')[1], 'R_OK')
      core.closed(p.peer)
    }
    assert.equal(core.stats().pairFailIps, 2)
    assert.ok(t.logs.some(l => JSON.parse(l).e === 'limit.pair-fail-evict'))
    core.shutdown()
  })
})

describe('relay core: a banned house is an offline house', () => {
  test('D_ADMIT, D_PAIR and H_AUTH: the same bytes at the same instant as an unknown house or a wrong signature', async () => {
    const t = timed()
    const { core } = t
    const banned = await makeHome()
    const ghost = await makeHome() // never connects
    const B = await house(core, banned)
    const dB = await makeDevice(banned, AUD)
    const dG = await makeDevice(ghost, AUD)
    const rv = randomBytes(16)
    core.message(B.peer, listen(rv), true)
    core.ban(toHex(banned.houseId))
    assert.equal(B.conn.closedWith, 1008, 'the socket of a house online goes with the ban')
    assert.deepEqual([core.stats().houses, core.stats().listens, core.stats().banned], [0, 0, 1])
    assert.equal(core.isBanned(toHex(banned.houseId)), true)

    const admitBanned = await attempt(t, 'device', nR => deviceAdmit(dB, nR, AUD))
    const admitGhost = await attempt(t, 'device', nR => deviceAdmit(dG, nR, AUD))
    assert.deepEqual(admitBanned, admitGhost)
    assert.deepEqual(admitBanned, { frames: ['0105'], at: [FAIL_MS], closed: 1000, closedAt: FAIL_MS })

    const pairBanned = await attempt(t, 'device', () => dPair(rv))
    const pairNone = await attempt(t, 'device', () => dPair(randomBytes(16)))
    assert.deepEqual(pairBanned, pairNone)
    assert.deepEqual(pairBanned, { frames: ['0105'], at: [FAIL_MS], closed: 1000, closedAt: FAIL_MS })

    const authBanned = await attempt(t, 'house', r => houseAuth(banned, r, AUD))
    const authWrong = await attempt(t, 'house', () => houseAuth(banned, randomBytes(32), AUD))
    assert.deepEqual(authBanned, authWrong)
    assert.deepEqual(authBanned, { frames: [toHex(encodeOuter({ type: 'R_AUTH_FAIL', code: 0 }))], at: [FAIL_MS], closed: 1000, closedAt: FAIL_MS })
    core.shutdown()
  })

  test('ban with a term expires; unban lifts it; setBans swaps the operator list and keeps the automatic bans', async () => {
    const t = timed({ maxOperatorBans: 2, houseDiscards: 1, violationsToBan: 1 })
    const { core, logs } = t
    const [h, o1, o2, rogue] = [await makeHome(), await makeHome(), await makeHome(), await makeHome()]
    const id = toHex(h.houseId)
    let H = await house(core, h)
    core.ban(id, 5_000)
    assert.equal(H.conn.closedWith, 1008)
    t.time.advance(4_999)
    assert.equal(core.isBanned(id), true)
    t.time.advance(2)
    assert.equal(core.isBanned(id), false, 'a ban with a term ends by itself')
    H = await house(core, h)
    assert.equal(H.conn.last('house')?.type, 'R_AUTH_OK')

    core.ban(id)
    assert.equal(H.conn.closedWith, 1008)
    t.time.advance(2 * 3_600_000)
    assert.equal(core.isBanned(id), true, 'with no term, until unban')
    assert.equal(core.unban(id), true)
    assert.equal(core.unban(id), false)
    H = await house(core, h)
    assert.equal(H.conn.last('house')?.type, 'R_AUTH_OK')
    assert.equal((await device(core, await makeDevice(h, AUD))).reply, 'R_OK')

    // An automatic ban: one discard is a violation, one violation a ban (limits of this test).
    const R = await house(core, rogue)
    core.message(R.peer, routeData(77, Uint8Array.of(0x20)), true)
    assert.equal(core.isBanned(toHex(rogue.houseId)), true)

    core.setBans([id, 'not-a-house', toHex(o1.houseId), toHex(o2.houseId)])
    assert.equal(H.conn.closedWith, 1008, 'a house online on the new list goes')
    assert.equal(core.isBanned(toHex(o2.houseId)), false, 'past maxOperatorBans the list is cut')
    assert.ok(logs.some(l => l.includes('"ban.truncated"')))
    assert.equal(core.stats().banned, 3)
    core.setBans([])
    assert.deepEqual([core.isBanned(id), core.isBanned(toHex(rogue.houseId))], [false, true], 'the automatic ban stays')
    assert.equal(core.stats().banned, 1)
    assert.throws(() => core.ban('ABC'), TypeError)
    core.shutdown()
  })
})

describe('relay core: token buckets, violations and the automatic ban', () => {
  test('a burst passes; the house overflow drops the route it wrote to and counts; N violations ban; the ban expires and grows', async () => {
    const t = timed({ routeFramesBurst: 4, routeFramesPerSecond: 1, violationsToBan: 3, banBaseMs: 10_000, banMaxMs: 60_000 })
    const { core, logs } = t
    const h = await makeHome()
    const id = toHex(h.houseId)
    let H = await house(core, h)
    // What the house itself writes (h2d) is what counts against it.
    const flood = async (): Promise<FakeConn> => {
      const d = await device(core, await makeDevice(h, AUD))
      const routeId = routeOpens(H.conn).at(-1)!.routeId
      for (let i = 0; i < 10 && d.conn.closedWith === undefined; i++) core.message(H.peer, routeData(routeId, Uint8Array.of(0x20, i)), true)
      return d.conn
    }
    const first = await flood()
    assert.equal(first.types('device').filter(x => x === 'DATA').length, 4, 'the burst passes')
    assert.equal(first.closedWith, 'terminate', 'the fifth frame drops the route it was for')
    assert.equal(H.conn.closedWith, undefined, 'the house stays')
    assert.equal(core.stats().violations, 1)
    // Within the gap a second overflow sheds traffic but is not counted again.
    await flood()
    assert.equal(core.stats().violations, 1)
    for (let i = 2; i <= 3; i++) { t.time.advance(1_500); await flood() }
    assert.equal(core.stats().violations, 3)
    assert.equal(H.conn.closedWith, 1008, 'three violations ban the house')
    assert.equal(core.isBanned(id), true)
    assert.ok(logs.some(l => l.includes('"ban.auto"') && l.includes('"ms":10000')))

    t.time.advance(10_001)
    assert.equal(core.isBanned(id), false, 'the first ban ends after banBaseMs')
    H = await house(core, h)
    assert.equal(H.conn.last('house')?.type, 'R_AUTH_OK')
    for (let i = 0; i < 3; i++) { t.time.advance(4_000); await flood() }
    assert.equal(core.isBanned(id), true)
    assert.ok(logs.some(l => l.includes('"ban.auto"') && l.includes('"strikes":2') && l.includes('"ms":20000')))
    t.time.advance(10_001)
    assert.equal(core.isBanned(id), true, 'the second ban lasts twice as long')
    t.time.advance(10_000)
    assert.equal(core.isBanned(id), false)
    core.shutdown()
  })

  test('the byte bucket of the house direction drops the target route; the device direction is metered apart', async () => {
    // A route's own d2h bucket is the whole house's here, so the device direction is the house's bucket alone.
    const t = timed({ routeBytesBurst: 1_000, routeBytesPerSecond: 1, deviceFlowPercent: 100 })
    const { core } = t
    const h = await makeHome()
    const H = await house(core, h)
    const d1 = await device(core, await makeDevice(h, AUD))
    const d2 = await device(core, await makeDevice(h, AUD))
    const [r1, r2] = routeOpens(H.conn).map(f => f.routeId)
    core.message(H.peer, routeData(r1!, new Uint8Array(600).fill(0x20)), true)
    assert.equal(d1.conn.last('device')?.type, 'DATA')
    core.message(H.peer, routeData(r2!, new Uint8Array(600).fill(0x20)), true)
    assert.equal(d2.conn.closedWith, 'terminate', 'the route the house wrote to over its budget goes')
    assert.equal(d1.conn.closedWith, undefined)
    core.message(d1.peer, data(new Uint8Array(600).fill(0x20)), true)
    assert.equal(H.conn.last('house')?.type, 'ROUTE_DATA', 'the uplink of the devices has its own budget')
    core.shutdown()
  })

  test('an admitted device that sends 5 000 frames in a burst is never closed: every frame goes in order, its reading pauses and resumes, and it is admitted again at once', async () => {
    const t = timed()
    const { core, logs } = t
    const h = await makeHome()
    const H = await house(core, h)
    const dev = await makeDevice(h, AUD)
    const ip = nextIp()
    const d = await device(core, dev, { ip })
    const N = 5_000
    const bucket = RELAY_LIMITS.routeFramesBurst * RELAY_LIMITS.deviceFlowPercent / 100
    for (let i = 0; i < N; i++) {
      assert.equal(d.conn.paused, i > bucket, `frame ${i}`)
      core.message(d.peer, data(Uint8Array.of(0x20, i >> 8, i & 255)), true)
    }
    const got = H.conn.frames('house').filter((f): f is Frame<'ROUTE_DATA'> => f.type === 'ROUTE_DATA')
    assert.deepEqual(got.map(f => f.inner[1]! << 8 | f.inner[2]!), Array.from({ length: N }, (_, i) => i))
    assert.deepEqual([d.conn.closedWith, d.conn.pauses], [undefined, 1])
    // 3 000 frames of debt at 500 a second: six seconds, and one timer all along.
    t.time.advance(5_900)
    assert.equal(d.conn.paused, true, 'still in debt')
    t.time.advance(300)
    assert.deepEqual([d.conn.paused, d.conn.resumes, d.conn.closedWith], [false, 1, undefined])
    assert.ok(logs.some(l => l.includes('"route.pause"') && l.includes('"scope":"route"')))
    assert.equal((await device(core, dev, { ip })).reply, 'R_OK', 'the same ticket from the same IP')
    assert.equal(core.stats().violations, 0)
    assert.equal(H.conn.closedWith, undefined)
    core.shutdown()
  })

  test('a paused device is not idle while paused, its timer goes with the socket, and a close reaches it', async () => {
    const t = timed({ routeFramesBurst: 4, routeFramesPerSecond: 1, deviceFlowPercent: 50, idleMs: 3_000 })
    const { core } = t
    const h = await makeHome()
    const H = await house(core, h)
    const dev = await makeDevice(h, AUD)
    const [d, gone] = [await device(core, dev), await device(core, await makeDevice(h, AUD))]
    for (let i = 0; i < 7; i++) core.message(d.peer, data(Uint8Array.of(0x20, i)), true) // 5 of debt at 0,5/s: 12 s
    for (let i = 0; i < 7; i++) core.message(gone.peer, data(Uint8Array.of(0x20, i)), true)
    core.closed(gone.peer)
    const ping = (): void => core.message(H.peer, encodeOuter({ type: 'LINK_PING', echo: randomBytes(8) }), true)
    for (let i = 0; i < 9; i++) { t.time.advance(1_000); ping() }
    assert.deepEqual([d.conn.paused, d.conn.closedWith], [true, undefined], 'nine seconds of silence, three times idleMs')
    for (let i = 0; i < 5; i++) { t.time.advance(1_000); ping() }
    assert.deepEqual([d.conn.paused, d.conn.closedWith], [false, undefined])
    assert.deepEqual([gone.conn.pauses, gone.conn.resumes], [1, 0], 'no timer fires for a closed socket')
    for (let i = 0; i < 6; i++) { t.time.advance(1_000); ping() }
    assert.equal(d.conn.closedWith, 1001, 'read again, it is idle as any other')
    const again = await device(core, dev)
    for (let i = 0; i < 7; i++) core.message(again.peer, data(Uint8Array.of(0x20, i)), true)
    assert.equal(again.conn.paused, true)
    core.message(H.peer, denyOne(dev.ticketId), true)
    assert.equal(again.conn.closedWith, 1000, 'a revocation reaches a paused socket')
    core.shutdown()
  })

  test('T8-4, T8R-5: a pair route that overflows is cut; floodsPerIp of them refuse that IP the pairing with that house, never a D_ADMIT', async () => {
    const t = timed({ routeFramesBurst: 4, routeFramesPerSecond: 1, floodsPerIp: 2, pairMissPerIp: 1_000 })
    const { core, logs } = t
    const [h, neighbour] = [await makeHome(), await makeHome()]
    const [H, N] = [await house(core, h), await house(core, neighbour)]
    const ip = nextIp()
    const pair = (on: Peer, from: string): { conn: FakeConn; peer: Peer } => {
      const rv = randomBytes(16)
      core.message(on, listen(rv), true)
      const conn = new FakeConn()
      const peer = core.attach(conn, 'device', from)!
      core.message(peer, dPair(rv), true)
      return { conn, peer }
    }
    for (let i = 0; i < 2; i++) {
      const p = pair(H.peer, ip)
      assert.equal(p.conn.last('device')?.type, 'R_OK')
      for (let k = 0; k < 4 && p.conn.closedWith === undefined; k++) core.message(p.peer, data(Uint8Array.of(0x20, k)), true)
      assert.deepEqual([p.conn.closedWith, p.conn.pauses], ['terminate', 0])
      t.time.advance(5_000)
    }
    const refused = pair(H.peer, ip)
    t.time.advance(FAIL_MS)
    assert.deepEqual([refused.conn.types('device'), refused.conn.closedWith], [['R_HELLO', 'R_FAIL'], 1000], 'the uniform refusal')
    assert.ok(logs.some(l => l.includes('"limit.flood"')))
    assert.equal((await device(core, await makeDevice(h, AUD), { ip })).reply, 'R_OK', 'a paired device behind the same IP enters')
    assert.equal(pair(H.peer, nextIp()).conn.last('device')?.type, 'R_OK', 'another IP pairs')
    assert.equal(pair(N.peer, ip).conn.last('device')?.type, 'R_OK', 'and that IP pairs with another house')
    assert.equal(core.stats().violations, 0)
    assert.equal(RELAY_LIMITS.floodsPerIp, 5)
    core.shutdown()
  })

  test('T8R-3: the house bucket runs dry with several devices: the frame goes, the writer and who spent the most are paused, nobody falls', async () => {
    const t = timed({ routeFramesBurst: 10, routeFramesPerSecond: 1, deviceFlowPercent: 60 })
    const { core, logs } = t
    const h = await makeHome()
    const H = await house(core, h)
    const [a, b, c] = [await device(core, await makeDevice(h, AUD)), await device(core, await makeDevice(h, AUD)), await device(core, await makeDevice(h, AUD))]
    // Each stays inside its own bucket (6 of the house's 10); together they leave the house none.
    for (let i = 0; i < 6; i++) core.message(a.peer, data(Uint8Array.of(0x20, i)), true)
    for (let i = 0; i < 4; i++) core.message(b.peer, data(Uint8Array.of(0x20, i)), true)
    assert.deepEqual([a.conn.paused, b.conn.paused], [false, false])
    core.message(c.peer, data(Uint8Array.of(0x20, 0x99)), true)
    const last = H.conn.last('house') as Frame<'ROUTE_DATA'>
    assert.deepEqual([last.type, last.inner[1]], ['ROUTE_DATA', 0x99], 'the frame in hand goes')
    assert.deepEqual([a.conn.paused, b.conn.paused, c.conn.paused], [true, false, true])
    assert.ok(logs.some(l => l.includes('"scope":"house"')))
    t.time.advance(3_000)
    assert.deepEqual([a.conn.paused, c.conn.paused], [false, false])
    assert.deepEqual([a, b, c, H].map(x => x.conn.closedWith), [undefined, undefined, undefined, undefined])
    assert.equal(core.stats().violations, 0)
    assert.equal(RELAY_LIMITS.deviceFlowPercent, 50)
    core.shutdown()
  })

  test('T8R-3: a pair route that spent the most when the house bucket runs dry is dropped; the admitted writer is paused', async () => {
    const t = timed({ routeFramesBurst: 10, routeFramesPerSecond: 1, deviceFlowPercent: 60 })
    const { core } = t
    const h = await makeHome()
    const H = await house(core, h)
    const d = await device(core, await makeDevice(h, AUD))
    const rv = randomBytes(16)
    core.message(H.peer, listen(rv), true)
    const conn = new FakeConn()
    const stranger = core.attach(conn, 'device', nextIp())!
    core.message(stranger, dPair(rv), true)
    for (let i = 0; i < 6; i++) core.message(stranger, data(Uint8Array.of(0x20, i)), true)
    for (let i = 0; i < 5; i++) core.message(d.peer, data(Uint8Array.of(0x20, i)), true)
    assert.equal(conn.closedWith, 'terminate')
    assert.deepEqual([d.conn.paused, d.conn.closedWith], [true, undefined])
    core.shutdown()
  })

  test('a house slow to read: from half of its ceiling its admitted devices are paused, under a quarter they are read again', async () => {
    const t = timed()
    const { core } = t
    const h = await makeHome()
    const H = await house(core, h)
    const [a, b] = [await device(core, await makeDevice(h, AUD)), await device(core, await makeDevice(h, AUD))]
    const ceiling = Math.min(RELAY_LIMITS.houseQueueBytes, RELAY_LIMITS.houseBufferedBytes)
    const frame = data(Uint8Array.of(0x20, 1))
    H.conn.bufferedBytes = ceiling / 2 - 1
    core.message(a.peer, frame, true)
    assert.equal(a.conn.paused, false)
    H.conn.bufferedBytes = ceiling / 2
    core.message(a.peer, frame, true)
    assert.deepEqual([a.conn.paused, b.conn.paused], [true, true], 'the silent one may be halfway through a big frame')
    const late = await device(core, await makeDevice(h, AUD))
    assert.deepEqual([late.reply, late.conn.paused], ['R_OK', true], 'one that enters now waits too')
    H.conn.bufferedBytes = ceiling / 4
    t.time.advance(1_000)
    assert.equal(a.conn.paused, true, 'not yet under a quarter')
    H.conn.bufferedBytes = ceiling / 4 - 1
    t.time.advance(200)
    assert.deepEqual([a, b, late].map(x => [x.conn.paused, x.conn.closedWith]), [[false, undefined], [false, undefined], [false, undefined]])
    core.shutdown()
  })

  test('B-5: bytes per house per hour and per day, both directions: past them its routes are refused as a limit, no ban', async () => {
    const HOUR = 3_600_000
    const t = timed({ houseBytesPerHour: 3_000, houseBytesPerDay: 5_000, idleMs: 100 * HOUR, accountTtlMs: 100 * HOUR })
    const { core, logs } = t
    const h = await makeHome()
    const H = await house(core, h)
    const dev = await makeDevice(h, AUD)
    const chunk = new Uint8Array(998).fill(0x20) // a DATA of 1 000 bytes, a ROUTE_DATA of 1 004
    let d = await device(core, dev)
    core.message(d.peer, data(chunk), true)
    core.message(H.peer, routeData(routeOpens(H.conn).at(-1)!.routeId, chunk), true)
    assert.equal(d.conn.last('device')?.type, 'DATA', '2 004 bytes of the hour')
    core.message(d.peer, data(chunk), true)
    assert.equal(d.conn.closedWith, 'terminate', 'the frame that passes 3 000 drops its route')
    assert.ok(logs.some(l => l.includes('"limit.house-quota"')))
    const refused = await attempt(t, 'device', nR => deviceAdmit(dev, nR, AUD))
    const offline = await attempt(t, 'device', async nR => deviceAdmit(await makeDevice(await makeHome(), AUD), nR, AUD))
    assert.deepEqual(refused, offline, 'until the hour ends, no route: the refusal of an offline house')
    t.time.advance(HOUR)
    d = await device(core, dev)
    assert.equal(d.reply, 'R_OK', 'a new hour')
    core.message(d.peer, data(chunk), true)
    core.message(d.peer, data(chunk), true)
    core.message(d.peer, data(chunk), true)
    assert.equal(d.conn.closedWith, 'terminate', 'the day: 2 004 + 2 000, and the next passes 5 000')
    t.time.advance(HOUR)
    const dayGone = await attempt(t, 'device', nR => deviceAdmit(dev, nR, AUD))
    assert.deepEqual(dayGone, offline, 'a new hour, the same day: still refused')
    t.time.advance(24 * HOUR)
    assert.equal((await device(core, dev)).reply, 'R_OK', 'a new day')
    assert.equal(H.conn.closedWith, undefined)
    assert.equal(core.stats().violations, 0, 'a quota is a limit, never a violation')
    assert.equal(core.isBanned(toHex(h.houseId)), false)
    assert.deepEqual([RELAY_LIMITS.houseBytesPerHour, RELAY_LIMITS.houseBytesPerDay], [4 * 1024 ** 3, 32 * 1024 ** 3])
    core.shutdown()
  })

  test('H_DENY has its own rhythm: over it the frame is refused whole with R_NOTICE 0x02 and counted', async () => {
    const t = timed({ denyBurst: 2, denyPerMinute: 60 })
    const { core } = t
    const h = await makeHome()
    const H = await house(core, h)
    core.message(H.peer, denyOne(), true)
    core.message(H.peer, denyOne(), true)
    assert.equal(notices(H.conn), 0)
    const d = await makeDevice(h, AUD)
    core.message(H.peer, denyOne(d.ticketId), true)
    assert.deepEqual(H.conn.last('house'), { type: 'R_NOTICE', code: 0x02 })
    assert.equal(core.stats().violations, 1)
    assert.equal((await device(core, d)).reply, 'R_OK', 'the refused H_DENY was not applied')
    t.time.advance(1_000)
    core.message(H.peer, denyOne(), true)
    assert.equal(notices(H.conn), 1, 'a token came back after a second')
    assert.equal(H.conn.closedWith, undefined)
    core.shutdown()
  })

  test('a denial ends at its deadline with no other H_DENY; a revocation with a long exp still refuses then', async () => {
    const t = timed()
    const { core } = t
    const h = await makeHome()
    const H = await house(core, h)
    const [short, revoked] = [await makeDevice(h, AUD), await makeDevice(h, AUD)]
    const now = t.time.wallS()
    const entries = [{ ticketId: short.ticketId, exp: now + 600 }, { ticketId: revoked.ticketId, exp: now + 86_400 }]
    core.message(H.peer, encodeOuter({ type: 'H_DENY', entries, overflow: false }), true)
    const refused = async (d: Device): Promise<string[]> => (await attempt(t, 'device', nR => deviceAdmit(d, nR, AUD))).frames
    assert.deepEqual(await refused(short), ['0105'], 'inside the deadline')
    t.time.wallAheadS = 600 + CLOCK_SKEW_S + 1
    assert.equal((await device(core, short)).reply, 'R_OK')
    assert.deepEqual(await refused(revoked), ['0105'])
    core.shutdown()
  })

  test('control frames over their bucket: LINK_PING gets no answer and the overflow counts', async () => {
    const t = timed({ controlBurst: 3, controlPerSecond: 1 })
    const { core } = t
    const H = await house(core, await makeHome())
    for (let i = 0; i < 5; i++) core.message(H.peer, encodeOuter({ type: 'LINK_PING', echo: randomBytes(8) }), true)
    assert.equal(H.conn.types('house').filter(x => x === 'LINK_PONG').length, 3)
    assert.equal(core.stats().violations, 1)
    core.shutdown()
  })
})

describe('relay core: process-wide ceilings', () => {
  test('above maxBufferedBytes the queue that holds the bytes goes, never the route that writes, and its house is charged', async () => {
    const { core, logs } = relay({ maxBufferedBytes: 5_000 })
    const [hA, hB] = [await makeHome(), await makeHome()]
    const A = await house(core, hA)
    const B = await house(core, hB)
    const holder = await device(core, await makeDevice(hA, AUD))
    const writer = await device(core, await makeDevice(hB, AUD))
    const rA = routeOpens(A.conn)[0]!.routeId
    const rB = routeOpens(B.conn)[0]!.routeId
    holder.conn.bufferedBytes = 4_000
    core.message(A.peer, routeData(rA, new Uint8Array(200).fill(0x20)), true)
    assert.equal(holder.conn.last('device')?.type, 'DATA', '4 000 + 202 fits')
    core.message(B.peer, routeData(rB, new Uint8Array(1_000).fill(0x20)), true)
    assert.equal(writer.conn.last('device')?.type, 'DATA', 'the frame that found the relay full went')
    assert.equal(writer.conn.closedWith, undefined, 'and its route stays')
    assert.equal(holder.conn.closedWith, 'terminate', 'the route holding the bytes went')
    assert.ok(logs.some(l => l.includes('"limit.buffered"')))
    assert.ok(logs.some(l => l.includes('"limit.buffered-shed"') && l.includes('"houses":1') && l.includes('"sockets":1')))
    assert.equal(A.conn.closedWith, undefined, 'only its biggest queue was needed')
    assert.equal(B.conn.closedWith, undefined)
    assert.ok(logs.some(l => l.includes('"route.slow"')), 'a device that does not read goes as a slow route')
    assert.equal(core.stats().violations, 0, 'and its house is not charged: the device held the bytes, not the house')
    core.shutdown()
  })

  test('houseBufferedBytes: the queues of one house together; over it the biggest queue of that house goes, not the writer', async () => {
    const { core, logs } = relay({ houseBufferedBytes: 3_000 })
    const [h, other] = [await makeHome(), await makeHome()]
    const H = await house(core, h)
    const O = await house(core, other)
    const d1 = await device(core, await makeDevice(h, AUD))
    const d2 = await device(core, await makeDevice(h, AUD))
    const od = await device(core, await makeDevice(other, AUD))
    const [r1, r2] = routeOpens(H.conn).map(f => f.routeId)
    d1.conn.bufferedBytes = 2_500
    core.message(H.peer, routeData(r1!, new Uint8Array(200).fill(0x20)), true)
    assert.equal(d1.conn.last('device')?.type, 'DATA', '2 500 + 202 fits')
    core.message(H.peer, routeData(r2!, new Uint8Array(600).fill(0x20)), true)
    assert.equal(d2.conn.last('device')?.type, 'DATA', 'the fast device gets its frame')
    assert.equal(d1.conn.closedWith, 'terminate', 'the slow device, the biggest queue of the house, goes')
    assert.ok(logs.some(l => l.includes('"limit.house-buffered"')))
    // When the biggest queue is the house socket itself (the house does not read), the device writing into it goes,
    // as with a full house queue.
    const d3 = await device(core, await makeDevice(h, AUD))
    H.conn.bufferedBytes = 2_900
    core.message(d3.peer, data(new Uint8Array(600).fill(0x20)), true)
    assert.equal(d3.conn.closedWith, 'terminate')
    assert.equal(d2.conn.closedWith, undefined)
    assert.equal(H.conn.closedWith, undefined)
    const rO = routeOpens(O.conn)[0]!.routeId
    core.message(O.peer, routeData(rO, new Uint8Array(600).fill(0x20)), true)
    assert.equal(od.conn.last('device')?.type, 'DATA', 'another house is not touched')
    assert.equal(core.stats().violations, 0)
    assert.equal(RELAY_LIMITS.houseBufferedBytes, 4 * 1024 * 1024)
    core.shutdown()
  })

  test('above verifiesPerIpPerMinute: the uniform refusal with no check, the same bytes and instant; a minute later it verifies again', async () => {
    const t = timed({ verifiesPerIpPerMinute: 2 })
    const { core, logs } = t
    const h = await makeHome()
    await house(core, h)
    const good = await makeDevice(h, AUD)
    const ip = nextIp()
    assert.equal((await device(core, good, { ip })).reply, 'R_OK')
    assert.equal((await device(core, good, { ip })).reply, 'R_OK')
    const capped = await attempt(t, 'device', nR => deviceAdmit(good, nR, AUD), ip)
    const offline = await attempt(t, 'device', async nR => deviceAdmit(await makeDevice(await makeHome(), AUD), nR, AUD))
    assert.deepEqual(capped, offline, 'a valid ticket over the cap is refused like an offline house')
    assert.ok(logs.some(l => l.includes('"limit.verify"')))
    const cappedHouse = await attempt(t, 'house', async r => houseAuth(await makeHome(), r, AUD), ip)
    const wrongHouse = await attempt(t, 'house', async () => houseAuth(await makeHome(), randomBytes(32), AUD))
    assert.deepEqual(cappedHouse, wrongHouse)
    t.time.advance(60_000)
    assert.equal((await device(core, good, { ip })).reply, 'R_OK', 'a new minute')
    core.shutdown()
  })
})

// ---------------------------------------------------------------------------------------------------------------
// T8-1: a stranger with a /48 (65 536 /64 keys) or thousands of IPv4 addresses must not lock the entrance for everyone.
// ---------------------------------------------------------------------------------------------------------------

/** An IPv6 key as the shell makes it: the /64 `2001:db8:<a>:<b>::/64`, inside the /48 `2001:db8:<a>::/48`. */
const v6 = (a: number, b: number): string => `2001:db8:${a.toString(16)}:${b.toString(16)}::/64`

describe('relay core: the entrance under a stranger with many addresses (T8-1)', () => {
  test('20 001 /64 keys, each with one D_PAIR on no listen: a new IP is still accepted and pairs; the rate table keeps its ceiling', async () => {
    // A short refusal delay: the whole sweep of keys fits in a second of the fake clock, inside every window. The /48s
    // get room for every guess, so that each /64 leaves its counter in the table: this test is about the table.
    const t = timed({ failDelayMs: 1, pairMissPer48: 1_000_000 })
    const { core, logs } = t
    for (let i = 0; i <= 20_000; i++) {
      const peer = core.attach(new FakeConn(), 'device', v6(i >> 8, i & 255))
      assert.ok(peer, `key ${i} accepted`)
      core.message(peer, dPair(randomBytes(16)), true)
      // Forty at a time in flight: under the pending ceiling of one /48, as a careful attacker would be.
      if (i % 40 === 39) t.time.advance(2)
    }
    t.time.advance(2)
    assert.equal(core.stats().pending, 0)
    assert.equal(core.stats().peers, 0)
    assert.equal(core.stats().rateIps, RELAY_LIMITS.maxRateIps, 'the counters stop at their ceiling')
    assert.ok(logs.some(l => l.includes('"limit.rate-evict"')), 'and forget the oldest instead of refusing')
    const H = await house(core, await makeHome())
    const rv = randomBytes(16)
    core.message(H.peer, listen(rv), true)
    for (const ip of [nextIp(), v6(0xffff, 1)]) {
      assert.equal(core.canAccept(ip, 'device'), true, 'a new IP is accepted')
      const conn = new FakeConn()
      const peer = core.attach(conn, 'device', ip)!
      core.message(peer, dPair(rv), true)
      assert.deepEqual(conn.types('device'), ['R_HELLO', 'R_OK'], 'and pairs')
    }
    core.shutdown()
  })

  test('a whole /48 is refused at its own ceilings (pending, sockets, houses), and the /48 next to it enters', async () => {
    const pend = relay()
    for (let i = 0; i < RELAY_LIMITS.pendingPer48; i++) assert.ok(pend.core.attach(new FakeConn(), 'device', v6(0xaa, i)), `/64 ${i}`)
    assert.equal(pend.core.canAccept(v6(0xaa, 0x999), 'device'), false, 'one more /64 of a /48 at its pending ceiling')
    assert.equal(pend.core.attach(new FakeConn(), 'device', v6(0xaa, 0x999)), undefined)
    assert.ok(pend.core.attach(new FakeConn(), 'device', v6(0xab, 0)), 'the /48 next to it')
    assert.deepEqual([RELAY_LIMITS.connsPer48, RELAY_LIMITS.pendingPer48, RELAY_LIMITS.housesPer48], [200, 50, 60])
    pend.core.shutdown()

    // Admitted sockets: pairing routes on a live rv settle at once, with no signature to check.
    const conns = relay({ connsPer48: 6, pairMissPerIp: 20, pairMissPer48: 200 })
    const H = await house(conns.core, await makeHome())
    for (let i = 0; i < 6; i++) {
      // A fresh rv each time: one rv takes three entries (spec 3.3).
      const rv = randomBytes(16)
      conns.core.message(H.peer, listen(rv), true)
      const conn = new FakeConn()
      conns.core.message(conns.core.attach(conn, 'device', v6(0xac, i))!, dPair(rv), true)
      assert.equal(conn.last('device')?.type, 'R_OK')
    }
    assert.equal(conns.core.stats().pending, 0)
    assert.equal(conns.core.canAccept(v6(0xac, 0x77), 'device'), false, 'the /48 holds connsPer48 sockets')
    assert.equal(conns.core.canAccept(v6(0xad, 0), 'device'), true, 'the /48 next to it')
    conns.core.shutdown()

    const houses = relay({ housesPerIp: 2, housesPer48: 3, housesPerIp4: 4 })
    const hc = houses.core
    for (let i = 0; i < 2; i++) assert.ok(hc.attach(new FakeConn(), 'house', v6(0xae, 1)))
    assert.equal(hc.canAccept(v6(0xae, 1), 'house'), false, 'a third house socket of one /64')
    assert.equal(hc.attach(new FakeConn(), 'house', v6(0xae, 1)), undefined)
    assert.ok(hc.attach(new FakeConn(), 'device', v6(0xae, 1)), 'a device of that /64 still enters')
    assert.ok(hc.attach(new FakeConn(), 'house', v6(0xae, 2)), 'the third house socket of the /48')
    assert.equal(hc.canAccept(v6(0xae, 3), 'house'), false, 'a fourth house socket of the /48, from a fresh /64')
    assert.ok(hc.attach(new FakeConn(), 'house', v6(0xaf, 1)), 'the /48 next to it')
    // An IPv4 address is shared by a NAT: it has a larger ceiling of its own (T8R-5).
    const ip = nextIp()
    for (let i = 0; i < 4; i++) assert.ok(hc.attach(new FakeConn(), 'house', ip), `IPv4 house ${i + 1}`)
    assert.equal(hc.canAccept(ip, 'house'), false, 'past housesPerIp4')
    assert.deepEqual([RELAY_LIMITS.housesPerIp, RELAY_LIMITS.housesPerIp4, RELAY_LIMITS.connsPerIp4], [6, 30, 100])
    // Five pending sockets per key still; settled ones are counted against connsPerIp4, not connsPerIp.
    const v4 = relay({ connsPerIp: 2, connsPerIp4: 3 })
    const ip4 = nextIp()
    for (let i = 0; i < 3; i++) assert.ok(v4.core.attach(new FakeConn(), 'device', ip4))
    assert.equal(v4.core.canAccept(ip4, 'device'), false, 'past connsPerIp4')
    v4.core.shutdown()
    hc.shutdown()
  })

  test('the process holds at most maxPending sockets not yet admitted; admitted ones do not count', async () => {
    const { core } = relay({ maxPending: 2 })
    await house(core, await makeHome())
    assert.equal(core.stats().pending, 0, 'the authenticated house left the pending count')
    const first = core.attach(new FakeConn(), 'device', nextIp())!
    assert.ok(core.attach(new FakeConn(), 'device', nextIp()))
    assert.equal(core.canAccept(nextIp(), 'device'), false, 'a third pending socket, from a fresh IP')
    core.closed(first)
    assert.equal(core.canAccept(nextIp(), 'device'), true)
    assert.equal(RELAY_LIMITS.maxPending, RELAY_LIMITS.maxConns / 5)
    core.shutdown()
  })

  test('over the process budget of verifications, or the /48 cap: the uniform refusal with no check, the same bytes and instant', async () => {
    const t = timed({ verifiesPerSecond: 3, verifiesKnownPerSecond: 1 })
    const h = await makeHome()
    await house(t.core, h)
    const good = await makeDevice(h, AUD)
    assert.equal((await device(t.core, good)).reply, 'R_OK')
    assert.equal((await device(t.core, good)).reply, 'R_OK')
    // Three verifications in this instant: the house and two devices. A fourth, from a fresh IP, finds the budget spent
    // and goes in the band of known houses (its house is online and behaved); a fifth finds that band spent too.
    assert.equal((await device(t.core, good)).reply, 'R_OK', 'the band of known houses')
    const capped = await attempt(t, 'device', nR => deviceAdmit(good, nR, AUD))
    const offline = await attempt(t, 'device', async nR => deviceAdmit(await makeDevice(await makeHome(), AUD), nR, AUD))
    assert.deepEqual(capped, offline, 'a valid ticket over the process budget is refused like an offline house')
    assert.ok(t.logs.some(l => l.includes('"limit.verify"') && l.includes('"scope":"process"')))
    t.time.advance(1_000)
    assert.equal((await device(t.core, good)).reply, 'R_OK', 'the budget refills')
    t.core.shutdown()

    const w = timed({ verifiesPer48PerMinute: 2 })
    const h2 = await makeHome()
    await house(w.core, h2)
    const dev = await makeDevice(h2, AUD)
    assert.equal((await device(w.core, dev, { ip: v6(0xb0, 1) })).reply, 'R_OK')
    assert.equal((await device(w.core, dev, { ip: v6(0xb0, 2) })).reply, 'R_OK')
    const cappedWide = await attempt(w, 'device', nR => deviceAdmit(dev, nR, AUD), v6(0xb0, 3))
    const offlineWide = await attempt(w, 'device', async nR => deviceAdmit(await makeDevice(await makeHome(), AUD), nR, AUD), v6(0xb1, 1))
    assert.deepEqual(cappedWide, offlineWide, 'a fresh /64 of a /48 over its cap is refused like an offline house')
    assert.ok(w.logs.some(l => l.includes('"limit.verify"') && l.includes('"scope":"48"')))
    assert.equal((await device(w.core, dev, { ip: v6(0xb1, 2) })).reply, 'R_OK', 'the /48 next to it verifies')
    assert.deepEqual([RELAY_LIMITS.verifiesPer48PerMinute, RELAY_LIMITS.verifiesPerSecond], [600, 1_000])
    w.core.shutdown()
  })
})

// ---------------------------------------------------------------------------------------------------------------
// T8-2: houses that never read hold the relay-wide ceiling. The holders must go, never the honest house that writes.
// ---------------------------------------------------------------------------------------------------------------

/** A socket that never reads: every frame the relay writes to it stays in its queue. */
class StuckConn extends FakeConn {
  override send(frame: Uint8Array): void { super.send(frame); this.bufferedBytes += frame.length }
}

async function stuckHouse(core: RelayCore, h: Home): Promise<{ conn: StuckConn; peer: Peer }> {
  const conn = new StuckConn()
  const peer = core.attach(conn, 'house', nextIp())!
  core.message(peer, await houseAuth(h, (conn.frames('house')[0] as Frame<'R_CHALLENGE'>).r, AUD), true)
  await until(() => conn.sent.length >= 2, 3000, 'house verdict')
  assert.equal(conn.last('house')?.type, 'R_AUTH_OK')
  return { conn, peer }
}

describe('relay core: the relay-wide buffer under houses that never read (T8-2)', () => {
  test('32 houses that never read fill the relay; an honest house relays 1 000 frames and keeps its route; the holders are cut and banned on the fifth', async () => {
    const MAX = 300_000
    // Shed down to 1 %: every holder goes in each overflow, so each attacker is charged once a round.
    const t = timed({ maxBufferedBytes: MAX, bufferedShedPercent: 1 })
    const { core, logs } = t
    const honest = await makeHome()
    const H = await house(core, honest)
    const hd = await device(core, await makeDevice(honest, AUD))
    const hRoute = routeOpens(H.conn)[0]!.routeId
    const homes = await Promise.all(Array.from({ length: 32 }, () => makeHome()))
    const tickets = await Promise.all(homes.map(h => makeDevice(h, AUD)))
    const cuts = new Array<number>(32).fill(0)
    const chunk = new Uint8Array(1_000).fill(0x20)
    const ROUTED = 1_006
    for (let round = 1; round <= 5; round++) {
      // Past violationGapMs, so each round's cut is a violation of its own, and past one sweep, which brings the sum of
      // the honest sockets (as last seen) down to what they hold: none. Otherwise the honest frames would only reuse the
      // share they were last seen with, and never meet the ceiling.
      if (round > 1) t.time.advance(10_100)
      const attackers: { A: { conn: StuckConn; peer: Peer }; d: { conn: FakeConn; peer: Peer } }[] = []
      for (let i = 0; i < 32; i++) {
        const A = await stuckHouse(core, homes[i]!)
        const d = await device(core, tickets[i]!)
        assert.equal(d.reply, 'R_OK')
        attackers.push({ A, d })
      }
      // Each device sends DATA its house never reads, round-robin, up to one frame below the ceiling.
      for (let k = 0; core.stats().buffered + ROUTED <= MAX; k++) core.message(attackers[k % 32]!.d.peer, data(chunk), true)
      assert.ok(attackers.every(a => a.A.conn.closedWith === undefined), 'filling cut nobody')
      assert.ok(attackers.every(a => a.A.conn.bufferedBytes > 8_000), 'every attacker holds its share')
      for (let i = 0; i < 100; i++) {
        core.message(hd.peer, data(chunk), true)
        core.message(H.peer, routeData(hRoute, chunk), true)
      }
      attackers.forEach((a, i) => { if (a.A.conn.closedWith === 'terminate') cuts[i]!++ })    }
    assert.equal(hd.conn.closedWith, undefined, 'the honest route stays')
    assert.equal(H.conn.closedWith, undefined, 'the honest house stays')
    assert.equal(hd.conn.types('device').filter(x => x === 'DATA').length, 500, 'every frame house-to-device went')
    assert.equal(H.conn.types('house').filter(x => x === 'ROUTE_DATA').length, 500, 'every frame device-to-house went')
    assert.deepEqual(cuts, new Array<number>(32).fill(5), 'every holder was cut in every round')
    assert.equal(logs.filter(l => l.includes('"limit.buffered-shed"')).length, 5, 'one shed per overflow')
    assert.equal(core.stats().violations, 160, 'each cut is a violation of the house that held the bytes')
    assert.ok(homes.every(h => core.isBanned(toHex(h.houseId))), 'the fifth bans every holder')
    assert.equal(core.isBanned(toHex(honest.houseId)), false)
    core.shutdown()
  })
})

describe('relay core: a device that does not read cannot get its house banned (T8R-4)', () => {
  test('many fake houses below an honest house with a mute device at the top: after 5 cuts the honest house is not banned', async () => {
    const MAX = 200_000
    // Shed down to 1 % (injected into the core; the environment's range does not apply here), so every holder goes.
    const t = timed({ maxBufferedBytes: MAX, bufferedShedPercent: 1 })
    const { core } = t
    const honest = await makeHome()
    const H = await house(core, honest)
    const live = await device(core, await makeDevice(honest, AUD))
    const liveRoute = routeOpens(H.conn)[0]!.routeId
    const homes = await Promise.all(Array.from({ length: 20 }, () => makeHome()))
    const tickets = await Promise.all(homes.map(x => makeDevice(x, AUD)))
    const muteTicket = await makeDevice(honest, AUD)
    const chunk = new Uint8Array(1_000).fill(0x20)
    for (let round = 1; round <= 5; round++) {
      if (round > 1) t.time.advance(10_100)
      // The stolen device of the honest house stops reading: its route is the biggest queue of the relay.
      const conn = new StuckConn()
      const peer = core.attach(conn, 'device', nextIp())!
      core.message(peer, await deviceAdmit(muteTicket, (conn.frames('device')[0] as Frame<'R_HELLO'>).nR, AUD), true)
      await until(() => conn.sent.length >= 2, 3000, 'mute device admitted')
      const muteRoute = routeOpens(H.conn).at(-1)!.routeId
      for (let i = 0; i < 12; i++) core.message(H.peer, routeData(muteRoute, chunk), true)
      // Fake houses that never read fill the rest, round-robin, each ending below the mute route.
      const fakes: { A: { conn: StuckConn }; d: { peer: Peer } }[] = []
      for (let i = 0; i < 20; i++) fakes.push({ A: await stuckHouse(core, homes[i]!), d: await device(core, tickets[i]!) })
      for (let k = 0; core.stats().buffered + 1_006 <= MAX; k++) core.message(fakes[k % 20]!.d.peer, data(chunk), true)
      assert.ok(fakes.every(f => f.A.conn.closedWith === undefined && f.A.conn.bufferedBytes < conn.bufferedBytes))
      // The honest house writes to its live device: a frame bigger than the room left meets the ceiling.
      for (let i = 0; i < 20; i++) core.message(H.peer, routeData(liveRoute, new Uint8Array(2_000).fill(0x20)), true)
      assert.equal(conn.closedWith, 'terminate', `round ${round}: the mute route was cut`)
    }
    assert.equal(core.isBanned(toHex(honest.houseId)), false, 'the honest house is not banned')
    assert.equal(H.conn.closedWith, undefined)
    assert.equal(live.conn.closedWith, undefined)
    assert.ok(homes.some(x => core.isBanned(toHex(x.houseId))), 'the fake houses that held bytes for themselves are')
    core.shutdown()
  })
})

// ---------------------------------------------------------------------------------------------------------------
// T8R-1: the process-wide ceilings of pending sockets and of verifications are no lever to stop the entrance.
// ---------------------------------------------------------------------------------------------------------------

describe('relay core: the process-wide ceilings are shared, not taken (T8R-1)', () => {
  test('400 keys with 5 silent pending sockets each fill maxPending; an honest house still authenticates', async () => {
    const { core, logs } = relay()
    const silent: FakeConn[] = []
    for (let i = 0; i < 400; i++) {
      for (let k = 0; k < 5; k++) {
        const conn = new FakeConn()
        assert.ok(core.attach(conn, 'device', `10.9.${i >> 8}.${i & 255}`), `key ${i} socket ${k}`)
        silent.push(conn)
      }
    }
    assert.equal(core.stats().pending, RELAY_LIMITS.maxPending)
    assert.equal(core.canAccept('10.9.0.0', 'device'), false, 'a key at the top makes no room for itself')
    const h = await makeHome()
    const H = await house(core, h)
    assert.equal(H.conn.last('house')?.type, 'R_AUTH_OK', 'the honest house is in')
    assert.equal(silent.filter(c => c.closedWith === 1008).length, 1, 'one silent socket made the room')
    assert.ok(silent[0]!.closedWith === 1008, 'the oldest of a key that held the most')
    assert.ok(logs.some(l => l.includes('"limit.pending-evict"')))
    assert.ok(core.stats().pending <= RELAY_LIMITS.maxPending)
    core.shutdown()
  })

  test('T8S-2: with both ceilings full, the work to choose who makes room does not grow with the number of keys', async () => {
    const perUpgrade = (keys: number): number => {
      const { core } = relay({ maxConns: 5 * keys, maxPending: 5 * keys })
      for (let i = 0; i < keys; i++) for (let k = 0; k < 5; k++) core.attach(new FakeConn(), 'device', `10.7.${i >> 8}.${i & 255}`)
      assert.equal(core.stats().peers, 5 * keys)
      const before = core.victimSteps
      for (let i = 0; i < 50; i++) {
        const ip = `10.6.${i >> 8}.${i & 255}`
        const plan = core.plan(ip, 'device')
        assert.ok(plan?.conn, 'a full maxConns names who makes room')
        assert.ok(core.attach(new FakeConn(), 'device', ip, plan))
      }
      const steps = (core.victimSteps - before) / 50
      assert.equal(core.stats().peers, 5 * keys)
      core.shutdown()
      return steps
    }
    const small = perUpgrade(100)
    const large = perUpgrade(4_000)
    assert.equal(large, small, `steps per upgrade: ${small} with 100 keys, ${large} with 4 000`)
    assert.ok(small <= 12, `${small} steps per upgrade`)
  })

  test('T8S-3: with maxConns full, a CGNAT IPv4 with many sockets but under its share is not the first to lose', async () => {
    // Pending sockets stand in for admitted ones: the per-key pending ceilings are opened so that only maxConns binds.
    const { core } = relay({ maxConns: 65, maxPending: 1_000, pendingPerIp: 100, pendingPer48: 1_000 })
    const cgnat: FakeConn[] = []
    for (let i = 0; i < 25; i++) { const c = new FakeConn(); core.attach(c, 'device', '100.64.0.1'); cgnat.push(c) }
    const stranger: FakeConn[] = []
    // Five /64s, each in a /48 of its own, with 8 sockets each: 40 % of connsPerIp, 4 % of connsPer48.
    for (let k = 0; k < 5; k++) for (let i = 0; i < 8; i++) { const c = new FakeConn(); core.attach(c, 'device', v6(0xe0 + k, 1)); stranger.push(c) }
    assert.equal(core.stats().peers, 65)
    for (let i = 0; i < 10; i++) assert.ok(core.attach(new FakeConn(), 'device', nextIp()), `newcomer ${i + 1}`)
    assert.equal(cgnat.filter(c => c.closedWith !== undefined).length, 0, 'the CGNAT holds 25 % of its ceiling: it keeps all 25')
    assert.equal(stranger.filter(c => c.closedWith !== undefined).length, 10, 'the /64s at 40 % of theirs made the room')
    core.shutdown()
  })

  test('T8R-2: maxConns full of fake houses and their devices from one key: a socket from another key takes the place of one of them', async () => {
    const { core, logs } = relay({ maxConns: 12 })
    const ipA = nextIp()
    const fakes = await Promise.all(Array.from({ length: 6 }, () => makeHome()))
    const fakeConns: FakeConn[] = []
    for (const h of fakes) {
      const conn = new FakeConn()
      const peer = core.attach(conn, 'house', ipA)!
      core.message(peer, await houseAuth(h, (conn.frames('house')[0] as Frame<'R_CHALLENGE'>).r, AUD), true)
      await until(() => conn.sent.length >= 2, 3000, 'fake house verdict')
      assert.equal(conn.last('house')?.type, 'R_AUTH_OK')
      fakeConns.push(conn)
    }
    const devConns: FakeConn[] = []
    for (const h of fakes) {
      const d = await device(core, await makeDevice(h, AUD), { ip: ipA })
      assert.equal(d.reply, 'R_OK', `fake device ${devConns.length + 1}`)
      devConns.push(d.conn)
    }
    assert.equal(core.stats().peers, 12)
    assert.equal(core.stats().pending, 0, 'every socket of the attacker is admitted')
    const honest = await makeHome()
    const H = await house(core, honest)
    assert.equal(H.conn.last('house')?.type, 'R_AUTH_OK', 'the honest house is in')
    assert.equal(devConns[0]!.closedWith, 1008, 'the oldest device of the key that held the most made the room')
    assert.ok(fakeConns.every(c => c.closedWith === undefined), 'a device goes before a house')
    assert.ok(logs.some(l => l.includes('"limit.conns-evict"')))
    assert.equal(core.stats().peers, 12)
    core.shutdown()
  })

  test('T8S-1: in the band of known houses one house takes its slice, not everyone else\'s', async () => {
    const t = timed({ verifiesPerSecond: 4, verifiesKnownPerSecond: 10 })
    const [hA, hB] = [await makeHome(), await makeHome()]
    await house(t.core, hA)
    await house(t.core, hB)
    // Two more verifications spend the process budget.
    const bogus = await deviceAdmit(await makeDevice(await makeHome(), AUD), randomBytes(32), AUD)
    for (let i = 0; i < 2; i++) t.core.message(t.core.attach(new FakeConn(), 'device', nextIp())!, bogus, true)
    const devA = await makeDevice(hA, AUD)
    assert.equal((await device(t.core, devA)).reply, 'R_OK', 'house A: one verification in the band (10 % of 10)')
    const second = await attempt(t, 'device', nR => deviceAdmit(devA, nR, AUD))
    const offline = await attempt(t, 'device', async nR => deviceAdmit(await makeDevice(await makeHome(), AUD), nR, AUD))
    assert.deepEqual(second, offline, 'house A has used its slice of this second')
    assert.equal((await device(t.core, await makeDevice(hB, AUD))).reply, 'R_OK', 'house B still has its own')
    assert.equal(RELAY_LIMITS.verifiesKnownPerHousePercent, 10)
    t.core.shutdown()
  })

  test('1 000 keys at the verification ceiling: a house the relay knows still authenticates; an unknown one does not', async () => {
    const t = timed({ verifiesPerSecond: 50, verifiesKnownPerSecond: 5 })
    const { core, logs } = t
    const h = await makeHome()
    const first = await house(core, h)
    core.closed(first.peer)
    // One D_ADMIT, well formed, for a house that is not there; each socket sends it for another nonce.
    const bogus = await deviceAdmit(await makeDevice(await makeHome(), AUD), randomBytes(32), AUD)
    for (let i = 0; i < 1_000; i++) {
      const peer = core.attach(new FakeConn(), 'device', `10.8.${i >> 8}.${i & 255}`)!
      core.message(peer, bogus, true)
    }
    assert.ok(logs.some(l => l.includes('"limit.verify"') && l.includes('"scope":"process"')), 'the budget is spent')
    const again = await house(core, h)
    assert.equal(again.conn.last('house')?.type, 'R_AUTH_OK', 'the known house verified in its band')
    const stranger = await attempt(t, 'house', async r => houseAuth(await makeHome(), r, AUD))
    const wrong = await attempt(t, 'house', async () => houseAuth(await makeHome(), randomBytes(32), AUD))
    assert.deepEqual(stranger, wrong, 'an unknown house gets the uniform R_AUTH_FAIL, as a wrong signature does')
    assert.equal(stranger.frames.length, 1)
    assert.deepEqual([RELAY_LIMITS.verifiesKnownPerSecond, RELAY_LIMITS.verifiesPerIpPerSecondShort, RELAY_LIMITS.verifiesPer48PerSecondShort], [200, 1, 10])
    core.shutdown()
  })
})

describe('relay core: the ramp of the 500 × 20 bench, reduced (RR8, leva 4)', () => {
  test('500 houses, each from its own IPv4, and their devices one IPv4 each, at the bench pace: no ceiling, no eviction, no refusal', async () => {
    // The bench's limits for 500 × 20, as its child gets them; devices cut to 2 per house (the shape of the addresses
    // and of the pace is what the limits see; 20 per house only multiplies the crypto of this test).
    const limits = benchLimits({ nat: 1, ramp: 200 }, 500 * 21)
    assert.deepEqual(limits, { maxConns: 13_125 })
    const t = timed(limits)
    const { core, logs } = t
    const step = 1_000 / 200
    const homes: Home[] = []
    for (let i = 0; i < 500; i++) {
      const h = await makeHome()
      homes.push(h)
      const conn = new FakeConn()
      const peer = core.attach(conn, 'house', `10.0.${(i + 1) >> 8}.${(i + 1) & 255}`)!
      core.message(peer, await houseAuth(h, (conn.frames('house')[0] as Frame<'R_CHALLENGE'>).r, AUD), true)
      await until(() => conn.sent.length >= 2, 5000, `house ${i}`)
      assert.equal(conn.last('house')?.type, 'R_AUTH_OK', `house ${i}`)
      t.time.advance(step)
    }
    let g = 0
    for (const h of homes) {
      for (let k = 0; k < 2; k++, g++) {
        const d = await device(core, await makeDevice(h, AUD), { ip: `11.0.${(g + 1) >> 8}.${(g + 1) & 255}` })
        assert.equal(d.reply, 'R_OK', `device ${g}`)
        t.time.advance(step)
      }
    }
    assert.deepEqual([core.stats().houses, core.stats().routes, core.stats().pending], [500, 1_000, 0])
    const limited = logs.filter(l => /"e":"limit\.|-evict"/.test(l))
    assert.deepEqual(limited, [], 'no ceiling, budget or share was met on the way')
    assert.equal(core.stats().violations, 0)
    assert.ok(framesPerSecond({ houses: 500, devices: 20, rate: 2 }) > 2 * FRAMES_PER_SECOND_MEASURED,
      'the full load at 2 frames/s asks more than twice what one process routed: the ramp dies of CPU, not of a ceiling')
    core.shutdown()
  })
})

describe('relay core: where the refusals come from (T8R-8)', () => {
  test('the prefixes with the most refusals in the period: /24 or /48 and a count, never an address nor a houseId; the period starts again', async () => {
    const t = timed()
    const h = await makeHome()
    const offline = await makeDevice(h, AUD)
    for (const ip of ['198.51.100.1', '198.51.100.2', '198.51.100.3', '203.0.113.5', v6(0xd0, 1), v6(0xd0, 2)]) {
      await attempt(t, 'device', nR => deviceAdmit(offline, nR, AUD), ip)
    }
    t.core.noteRefusal('198.51.100.77')
    const top = t.core.takeRefusedPrefixes(2)
    assert.equal(top, '198.51.100.0/24=4,2001:db8:d0::/48=2')
    for (const bait of ['198.51.100.1', '203.0.113.5', toHex(h.houseId)]) assert.equal(top.includes(bait), false)
    assert.equal(t.core.takeRefusedPrefixes(5), '', 'a new period')
    t.core.shutdown()
  })
})

describe('relay core: what the new limits log', () => {
  test('rate, deny rhythm, verify cap and bans log no houseId and no IP', async () => {
    const t = timed({ routeFramesBurst: 1, violationsToBan: 2, verifiesPerIpPerMinute: 1, denyBurst: 1, controlBurst: 1 })
    const { core, logs } = t
    const h = await makeHome()
    const id = toHex(h.houseId)
    const ip = nextIp()
    const H = await house(core, h)
    core.message(H.peer, denyOne(), true)
    core.message(H.peer, denyOne(), true)
    core.message(H.peer, encodeOuter({ type: 'LINK_PING', echo: randomBytes(8) }), true)
    core.message(H.peer, encodeOuter({ type: 'LINK_PING', echo: randomBytes(8) }), true)
    t.time.advance(1_500)
    const dev = await makeDevice(h, AUD)
    await device(core, dev, { ip })
    const routeId = routeOpens(H.conn).at(-1)!.routeId
    core.message(H.peer, routeData(routeId, Uint8Array.of(0x20, 1)), true)
    core.message(H.peer, routeData(routeId, Uint8Array.of(0x20, 2)), true)
    assert.equal(core.isBanned(id), true)
    await attempt(t, 'device', nR => deviceAdmit(dev, nR, AUD), ip)
    await attempt(t, 'house', r => houseAuth(h, r, AUD))
    core.ban(toHex((await makeHome()).houseId))
    core.setBans([id, 'junk'])
    core.unban(id)
    const joined = logs.join('\n').toLowerCase()
    for (const e of ['limit.deny-rate', 'limit.control', 'limit.rate', 'ban.auto', 'limit.verify', 'ban.operator', 'ban.list', 'ban.lifted']) {
      assert.ok(joined.includes(`"${e}"`), `${e} was logged`)
    }
    for (const bait of [id, ip]) assert.equal(joined.includes(bait), false, `bait ${bait.slice(0, 12)} found in the log`)
    core.shutdown()
  })
})

// ---------------------------------------------------------------------------------------------------------------
// The shared timer queues hold a socket only until it fires: a closed one must be collectable at once, not kept with
// its WebSocket and buffers until the queue is next sliced. Observed from outside, by WeakRef and a forced GC.
// ---------------------------------------------------------------------------------------------------------------

/** A device socket that never authenticates: the auth deadline closes it. Its own frame, so nothing local keeps it. */
function silentPeer(t: ReturnType<typeof timed>): WeakRef<Peer> {
  return new WeakRef(t.core.attach(new FakeConn(), 'device', nextIp())!)
}

/** A device socket whose D_ADMIT names a house that is offline: the uniform refusal closes it. */
async function refusedPeer(t: ReturnType<typeof timed>, dev: Device): Promise<WeakRef<Peer>> {
  const conn = new FakeConn()
  const peer = t.core.attach(conn, 'device', nextIp())!
  const nR = (conn.frames('device')[0] as Frame<'R_HELLO'>).nR
  const n = t.logs.length
  t.core.message(peer, await deviceAdmit(dev, nR, AUD), true)
  await until(() => t.logs.length > n, 3000, 'the verdict')
  return new WeakRef(peer)
}

describe('relay core: timer queues', () => {
  test('a socket closed by the auth deadline or by the uniform refusal is not kept by the queues', async () => {
    setFlagsFromString('--expose-gc')
    const gc = runInNewContext('gc') as () => void
    const t = timed()
    const dev = await makeDevice(await makeHome(), AUD)
    const refs: WeakRef<Peer>[] = []
    for (let i = 0; i < 40; i++) refs.push(silentPeer(t))
    for (let i = 0; i < 40; i++) refs.push(await refusedPeer(t, dev))
    t.time.advance(RELAY_LIMITS.authDeadlineMs + FAIL_MS)
    assert.equal(t.core.stats().peers, 0)
    assert.equal(t.core.stats().queued, 0)
    // A WeakRef keeps its target until the job that made it ends: collect in a later one.
    await sleep(0)
    gc()
    assert.equal(refs.filter(r => r.deref() !== undefined).length, 0, 'closed sockets still reachable from the relay')
    t.core.shutdown()
  })
})
