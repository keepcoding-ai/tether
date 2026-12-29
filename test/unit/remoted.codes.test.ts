// The authenticator code against the portal (src/remoted/codes.ts, house.ts): what it opens, and the attacks it must refuse:
// a code used again (same device, another one, after a restart), a code of one act on another, guesses across reconnections
// and across devices, a device unpaired, revoked or not allowed the code, a device that tries to choose its own ways, and
// the key or a code anywhere it can be read. A House in this process and the extension's own key store, throwaway keys.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { b64url, fromB64url, toHex, utf8, type Bytes } from '../../src/remote/bytes.ts'
import { assertionChallenge, codeProof, OP_CODES, PRESENCE, RES_STATUS, type Way } from '../../src/remote/index.ts'
import { importTotpKey, totpCode, totpStep } from '../../src/remote/totp.ts'
import { CodeKeyFeed } from '../../src/remoted/codes.ts'
import { LIMITS } from '../../src/remoted/limits.ts'
import { parseTotpFile } from '../../src/remoted/totpfile.ts'
import { act as lockAct, actId, ORIGIN, present, registerAndUnlock, type SoftAuthenticator } from './remoted.authenticator.ts'
import { keyOfUri } from './remote.authenticator-app.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { until, type DeviceReply, type DeviceSession, type TestDevice } from './remoted.helpers.ts'

const OP = { info: 0x0001, challenge: 0x0003, assert: 0x0004, lock: 0x0007, ways: OP_CODES['uv.ways'], list: 0x0100, revoke: 0x0601 }
const FREE = { hsPerTicketPerMin: 1_000 }
const PC = 'Navegador (Windows)'

/** The phone with the authenticator app, over a clock the test moves: every code it showed is kept for the leak test. */
class Phone {
  readonly shown = new Set<string>()
  readonly secrets: string[] = []
  secret!: Bytes
  offsetMs = 0
  now = (): number => Date.now() + this.offsetMs
  async code(step = 0): Promise<string> {
    const c = await totpCode(await importTotpKey(this.secret), totpStep(this.now()) + step)
    this.shown.add(c)
    return c
  }
  /** A code that is none of the good ones now. */
  async bad(): Promise<string> {
    const good = await Promise.all([-1, 0, 1, 2].map((s) => this.code(s)))
    for (let n = 0; ; n++) { const c = String(n).padStart(6, '0'); if (!good.includes(c)) return c }
  }
  /** The next code: nothing before it can be good or spent. */
  tick(): void { this.offsetMs += 30_000 }
  /** The person makes a key on the machine and confirms it. */
  async enroll(bench: HouseBench): Promise<void> {
    const { uri } = await bench.codes.make(1, 'casa')
    const { text, secret } = keyOfUri(uri)
    this.secret = secret
    this.secrets.push(text, b64url(this.secret), toHex(this.secret))
    assert.deepEqual(await bench.codes.confirm(1, await this.code()), { confirmed: true })
    await new Promise((r) => setTimeout(r, 50)) // the portal reads its file
    this.tick()
  }
}

async function assertCode(s: DeviceSession, code: string, purpose: 'unlock' | 'elevate' = 'unlock'): Promise<DeviceReply> {
  const c = await s.request(OP.challenge, { purpose })
  assert.equal(c.status, RES_STATUS.ok, `uv.challenge: ${JSON.stringify(c)}`)
  return s.request(OP.assert, {}, { actId: actId(), uvProof: await codeProof(c.body.uvCtr as number, fromB64url(c.body.challenge as string), code) })
}

/** An act proved by a code; `sent` differs from what the code was bound to when a test cheats. */
async function actCode(s: DeviceSession, code: string, body: Record<string, unknown>, cheat: { body?: Record<string, unknown>; op?: number } = {}): Promise<DeviceReply> {
  const raw = utf8(JSON.stringify(body)), id = actId()
  const c = await s.request(OP.challenge, { purpose: 'act', op: cheat.op ?? OP.revoke })
  assert.equal(c.status, RES_STATUS.ok, `uv.challenge act: ${JSON.stringify(c)}`)
  const chal = await assertionChallenge(s.session.sessionId, c.body.uvCtr as number, { purpose: 'act', op: cheat.op ?? OP.revoke, actId: id, body: raw })
  return s.request(OP.revoke, {}, { actId: id, raw: cheat.body ? utf8(JSON.stringify(cheat.body)) : raw, uvProof: await codeProof(c.body.uvCtr as number, chal, code) })
}

