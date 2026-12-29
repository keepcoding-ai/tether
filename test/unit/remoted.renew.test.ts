// admit.renew with a rhythm of its own (temper RR2, M-1). The attack: a paired device, locked or without a credential,
// sends renewals with a fresh key each, twice a second; each one rewrote devices.json and, a minute later, put a 30-day
// entry in the relay's deny list, until the list reached DENY_MAX and the relay refused the revocation of that device.
// The rule of the tickets: one stays valid until a newer one is USED (a session proven on it), for the answer of a renewal
// may be lost; a revocation takes them all at once.
// Here the burst stops at the portal (nothing issued, nothing written, nothing denied), the ceilings per device and of the
// list hold, the revocation that follows still reaches the relay, and an R_NOTICE 0x02 is audited and shown to the person.
// A House in this process (remoted.house-bench.ts), on the FakeRelay with the relay's real DenyList.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, describe, test } from 'node:test'
import { b64url, CLOCK_SKEW_S, decodeOuter, DENY_MAX, encodeOuter, fromB64url, fromHex, generateRoleKey, NOTICE, RES_STATUS, ROUTE_KIND, toHex } from '../../src/remote/index.ts'
import { revokedTickets } from '../../src/remoted/ipc.ts'
import { LIMITS } from '../../src/remoted/limits.ts'
import { startHouseBench, type HouseBench, type HouseBenchOptions } from './remoted.house-bench.ts'
import { TestDevice, until, type DeviceSession } from './remoted.helpers.ts'

const RENEW = 0x0002
const INFO = 0x0001
const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms) })

async function renew(s: DeviceSession, pub?: Uint8Array): Promise<{ status: number; ticket?: string; kA?: Awaited<ReturnType<typeof generateRoleKey>>['key'] }> {
  const kA = pub ? undefined : (await generateRoleKey('admission')).key
  const r = await s.request(RENEW, { pubA: b64url(pub ?? kA!.pub) }, { actId: new Uint8Array(randomBytes(16)) })
  return { status: r.status, ...(typeof r.body.ticket === 'string' ? { ticket: r.body.ticket } : {}), ...(kA ? { kA } : {}) }
}

const renewAudits = (bench: HouseBench): string[] => bench.audits().filter((a) => a.act === 'admit.renew').map((a) => a.result)
const relayDeny = (bench: HouseBench): number => bench.relay.house?.deny.size ?? -1

async function revoke(bench: HouseBench, deviceId: string): Promise<void> {
  const d = bench.registry.get(deviceId)!
  d.state = 'revoked'
  await bench.house.revoke(deviceId, revokedTickets(d))
}

/** The paired device holding the ticket of `r` (a renewal's answer), or the one it holds now: a copy `renewed` does not touch. */
function holder(b: HouseBench, r?: Awaited<ReturnType<typeof renew>>): TestDevice {
  const d = new TestDevice(b.relay)
  d.kD = b.device.kD
  d.kA = r ? r.kA! : b.device.kA
  d.result = { ...b.device.result!, ...(r ? { admitTicket: fromB64url(r.ticket!) } : {}) }
  return d
}

async function bench(o: HouseBenchOptions = {}): Promise<{ bench: HouseBench; id: string; s: DeviceSession }> {
  const b = await startHouseBench(o)
  return { bench: b, id: toHex(b.device.result!.deviceId), s: await b.connect() }
}

