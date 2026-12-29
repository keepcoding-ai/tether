// Presence in the portal (RR2.4b; fio-spec 7.3, 7.4, 6.2; E-8, E-10, E-12): uv.register only in the pairing session and
// once, a device without a credential only reads, uv.challenge / uv.assert unlock and elevate, the per-act proof of an
// elevated act recomputed from the request received, one use per challenge, the lockout after invalid proofs (a refusal
// by the signature counter is not one), one proof per device at a time, and the credential read back after a restart.
// A House in this process (remoted.house-bench.ts) and a software authenticator.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, describe, test } from 'node:test'
import { b64url, toHex, utf8 } from '../../src/remote/bytes.ts'
import { ABS_LOCK_MS, assertionChallenge, CLOSE, EVT, IDLE_LOCK_BY_LOCK_MS, IDLE_LOCK_MS, OP_CODES, PRESENCE, registrationChallenge, relyingParty, RES_STATUS } from '../../src/remote/index.ts'
import { deviceView, parseRegistry, serializeRegistry, type DeviceEntry } from '../../extensions/remote/rules.ts'
import { DevicePresence, PRESENCE_CLOCK } from '../../src/remoted/uv.ts'
import { pipeReads } from '../../src/remoted/reads.ts'
import type { PipeWrites } from '../../src/remoted/writes.ts'
import { AttentionView } from '../../src/remoted/attention.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { act, actId, challenge, ORIGIN, present, registerAndUnlock, RP_ID, SoftAuthenticator } from './remoted.authenticator.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { until, type DeviceSession, type TestDevice } from './remoted.helpers.ts'

const OP = { info: 0x0001, renew: 0x0002, challenge: 0x0003, assert: 0x0004, register: 0x0005, lock: 0x0007, ways: OP_CODES['uv.ways'], list: 0x0100, watch: 0x0101, revoke: 0x0601 }

const lastAudit = (bench: HouseBench, act: string) => bench.audits().filter((l) => l.act === act).at(-1)