const idOf = (d: TestDevice): string => toHex(d.result!.deviceId)
const refusal = (r: DeviceReply): unknown[] => [r.status, r.body.error]
const setWays = (bench: HouseBench, id: string, ways: Way[]): void => { bench.registry.get(id)!.ways = ways; bench.tell(id) }
const audited = (bench: HouseBench, act: string): string | undefined => bench.audits().filter((l) => l.act === act).at(-1)?.result
async function connect(bench: HouseBench, d?: TestDevice): Promise<DeviceSession> {
  await until(() => bench.house.status().sessions < 3 || undefined, 5_000, 'room for one more session')
  return bench.connect(d)
}

describe('the authenticator code', () => {
  const phone = new Phone()
  const logs: string[] = []
  const replies: string[] = []
  let bench: HouseBench
  let pc: TestDevice, pc2: TestDevice, tv: TestDevice
  let s: DeviceSession
  const note = <T extends DeviceReply>(r: T): T => { replies.push(JSON.stringify(r)); return r }
  before(async () => {
    bench = await startHouseBench({ origin: ORIGIN, now: phone.now, limits: FREE, log: (m) => { logs.push(m) } })
    bench.fresh.leg.close()
    for (const name of [PC, PC, 'TV']) {
      const p = await bench.pair(name)
      p.fresh.leg.close()
      if (!pc) pc = p.device; else if (!pc2) pc2 = p.device; else tv = p.device
    }
  })
  after(async () => { await bench?.stop() })

  test('no key made: the way is not offered, and a computer with no lock only reads, as before', async () => {
    assert.deepEqual([bench.registry.get(idOf(pc))?.ways, bench.registry.get(idOf(bench.device))?.ways], [['lock', 'code'], ['lock']], 'the defaults at the pairing')
    s = await connect(bench, pc)
    assert.equal(s.info!.presence, PRESENCE.noCredential)
    assert.deepEqual((await s.request(OP.ways)).body, { lock: { state: 'absent' }, code: { state: 'absent' } })
    assert.equal((await s.request(OP.list)).status, RES_STATUS.ok)
    assert.equal((await s.request(OP.challenge, { purpose: 'unlock' })).status, RES_STATUS.presenceRequired)
    s.leg.close()
  })

  test('an already paired device unlocks with a code, without pairing again; elevate opens the window WebAuthn opens', async () => {
    await phone.enroll(bench)
    s = await connect(bench, pc)
    assert.equal(s.info!.presence, PRESENCE.locked)
    assert.deepEqual((await s.request(OP.ways)).body, { lock: { state: 'absent' }, code: { state: 'ready' } })
    assert.equal((await s.request(OP.list)).status, RES_STATUS.locked)
    const r = note(await assertCode(s, await phone.code()))
    assert.deepEqual([r.status, r.body], [RES_STATUS.ok, { presence: PRESENCE.unlocked, elevUntil: 0 }])
    assert.equal(audited(bench, 'uv.assert'), 'ok:unlock:code')
    assert.equal((await s.request(OP.list)).status, RES_STATUS.ok)
    phone.tick()
    const e = note(await assertCode(s, await phone.code(), 'elevate'))
    const left = (e.body.elevUntil as number) - phone.now() / 1000
    assert.ok(e.status === RES_STATUS.ok && left > 15 * 60 - 5 && left <= 15 * 60 + 1, `${left}`)
  })

  test('replay: the same code again, by the same device, by another one, and after a restart of the portal', async () => {
    phone.tick()
    const code = await phone.code()
    assert.equal((await assertCode(s, code)).status, RES_STATUS.ok)
    assert.deepEqual(refusal(note(await assertCode(s, code))), [RES_STATUS.presenceRequired, 'code-used'], 'same device')
    const other = await connect(bench, pc2)
    assert.deepEqual(refusal(note(await assertCode(other, code))), [RES_STATUS.presenceRequired, 'code-used'], 'another device')
    assert.deepEqual(refusal(await assertCode(other, await phone.code(-1))), [RES_STATUS.presenceRequired, 'code-used'], 'an older one, never typed')
    assert.equal((await other.request(OP.list)).status, RES_STATUS.locked)
    await bench.restart()
    s = await connect(bench, pc)
    assert.equal(s.info!.presence, PRESENCE.locked)
    assert.deepEqual(refusal(note(await assertCode(s, code))), [RES_STATUS.presenceRequired, 'code-used'], 'after the restart')
    phone.tick()
    assert.equal((await assertCode(s, await phone.code())).status, RES_STATUS.ok, 'the next one serves')
  })

  test('two devices with the same code at the same instant: one of them only', async () => {
    phone.tick()
    const other = await connect(bench, pc2)
    const code = await phone.code()
    const got = await Promise.all([assertCode(s, code), assertCode(other, code)])
    assert.deepEqual(got.map((r) => r.status).sort(), [RES_STATUS.ok, RES_STATUS.presenceRequired].sort())
    assert.equal(got.filter((r) => r.body.error === 'code-used').length, 1)
    other.leg.close()
  })

  test('a code is of one act: another body or another act is refused, and nothing runs; the window does not stand for it', async () => {
    phone.tick()
    assert.equal((await assertCode(s, await phone.code(), 'elevate')).status, RES_STATUS.ok)
    const bare = await s.request(OP.revoke, { deviceId: idOf(tv) }, { actId: actId() })
    assert.equal(bare.status, RES_STATUS.presenceRequired, 'an open window, no code: refused')
    phone.tick()
    const code = await phone.code()
    assert.deepEqual(refusal(note(await actCode(s, code, { deviceId: '00'.repeat(16) }, { body: { deviceId: idOf(tv) } }))), [RES_STATUS.presenceRequired, 'code-wrong'], 'the code of act A on act B')
    assert.equal((await actCode(s, code, { deviceId: idOf(tv) }, { op: OP_CODES['agents.forget'] })).status, RES_STATUS.presenceRequired, 'the code of another operation')
    assert.equal(bench.registry.get(idOf(tv))?.state, 'active')
    // An unlock's answer on an act.
    const u = await s.request(OP.challenge, { purpose: 'unlock' })
    const crossed = await s.request(OP.revoke, { deviceId: idOf(tv) }, { actId: actId(), uvProof: await codeProof(u.body.uvCtr as number, fromB64url(u.body.challenge as string), code) })
    assert.equal(crossed.status, RES_STATUS.presenceRequired)
    assert.equal(bench.registry.get(idOf(tv))?.state, 'active')
    // Bound to the act, the same code serves it, once.
    const ok = note(await actCode(s, code, { deviceId: idOf(tv) }))
    assert.equal(ok.status, RES_STATUS.ok, JSON.stringify(ok))
    await until(() => bench.registry.get(idOf(tv))?.state === 'revoked' || undefined, 2_000, 'the act done')
    assert.deepEqual(refusal(await actCode(s, code, { deviceId: idOf(pc2) })), [RES_STATUS.presenceRequired, 'code-used'], 'a new act wants a new code')
    assert.equal(bench.registry.get(idOf(pc2))?.state, 'active')
  })

  test('the person takes the code from the device: its sessions lock at once, and a good code opens nothing', async () => {
    phone.tick()
    assert.equal((await assertCode(s, await phone.code())).status, RES_STATUS.ok)
    setWays(bench, idOf(pc), ['lock'])
    assert.deepEqual((await s.request(OP.ways)).body, { lock: { state: 'absent' }, code: { state: 'off' } })
    phone.tick()
    const c = await s.request(OP.challenge, { purpose: 'unlock' })
    assert.equal(c.status, RES_STATUS.presenceRequired, 'nothing to prove with')
    // Allowed again: what the code had opened did not stay open behind it.
    setWays(bench, idOf(pc), ['lock', 'code'])
    assert.equal((await s.request(OP.info)).body.presence, PRESENCE.locked)
    // Taken between the challenge and the answer.
    const c2 = await s.request(OP.challenge, { purpose: 'unlock' })
    setWays(bench, idOf(pc), [])
    const late = await s.request(OP.assert, {}, { actId: actId(), uvProof: await codeProof(c2.body.uvCtr as number, fromB64url(c2.body.challenge as string), await phone.code()) })
    assert.deepEqual(refusal(note(late)), [RES_STATUS.presenceRequired, 'code-off'])
    setWays(bench, idOf(pc), ['lock', 'code'])
    assert.equal((await s.request(OP.info)).body.presence, PRESENCE.locked)
  })

  test('a device cannot choose its ways: no body of any session operation changes them', async () => {
    const before = JSON.stringify(bench.registry.get(idOf(pc))?.ways)
    for (const body of [{ ways: ['code'] }, { code: 'on', lock: 'on' }]) {
      assert.equal((await s.request(OP.ways, body)).status, RES_STATUS.badRequest)
      assert.equal((await s.request(OP.assert, body, { actId: actId() })).status !== RES_STATUS.ok, true)
    }
    const sent = await s.request(OP.ways)
    assert.deepEqual(Object.keys(sent.body).sort(), ['code', 'lock'])
    assert.equal(JSON.stringify(bench.registry.get(idOf(pc))?.ways), before)
    assert.equal(bench.asks.some((a) => 'ways' in a), false, 'the portal has no way to ask for it')
  })

  test('a new key that waits changes nothing: the old one serves, a code of the new one does not, and a restart forgets it', async () => {
    phone.tick()
    const oldSecret = phone.secret
    const waiting = keyOfUri(bench.codes.make(1, 'casa').uri)
    phone.secrets.push(waiting.text, b64url(waiting.secret), toHex(waiting.secret))
    assert.ok(bench.codes.status().state === 'on' && bench.codes.status().pendingUntil)
    phone.secret = waiting.secret
    const ofWaiting = await phone.code()
    phone.secret = oldSecret
    assert.deepEqual(refusal(await assertCode(s, ofWaiting)), [RES_STATUS.presenceRequired, 'code-wrong'], 'the waiting key opens nothing')
    assert.equal((await assertCode(s, await phone.code())).status, RES_STATUS.ok, 'the old one serves')
    await bench.restart() // in the middle: the waiting key was in memory alone
    assert.deepEqual([bench.codes.status().state, bench.codes.status().pendingUntil], ['on', undefined])
    assert.deepEqual(await bench.codes.confirm(1, ofWaiting), { confirmed: false, why: 'over', triesLeft: 0 })
    s = await connect(bench, pc)
    phone.tick()
    assert.equal((await assertCode(s, await phone.code())).status, RES_STATUS.ok, 'abandoned: the old one still serves')
  })

  test('the confirmation swaps the keys at once: what the old one opened locks, its codes stop, and the count of the new one starts clean', async () => {
    phone.tick()
    assert.equal((await assertCode(s, await phone.code())).status, RES_STATUS.ok)
    const oldSecret = phone.secret
    await phone.enroll(bench)
    assert.equal((await s.request(OP.info)).body.presence, PRESENCE.locked)
    const fresh = phone.secret
    phone.secret = oldSecret
    const old = await phone.code()
    phone.secret = fresh
    assert.deepEqual(refusal(await assertCode(s, old)), [RES_STATUS.presenceRequired, 'code-wrong'])
    await bench.restart()
    s = await connect(bench, pc)
    assert.deepEqual(refusal(await assertCode(s, old)), [RES_STATUS.presenceRequired, 'code-wrong'], 'nor after a restart')
    assert.equal((await assertCode(s, await phone.code())).status, RES_STATUS.ok)
  })

  test('a revoked device gets no session and its open one is closed; one that never paired has no session to send a code in', async () => {
    const open = await connect(bench, pc2)
    phone.tick()
    assert.equal((await actCode(s, await phone.code(), { deviceId: idOf(pc2) })).status, RES_STATUS.ok)
    await until(() => open.closed || undefined, 5_000, 'the revoked device closed')
    await assert.rejects(bench.connect(pc2), /connect failed/)
    await assert.rejects(bench.connect(tv), /connect failed/)
    const { TestDevice } = await import('./remoted.helpers.ts')
    await assert.rejects((await TestDevice.make(bench.relay)).connect(), /not paired/)
    const forged = await TestDevice.make(bench.relay)
    forged.result = pc.result! // the ticket, the pin and the admission key of a paired one, without the key of the device
    forged.kA = pc.kA
    assert.ok('failed' in await forged.connect())
  })

  test('the key and the codes are in nothing that leaves the check: log, audit, notes, notices, asks, answers, the relay\'s bytes', () => {
    const said = [...logs, ...replies, ...bench.notices, ...bench.notes.map((n) => JSON.stringify(n)), ...bench.asks.map((a) => JSON.stringify(a)), JSON.stringify([...bench.registry.values()])].join('\n')
    const wire = bench.relay.allBytes().toString('latin1')
    assert.deepEqual([phone.shown.size >= 10, phone.secrets.length, replies.length >= 8], [true, 9, true], `${phone.shown.size} codes, ${replies.length} answers`)
    for (const k of phone.secrets) assert.ok(!said.toLowerCase().includes(k.toLowerCase()) && !wire.includes(k), 'the key')
    for (const c of phone.shown) assert.ok(!new RegExp(`(?<![0-9a-zA-Z])${c}(?![0-9a-zA-Z])`).test(said) && !wire.includes(c), 'a code')
  })
})