describe('M-1: the attack, with the portal at its real limits', () => {
  let b: HouseBench, id: string, s: DeviceSession
  before(async () => { ({ bench: b, id, s } = await bench({ renewDenyAfterMs: 100 })) })
  after(async () => { await b.stop() })

  test('a burst of renewals with fresh keys issues nothing, writes nothing and denies nothing; each refusal is audited', async () => {
    const tickets = structuredClone(b.registry.get(id)!.tickets)
    const statuses: number[] = []
    for (let i = 0; i < 20; i++) statuses.push((await renew(s)).status)
    assert.deepEqual(new Set(statuses), new Set([RES_STATUS.limit]), 'a ticket just issued is not renewed')
    assert.equal(b.asks.filter((a) => a.ask === 'renew').length, 0, 'the registry was never asked')
    assert.deepEqual(b.registry.get(id)!.tickets, tickets)
    await new Promise((r) => setTimeout(r, 300))
    assert.equal(relayDeny(b), 0, 'the relay list did not grow')
    assert.deepEqual(renewAudits(b), Array(20).fill('limit:age'))
    assert.equal(s.closed, undefined, 'a refused renewal is not a strike: the session stays')
  })

  test('the revocation that follows reaches the relay: its live ticket is denied there and no notice comes back', async () => {
    const live = b.registry.get(id)!.tickets[0]!
    await revoke(b, id)
    await until(() => b.relay.house?.deny.has(fromHex(live.ticketId), Math.floor(Date.now() / 1000)) || undefined, 5_000, 'the ticket denied at the relay')
    assert.equal(b.audits().filter((a) => a.act === 'relay.notice').length, 0)
    assert.deepEqual(b.notices.filter((n) => /lista de bloqueio/.test(n)), [])
  })
})

describe('M-1: one renewal per device in renewMinGapS; the old ticket is denied once the new one was used [47] [61]', () => {
  let b: HouseBench, id: string, s: DeviceSession
  before(async () => { ({ bench: b, id, s } = await bench({ limits: { renewMinAgeS: 0 }, renewDenyAfterMs: 200 })) })
  after(async () => { await b.stop() })

  test('pub_A = pub_D refused [47]; the first renewal goes, the next one within the gap is limit; the old ticket is refused at the relay after the new one was used and no session is on it', async () => {
    assert.equal((await renew(s, b.device.kD.pub)).status, RES_STATUS.failed, 'pub_A = pub_D refused [47]')
    const old = holder(b)
    const first = await renew(s)
    assert.equal(first.status, RES_STATUS.ok)
    const second = await renew(s)
    assert.equal(second.status, RES_STATUS.limit)
    assert.deepEqual(renewAudits(b).slice(-2), ['ok', 'limit:gap'])
    assert.equal(b.asks.filter((a) => a.ask === 'renew').length, 1)
    await sleep(500)
    assert.equal(relayDeny(b), 0, 'issuing denies nothing')
    b.device.renewed(fromB64url(first.ticket!), first.kA!)
    const fresh = await b.connect()
    await until(() => b.registry.get(id)!.denied?.length === 1 || undefined, 5_000, 'superseded in the registry')
    await sleep(500)
    assert.equal(relayDeny(b), 0, 'a session of the device is still on the old ticket')
    assert.equal((await s.request(INFO)).status, RES_STATUS.ok)
    s.leg.close()
    await until(() => relayDeny(b) === 1 || undefined, 5_000, 'the old ticket denied')
    assert.deepEqual(await old.connect(), { failed: 'relay-refused' })
    ;(await b.connect()).leg.close()
    fresh.leg.close()
    assert.equal(b.registry.get(id)!.tickets.length, 1)
  })
})