describe('presence in the portal', () => {
  let bench: HouseBench
  let auth: SoftAuthenticator
  let id: string
  let tv: { device: TestDevice; id: string }
  /** A new session once the closed ones are gone from the house (at most 3 live per device). */
  const connect = async (d?: TestDevice): Promise<DeviceSession> => {
    await until(() => bench.house.status().sessions < 3 || undefined, 5_000, 'room for one more session')
    return bench.connect(d)
  }
  before(async () => {
    bench = await startHouseBench({
      origin: ORIGIN, askDelayMs: 30,
      limits: { hsPerTicketPerMin: 1_000 },
    })
    auth = await SoftAuthenticator.make()
    id = toHex(bench.device.result!.deviceId)
  })
  after(async () => { await bench?.stop() })

  test('uv.register only in the session of the pairing, born locked [E-10], and once; then the device has a credential', async () => {
    const fresh = bench.fresh
    assert.equal((await fresh.request(OP.info)).body.presence, PRESENCE.locked, 'the pairing session is born locked')
    assert.equal((await fresh.request(OP.list)).status, RES_STATUS.locked, 'only the session family while locked')
    const normal = await connect()
    assert.equal(normal.info!.presence, PRESENCE.noCredential, 'no credential yet: a normal session only reads')
    const outside = await normal.request(OP.register, await auth.register(await registrationChallenge(normal.session.sessionId, bench.device.kD.pub)), { actId: actId() })
    assert.equal(outside.status, RES_STATUS.presenceRequired, 'uv.register outside the pairing session')
    normal.leg.close()

    const wrong = await fresh.request(OP.register, await auth.register(await registrationChallenge(new Uint8Array(randomBytes(16)), bench.device.kD.pub)), { actId: actId() })
    assert.deepEqual([wrong.status, wrong.body.error], [RES_STATUS.failed, 'refused'])
    assert.equal(lastAudit(bench, 'uv.register')?.result, 'refused:challenge')
    const origin = await fresh.request(OP.register, await auth.register(await registrationChallenge(fresh.session.sessionId, bench.device.kD.pub), { origin: 'https://evil.example' }), { actId: actId() })
    assert.equal(origin.status, RES_STATUS.failed)
    assert.equal(lastAudit(bench, 'uv.register')?.result, 'refused:origin')
    assert.equal(bench.registry.get(id)?.credential, undefined, 'a refused authenticator leaves the device without credential')

    const ok = await fresh.request(OP.register, await auth.register(await registrationChallenge(fresh.session.sessionId, bench.device.kD.pub)), { actId: actId() })
    assert.equal(ok.status, RES_STATUS.ok)
    assert.deepEqual(ok.body, { presence: PRESENCE.locked, elevUntil: 0 }, 'registered: locked until the first uv.assert')
    const stored = bench.registry.get(id)?.credential
    assert.deepEqual([stored?.credentialId, stored?.publicKey, stored?.signCount], [b64url(auth.credentialId), toHex(auth.pub), 0])
    assert.deepEqual([stored?.rpId, stored?.origin], [RP_ID, ORIGIN], 'the relying party it was registered with is kept [B-4]')
    assert.equal(lastAudit(bench, 'uv.register')?.result, 'ok')

    const again = await fresh.request(OP.register, await auth.register(await registrationChallenge(fresh.session.sessionId, bench.device.kD.pub)), { actId: actId() })
    assert.deepEqual([again.status, lastAudit(bench, 'uv.register')?.result], [RES_STATUS.failed, 'refused:already'], 'once per device')
    assert.equal((await fresh.request(OP.register, { clientDataJSON: 'x'.repeat(9000) }, { actId: actId() })).status, RES_STATUS.badRequest, 'the ceiling of the body')

    assert.deepEqual((await present(fresh, auth)).body, { presence: PRESENCE.unlocked, elevUntil: 0 }, 'the first unlock')
    assert.equal((await fresh.request(OP.list)).status, RES_STATUS.ok)
    fresh.leg.close()
  })

  test('a device without a credential only reads [E-8]: no challenge, no act; the session family stays', async () => {
    const paired = await bench.pair('TV da sala')
    tv = { device: paired.device, id: toHex(paired.device.result!.deviceId) }
    paired.fresh.leg.close()
    const s = await connect(tv.device)
    assert.equal(s.info!.presence, PRESENCE.noCredential)
    assert.equal((await s.request(OP.list)).status, RES_STATUS.ok, 'it reads')
    assert.equal((await s.request(OP.challenge, { purpose: 'unlock' })).status, RES_STATUS.presenceRequired, 'nothing to prove with')
    assert.equal((await act(s, auth, OP.revoke, { deviceId: id }, { proof: false })).status, RES_STATUS.presenceRequired)
    assert.equal((await s.request(OP.lock, {}, { actId: actId() })).status, RES_STATUS.ok, 'session.lock only lowers power')
    assert.equal((await s.request(OP.info)).body.presence, PRESENCE.noCredential)
    s.leg.close()
  })

  test('with a credential, the elevated act without its proof is refused; with it, it runs', async () => {
    const s = await connect()
    assert.equal(s.info!.presence, PRESENCE.unlocked, 'the unlock of the pairing session holds for the device')
    assert.equal((await act(s, auth, OP.revoke, { deviceId: tv.id }, { proof: false })).status, RES_STATUS.presenceRequired)
    assert.equal(bench.registry.get(tv.id)?.state, 'active')
    const tvSession = await connect(tv.device)
    const done = await act(s, auth, OP.revoke, { deviceId: tv.id })
    assert.equal(done.status, RES_STATUS.ok)
    assert.deepEqual([lastAudit(bench, 'device.revoke')?.result, lastAudit(bench, 'device.revoke')?.target], ['ok', tv.id])
    assert.ok(bench.notes.some((n) => n.note === 'revoke-device' && n.deviceId === id && n.target === tv.id))
    await until(() => tvSession.closed || undefined, 5_000, 'the revoked device closed')
    assert.equal(tvSession.closed!.code, CLOSE.revoked)
    assert.equal((await act(s, auth, OP.revoke, { deviceId: tv.id })).status, RES_STATUS.notFound, 'a revoked target is not found, after its proof')

    // The proof of one body does not serve another: the portal hashes the request it received.
    const c = await s.request(OP.challenge, { purpose: 'act', op: OP.revoke })
    const aid = actId()
    const chal = await assertionChallenge(s.session.sessionId, c.body.uvCtr as number, { purpose: 'act', op: OP.revoke, actId: aid, body: utf8(JSON.stringify({ deviceId: '00'.repeat(16) })) })
    const swapped = await s.request(OP.revoke, {}, { actId: aid, raw: utf8(JSON.stringify({ deviceId: id })), uvProof: await auth.assert(chal, c.body.uvCtr as number) })
    assert.equal(swapped.status, RES_STATUS.presenceRequired)
    assert.equal(lastAudit(bench, 'device.revoke')?.result, 'refused:challenge')
    assert.equal(bench.registry.get(id)?.state, 'active')
    s.leg.close()
  })

  test('a proof used twice (the same uvCtr) is refused; a proof of another session is refused', async () => {
    const a = await connect()
    const b = await connect()
    const c = await challenge(a, 'unlock')
    const proof = await auth.assert(c.challenge, c.uvCtr)
    assert.equal((await a.request(OP.assert, {}, { actId: actId(), uvProof: proof })).status, RES_STATUS.ok)
    assert.equal((await a.request(OP.assert, {}, { actId: actId(), uvProof: proof })).status, RES_STATUS.presenceRequired, 'the challenge is gone')
    assert.equal(lastAudit(bench, 'uv.assert')?.result, 'refused:challenge')

    // B's pending challenge has this counter; the proof signs the challenge of the same counter in session A.
    const cb = await challenge(b, 'unlock')
    const forA = await auth.assert(await assertionChallenge(a.session.sessionId, cb.uvCtr, { purpose: 'unlock' }), cb.uvCtr)
    assert.equal((await b.request(OP.assert, {}, { actId: actId(), uvProof: forA })).status, RES_STATUS.presenceRequired, 'another session')
    assert.equal(lastAudit(bench, 'uv.assert')?.result, 'refused:challenge')
    assert.equal((await b.request(OP.info, {}, { uvProof: forA })).status, RES_STATUS.badRequest, 'a proof where none is checked')
    // A valid proof clears the count of invalid ones, so the later tests start from zero.
    assert.equal((await present(a, auth)).status, RES_STATUS.ok)
    a.leg.close()
    b.leg.close()
  })

  test('elevation: a window of 15 min that a reconnection neither opens nor renews; session.lock closes it for every session', async () => {
    const s = await connect()
    const t0 = Math.floor(Date.now() / 1000)
    const el = await present(s, auth, 'elevate')
    assert.equal(el.status, RES_STATUS.ok)
    const until15 = el.body.elevUntil as number
    assert.ok(until15 >= t0 + 15 * 60 && until15 <= t0 + 15 * 60 + 2, 'ELEV_WINDOW from the assertion')
    const again = await connect()
    assert.deepEqual([again.info!.presence, again.info!.elevUntil], [PRESENCE.unlocked, until15], 'HS_DONE says the same window')
    assert.deepEqual((await again.request(OP.lock, {}, { actId: actId() })).body, { presence: PRESENCE.locked, elevUntil: 0 })
    assert.equal((await s.request(OP.list)).status, RES_STATUS.locked, 'the lock holds for the whole device')
    s.leg.close()
    again.leg.close()
    const third = await connect()
    assert.deepEqual([third.info!.presence, third.info!.elevUntil], [PRESENCE.locked, 0], 'reconnecting does not unlock')
    assert.equal((await present(third, auth)).status, RES_STATUS.ok)
    third.leg.close()
  })

  test('two assertions of the same device at once are verified one after the other: the second meets the counter the first wrote', async () => {
    const a = await connect()
    const b = await connect()
    const [ca, cb] = await Promise.all([challenge(a, 'unlock'), challenge(b, 'unlock')])
    const [pa, pb] = await Promise.all([auth.assert(ca.challenge, ca.uvCtr, { signCount: 5 }), auth.assert(cb.challenge, cb.uvCtr, { signCount: 5 })])
    const before = bench.audits().length
    const answers = await Promise.all([
      a.request(OP.assert, {}, { actId: actId(), uvProof: pa }),
      b.request(OP.assert, {}, { actId: actId(), uvProof: pb }),
    ])
    assert.deepEqual(answers.map((r) => r.status).sort(), [RES_STATUS.ok, RES_STATUS.presenceRequired])
    const lines = bench.audits().slice(before)
    assert.equal(lines.filter((l) => l.act === 'uv.sign-count').length, 1, 'the counter refusal has its own line')
    assert.deepEqual(lines.filter((l) => l.act === 'uv.assert').map((l) => l.result).sort(), ['ok:unlock', 'refused:sign-count'])
    assert.equal(bench.registry.get(id)?.credential?.signCount, 5, 'written before the answer')
    assert.equal(bench.asks.filter((x) => x.ask === 'sign-count').length, 1)
    a.leg.close()
    b.leg.close()
  })

  test('the credential outlives a restart of the portal; the presence does not', async () => {
    await bench.restart()
    const s = await connect()
    assert.deepEqual([s.info!.presence, s.info!.elevUntil], [PRESENCE.locked, 0], 'a credential, and locked: the memory went with the portal')
    assert.equal((await present(s, auth, 'unlock', { signCount: 5 })).status, RES_STATUS.presenceRequired, 'the stored counter came back too')
    assert.deepEqual((await present(s, auth, 'unlock', { signCount: 6 })).body, { presence: PRESENCE.unlocked, elevUntil: 0 })
    s.leg.close()
  })

  test('refusals by the counter do not count, nor proofs with no live challenge; five bad ones lock what was open and make the lock wait, and no session closes', async () => {
    const s = await connect()
    const c = await challenge(s, 'unlock')
    const late = await auth.assert(c.challenge, c.uvCtr, { signCount: 6 })
    await challenge(s, 'unlock') // replaced: the proof of the first one comes late
    for (let i = 0; i < 6; i++) {
      assert.equal((await s.request(OP.assert, {}, { actId: actId(), uvProof: late })).status, RES_STATUS.presenceRequired)
      assert.equal(lastAudit(bench, 'uv.assert')?.result, 'refused:challenge')
    }
    for (let i = 0; i < 4; i++) assert.equal((await present(s, auth, 'unlock', { signCount: 3 })).status, RES_STATUS.presenceRequired)
    for (let i = 0; i < 4; i++) assert.equal((await present(s, auth, 'unlock', { signCount: 7, origin: 'https://evil.example' })).status, RES_STATUS.presenceRequired)
    assert.equal(lastAudit(bench, 'uv.lockout'), undefined, 'six late proofs, four counter refusals and four invalid proofs: no lockout')
    assert.equal((await present(s, auth, 'unlock', { signCount: 7 })).status, RES_STATUS.ok, 'a valid proof starts the count again')
    const other = await connect()
    for (let i = 0; i < 4; i++) assert.equal((await present(s, auth, 'unlock', { signCount: 8, origin: 'https://evil.example' })).status, RES_STATUS.presenceRequired)
    assert.equal((await present(s, auth, 'unlock', { signCount: 8, origin: 'https://evil.example' })).status, RES_STATUS.presenceRequired)
    assert.deepEqual([lastAudit(bench, 'uv.lockout')?.result, lastAudit(bench, 'uv.lockout')?.deviceId], ['locked', id])
    for (const x of [s, other]) assert.equal((await x.request(OP.info)).body.presence, PRESENCE.locked, 'the unlock dropped, and the session answers')
    const { retryAt } = ((await s.request(OP.ways)).body as { lock: { retryAt?: number } }).lock
    const left = retryAt! * 1000 - Date.now()
    assert.ok(left > 25_000 && left <= 31_000, `${left}`)
    assert.equal((await present(other, auth, 'unlock', { signCount: 9 })).status, RES_STATUS.limit, 'a good proof meets the wait, after its challenge was given')
    assert.equal(lastAudit(bench, 'uv.assert')?.result, 'refused:locked-out')
    assert.deepEqual([s.closed, other.closed], [undefined, undefined])
    s.leg.close()
    other.leg.close()
  })
})