describe('both ways on one device', () => {
  const phone = new Phone()
  let bench: HouseBench
  let auth: SoftAuthenticator
  let s: DeviceSession
  let id: string
  before(async () => {
    bench = await startHouseBench({ origin: ORIGIN, now: phone.now, limits: FREE })
    auth = await registerAndUnlock(bench.fresh, bench.device.kD.pub)
    bench.fresh.leg.close()
    id = idOf(bench.device)
    await phone.enroll(bench)
    s = await connect(bench)
  })
  after(async () => { await bench?.stop() })

  test('a device of before keeps its lock and is not offered the code until the person allows it', async () => {
    delete bench.registry.get(id)!.ways
    bench.tell(id)
    assert.equal((await s.request(OP.info)).body.presence, PRESENCE.unlocked, 'the new key locked nobody out')
    assert.deepEqual((await s.request(OP.ways)).body, { lock: { state: 'ready' }, code: { state: 'off' } })
    assert.deepEqual(refusal(await assertCode(s, await phone.code())), [RES_STATUS.presenceRequired, 'code-off'], 'forbidden by the policy, though it has a challenge')
    assert.equal((await present(s, auth)).status, RES_STATUS.ok)
    assert.equal((await lockAct(s, auth, OP.revoke, { deviceId: '00'.repeat(16) })).status, RES_STATUS.notFound, 'its lock proves an act as before')
  })

  test('only what the removed way opened closes: the lock\'s unlock outlives the code, not a window the code opened', async () => {
    setWays(bench, id, ['lock', 'code'])
    assert.equal((await present(s, auth)).status, RES_STATUS.ok)
    setWays(bench, id, ['lock'])
    assert.equal((await s.request(OP.info)).body.presence, PRESENCE.unlocked)
    setWays(bench, id, ['lock', 'code'])
    phone.tick()
    assert.equal((await assertCode(s, await phone.code(), 'elevate')).status, RES_STATUS.ok)
    assert.equal((await present(s, auth)).status, RES_STATUS.ok, 'the lock unlocks on top of it; the window is still the code\'s')
    setWays(bench, id, ['lock'])
    assert.deepEqual((await s.request(OP.info)).body.presence, PRESENCE.locked)
    assert.equal((await present(s, auth)).status, RES_STATUS.ok)
    setWays(bench, id, ['code'])
    assert.equal((await s.request(OP.info)).body.presence, PRESENCE.locked, 'and the other way round')
    const c = await s.request(OP.challenge, { purpose: 'unlock' })
    const byLock = await s.request(OP.assert, {}, { actId: actId(), uvProof: await auth.assert(fromB64url(c.body.challenge as string), c.body.uvCtr as number) })
    assert.equal(byLock.status, RES_STATUS.presenceRequired)
    assert.match(audited(bench, 'uv.assert')!, /lock-off/)
  })

  test('idle: 15 min after a code, 8 h after the lock, and a key that goes takes the reason with it', async () => {
    setWays(bench, id, ['lock', 'code'])
    const later = async (ms: number): Promise<unknown[]> => {
      s.leg.close()
      await until(() => bench.house.status().sessions === 0 || undefined, 5_000, 'no session while the clock jumps')
      phone.offsetMs += ms
      s = await connect(bench)
      const r = await s.request(OP.list)
      return [r.status, r.body.error]
    }
    const IDLE = [RES_STATUS.locked, 'idle-lock'], MIN = 60_000
    assert.equal((await present(s, auth)).status, RES_STATUS.ok)
    assert.deepEqual(await later(8 * 60 * MIN - MIN), [RES_STATUS.ok, undefined])
    assert.deepEqual(await later(MIN), IDLE)
    assert.equal((await present(s, auth)).status, RES_STATUS.ok)
    assert.equal((await assertCode(s, await phone.code())).status, RES_STATUS.ok)
    assert.deepEqual(await later(14 * MIN), [RES_STATUS.ok, undefined])
    assert.deepEqual(await later(MIN), IDLE)
    await phone.enroll(bench)
    assert.deepEqual(refusal(await s.request(OP.list)), [RES_STATUS.locked, undefined], 'the key its code was of is gone')
  })

  test('none: it reads and does nothing else', async () => {
    setWays(bench, id, [])
    assert.equal((await s.request(OP.info)).body.presence, PRESENCE.noCredential)
    assert.equal((await s.request(OP.list)).status, RES_STATUS.ok)
    assert.deepEqual((await s.request(OP.ways)).body, { lock: { state: 'off' }, code: { state: 'off' } })
    for (const purpose of ['unlock', 'elevate']) assert.equal((await s.request(OP.challenge, { purpose })).status, RES_STATUS.presenceRequired)
    assert.equal((await s.request(OP.revoke, { deviceId: id }, { actId: actId() })).status, RES_STATUS.presenceRequired)
  })

  const waits = async (x: DeviceSession): Promise<boolean[]> => {
    const w = (await x.request(OP.ways)).body as { lock: { retryAt?: number }; code: { retryAt?: number } }
    return [w.lock.retryAt !== undefined, w.code.retryAt !== undefined]
  }

  test('five wrong codes: what was open locks, no session closes, and the lock opens at once; its unlock ends the wait, on the disk too', async () => {
    setWays(bench, id, ['lock', 'code'])
    const other = await connect(bench)
    assert.equal((await present(s, auth)).status, RES_STATUS.ok)
    for (let i = 0; i < LIMITS.uvWrongMax; i++) assert.deepEqual(refusal(await assertCode(s, await phone.bad())), [RES_STATUS.presenceRequired, 'code-wrong'])
    assert.equal(audited(bench, 'uv.lockout'), 'locked')
    for (const x of [s, other]) assert.equal((await x.request(OP.info)).body.presence, PRESENCE.locked, 'the unlock dropped, the session answers')
    assert.deepEqual([s.closed, other.closed], [undefined, undefined])
    assert.deepEqual(await waits(s), [false, true])
    phone.tick(); phone.offsetMs -= 5_000 // a new code, within the wait
    assert.deepEqual(refusal(await assertCode(s, await phone.code())), [RES_STATUS.limit, 'code-blocked'], 'the code waits')
    assert.equal((await present(s, auth)).status, RES_STATUS.ok, 'the lock does not')
    assert.deepEqual(await waits(s), [false, false])
    await bench.restart()
    s = await connect(bench)
    assert.deepEqual(await waits(s), [false, false], 'a restart does not bring the wait back')
    phone.tick()
    assert.equal((await assertCode(s, await phone.code())).status, RES_STATUS.ok)
  })

  test('five bad signatures of the lock: the lock waits, the code opens at once', async () => {
    for (let i = 0; i < LIMITS.uvWrongMax; i++) assert.equal((await present(s, auth, 'unlock', { origin: 'https://evil.example' })).status, RES_STATUS.presenceRequired)
    assert.deepEqual(await waits(s), [true, false])
    assert.equal((await present(s, auth)).status, RES_STATUS.limit)
    phone.tick()
    assert.equal((await assertCode(s, await phone.code())).status, RES_STATUS.ok)
    assert.deepEqual(await waits(s), [false, false], 'an unlock by either way ends both waits')
    assert.equal(s.closed, undefined)
  })
})