describe('a renewal whose answer was lost: the previous ticket holds until the new one is used', () => {
  test('past the time of the denial the device still gets in with the old ticket; a hint without proof is no use', async () => {
    const { bench: b, id, s } = await bench({ limits: { renewMinAgeS: 0 }, renewDenyAfterMs: 100 })
    try {
      assert.equal((await renew(s)).status, RES_STATUS.ok) // the answer never reached the device: it keeps the old ticket
      s.leg.close()
      const issued = b.asks.find((a) => a.ask === 'renew')!.ticket.ticketId
      b.house.onFrame(encodeOuter({ type: 'ROUTE_OPEN', routeId: 5_000, kind: ROUTE_KIND.admit, hint: fromHex(issued) }))
      await sleep(500)
      const again = await b.connect()
      assert.equal((await again.request(INFO)).status, RES_STATUS.ok)
      assert.equal(relayDeny(b), 0)
      assert.equal(b.asks.filter((a) => a.ask === 'ticket-used').length, 0)
      assert.equal(b.registry.get(id)!.denied?.length, 0)
    } finally { await b.stop() }
  })

  test('using one denies only the ones issued before it', async () => {
    const { bench: b, id, s } = await bench({ limits: { renewMinAgeS: 0, renewMinGapS: 0 }, renewDenyAfterMs: 100 })
    try {
      const t0 = holder(b)
      const t1 = holder(b, await renew(s))
      const t2 = holder(b, await renew(s))
      s.leg.close()
      ;(await b.connect(t1)).leg.close()
      await until(() => relayDeny(b) === 1 || undefined, 5_000, 'the first ticket denied')
      assert.deepEqual(await t0.connect(), { failed: 'relay-refused' })
      ;(await b.connect(t1)).leg.close()
      ;(await b.connect(t2)).leg.close()
      await until(() => relayDeny(b) === 2 || undefined, 5_000, 'the second ticket denied')
      assert.deepEqual(await t1.connect(), { failed: 'relay-refused' })
      assert.equal(b.registry.get(id)!.tickets.length, 1)
    } finally { await b.stop() }
  })

  test('at the real limits it tries again after the gap, counted from the last issued ticket across a restart; the age is of the ticket in use', async () => {
    const { bench: b, id } = await bench()
    const tickets = () => b.registry.get(id)!.tickets
    const older = (i: number, byS: number): void => { const t = tickets()[i]!; t.iat = (t.iat ?? t.exp - 30 * 86_400) - byS }
    try {
      older(0, 16 * 86_400)
      await b.restart()
      assert.equal((await renew(await b.connect())).status, RES_STATUS.ok)
      await b.restart()
      assert.equal((await renew(await b.connect())).status, RES_STATUS.limit)
      assert.equal(renewAudits(b).at(-1), 'limit:gap')
      older(1, 21 * 3600)
      await b.restart()
      const repeat = await renew(await b.connect())
      assert.equal(repeat.status, RES_STATUS.ok)
      assert.equal(tickets().length, 3)
      ;(await b.connect(holder(b, repeat))).leg.close()
      await until(() => tickets().length === 1 || undefined, 5_000, 'the two before it superseded')
    } finally { await b.stop() }
  })

  test('a portal restart between the use and the denial: the registry says what the relay refuses', async () => {
    const { bench: b, id, s } = await bench({ limits: { renewMinAgeS: 0 } })
    try {
      const old = holder(b)
      const next = holder(b, await renew(s))
      await b.restart()
      ;(await b.connect(old)).leg.close()
      ;(await b.connect(next)).leg.close()
      await until(() => b.registry.get(id)!.denied?.length === 1 || undefined, 5_000, 'superseded in the registry')
      assert.equal(relayDeny(b), 0, 'its denial is due in a minute')
      await b.restart()
      await until(() => relayDeny(b) === 1 || undefined, 5_000, 'denied at the start')
      assert.deepEqual(await old.connect(), { failed: 'relay-refused' })
      ;(await b.connect(next)).leg.close()
    } finally { await b.stop() }
  })
})

