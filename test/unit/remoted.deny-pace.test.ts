// The house paces its H_DENY frames below the relay's bucket (30 a minute, burst 16 per house; over it the relay refuses
// with R_NOTICE 0x02 and counts a violation, five in ten minutes ban the house), and tells the three meanings of 0x02 apart
// by its own count: a full list, the rate, or something else. A House in this process on a clock of the test; the relay's
// bucket is mirrored here with its real numbers, and every frame the house writes is checked against it.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { CERT_ROLE_TICKET, DENY_MAX, decodeOuter, encodeOuter, generateRoleKey, issueKeyCert, NOTICE, ROUTE_KIND, toHex } from '../../src/remote/index.ts'
import { AttentionView } from '../../src/remoted/attention.ts'
import { House } from '../../src/remoted/house.ts'
import { LIMITS, type Limits } from '../../src/remoted/limits.ts'
import type { DenyRow, PortalNote } from '../../src/remoted/ipc.ts'

/** The relay's numbers (remote/relay/src/limits.ts): the house must never pass them. */
const RELAY = { perMin: 30, burst: 16, violationsToBan: 5, windowMs: 600_000 }

interface DenyFrame { atMs: number; ids: string[] }

class RelayBucket {
  tokens = RELAY.burst
  at = 0
  take(nowMs: number): boolean {
    this.tokens = Math.min(RELAY.burst, this.tokens + (nowMs - this.at) * RELAY.perMin / 60_000)
    this.at = nowMs
    if (this.tokens < 1) return false
    this.tokens -= 1
    return true
  }
}

async function makeHouse(o: { limits?: Partial<Limits>; startMs?: number } = {}) {
  const kH = (await generateRoleKey('house')).key
  const kT = (await generateRoleKey('ticket')).key
  let clock = o.startMs ?? 1_900_000_000_000
  const nowS = Math.floor(clock / 1000)
  const certT = await issueKeyCert(kH, { role: CERT_ROLE_TICKET, pub: kT.pub, notBefore: nowS, notAfter: nowS + 60 * 86_400 })
  const frames: DenyFrame[] = []
  const audits: { act: string; result: string }[] = []
  const notices: string[] = []
  /** The notes `deny-full` the extension got (it changes K_T on one; fio-spec 6.1 E-6). */
  let denyFull = 0
  const house = new House({
    keys: { kH, kT, certT }, aud: 'localhost:9', houseName: 'Casa de teste', attention: new AttentionView(),
    send: (b) => { const f = decodeOuter('house', 'end', b); if (f.type === 'H_DENY') frames.push({ atMs: clock, ids: f.entries.map((e) => toHex(e.ticketId)) }) },
    ask: async () => {}, note: (n: PortalNote) => { if (n.note === 'audit') audits.push({ act: n.act, result: n.result }); if (n.note === 'deny-full') denyFull++ },
    notice: (t) => notices.push(t), log: () => {}, now: () => clock,
    ...(o.limits ? { limits: o.limits } : {}),
  })
  return {
    house, frames, audits, notices,
    get now() { return clock },
    get denyFull() { return denyFull },
    /** Moves the clock in steps of `stepMs`, ticking the house at each. */
    async run(ms: number, stepMs = 1_000): Promise<void> {
      for (let t = 0; t < ms; t += stepMs) { clock += stepMs; await house.tick() }
    },
    notice: () => house.onFrame(encodeOuter({ type: 'R_NOTICE', code: NOTICE.limit })),
    relayNotices: () => audits.filter((a) => a.act === 'relay.notice').map((a) => a.result),
  }
}

const rows = (n: number, exp: number, tag = 0): DenyRow[] =>
  Array.from({ length: n }, (_, i) => ({ ticketId: (tag.toString(16).padStart(8, '0') + i.toString(16).padStart(24, '0')), exp }))
const hint = (i: number): Uint8Array<ArrayBuffer> => { const b = new Uint8Array(16); new DataView(b.buffer).setUint32(12, i); return b }

/** Every frame against the relay's bucket: none would be refused by rate. */
function assertWithinRelayRate(frames: readonly DenyFrame[]): void {
  const bucket = new RelayBucket()
  bucket.at = frames[0]?.atMs ?? 0
  for (const [i, f] of frames.entries()) assert.ok(bucket.take(f.atMs), `frame ${i} at +${f.atMs - frames[0]!.atMs} ms passes the relay's rate`)
}

