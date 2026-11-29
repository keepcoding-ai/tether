// RR6 B-6: reopening a terminal session the portal already holds for the device (what the screen does by itself after every
// cut) is no gesture, so it does not reset the idle clock; a new terminal session (a new actId) is a gesture and does.
// The clock is the portal's own (`now`), moved in steps of 30 s, each carrying a record so the session lives while it moves.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { OP_CODES, RES_STATUS, type Bytes } from '../../src/remote/index.ts'
import { actId, ORIGIN, present, registerAndUnlock, type SoftAuthenticator } from './remoted.authenticator.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { FakePanes } from './remoted.peek-bench.ts'

const OP = OP_CODES
const MIN = 60_000

describe('a reopened peek is no gesture (RR6 B-6)', () => {
  let bench: HouseBench
  let auth: SoftAuthenticator
  let offsetMs = 0
  const panes = new FakePanes()
  before(async () => {
    bench = await startHouseBench({
      origin: ORIGIN, peek: panes, now: () => Date.now() + offsetMs,
      limits: { reqPerDevicePerMin: 10_000, gesturesPerDevicePerMin: 10_000, hsPerTicketPerMin: 1_000 },
    })
    panes.sink = { output: (id, text) => bench.house.slotOutput(id, text), resized: (id, c, r) => bench.house.slotResized(id, c, r) }
    panes.pane('s1')
    auth = await registerAndUnlock(bench.fresh, bench.device.kD.pub)
  })
  after(async () => { await bench?.stop() })

  const open = (id: Bytes, slotId = 's1') => bench.fresh.request(OP['peek.terminal.open'], { slotId }, { actId: id })
  const list = () => bench.fresh.request(0x0100)
  // The portal's tick (every 100 ms of real time) closes a session that heard nothing for a heartbeat timeout of ITS clock, so a
  // single jump of minutes can race that tick and leave the next request unanswered. The clock moves in steps under it, each
  // carrying a record (session.info is no gesture, so the idle clock is untouched), as the presence test does.
  const STEP_MS = 30_000
  const advance = async (ms: number): Promise<void> => {
    for (let left = ms; left > 0; left -= STEP_MS) {
      offsetMs += Math.min(STEP_MS, left)
      assert.equal((await bench.fresh.request(0x0001)).status, RES_STATUS.ok, 'the session lives while the clock moves')
    }
  }

  test('the same terminal session reopened every 5 min locks at 15 min', async () => {
    const same = actId()
    assert.equal((await open(same)).status, RES_STATUS.ok, 'the first open is a gesture')
    for (const at of [5, 10]) {
      await advance(5 * MIN)
      assert.equal((await open(same)).status, RES_STATUS.ok, `reopened at ${at} min`)
    }
    await advance(4 * MIN + 30_000)
    assert.equal((await list()).status, RES_STATUS.ok, 'still unlocked at 14.5 min')
    await advance(30_000)
    assert.equal((await list()).status, RES_STATUS.locked, 'locked at 15 min since the person last acted')
  })

  test('a new terminal session is a gesture: it resets the clock', async () => {
    assert.equal((await present(bench.fresh, auth)).status, RES_STATUS.ok, 'unlocked again')
    const first = actId()
    assert.equal((await open(first)).status, RES_STATUS.ok)
    await advance(10 * MIN)
    assert.equal((await open(first)).status, RES_STATUS.ok, 'a reopen at 10 min')
    await advance(4 * MIN)
    // The person leaves that terminal and looks at another one (the first stream is closed, as the screen does).
    const again = await open(first)
    assert.equal((await bench.fresh.request(OP['peek.terminal.close'], { stream: again.body.stream }, { actId: actId() })).status, RES_STATUS.ok)
    const fresh = actId()
    assert.equal((await open(fresh)).status, RES_STATUS.ok, 'a new session at 14 min')
    await advance(10 * MIN)
    assert.equal((await list()).status, RES_STATUS.ok, 'unlocked 10 min after the new open: the clock was reset')
    await advance(5 * MIN)
    assert.equal((await list()).status, RES_STATUS.locked, 'and it locks 15 min after that open')
  })
})