// Test 56 of fio-spec 9.2 (E-11): only a gesture resets the idle clock. A PWA that follows who waits and reads in the
// background for 16 min, by the portal's clock (an idle time of 15 min for every way), is locked at it; the session family stays, and a proof unlocks.
describe('idle by background reads (fio-spec 9.2 test 56)', () => {
  let bench: HouseBench
  let offsetMs = 0
  const STEP_MS = 30_000 // under HB_TIMEOUT: every step carries a record, so the session lives while the clock runs
  before(async () => {
    bench = await startHouseBench({
      origin: ORIGIN, now: () => Date.now() + offsetMs, presenceClock: { idleMs: IDLE_LOCK_MS },
      limits: { hsPerTicketPerMin: 1_000 },
    })
  })
  after(async () => { await bench?.stop() })

  test('16 min of attention.watch, attention.list, session.info and uv.challenge without a gesture: locked; uv.assert unlocks', async () => {
    const auth = await SoftAuthenticator.make()
    const fresh = bench.fresh
    const reg = await fresh.request(OP.register, await auth.register(await registrationChallenge(fresh.session.sessionId, bench.device.kD.pub)), { actId: actId() })
    assert.equal(reg.status, RES_STATUS.ok)
    fresh.leg.close()
    const s = await bench.connect()
    assert.equal((await present(s, auth)).status, RES_STATUS.ok, 'the last gesture: the unlock')
    assert.equal((await s.request(OP.watch)).status, RES_STATUS.ok)

    const steps = 32 // 16 min
    const idleSteps = 15 * 60_000 / STEP_MS
    for (let i = 1; i <= steps; i++) {
      offsetMs += STEP_MS
      const want = i < idleSteps ? RES_STATUS.ok : RES_STATUS.locked
      assert.equal((await s.request(i % 2 ? OP.list : OP.watch)).status, want, `background read at ${i * STEP_MS / 1000} s`)
      assert.equal((await s.request(OP.info)).status, RES_STATUS.ok, 'the session family answers')
      assert.equal((await s.request(OP.challenge, { purpose: 'unlock' })).status, RES_STATUS.ok, 'a challenge is no gesture')
    }
    assert.equal(s.closed, undefined, 'background reads keep the session, never the unlock')
    assert.equal((await s.request(OP.info)).body.presence, PRESENCE.locked)
    assert.equal((await s.request(OP.list)).status, RES_STATUS.locked)

    assert.deepEqual((await present(s, auth)).body, { presence: PRESENCE.unlocked, elevUntil: 0 }, 'uv.challenge + uv.assert unlock again')
    assert.equal((await s.request(OP.list)).status, RES_STATUS.ok)
    s.leg.close()
  })
})

