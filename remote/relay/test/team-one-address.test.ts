// A whole team behind one IPv4 (the relay's domain has only an A record): 40 people, each with a house and up to three
// devices on the same Wi-Fi. The limits come from the environment of the production compose, through the same path as
// main.ts. That a device of one house never reaches another is in core.test.ts, 'relay core: routing and isolation'.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { encodeOuter, randomBytes, type OuterFrame } from '../../../src/remote/index.ts'
import { RelayCore, type Clock, type Peer, type Timers } from '../src/core.ts'
import { assertLimitRelations, LIMIT_RANGES, RELAY_LIMITS, WIRE_LIMITS, type RelayLimits } from '../src/limits.ts'
import { parseLimitEnv } from '../src/net.ts'
import {
  deviceAdmit, dPair, FakeConn, houseAuth, makeDevice, makeHome, routeData, until, type Device, type Home,
} from './fixtures.ts'

/** The `environment:` of the tether-relay service, as the compose passes it. */
const TEAM_ENV = {
  RELAY_LIMIT_HOUSES_PER_IP4: '200',
  RELAY_LIMIT_CONNS_PER_IP4: '1000',
  RELAY_LIMIT_PENDING_PER_IP: '200',
  RELAY_LIMIT_PENDING_PER48: '200',
  RELAY_LIMIT_VERIFIES_PER_IP_PER_MINUTE: '600',
  RELAY_LIMIT_PAIR_FAIL_PER_IP: '50',
  RELAY_LIMIT_PAIR_MISS_PER_IP: '20',
}

const AUD = 'relay.test:8443'
const OFFICE = '203.0.113.7'
const PEOPLE = 40
const MAX_DEVICES = 3
const MINUTE = 60_000
type Frame<T extends OuterFrame['type']> = Extract<OuterFrame, { type: T }>
interface Person { home: Home; devices: Device[] }
interface Socket { conn: FakeConn; peer: Peer }

/** What main.ts does with the environment before it starts the relay. */
function limitsOf(env: Record<string, string>): Partial<RelayLimits> {
  const limits: Partial<RelayLimits> = parseLimitEnv(env, LIMIT_RANGES, WIRE_LIMITS)
  assertLimitRelations({ ...RELAY_LIMITS, ...limits })
  return limits
}