describe('a revocation covers every ticket of the device at once', () => {
  test('renewed, the answer lost, revoked: the old and the new are refused at the relay', async () => {
    const { bench: b, id, s } = await bench({ limits: { renewMinAgeS: 0 } })
    try {
      const old = holder(b)
      const next = holder(b, await renew(s))
      await revoke(b, id)
      await until(() => relayDeny(b) === 2 || undefined, 5_000, 'both denied')
      assert.deepEqual(await Promise.all([old.connect(), next.connect()]), [{ failed: 'relay-refused' }, { failed: 'relay-refused' }])
    } finally { await b.stop() }
  })

  test('a superseded ticket whose denial waits for a session does not wait for a revocation', async () => {
    const { bench: b, id, s } = await bench({ limits: { renewMinAgeS: 0 } })
    try {
      await b.connect(holder(b, await renew(s)))
      await until(() => b.registry.get(id)!.denied?.length === 1 || undefined, 5_000, 'superseded')
      assert.equal(relayDeny(b), 0)
      await revoke(b, id)
      await until(() => relayDeny(b) === 2 || undefined, 5_000, 'both denied')
    } finally { await b.stop() }
  })

  test('a revocation between the write of a renewal and its answer: the ticket is not handed out and is denied', async () => {
    const { bench: b, id, s } = await bench({ limits: { renewMinAgeS: 0 } })
    try {
      const get = b.registry.get.bind(b.registry)
      const live = get(id)!.tickets[0]!
      let handed: string | undefined
      b.registry.get = (k) => {
        b.registry.get = get
        // Before the house reads the answer; its message names only the ticket of before.
        queueMicrotask(() => { get(id)!.state = 'revoked'; void b.house.revoke(id, [{ ticketId: live.ticketId, exp: live.exp }]) })
        return get(k)
      }
      void renew(s).then((r) => { handed = r.ticket }, () => {})
      await until(() => relayDeny(b) === 2 || undefined, 5_000, 'both denied')
      const issued = b.asks.find((a) => a.ask === 'renew')!.ticket.ticketId
      assert.ok(b.relay.house!.deny.has(fromHex(issued), Math.floor(Date.now() / 1000)))
      assert.equal(handed, undefined)
    } finally { await b.stop() }
  })
})

describe('M-1: the ceilings hold even with the rhythm off', () => {
  test('tickets issued and never used stop at deniedPerDevice; the registry stays there and nothing is denied; used, they are denied and still count; revocation still lands', async () => {
    const { bench: b, id, s } = await bench({ limits: { renewMinAgeS: 0, renewMinGapS: 0, deniedPerDevice: 3 }, renewDenyAfterMs: 100 })
    try {
      const got: Awaited<ReturnType<typeof renew>>[] = []
      for (let i = 0; i < 10; i++) got.push(await renew(s))
      assert.deepEqual(got.map((r) => r.status), [...Array(3).fill(RES_STATUS.ok), ...Array(7).fill(RES_STATUS.limit)])
      assert.deepEqual(renewAudits(b).slice(3), Array(7).fill('limit:denied'))
      const d = b.registry.get(id)!
      assert.equal(d.tickets.length, 4)
      assert.equal(d.usedKeyIds.length, 4)
      await sleep(300)
      assert.equal(relayDeny(b), 0)
      s.leg.close()
      const last = await b.connect(holder(b, got[2]))
      await until(() => relayDeny(b) === 3 || undefined, 5_000, 'three old tickets denied')
      assert.equal(d.denied?.length, 3)
      assert.equal((await renew(last)).status, RES_STATUS.limit, 'the denied ones count until they expire')
      assert.equal(renewAudits(b).at(-1), 'limit:denied')
      const live = d.tickets[0]!
      await revoke(b, id)
      await until(() => b.relay.house?.deny.has(fromHex(live.ticketId), Math.floor(Date.now() / 1000)) || undefined, 5_000, 'the revocation at the relay')
      assert.equal(relayDeny(b), 4)
    } finally { await b.stop() }
  })

  test('renewals never take the revocations\' reserve of the relay list, across devices and a restart', async () => {
    const { bench: b, s } = await bench({ limits: { renewMinAgeS: 0, renewMinGapS: 0, deniedPerDevice: 100, denyRevokeReserve: DENY_MAX - 2 }, renewDenyAfterMs: 2_000 })
    try {
      const other = await b.pair('Outro')
      // Two renewals promise two places; the third finds no room, though nothing is at the relay yet.
      assert.deepEqual([(await renew(s)).status, (await renew(other.fresh)).status, (await renew(s)).status], [RES_STATUS.ok, RES_STATUS.ok, RES_STATUS.limit])
      assert.equal(renewAudits(b).at(-1), 'limit:deny-list')
      await b.restart()
      assert.equal((await renew(await b.connect())).status, RES_STATUS.limit)
      assert.equal(renewAudits(b).at(-1), 'limit:deny-list')
    } finally { await b.stop() }
  })

  test('renewals sent together, before the registry answers the first: one goes', async () => {
    const { bench: b, s } = await bench({ limits: { renewMinAgeS: 0 }, askDelayMs: 150 })
    try {
      const all = await Promise.all(Array.from({ length: 4 }, () => renew(s)))
      assert.deepEqual(all.map((r) => r.status).sort(), [RES_STATUS.ok, ...Array(3).fill(RES_STATUS.limit)].sort())
      assert.equal(b.asks.filter((a) => a.ask === 'renew').length, 1)
    } finally { await b.stop() }
  })
})