// B-4 (B6 of the RR2 gate): the credential keeps the relying party it was registered with. Another origin of the PWA voids
// it (the device stays locked, and its attempts never count toward the lockout), with one security line and a native notice;
// a credential written before the fields were kept serves under no origin.
describe('a credential keeps its relying party; another origin of the PWA voids it', () => {
  let bench: HouseBench
  let auth: SoftAuthenticator
  let id: string
  const OTHER = 'https://other.example'
  before(async () => {
    bench = await startHouseBench({ origin: ORIGIN, limits: { hsPerTicketPerMin: 1_000 } })
    auth = await SoftAuthenticator.make()
    id = toHex(bench.device.result!.deviceId)
    const fresh = bench.fresh
    const reg = await fresh.request(OP.register, await auth.register(await registrationChallenge(fresh.session.sessionId, bench.device.kD.pub)), { actId: actId() })
    assert.equal(reg.status, RES_STATUS.ok)
    fresh.leg.close()
    await until(() => bench.house.status().sessions === 0 || undefined, 5_000, 'the pairing session gone')
  })
  after(async () => { await bench?.stop() })

  test('the same origin set again says nothing; another one leaves a line with the host and one notice', () => {
    const before = bench.notices.length
    bench.house.setRelyingParty(relyingParty(ORIGIN))
    assert.equal(lastAudit(bench, 'uv.credential-stale'), undefined)
    assert.equal(bench.notices.length, before)
    bench.house.setRelyingParty(relyingParty(OTHER))
    const line = lastAudit(bench, 'uv.credential-stale')
    assert.deepEqual([line?.result, line?.target], ['n:1', 'other.example'])
    assert.equal(bench.notices.length, before + 1)
    assert.match(bench.notices.at(-1)!, /endereço do app do celular mudou: um aparelho com biometria cadastrada fica trancado/)
  })

  test('under the other origin the device stays locked: the sixth attempt to unlock says "no credential", never locked-out', async () => {
    const s = await bench.connect()
    assert.equal(s.info!.presence, PRESENCE.locked)
    for (let i = 0; i < 6; i++) {
      assert.equal((await s.request(OP.challenge, { purpose: 'unlock' })).status, RES_STATUS.presenceRequired, `attempt ${i + 1}`)
      // A proof signed for any challenge: refused as of another origin, before any verification, without counting.
      const proof = await auth.assert(new Uint8Array(32), i + 1, { origin: OTHER })
      assert.equal((await s.request(OP.assert, {}, { actId: actId(), uvProof: proof })).status, RES_STATUS.presenceRequired)
      assert.equal(lastAudit(bench, 'uv.assert')?.result, 'refused:other-origin')
    }
    assert.equal(lastAudit(bench, 'uv.lockout'), undefined, 'no lockout')
    assert.equal(s.closed, undefined)
    assert.equal((await s.request(OP.list)).status, RES_STATUS.locked, 'it reads nothing')
    const row = bench.registry.get(id)!
    bench.house.upsertDevice({ ...structuredClone(row), ways: [] })
    assert.equal((await s.request(OP.list)).status, RES_STATUS.ok, 'no way at all is the person\'s choice to let it read')
    bench.house.upsertDevice(structuredClone(row))
    assert.equal((await s.request(OP.list)).status, RES_STATUS.locked)
    s.leg.close()
  })

  test('back to the origin of the registration the credential serves again; a stored row without the fields serves under none', async () => {
    bench.house.setRelyingParty(relyingParty(ORIGIN))
    await until(() => bench.house.status().sessions < 3 || undefined, 5_000, 'room for a session')
    const s = await bench.connect()
    assert.equal(s.info!.presence, PRESENCE.locked)
    assert.deepEqual((await present(s, auth)).body, { presence: PRESENCE.unlocked, elevUntil: 0 }, 'the refused attempts counted for nothing')
    s.leg.close()

    const dv = bench.registry.get(id)!
    const { rpId: _r, origin: _o, ...legacy } = dv.credential!
    bench.house.upsertDevice({ ...structuredClone(dv), credential: legacy })
    await until(() => bench.house.status().sessions < 3 || undefined, 5_000, 'room for a session')
    const old = await bench.connect()
    assert.equal(old.info!.presence, PRESENCE.locked, 'a credential of before: strict, the device stays locked')
    assert.equal((await old.request(OP.challenge, { purpose: 'unlock' })).status, RES_STATUS.presenceRequired)
    old.leg.close()
  })
})