describe('guessing', () => {
  const phone = new Phone()
  let bench: HouseBench
  const pcs: TestDevice[] = []
  before(async () => {
    bench = await startHouseBench({ origin: ORIGIN, now: phone.now, limits: FREE })
    bench.fresh.leg.close()
    for (let i = 0; i < 4; i++) { const p = await bench.pair(PC); p.fresh.leg.close(); pcs.push(p.device) }
    await phone.enroll(bench)
  })
  after(async () => { await bench?.stop() })
  const guess = async (d: TestDevice): Promise<DeviceReply> => {
    const s = await connect(bench, d)
    const r = await assertCode(s, await phone.bad())
    s.leg.close()
    return r
  }

  /** How long the codes of a device still wait (ms, rounded up to the second by `retryAt`); 0 for no wait. */
  const waitOf = async (d: TestDevice): Promise<number> => {
    const s = await connect(bench, d)
    const { retryAt } = ((await s.request(OP.ways)).body as { code: { retryAt?: number } }).code
    s.leg.close()
    return retryAt === undefined ? 0 : retryAt * 1000 - phone.now()
  }
  const near = (got: number, want: number, what: string): void => assert.ok(got > want - 5_000 && got <= want + 1_000, `${what}: ${got} for ${want}`)
  const tries = () => parseTotpFile(bench.totpFile()!)!.tries
  const warned = (): (string | undefined)[] => bench.audits().filter((l) => l.act === 'uv.code-lockout').map((l) => l.deviceId)

  test('five wrong codes make the codes of that device wait 30 s, across reconnections and a restart; a good one meets the wait; no other device does', async () => {
    for (let i = 0; i < 4; i++) {
      assert.deepEqual(refusal(await guess(pcs[0]!)), [RES_STATUS.presenceRequired, 'code-wrong'])
      if (i === 2) await bench.restart()
    }
    assert.equal(await waitOf(pcs[0]!), 0)
    await guess(pcs[0]!)
    assert.equal(audited(bench, 'uv.lockout'), 'locked')
    await bench.restart()
    near(await waitOf(pcs[0]!), 30_000, 'the wait outlives the restart')
    const good = await phone.code()
    const s = await connect(bench, pcs[0])
    assert.deepEqual(refusal(await assertCode(s, good)), [RES_STATUS.limit, 'code-blocked'], 'the challenge is given, the code is not looked at')
    s.leg.close()
    assert.deepEqual(refusal(await guess(pcs[1]!)), [RES_STATUS.presenceRequired, 'code-wrong'], 'a wrong one of another device is its first')
    const other = await connect(bench, pcs[1])
    assert.equal((await assertCode(other, good)).status, RES_STATUS.ok, 'and the code, never spent, serves it')
    other.leg.close()
  })

  test('each further wrong one doubles the wait up to 5 min, also after a restart; at ten in a day the person is warned once; a good one ends it', async () => {
    for (const [i, want] of [60_000, 120_000, 240_000, 300_000, 300_000, 300_000].entries()) {
      phone.offsetMs += await waitOf(pcs[0]!) + 1_000
      assert.deepEqual(warned(), i < 5 ? [] : [idOf(pcs[0]!)])
      assert.deepEqual(refusal(await guess(pcs[0]!)), [RES_STATUS.presenceRequired, 'code-wrong'])
      if (i === 1) await bench.restart()
      near(await waitOf(pcs[0]!), want, `wrong one ${i + 6}`)
      assert.equal(await waitOf(pcs[2]!), 0)
    }
    assert.deepEqual(warned(), [idOf(pcs[0]!)], 'the eleventh warns no more')
    assert.deepEqual([tries().devices[idOf(pcs[0]!)]!.wrong, tries().house.until, tries().house.level], [11, 0, 0])
    phone.offsetMs += 301_000
    const s = await connect(bench, pcs[0])
    assert.equal((await assertCode(s, await phone.code())).status, RES_STATUS.ok)
    s.leg.close()
    assert.equal(tries().devices[idOf(pcs[0]!)], undefined)
    await guess(pcs[0]!)
    assert.equal(await waitOf(pcs[0]!), 0, 'the count starts again')
  })

  test('the guesses of the devices do not add up: ten between two of them stop nobody and warn of nobody', async () => {
    phone.offsetMs += 25 * 3600_000
    const before = warned().length
    for (let i = 0; i < 8; i++) await guess(pcs[i % 2 ? 1 : 2]!)
    await guess(pcs[3]!); await guess(pcs[3]!)
    assert.deepEqual([warned().length, await waitOf(pcs[1]!), await waitOf(pcs[2]!)], [before, 0, 0])
    assert.equal(tries().house.at.length, 10, 'the ones of the day before are gone')
  })

  test('a file of before, with the house blocked until tomorrow, blocks nothing, and the next wrong one writes the block away', async () => {
    const { keyId } = parseTotpFile(bench.totpFile()!)!
    await bench.codes.wrong({ ask: 'code-wrong', deviceId: idOf(pcs[3]!), keyId, tries: { wrong: 0, until: 0 }, house: { at: [], until: phone.now() + 24 * 3600_000, level: 5, by: idOf(pcs[3]!) } })
    await bench.restart()
    assert.ok(tries().house.until > phone.now())
    assert.equal(await waitOf(pcs[2]!), 0)
    phone.tick()
    const s = await connect(bench, pcs[2])
    assert.equal((await assertCode(s, await phone.code())).status, RES_STATUS.ok)
    s.leg.close()
    await guess(pcs[1]!)
    assert.deepEqual([tries().house.until, tries().house.level, tries().house.by], [0, 0, undefined])
  })

  test('a revoked device takes its guesses with it, on the disk too; the ones of another stay', async () => {
    await guess(pcs[3]!)
    await bench.house.revoke(idOf(pcs[3]!), [])
    await bench.codes.forget(idOf(pcs[3]!))
    assert.equal(tries().devices[idOf(pcs[3]!)], undefined)
    assert.deepEqual(tries().house.at.map((a) => a.device), [idOf(pcs[1]!)])
  })
})

