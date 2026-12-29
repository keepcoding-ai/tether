// Attacks on the authenticator code that the portal holds today, beside those of remoted.codes.test.ts: the same code twice in
// the same instant from one device, a proof moved between sessions and purposes, a portal that dies between spending and
// answering, a clock that goes back, a way or a key taken while a check is on the disk, a device that may not use the code
// trying to stop it for the house, and a name that asks for the computer's default. A House in this process, throwaway keys.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { fromB64url, toHex, utf8, type Bytes } from '../../src/remote/bytes.ts'
import { assertionChallenge, codeProof, defaultWays, OP_CODES, PRESENCE, RES_STATUS, type Way } from '../../src/remote/index.ts'
import { importTotpKey, totpCode, totpStep } from '../../src/remote/totp.ts'
import { LIMITS } from '../../src/remoted/limits.ts'
import { actId, ORIGIN } from './remoted.authenticator.ts'
import { keyOfUri } from './remote.authenticator-app.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { until, type DeviceReply, type DeviceSession, type TestDevice } from './remoted.helpers.ts'

const OP = { info: 0x0001, challenge: 0x0003, assert: 0x0004, lock: 0x0007, ways: OP_CODES['uv.ways'], list: 0x0100, revoke: 0x0601 }
const FREE = { reqPerDevicePerMin: 10_000, gesturesPerDevicePerMin: 10_000, hsPerTicketPerMin: 1_000 }
const PC = 'Navegador (Windows)'

class Phone {
  secret!: Bytes
  offsetMs = 0
  now = (): number => Date.now() + this.offsetMs
  async code(step = 0): Promise<string> { return totpCode(await importTotpKey(this.secret), totpStep(this.now()) + step) }
  async bad(): Promise<string> {
    const good = await Promise.all([-1, 0, 1, 2].map((s) => this.code(s)))
    for (let n = 0; ; n++) { const c = String(n).padStart(6, '0'); if (!good.includes(c)) return c }
  }
  async enroll(bench: HouseBench): Promise<void> {
    this.secret = keyOfUri(bench.codes.make(1, 'casa').uri).secret
    assert.deepEqual(await bench.codes.confirm(1, await this.code()), { confirmed: true })
    await new Promise((r) => setTimeout(r, 50)) // the portal reads its file
    this.offsetMs += 30_000
  }
}

const idOf = (d: TestDevice): string => toHex(d.result!.deviceId)
const refusal = (r: DeviceReply): unknown[] => [r.status, r.body.error]
const setWays = (bench: HouseBench, id: string, ways: Way[]): void => { bench.registry.get(id)!.ways = ways; bench.tell(id) }
async function connect(bench: HouseBench, d?: TestDevice): Promise<DeviceSession> {
  await until(() => bench.house.status().sessions < 3 || undefined, 5_000, 'room for one more session')
  return bench.connect(d)
}
async function challenge(s: DeviceSession, purpose: 'unlock' | 'elevate'): Promise<{ uvCtr: number; chal: Bytes }> {
  const c = await s.request(OP.challenge, { purpose })
  assert.equal(c.status, RES_STATUS.ok, JSON.stringify(c))
  return { uvCtr: c.body.uvCtr as number, chal: fromB64url(c.body.challenge as string) }
}
async function assertCode(s: DeviceSession, code: string, purpose: 'unlock' | 'elevate' = 'unlock'): Promise<DeviceReply> {
  const c = await challenge(s, purpose)
  return s.request(OP.assert, {}, { actId: actId(), uvProof: await codeProof(c.uvCtr, c.chal, code) })
}
const presence = async (s: DeviceSession): Promise<unknown> => (await s.request(OP.info)).body.presence