describe('the pace of H_DENY: below the relay\'s bucket', () => {
  test('the limits sit below the relay\'s, with room for a portal restart (two bursts in one)', () => {
    assert.ok(LIMITS.denyFramesPerMin < RELAY.perMin)
    assert.ok(2 * LIMITS.denyFramesBurst <= RELAY.burst)
  })

  test('M-1, denials in series: a device opening admissions over the handshake rate with a new hint each, and revocations one by one; no frame passes the relay\'s rate, and every entry gets there', async () => {
    const h = await makeHouse({ limits: { hsPerTicketPerMin: 0, rateDenyMax: 2_000, denyRevokeReserve: 0 } })
    await h.house.init([], [])
    h.house.linkUp()
    // 300 admissions over the rate, ten a second, each a deny entry of its own; and a revocation every second.
    for (let i = 0; i < 300; i++) {
      h.house.onFrame(encodeOuter({ type: 'ROUTE_OPEN', routeId: i + 1, kind: ROUTE_KIND.admit, hint: hint(i) }))
      if (i % 10 === 9) await h.house.revoke(`dev${i}`, rows(1, Math.floor(h.now / 1000) + 86_400, i + 1))
      await h.run(100, 100)
    }
    await h.run(120_000)
    assertWithinRelayRate(h.frames)
    const sent = new Set(h.frames.flatMap((f) => f.ids))
    assert.equal(sent.size, 300 + 30, 'every entry reached the relay, joined into fewer frames')
    assert.ok(h.frames.length < 60, `${h.frames.length} frames for 330 entries`)
    assert.equal(h.frames.slice(0, LIMITS.denyFramesBurst).every((f) => f.ids.length === 1), true, 'the first ones go at once')
    assert.deepEqual(h.relayNotices(), [])
  })

  test('a link that drops and comes back every second with a large list: the whole list again at each link, paced; the last link gets all of it', async () => {
    const h = await makeHouse()
    const exp = Math.floor(h.now / 1000) + 30 * 86_400
    await h.house.init([], rows(1_000, exp))
    for (let i = 0; i < 20; i++) {
      h.house.linkUp()
      await h.run(1_000)
      h.house.linkDown()
    }
    const before = h.frames.length
    h.house.linkUp()
    await h.run(120_000)
    assertWithinRelayRate(h.frames)
    assert.ok(h.frames.every((f) => f.ids.length <= 256))
    const lastLink = new Set(h.frames.slice(before).flatMap((f) => f.ids))
    assert.equal(lastLink.size, 1_000, 'the last link holds the whole list')
  })
})

describe('R_NOTICE 0x02, told apart by the house\'s own count', () => {
  test('by rate (the list has room): audited as `deny-rate`, no native notice, the entries wait a hold and go again; a relay that refuses every frame never gets five violations in ten minutes', async () => {
    const h = await makeHouse()
    await h.house.init([], [])
    h.house.linkUp()
    await h.house.revoke('dev', rows(3, Math.floor(h.now / 1000) + 86_400))
    assert.equal(h.frames.length, 1)
    // The worst relay: every H_DENY refused by rate, for half an hour.
    const refusedAt: number[] = []
    let seen = h.frames.length
    h.notice(); refusedAt.push(h.now)
    for (let s = 0; s < 1_800; s++) {
      await h.run(1_000)
      if (h.frames.length > seen) { seen = h.frames.length; h.notice(); refusedAt.push(h.now) }
    }
    assert.ok(refusedAt.length >= 3, 'the entries were tried again')
    assert.deepEqual(new Set(h.relayNotices()), new Set(['deny-rate']))
    assert.deepEqual(h.notices, [], 'a rate refusal is not a full list: no native notice')
    assert.equal(h.denyFull, 0, 'a rate refusal is not a full list: K_T stays')
    for (const t of refusedAt) {
      const inWindow = refusedAt.filter((u) => u >= t && u - t < RELAY.windowMs).length
      assert.ok(inWindow < RELAY.violationsToBan, `${inWindow} refusals in the ten minutes from +${t - refusedAt[0]!} ms`)
    }
    assert.equal(h.frames[1]!.atMs - refusedAt[0]!, LIMITS.denyRateHoldS * 1000, 'the first hold, then the same three entries again')
    assert.deepEqual(h.frames[1]!.ids, h.frames[0]!.ids)
  })

  test('with no H_DENY in flight: `limit` (a refusal of something else), nothing held, nothing resent', async () => {
    const h = await makeHouse()
    await h.house.init([], [])
    h.house.linkUp()
    await h.house.revoke('dev', rows(1, Math.floor(h.now / 1000) + 86_400))
    await h.run(30_000)
    h.notice()
    assert.deepEqual(h.relayNotices(), ['limit'])
    assert.equal(h.denyFull, 0, 'a refusal of something else is not a full list: K_T stays')
    await h.house.revoke('dev2', rows(1, Math.floor(h.now / 1000) + 86_400, 7))
    assert.equal(h.frames.length, 2, 'the next denial goes at once: no hold')
  })

  test('a list of DENY_MAX at the relay is not over it: a 0x02 then is `deny-rate`, never `deny-full`', async () => {
    const h = await makeHouse()
    await h.house.init([], [])
    h.house.linkUp()
    await h.house.revoke('dev', rows(DENY_MAX, Math.floor(h.now / 1000) + 86_400))
    h.notice()
    assert.deepEqual(h.relayNotices(), ['deny-rate'])
    assert.equal(h.denyFull, 0)
  })

  test('full by the house\'s own count: `deny-full`, the extension told each time (it changes K_T, at most once a window), no notice of the portal, no H_DENY more on the link; the next link sends the whole list again', async () => {
    const h = await makeHouse()
    await h.house.init([], [])
    h.house.linkUp()
    await h.house.revoke('dev', rows(DENY_MAX + 1, Math.floor(h.now / 1000) + 86_400))
    assert.deepEqual(h.frames.map((f) => f.ids.length), [256, 256, 256, 256, 1])
    h.notice() // the fifth frame passes DENY_MAX
    assert.deepEqual(h.relayNotices(), ['deny-full'])
    assert.equal(h.denyFull, 1)
    assert.deepEqual(h.notices, [], 'the notice is the extension\'s, with the change of K_T')
    await h.house.revoke('dev2', rows(1, Math.floor(h.now / 1000) + 86_400, 9))
    await h.run(60_000)
    assert.equal(h.frames.length, 5, 'nothing more goes on this link')
    h.notice()
    assert.deepEqual(h.relayNotices(), ['deny-full', 'deny-full'])
    assert.equal(h.denyFull, 2, 'the window is the extension\'s: it survives the portal it restarts')
    h.house.linkDown()
    h.house.linkUp()
    await h.run(60_000)
    assert.equal(new Set(h.frames.slice(5).flatMap((f) => f.ids)).size, DENY_MAX + 2, 'the whole list on the new link')
  })
})