describe('the warning of a guesser that goes on', () => {
  const phone = new Phone()
  let bench: HouseBench
  let auth: SoftAuthenticator
  let pc: TestDevice
  before(async () => {
    bench = await startHouseBench({ origin: ORIGIN, now: phone.now, limits: FREE })
    auth = await registerAndUnlock(bench.fresh, bench.device.kD.pub)
    bench.fresh.leg.close()
    pc = bench.device
    await phone.enroll(bench)
    setWays(bench, idOf(pc), ['lock', 'code'])
  })
  after(async () => { await bench?.stop() })
  /** A good proof of the device, by the code or by its own lock, once no wait is left. */
  const prove = async (by: Way): Promise<void> => {
    phone.offsetMs += 5 * 60_000 + 1_000
    const s = await connect(bench, pc)
    assert.equal((by === 'code' ? await assertCode(s, await phone.code()) : await present(s, auth)).status, RES_STATUS.ok)
    s.leg.close()
  }
  const warned = (): number => bench.audits().filter((l) => l.act === 'uv.code-lockout').length
  /** `n` wrong codes, each after the wait of the one before. */
  const guesses = async (n: number): Promise<void> => {
    for (let i = 0; i < n; i++) {
      phone.offsetMs += 5 * 60_000 + 1_000
      const s = await connect(bench, pc)
      assert.deepEqual(refusal(await assertCode(s, await phone.bad())), [RES_STATUS.presenceRequired, 'code-wrong'])
      s.leg.close()
    }
  }

  test('at the tenth, then once a day while it goes on, across a restart; none without attempts', async () => {
    await guesses(9)
    assert.equal(warned(), 0)
    await guesses(1)
    assert.equal(warned(), 1, 'the tenth')
    await guesses(2)
    phone.offsetMs += 12 * 3600_000
    await bench.restart()
    await guesses(10)
    assert.equal(warned(), 1, 'the same day, a restart between')
    phone.offsetMs += 11 * 3600_000
    await guesses(1)
    assert.equal(warned(), 2, 'a day after the last one, with ten or more in the last day')
    await bench.restart()
    await guesses(1)
    assert.equal(warned(), 2)
    phone.offsetMs += 48 * 3600_000
    assert.equal(warned(), 2, 'no attempts, no warning')
    await guesses(9)
    assert.equal(warned(), 2, 'under the level of the last day')
    await guesses(1)
    assert.equal(warned(), 3)
  })

  test('a good proof, by the code or by the lock, takes nothing from the count of the day nor from the last warning', async () => {
    for (const by of ['code', 'lock'] as const) {
      phone.offsetMs += 48 * 3600_000
      const before = warned()
      await guesses(9)
      await prove(by)
      await guesses(1)
      assert.equal(warned(), before + 1, `the tenth of the day, a good ${by} between`)
      await prove(by)
      await bench.restart()
      await guesses(10)
      assert.equal(warned(), before + 1, `no second one the same day after a good ${by}`)
    }
  })
})

