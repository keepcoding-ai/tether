// The birth of the portal, end to end: the page's own road (connect, Live and the manager of remote/web) to a real House over
// a real socket. The page learns the birth from `session.info` and every send of an act carries the one it first left under.
// A portal of another birth answers `unsure` and does nothing; the same portal, met again after a cut, answers what came of
// the act; and what the person repeats is a new act, under the birth of now, which runs.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { connect, type Live } from '../../remote/web/src/live.ts'
import { createManager, type Prover } from '../../remote/web/src/manage.ts'
import type { HouseRecord } from '../../remote/web/src/store.ts'
import { CLOSE, fromHex, RES_STATUS, toHex, type Bytes } from '../../src/remote/index.ts'
import { pipeWrites } from '../../src/remoted/writes.ts'
import { ORIGIN, present, registerAndUnlock } from './remoted.authenticator.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { until, type DeviceSession } from './remoted.helpers.ts'

const A = 'a1'.repeat(8), B = 'b2'.repeat(8)
const noProof: Prover = { act: () => assert.fail('no proof is asked'), window: () => assert.fail('no window is asked') }

let bench: HouseBench | undefined
after(async () => { await bench?.stop() })

test('an act that left under one birth of the portal is `unsure` at the next and runs nothing there; repeated by the person, it runs', async () => {
  const said: string[] = []
  const held: (() => void)[] = []
  let hold = false
  bench = await startHouseBench({
    origin: ORIGIN, births: [fromHex(A), fromHex(B)],
    writes: pipeWrites(async (b) => {
      said.push(String(b.args.text))
      if (hold) await new Promise<void>((go) => { held.push(go) })
      return { result: { line: { seq: said.length } } }
    }),
  })
  const b = bench
  const auth = await registerAndUnlock(b.fresh, b.device.kD.pub)
  const paired = b.device.result!
  const rec: HouseRecord = {
    id: toHex(paired.houseId), houseId: paired.houseId, pubH: paired.pubH, deviceId: paired.deviceId,
    ...b.device.stored,
    relayUrl: b.relay.pageUrl, aud: b.relay.aud, admitTicket: paired.admitTicket, pinnedVer: paired.pinnedVer,
    houseName: 'bench', state: 'active', pairedAtMs: Date.now(),
  }

  /** Every act the page's session was asked to send: its id and the birth it carried. */
  const sent: { actId: string; born: string | undefined }[] = []
  const m = createManager({ credential: true, prover: noProof })
  const open = async (): Promise<Live> => {
    const r = await connect(rec)
    assert.ok(r.ok, r.ok ? '' : r.why)
    const live = r.live
    const as = { session: { sessionId: live.sessionId }, request: live.request.bind(live) } as unknown as DeviceSession
    assert.equal((await present(as, auth)).status, RES_STATUS.ok)
    const request = live.request.bind(live)
    live.request = (op, body, o) => {
      if (o?.actId) sent.push({ actId: toHex(o.actId), born: o.born && toHex(o.born as Bytes) })
      return request(op, body, o)
    }
    m.attach(live)
    return live
  }
  const say = (text: string) => m.act('channels.say', { channel: 'c_1', text })

  let live = await open()
  assert.deepEqual(await say('primeira'), { ok: true, body: { seq: 1 } })

  // A cut with the portal alive: it knows the act, and says what came of it.
  hold = true
  const cut = say('no corte')
  await until(() => held.length === 1 || undefined, 5_000, 'the act at tetherd')
  await live.close(CLOSE.normal)
  m.detach()
  hold = false
  held.shift()!()
  live = await open()
  assert.deepEqual(await cut, { ok: true, body: { seq: 2 } })
  assert.deepEqual(said, ['primeira', 'no corte'], 'done once')

  // The portal dies with the act out, and another is born.
  hold = true
  const lost = say('na queda')
  await until(() => held.length === 1 || undefined, 5_000, 'the act at tetherd')
  await b.restart()
  m.detach()
  hold = false
  live = await open()
  const out = await lost
  assert.deepEqual([out.ok, !out.ok && out.code], [false, 'unsure'])
  assert.deepEqual(said, ['primeira', 'no corte', 'na queda'], 'the new portal ran nothing')
  assert.equal(b.audits().at(-1)!.result, 'unsure')

  // The person repeats it: a new act, of this birth.
  assert.equal((await say('na queda')).ok, true)
  assert.equal(said.length, 4)
  assert.deepEqual(sent.map((s) => s.born), [A, A, A, A, A, B], 'the resend keeps the first birth; the new act has the new one')
  assert.equal(sent[1]!.actId, sent[2]!.actId)
  assert.equal(sent[3]!.actId, sent[4]!.actId)
  assert.notEqual(sent[4]!.actId, sent[5]!.actId)
  for (const go of held.splice(0)) go()
  await live.close(CLOSE.normal)
})