describe('the registry keeps the credential (extensions/remote/rules.ts)', () => {
  const entry = (o: Partial<DeviceEntry> = {}): DeviceEntry => ({
    deviceId: 'ab'.repeat(16), pubD: '04' + '11'.repeat(64), name: 'x', access: 'code', state: 'active', scopes: [], createdAt: '2026-11-27T00:00:00.000Z',
    maxVerUsed: 1, tickets: [], usedKeyIds: [], denied: [], ...o,
  })
  const credential = { credentialId: b64url(new Uint8Array(16)), publicKey: '04' + '22'.repeat(64), signCount: 3, backupEligible: true }

  test('it reads back what it wrote; a malformed credential drops the entry; the screen sees only whether there is one', () => {
    const back = parseRegistry(serializeRegistry([entry({ credential })]))
    assert.deepEqual([back.dropped, back.devices[0]?.credential], [0, credential])
    assert.equal(parseRegistry(serializeRegistry([entry({ credential: { ...credential, publicKey: '04' } })])).dropped, 1)
    assert.equal(deviceView(entry({ credential: { ...credential, rpId: RP_ID, origin: ORIGIN } }), relyingParty(ORIGIN)).biometrics, true)
    assert.equal(deviceView(entry()).biometrics, false)
    assert.doesNotMatch(JSON.stringify(deviceView(entry({ credential }))), /2222|credentialId/)
  })

  test('the relying party of the credential: both fields or neither; the screen says biometrics only under the same origin', () => {
    const kept = { ...credential, rpId: RP_ID, origin: ORIGIN }
    assert.deepEqual(parseRegistry(serializeRegistry([entry({ credential: kept })])).devices[0]?.credential, kept)
    assert.equal(parseRegistry(serializeRegistry([entry({ credential: { ...credential, rpId: RP_ID } })])).dropped, 1, 'one without the other')
    assert.equal(parseRegistry(serializeRegistry([entry({ credential: { ...kept, origin: 'https://x.example/path' } })])).dropped, 1)
    assert.equal(deviceView(entry({ credential: kept }), relyingParty(ORIGIN)).biometrics, true)
    assert.equal(deviceView(entry({ credential: kept }), relyingParty('https://other.example')).biometrics, false)
    assert.equal(deviceView(entry({ credential: kept })).biometrics, false, 'no address of the app: no biometrics')
    assert.equal(deviceView(entry({ credential }), relyingParty(ORIGIN)).biometrics, false, 'a row of before serves under none')
    assert.equal(deviceView(entry({ credential: kept }), relyingParty('https://other.example')).stale, true, 'it had one: locked, not a reader')
    assert.equal(deviceView(entry({ credential: kept }), relyingParty(ORIGIN)).stale, undefined)
    assert.equal(deviceView(entry(), relyingParty(ORIGIN)).stale, undefined, 'it never had one')
  })
})

