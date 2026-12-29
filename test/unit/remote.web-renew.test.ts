// The page renews its way in (remote/web/src/renew.ts), against a real House and the relay's own admission. Proved here:
// - it asks once the ticket lived half its life, and once a day at most whatever the house said;
// - what it keeps is a ticket of its new key and of its house, and it opens; until then the one before opens;
// - refused, not answered, or answered with another's ticket: nothing changes.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { b64url, parseAdmitTicket, RES_STATUS, roleKey } from '../../src/remote/index.ts'
import { renewDue, renewTicket, type RenewSession } from '../../remote/web/src/renew.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { TestDevice, type DeviceSession } from './remoted.helpers.ts'

const DAY = 86_400_000

describe('the page renews its way in', () => {
  let b: HouseBench, s: DeviceSession
  const record = () => { const r = b.device.result!, t = parseAdmitTicket(r.admitTicket); return { houseId: r.houseId, admitTicket: r.admitTicket, aud: t.aud } }
  const over = (x: DeviceSession): RenewSession => ({ request: (op, body) => x.request(op, body, { actId: crypto.getRandomValues(new Uint8Array(16)) }) as never })
  before(async () => { b = await startHouseBench({ limits: { renewMinAgeS: 0 } }); s = await b.connect() })
  after(async () => { await b.stop() })

  test('due at half the life of the ticket; then once a day', () => {
    const rec = record(), exp = parseAdmitTicket(rec.admitTicket).exp * 1000
    assert.equal(renewDue(rec, exp - 15 * DAY - 60_000), false)
    const now = exp - 15 * DAY + 60_000
    assert.equal(renewDue(rec, now), true)
    assert.equal(renewDue({ ...rec, renewAskedAtMs: now }, now + DAY - 1), false)
    assert.equal(renewDue({ ...rec, renewAskedAtMs: now }, now + DAY), true)
    assert.equal(renewDue({ ...rec, renewAskedAtMs: now + 40 * DAY }, now), true, 'a clock put back does not silence it')
  })

  test('the new ticket is of a new key that never leaves, and opens; the one before opens until then; asked again too soon, nothing', async () => {
    const rec = record(), got = await renewTicket(rec, over(s))
    assert.ok(got)
    assert.equal(got.kA.privateKey.extractable, false)
    assert.notDeepEqual(got.kA.pub, b.device.kA.pub)
    assert.deepEqual(parseAdmitTicket(got.admitTicket).pubA, got.kA.pub)
    assert.equal(await renewTicket(rec, over(s)), undefined, 'the house says it is too soon')
    ;(await b.connect()).leg.close()
    const next = new TestDevice(b.relay)
    next.kD = b.device.kD
    next.kA = roleKey('admission', got.kA.privateKey, got.kA.pub)
    next.result = { ...b.device.result!, admitTicket: got.admitTicket }
    ;(await b.connect(next)).leg.close()
  })

  test('no answer, another key\'s ticket, or none that reads: the one held stays', async () => {
    const rec = record()
    for (const answer of [{ status: -1, body: {} }, { status: RES_STATUS.limit, body: {} }, { status: RES_STATUS.ok, body: { ticket: b64url(rec.admitTicket) } }, { status: RES_STATUS.ok, body: { ticket: 'AAAA' } }, { status: RES_STATUS.ok, body: {} }]) {
      assert.equal(await renewTicket(rec, { request: async () => answer }), undefined)
    }
  })
})