describe('the key goes away: nothing that was locked opens', () => {
  const phone = new Phone()
  let bench: HouseBench
  let pc: TestDevice
  let s: DeviceSession
  before(async () => {
    bench = await startHouseBench({ origin: ORIGIN, now: phone.now, limits: FREE })
    bench.fresh.leg.close()
    const p = await bench.pair(PC)
    p.fresh.leg.close()
    pc = p.device
    setWays(bench, idOf(pc), ['code'])
  })
  after(async () => { await bench?.stop() })
  /** Locked: reads refused, no challenge given, no act; the code is said to be absent. */
  const shut = async (x: DeviceSession, when: string): Promise<void> => {
    assert.equal((await x.request(OP.info)).body.presence, PRESENCE.locked, when)
    assert.equal((await x.request(OP.list)).status, RES_STATUS.locked, when)
    assert.equal((await x.request(OP.challenge, { purpose: 'unlock' })).status, RES_STATUS.presenceRequired, when)
    assert.notEqual((await x.request(OP.revoke, { deviceId: idOf(bench.device) }, { actId: actId() })).status, RES_STATUS.ok, when)
    assert.deepEqual((await x.request(OP.ways)).body, { lock: { state: 'off' }, code: { state: 'absent' } }, when)
  }

  test('a house that never confirmed a key reads as before, also with one that waits, and after a restart', async () => {
    bench.codes.make(1, 'casa')
    for (const again of [false, true]) {
      if (again) await bench.restart()
      s = await connect(bench, pc)
      assert.equal(s.info!.presence, PRESENCE.noCredential)
      assert.equal((await s.request(OP.list)).status, RES_STATUS.ok)
      s.leg.close()
    }
    assert.equal(bench.totpFile(), undefined)
  })

  test('removed with a code-only device connected and unlocked: it locks there, on reconnecting, and after a restart', async () => {
    await phone.enroll(bench)
    s = await connect(bench, pc)
    assert.equal((await assertCode(s, await phone.code(), 'elevate')).status, RES_STATUS.ok)
    const locked = await connect(bench, pc)
    assert.deepEqual(await bench.codes.remove(), { removed: true })
    await shut(s, 'the session that was open')
    await shut(locked, 'another of it')
    locked.leg.close()
    s.leg.close()
    s = await connect(bench, pc)
    assert.equal(s.info!.presence, PRESENCE.locked)
    await shut(s, 'reconnected')
    await bench.restart()
    s = await connect(bench, pc)
    await shut(s, 'after a restart')
    // A new one that waits, and is abandoned by a restart in the middle, opens nothing either.
    bench.codes.make(1, 'casa')
    await shut(s, 'a new key waits')
    await bench.restart()
    s = await connect(bench, pc)
    await shut(s, 'abandoned')
  })

  test('the person\'s two ways out: other ways for the device (none reads), or a new key confirmed', async () => {
    setWays(bench, idOf(pc), [])
    assert.equal((await s.request(OP.info)).body.presence, PRESENCE.noCredential, 'none is a choice to read')
    assert.equal((await s.request(OP.list)).status, RES_STATUS.ok)
    setWays(bench, idOf(pc), ['code'])
    await shut(s, 'back to the code')
    const other = await connect(bench)
    assert.equal(other.info!.presence, PRESENCE.noCredential, 'a device of its lock alone, with nothing registered, is as it was')
    other.leg.close()
    await phone.enroll(bench)
    assert.equal((await assertCode(s, await phone.code())).status, RES_STATUS.ok)
    assert.equal((await s.request(OP.list)).status, RES_STATUS.ok)
  })

  test('a key file the portal cannot use is a key that is gone', async () => {
    const said: unknown[] = []
    const f = new CodeKeyFeed({ read: async () => '{"secret":', set: (k) => said.push(k), log: () => {} })
    await f.tell('on')
    await f.tell('none')
    assert.deepEqual(said, ['gone', undefined])
  })
})