describe('the lock by lack of use (DevicePresence)', () => {
  const T = 1_000_000_000
  const BOTH = ['lock', 'code'] as const
  const state = (p: DevicePresence, now: number, ways: readonly ('lock' | 'code')[] = BOTH): unknown[] => [p.presence(now), p.idleLocked(now, ways)]
  const open = [PRESENCE.unlocked, false], idle = [PRESENCE.locked, true], shut = [PRESENCE.locked, false]
  /** Opened by `by` at T and locked by lack of use. */
  const idled = (by: 'lock' | 'code'): { p: DevicePresence; at: number } => {
    const p = new DevicePresence(), at = T + (by === 'lock' ? IDLE_LOCK_BY_LOCK_MS : IDLE_LOCK_MS)
    p.unlock(T, by)
    assert.deepEqual(state(p, at), idle)
    return { p, at }
  }

  test('8 h when the device\'s own lock opened it, 15 min when a code did; the last unlock decides, and a gesture renews its own time', () => {
    assert.deepEqual({ ...PRESENCE_CLOCK }, { idleMs: 15 * 60_000, idleLockMs: 8 * 3600_000, absMs: 12 * 3600_000 })
    for (const [by, ms] of [['lock', 8 * 3600_000], ['code', 15 * 60_000]] as const) {
      const p = new DevicePresence()
      p.unlock(T, by)
      assert.deepEqual(state(p, T + ms - 1), open, by)
      p.gesture(T + ms - 1)
      assert.deepEqual(state(p, T + ms), open, by)
    }
    const p = new DevicePresence()
    p.unlock(T, 'lock')
    p.unlock(T + 1, 'code')
    assert.deepEqual(state(p, T + 1 + IDLE_LOCK_MS), idle, 'a code over the lock: 15 min')
    p.unlock(T, 'code')
    p.elevate(T + 1, 'lock')
    assert.deepEqual(state(p, T + 1 + IDLE_LOCK_MS), open, 'the lock over a code: 8 h')
    assert.equal(p.elevUntilS(T + 1 + IDLE_LOCK_MS + 1000), 0, 'the window stays at 15 min')
  })

  test('the ceiling of 12 h holds for both, and is no lack of use, nor is what comes past it', () => {
    for (const by of BOTH) {
      const p = new DevicePresence()
      p.unlock(T, by)
      for (let t = T; t < T + ABS_LOCK_MS; t += IDLE_LOCK_MS / 2) p.gesture(t)
      assert.deepEqual(state(p, T + ABS_LOCK_MS - 1), open)
      assert.deepEqual(state(p, T + ABS_LOCK_MS), shut, by)
      const q = idled(by).p
      assert.deepEqual(state(q, T + ABS_LOCK_MS - 1), idle)
      assert.deepEqual(state(q, T + ABS_LOCK_MS), shut, 'the reason ends with the 12 h of that unlock')
      const r = new DevicePresence()
      r.unlock(T, by)
      assert.deepEqual(state(r, T + ABS_LOCK_MS + 1), shut, 'both passed before anybody asked')
    }
  })

  test('no reason when it never opened, was locked, or was locked out, before or after the lack of use', () => {
    assert.deepEqual(state(new DevicePresence(), T), shut)
    const p = new DevicePresence()
    p.unlock(T, 'lock')
    p.lock()
    assert.deepEqual(state(p, T + 1), shut)
    p.unlock(T, 'lock')
    p.lock()
    assert.deepEqual(state(p, T + IDLE_LOCK_BY_LOCK_MS), shut, 'locked by the person, however long after')
    const a = idled('lock')
    a.p.lock()
    assert.deepEqual(state(a.p, a.at), shut)
    for (const way of BOTH) {
      const b = idled('lock')
      for (let i = 0; i < 4; i++) assert.equal(b.p.invalid(way, b.at), 'invalid')
      assert.equal(b.p.invalid(way, b.at), 'locked-out')
      assert.deepEqual(state(b.p, b.at), shut)
    }
    const c = idled('code')
    c.p.unlock(c.at, 'code')
    assert.deepEqual(state(c.p, c.at), open)
    c.p.lock()
    assert.deepEqual(state(c.p, c.at), shut)
  })

  test('no reason once the way that opened it is taken away, even if it comes back; another way says nothing', () => {
    for (const by of BOTH) {
      const other = by === 'lock' ? 'code' : 'lock'
      const { p, at } = idled(by)
      assert.equal(p.keep([by], at), false)
      assert.deepEqual(state(p, at), idle, 'the other way went')
      assert.deepEqual(state(p, at, [other]), shut, 'not a way of the device now')
      assert.equal(p.keep([other], at), false)
      assert.deepEqual(state(p, at), shut)
      const q = new DevicePresence()
      q.unlock(T, by)
      assert.equal(q.keep([other], T + 1), true)
      assert.deepEqual(state(q, T + 1), shut)
      const r = new DevicePresence()
      r.unlock(T, by)
      r.keep([other], at) // the lack of use is only seen here
      assert.deepEqual(state(r, at), shut)
    }
  })
})