describe('one code, more than one use', () => {
  const phone = new Phone()
  let bench: HouseBench, pc: TestDevice
  before(async () => {
    bench = await startHouseBench({ origin: ORIGIN, now: phone.now, limits: FREE, askDelayMs: 40 })
    bench.fresh.leg.close()
    const p = await bench.pair(PC)
    p.fresh.leg.close()
    pc = p.device
    await phone.enroll(bench)
  })
  after(async () => { await bench?.stop() })

  test('two sessions of one device, two acts at once: the code serves one of them', async () => {
    const a = await connect(bench, pc), b = await connect(bench, pc)
    assert.equal((await assertCode(a, await phone.code())).status, RES_STATUS.ok)
    phone.offsetMs += 30_000
    const code = await phone.code()
    const act = async (s: DeviceSession): Promise<DeviceReply> => {
      const body = utf8(JSON.stringify({ deviceId: '00'.repeat(16) })), id = actId()
      const c = await s.request(OP.challenge, { purpose: 'act', op: OP.revoke })
      const chal = await assertionChallenge(s.session.sessionId, c.body.uvCtr as number, { purpose: 'act', op: OP.revoke, actId: id, body })
      return s.request(OP.revoke, {}, { actId: id, raw: body, uvProof: await codeProof(c.body.uvCtr as number, chal, code) })
    }
    const rs = await Promise.all([act(a), act(b)])
    // The one that passed reaches the act, which finds no such device; the other one is stopped before it.
    assert.deepEqual(rs.map((r) => r.status).sort(), [RES_STATUS.notFound, RES_STATUS.presenceRequired].sort())
    assert.equal(rs.find((r) => r.status === RES_STATUS.presenceRequired)!.body.error, 'code-used')
    a.leg.close(); b.leg.close()
  })

  test('a proof of one session or purpose is a wrong one in another', async () => {
    phone.offsetMs += 30_000
    const a = await connect(bench, pc), b = await connect(bench, pc)
    await a.request(OP.lock, {}, { actId: actId() })
    const code = await phone.code()
    const ca = await challenge(a, 'unlock'), cb = await challenge(b, 'unlock')
    const moved = await b.request(OP.assert, {}, { actId: actId(), uvProof: await codeProof(cb.uvCtr, ca.chal, code) })
    assert.deepEqual(refusal(moved), [RES_STATUS.presenceRequired, 'code-wrong'])
    const unlock = await challenge(a, 'unlock')
    const elevate = await challenge(a, 'elevate')
    const crossed = await a.request(OP.assert, {}, { actId: actId(), uvProof: await codeProof(elevate.uvCtr, unlock.chal, code) })
    assert.deepEqual(refusal(crossed), [RES_STATUS.presenceRequired, 'code-wrong'])
    assert.equal(await presence(a), PRESENCE.locked)
    assert.equal((await assertCode(a, code)).status, RES_STATUS.ok, 'the code itself was never spent by them')
    a.leg.close(); b.leg.close()
  })

  test('the portal dies between spending and answering: the code stays spent', async () => {
    phone.offsetMs += 30_000
    const s = await connect(bench, pc)
    const code = await phone.code()
    const c = await challenge(s, 'unlock')
    const spent = bench.asks.filter((a) => a.ask === 'code-spent').length
    const lost = s.request(OP.assert, {}, { actId: actId(), uvProof: await codeProof(c.uvCtr, c.chal, code) }).catch(() => undefined)
    await until(() => bench.asks.filter((a) => a.ask === 'code-spent').length > spent || undefined, 5_000, 'the code on its way to the disk')
    await bench.restart()
    void lost
    const again = await connect(bench, pc)
    assert.equal(await presence(again), PRESENCE.locked)
    assert.deepEqual(refusal(await assertCode(again, code)), [RES_STATUS.presenceRequired, 'code-used'])
    again.leg.close()
  })

  test('the clock of the machine goes back: no code of the past serves', async () => {
    phone.offsetMs += 30_000
    const s = await connect(bench, pc)
    const old = await phone.code()
    phone.offsetMs += 5 * 60_000
    assert.equal((await assertCode(s, await phone.code())).status, RES_STATUS.ok)
    await s.request(OP.lock, {}, { actId: actId() })
    phone.offsetMs -= 5 * 60_000
    assert.deepEqual(refusal(await assertCode(s, old)), [RES_STATUS.presenceRequired, 'code-used'])
    phone.offsetMs += 6 * 60_000
    s.leg.close()
  })

  test('the way, or the key, taken while a good code is on its way to the disk: nothing opens', async () => {
    const s = await connect(bench, pc)
    await s.request(OP.lock, {}, { actId: actId() })
    const race = async (take: () => void | Promise<unknown>): Promise<DeviceReply> => {
      phone.offsetMs += 30_000
      const n = bench.asks.filter((a) => a.ask === 'code-spent').length
      const r = assertCode(s, await phone.code())
      await until(() => bench.asks.filter((a) => a.ask === 'code-spent').length > n || undefined, 5_000, 'the ask')
      await take()
      return r
    }
    const r1 = await race(() => setWays(bench, idOf(pc), []))
    assert.notEqual(r1.status, RES_STATUS.ok)
    setWays(bench, idOf(pc), ['lock', 'code'])
    assert.equal(await presence(s), PRESENCE.locked)
    const r2 = await race(() => bench.codes.remove())
    assert.notEqual(r2.status, RES_STATUS.ok)
    assert.equal(await presence(s), PRESENCE.locked)
    s.leg.close()
  })
})

describe('who can stop the code, and who gets it', () => {
  test('a device the person does not let use the code counts no guess and stops nobody', async () => {
    const phone = new Phone()
    const bench = await startHouseBench({ origin: ORIGIN, now: phone.now, limits: FREE })
    try {
      bench.fresh.leg.close()
      const good = await bench.pair(PC), hostile = await bench.pair(PC)
      good.fresh.leg.close(); hostile.fresh.leg.close()
      await phone.enroll(bench)
      const s = await connect(bench, hostile.device)
      const c = await challenge(s, 'unlock')
      setWays(bench, idOf(hostile.device), ['lock'])
      for (let i = 0; i < 2 * LIMITS.codeGuessWarn; i++) {
        const r = await s.request(OP.assert, {}, { actId: actId(), uvProof: await codeProof(c.uvCtr, c.chal, await phone.bad()) })
        assert.notEqual(r.status, RES_STATUS.ok)
      }
      assert.equal(bench.asks.some((a) => a.ask === 'code-wrong'), false, 'nothing of it is counted')
      assert.equal(bench.audits().some((l) => l.act === 'uv.code-lockout'), false)
      const g = await connect(bench, good.device)
      assert.equal((await assertCode(g, await phone.code())).status, RES_STATUS.ok)
      g.leg.close(); s.leg.close()
    } finally { await bench.stop() }
  })

  test('the default of a new device: only a typed pairing with a computer\'s name gets the code; hiding or bending the name gets less', () => {
    assert.deepEqual(defaultWays({ name: PC, access: 'code' }), ['lock', 'code'])
    for (const name of ['', 'Navegador', 'Navegador (windows)', 'Navegador (Windows) ', '(Windows) Telefone', 'Safari (iPhone)', 'Chrome (Android)']) {
      assert.deepEqual(defaultWays({ name, access: 'code' }), ['lock'], name)
    }
    assert.deepEqual(defaultWays({ name: PC, access: 'qr' }), ['lock'])
  })
})