/** The clock stands still while the real signatures finish, so no rate is refilled behind the test's back. */
class FakeTime implements Clock, Timers {
  now = 1_000_000
  #seq = 0
  readonly #queue = new Map<number, { at: number; fn: () => void }>()
  mono(): number { return this.now }
  wallS(): number { return Math.floor(Date.now() / 1000) }
  set(fn: () => void, ms: number): unknown { this.#queue.set(++this.#seq, { at: this.now + ms, fn }); return this.#seq }
  clear(handle: unknown): void { this.#queue.delete(handle as number) }
  advance(ms: number): void {
    const end = this.now + ms
    for (;;) {
      const next = [...this.#queue].filter(e => e[1].at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!next) break
      this.#queue.delete(next[0])
      this.now = Math.max(this.now, next[1].at)
      next[1].fn()
    }
    this.now = end
  }
}

function relay(env: Record<string, string>): { core: RelayCore; time: FakeTime; limited: string[] } {
  const time = new FakeTime()
  const limited: string[] = []
  const core = new RelayCore({
    aud: AUD, limits: limitsOf(env), clock: time, timers: time, log: e => { if (e.startsWith('limit.')) limited.push(e) },
  })
  return { core, time, limited }
}

function open(core: RelayCore, leg: 'house' | 'device'): Socket | undefined {
  const conn = new FakeConn()
  const peer = core.attach(conn, leg, OFFICE)
  return peer && { conn, peer }
}

async function authHouse(core: RelayCore, s: Socket, h: Home): Promise<void> {
  core.message(s.peer, await houseAuth(h, (s.conn.frames('house')[0] as Frame<'R_CHALLENGE'>).r, AUD), true)
  await until(() => s.conn.sent.length >= 2, 10_000, 'house verdict')
  assert.equal(s.conn.frames('house')[1]!.type, 'R_AUTH_OK')
}

async function admit(core: RelayCore, s: Socket, d: Device): Promise<void> {
  core.message(s.peer, await deviceAdmit(d, (s.conn.frames('device')[0] as Frame<'R_HELLO'>).nR, AUD), true)
  await until(() => s.conn.sent.length >= 2, 10_000, 'device verdict')
  assert.equal(s.conn.frames('device')[1]!.type, 'R_OK')
}

const makeTeam = (people: number, devices: number): Promise<Person[]> =>
  Promise.all(Array.from({ length: people }, async () => {
    const home = await makeHome()
    return { home, devices: await Promise.all(Array.from({ length: devices }, () => makeDevice(home, AUD))) }
  }))

const countOpen = (core: RelayCore, leg: 'house' | 'device', n: number): number =>
  Array.from({ length: n }, () => open(core, leg)).filter(s => s !== undefined).length

/**
 * People pair one after the other until one is refused, or `max` did: the house listens, the device asks for the code,
 * the house answers up to its P4 and the device leaves. Two meeting points tried per pairing.
 */
function pairInSequence(core: RelayCore, houses: readonly Socket[], max: number): number {
  for (let i = 0; i < max; i++) {
    const h = houses[i % houses.length]!
    const rv = randomBytes(16)
    core.message(h.peer, encodeOuter({ type: 'H_PAIR_LISTEN', ttl: 120, rvs: [rv] }), true)
    if (h.conn.last('house')?.type === 'R_NOTICE') return i
    const d = open(core, 'device')
    assert.ok(d)
    core.message(d.peer, dPair(rv), true)
    const route = h.conn.last('house')
    if (route?.type !== 'ROUTE_OPEN') return i
    core.message(h.peer, routeData(route.routeId, Uint8Array.of(0x14, ...randomBytes(80))), true)
    core.closed(d.peer)
  }
  return max
}

describe('relay: a team of 40 behind one IPv4, with the limits of the production environment', () => {
  test('40 houses and 80 devices are admitted; the same team again fits beside them (a Wi-Fi drop leaves the old sockets)', async () => {
    const { core, limited } = relay(TEAM_ENV)
    const team = await makeTeam(PEOPLE, 2)
    for (const p of team) {
      await authHouse(core, open(core, 'house')!, p.home)
      for (const d of p.devices) await admit(core, open(core, 'device')!, d)
    }
    assert.deepEqual([core.stats().houses, core.stats().routes], [PEOPLE, 2 * PEOPLE])
    assert.equal(countOpen(core, 'house', PEOPLE), PEOPLE)
    assert.equal(countOpen(core, 'device', 2 * PEOPLE), 2 * PEOPLE)
    assert.deepEqual(limited, [])
    core.shutdown()
  })

  test('the relay restarts: 40 houses and 120 devices open at the same instant and all enter within one minute of verifications', async () => {
    const { core, limited } = relay(TEAM_ENV)
    const team = await makeTeam(PEOPLE, MAX_DEVICES)
    const sockets = team.map(p => ({ p, house: open(core, 'house'), devices: p.devices.map(() => open(core, 'device')) }))
    assert.equal(core.stats().pending, PEOPLE * (1 + MAX_DEVICES), 'every socket is pending at once')
    await Promise.all(sockets.map(s => authHouse(core, s.house!, s.p.home)))
    await Promise.all(sockets.flatMap(s => s.devices.map((d, i) => admit(core, d!, s.p.devices[i]!))))
    assert.deepEqual([core.stats().houses, core.stats().routes], [PEOPLE, PEOPLE * MAX_DEVICES])
    assert.deepEqual(limited, [])
    core.shutdown()

    // With 50, the /48 default that caps pendingPerIp, part of that instant is refused: why both are raised.
    const tight = relay({ ...TEAM_ENV, RELAY_LIMIT_PENDING_PER_IP: '50', RELAY_LIMIT_PENDING_PER48: '50' })
    assert.equal(countOpen(tight.core, 'device', PEOPLE * (1 + MAX_DEVICES)), 50)
    tight.core.shutdown()
  })

  test('pairings in sequence: ten a minute from one IPv4, and the 40 people are paired in four minutes', async () => {
    const { core, time } = relay(TEAM_ENV)
    const houses: Socket[] = []
    for (const p of await makeTeam(PEOPLE, 0)) {
      const s = open(core, 'house')!
      await authHouse(core, s, p.home)
      houses.push(s)
    }
    for (let minute = 0; minute < 4; minute++) {
      const mine = houses.slice(minute * 10)
      assert.equal(pairInSequence(core, mine, 10), 10, `minute ${minute + 1}`)
      // The eleventh: its computer gets R_NOTICE and no listen starts; waiting out the minute is enough.
      assert.equal(pairInSequence(core, houses.slice(-1), 1), 0)
      for (const h of houses) core.message(h.peer, encodeOuter({ type: 'LINK_PING', echo: randomBytes(8) }), true)
      time.advance(MINUTE)
    }
    assert.equal(core.stats().houses, PEOPLE)
    assert.equal(core.stats().pairFailIps, 0, 'a pairing that reached P4 is no failure')
    core.shutdown()
  })

  test('with the defaults the same team does not fit: 30 houses, 5 sockets at once, 2 pairings a minute, 60 verifications', async () => {
    const { core } = relay({})
    const houses: Socket[] = []
    for (const p of await makeTeam(PEOPLE, 0)) {
      const s = open(core, 'house')
      if (!s) break
      await authHouse(core, s, p.home)
      houses.push(s)
    }
    assert.equal(houses.length, 30)
    assert.equal(pairInSequence(core, houses, 10), 2)
    core.shutdown()

    const restart = relay({})
    assert.equal(countOpen(restart.core, 'house', PEOPLE), 5)
    restart.core.shutdown()
    assert.ok(RELAY_LIMITS.verifiesPerIpPerMinute < PEOPLE * 3)
    assert.ok(RELAY_LIMITS.connsPerIp4 < PEOPLE * 3)
  })
})