describe('what a locked device is told, through a real House', () => {
  const PAGE = OP_CODES['channels.page'], SAY = OP_CODES['channels.say']
  const STEP_MS = 21_000 // over the idle time of this bench, under HB_TIMEOUT
  let offsetMs = 0
  let room = true
  let bench: HouseBench
  let auth: SoftAuthenticator
  let s: DeviceSession
  let id: string
  const asked: string[] = []
  /** Set, tetherd holds each read until let go. */
  let held: (() => void)[] | undefined
  let result: unknown = { channels: [], lines: [] }
  const attention = new AttentionView()
  const writes: PipeWrites = {
    get room() { return room }, inflight: 0, late: 0,
    write: () => { const answer = Promise.resolve({ line: { seq: 1 } }); return { answer, settled: answer.then((result) => ({ ok: true as const, result })) } },
  }
  const why = async (op = OP.list, on = s): Promise<unknown[]> => { const r = await on.request(op, op === PAGE ? { channel: 'c_1' } : {}); return [r.status, r.body] }
  const IDLE = [RES_STATUS.locked, { error: 'idle-lock' }], BARE = [RES_STATUS.locked, {}]
  const pass = async (ms = STEP_MS): Promise<void> => {
    for (let left = ms; left > 0; left -= STEP_MS) { offsetMs += Math.min(left, STEP_MS); await new Promise((r) => setTimeout(r, 150)) }
  }
  const unlock = async (): Promise<void> => { assert.equal((await present(s, auth)).status, RES_STATUS.ok) }
  before(async () => {
    bench = await startHouseBench({
      origin: ORIGIN, now: () => Date.now() + offsetMs, presenceClock: { idleMs: 20_000, absMs: 100_000 }, attention, writes,
      reads: pipeReads(async (b) => { asked.push(b.name); if (held) await new Promise<void>((go) => { held!.push(go) }); return { result } }), limits: { hsPerTicketPerMin: 1_000 },
    })
    s = bench.fresh
    id = toHex(bench.device.result!.deviceId)
  })
  after(async () => { await bench?.stop() })

  test('never unlocked: no reason; idle: `idle-lock`, to every session of the device, until the person locks it', async () => {
    assert.deepEqual(await why(), BARE)
    auth = await registerAndUnlock(s, bench.device.kD.pub)
    await pass()
    assert.deepEqual(await why(), IDLE)
    assert.deepEqual(await why(OP.list, await bench.connect()), IDLE)
    assert.equal((await s.request(OP.lock, {}, { actId: actId() })).status, RES_STATUS.ok)
    assert.deepEqual(await why(), BARE)
  })

  test('idle, it gets no event and no answer of a read; unlocked, it gets them', async () => {
    await unlock()
    assert.equal((await s.request(OP.watch)).status, RES_STATUS.ok)
    const changes = (): number => s.events.filter((e) => e.evt === EVT.attentionChanged.code).length
    const waits = (slotId: string): void => attention.state({ slotId, attention: 'waiting' } as SlotState)
    await pass()
    const from = s.events.length, reads = asked.length
    waits('s-1')
    for (const op of [OP.list, OP.watch, PAGE]) assert.deepEqual(await why(op), IDLE)
    await new Promise((r) => setTimeout(r, 400))
    assert.deepEqual([s.events.length, asked.length], [from, reads], 'nothing told, and tetherd not even asked')
    await unlock()
    const seen = changes()
    waits('s-2')
    await until(() => changes() > seen || undefined, 3_000, 'the event after the unlock')
    assert.equal((await why())[0], RES_STATUS.ok)
    assert.equal((await why(PAGE))[0], RES_STATUS.ok)
    assert.equal(asked.length, reads + 1)
  })

  test('a request that waited while the time ran out is told the same as it starts', async () => {
    await unlock()
    const say = (): Promise<{ status: number; body: Record<string, unknown> }> => s.request(SAY, { channel: 'c_1', text: 'oi' }, { actId: actId() })
    for (const locks of [false, true]) {
      room = false
      const waited = say()
      await s.request(OP.info)
      if (locks) await s.request(OP.lock, {}, { actId: actId() })
      else await pass()
      room = true
      const r = await waited
      assert.deepEqual([r.status, r.body], locks ? BARE : IDLE)
      await unlock()
    }
  })

  test('a read that tetherd answers after the lock, or after its scope was taken away, brings nothing of what was read', async () => {
    await unlock()
    const other = await bench.connect()
    const scoped = (scopes: string[]): void => { bench.house.upsertDevice(structuredClone({ ...bench.registry.get(id)!, scopes })) }
    const all = [...bench.registry.get(id)!.scopes]
    for (const [shut, told] of [
      [() => other.request(OP.lock, {}, { actId: actId() }), BARE],
      [() => pass(), IDLE],
      [async () => scoped(all.filter((x) => x !== 'channels')), [RES_STATUS.noScope, {}]],
    ] as const) {
      held = []
      const read = why(PAGE)
      await until(() => held!.length === 1 || undefined, 3_000, 'the read at tetherd')
      await shut()
      const go = held
      held = undefined
      for (const h of go) h()
      assert.deepEqual(await read, told)
      scoped(all)
      await unlock()
    }
    assert.equal((await why(PAGE))[0], RES_STATUS.ok)
    other.leg.close()
  })

  test('answers that wait for a slow link when the device locks do not leave after it', async () => {
    await unlock()
    const other = await bench.connect()
    const before = result
    result = { events: Array.from({ length: 30 }, (_, i) => ({ id: `e${i}`, kind: 'agent', text: 'x'.repeat(6800), pos: i })), cursor: null, degraded: false }
    const from = asked.length
    // Its end of the relay takes nothing until let go.
    let free!: () => void
    const jam = new Promise<void>((go) => { free = go })
    const next = s.leg.next.bind(s.leg)
    s.leg.next = async (ms) => { const f = await next(ms); await jam; return f }
    try {
      const reads = Array.from({ length: 6 }, (_, i) => s.request(OP_CODES['direct.read'], { slotId: `a${i}` }))
      await until(() => asked.length >= from + 3 || undefined, 3_000, 'more read than the link takes')
      await new Promise((r) => setTimeout(r, 300))
      const done = asked.length - from
      assert.equal((await other.request(OP.lock, {}, { actId: actId() })).status, RES_STATUS.ok)
      free()
      const got = await Promise.all(reads)
      const open = got.filter((r) => r.status === RES_STATUS.ok).length
      for (const r of got) if (r.status !== RES_STATUS.ok) assert.deepEqual([r.status, r.body], BARE)
      assert.ok(open > 0 && open < done, `${open} left before the lock, of ${done} read`)
    } finally { free(); s.leg.next = next; result = before; other.leg.close() }
    await unlock()
  })

  test('no reason after five wrong proofs, the ceiling, the way taken away, nor in a new portal', async () => {
    await pass()
    assert.deepEqual(await why(), IDLE)
    for (let i = 0; i < 5; i++) assert.equal((await present(s, auth, 'unlock', { origin: 'https://evil.example' })).status, RES_STATUS.presenceRequired)
    assert.deepEqual(await why(), BARE, 'locked out')
    await pass(2 * STEP_MS) // the wait of the lock
    await unlock()
    await pass()
    assert.deepEqual(await why(), IDLE)
    await pass(4 * STEP_MS)
    assert.deepEqual(await why(), BARE, 'past the ceiling of that unlock')
    await unlock()
    await pass()
    assert.deepEqual(await why(), IDLE)
    const ways = (w: ('lock' | 'code')[]): void => { bench.registry.get(id)!.ways = w; bench.tell(id) }
    ways(['code'])
    ways(['lock'])
    assert.deepEqual(await why(), BARE, 'its way went and came back')
    await unlock()
    await pass()
    assert.deepEqual(await why(), IDLE)
    await bench.restart()
    s = await bench.connect()
    assert.deepEqual(await why(), BARE)
  })
})