describe('a denial of the handshake rate ends at its deadline', () => {
  test('on the same link, with no list sent again: a live ticket under that hint is known from then on', async () => {
    let skipMs = 0
    const { bench: b, id } = await bench({ now: () => Date.now() + skipMs })
    try {
      const ticketId = toHex(new Uint8Array(randomBytes(16)))
      let route = 5_000
      const open = (n: number): void => { for (let i = 0; i < n; i++) b.house.onFrame(encodeOuter({ type: 'ROUTE_OPEN', routeId: ++route, kind: ROUTE_KIND.admit, hint: fromHex(ticketId) })) }
      const closed = (r: number): boolean => b.relay.spy.some((x) => { if (x.dir !== 'from-house' || x.bytes[1] === undefined) return false; try { const f = decodeOuter('house', 'end', x.bytes); return f.type === 'ROUTE_CLOSE' && f.routeId === r } catch { return false } })
      open(LIMITS.hsPerTicketPerMin + 1)
      await until(() => relayDeny(b) === 1 || undefined, 5_000, 'denied by the rate')
      const dv = structuredClone(b.registry.get(id)!)
      dv.tickets.push({ ticketId, exp: Math.floor(Date.now() / 1000) + 86_400, keyId: '00'.repeat(8) })
      b.house.upsertDevice(dv)
      open(1)
      await until(() => closed(route) || undefined, 5_000, 'still refused before the deadline')
      skipMs = (LIMITS.hsRateDenyS + CLOCK_SKEW_S + 2) * 1000
      open(LIMITS.hsPerTicketPerMin + 5)
      await sleep(300)
      assert.equal(closed(route), false, 'the last one waits for its handshake')
    } finally { await b.stop() }
  })
})

describe('M-1: R_NOTICE 0x02 from the relay', () => {
  let b: HouseBench, id: string
  before(async () => { ({ bench: b, id } = await bench()) })
  after(async () => { await b.stop() })

  test('a revocation the relay refuses (its list full) is audited and the extension is told each time (it changes K_T, once a window, and gives the notice)', async () => {
    // The relay's list is the house's own (one per socket): it fills with what this house sent. The revocation carries
    // DENY_MAX entries more than the device's live ticket, so its last frame passes the ceiling.
    const nowS = Math.floor(Date.now() / 1000)
    const fill = Array.from({ length: DENY_MAX }, () => ({ ticketId: toHex(new Uint8Array(randomBytes(16))), exp: nowS + 3600 }))
    const d = b.registry.get(id)!
    d.state = 'revoked'
    await b.house.revoke(id, [...fill, ...d.tickets.map((t) => ({ ticketId: t.ticketId, exp: t.exp }))])
    await until(() => b.audits().some((a) => a.act === 'relay.notice') || undefined, 5_000, 'the notice audited')
    assert.deepEqual(b.audits().filter((a) => a.act === 'relay.notice').map((a) => a.result), ['deny-full'])
    assert.equal(b.notes.filter((n) => n.note === 'deny-full').length, 1)
    assert.deepEqual(b.notices.filter((n) => /lista de bloqueio/.test(n)), [], 'the notice is the extension\'s')
    // A second refusal: one more line and one more note; the extension's window says whether K_T changes again.
    b.house.onFrame(encodeOuter({ type: 'R_NOTICE', code: NOTICE.limit }))
    assert.equal(b.audits().filter((a) => a.act === 'relay.notice').length, 2)
    assert.equal(b.notes.filter((n) => n.note === 'deny-full').length, 2)
  })
})
