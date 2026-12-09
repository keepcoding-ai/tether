// The young-agent guard's clock, with plain numbers: no real time, no daemon. The age counts from the pid's
// arrival (the process exists), not from the spawn request stamped ~0.5-1 s earlier.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { MIN_AGENT_AGE_MS } from '../../src/daemon/protocol.ts'
import { ageDeadline, ageOrigin, describeAge } from '../../src/daemon/stop-guard.ts'

const SPAWN = Date.parse('2026-12-09T10:00:00.000Z')
const PID_AT = SPAWN + 740 // the pid is known 740 ms after the spawn request (the e2e's 11259 ms case)
const clock = { spawnedAt: new Date(SPAWN).toISOString(), aliveSince: PID_AT }

describe('stop guard clock', () => {
  test('the minimum is 12 s', () => assert.equal(MIN_AGENT_AGE_MS, 12_000))

  test('with the pid known, the deadline is pid + 12 s: not releasable 1 ms before, releasable on the boundary', () => {
    const deadline = ageDeadline(clock, MIN_AGENT_AGE_MS)
    assert.equal(deadline, PID_AT + 12_000)
    assert.ok(PID_AT + 11_999 < deadline)
    assert.ok(PID_AT + 12_000 >= deadline)
  })

  test('the old origin (spawn request) would have released 740 ms early: the process was 11 260 ms old', () => {
    const early = ageDeadline({ spawnedAt: clock.spawnedAt }, MIN_AGENT_AGE_MS)
    assert.equal(early, SPAWN + 12_000)
    assert.equal(early - PID_AT, 12_000 - 740)
    assert.ok(ageDeadline(clock, MIN_AGENT_AGE_MS) - early === 740)
  })

  test('without a pid (adopted run) it falls back to spawnedAt; with nothing, to zero', () => {
    assert.deepEqual(ageOrigin({ spawnedAt: clock.spawnedAt }), { since: SPAWN, origin: 'spawnedAt' })
    assert.deepEqual(ageOrigin({}), { since: 0, origin: 'none' })
    assert.equal(ageDeadline({}, MIN_AGENT_AGE_MS), 12_000)
  })

  test('the log line names the age, the minimum and the origin of the clock', () => {
    assert.equal(describeAge(clock, MIN_AGENT_AGE_MS, PID_AT + 3_000), '3000 ms old, minimum 12000 ms, clock from pid')
    assert.equal(describeAge({ spawnedAt: clock.spawnedAt }, MIN_AGENT_AGE_MS, SPAWN + 5), '5 ms old, minimum 12000 ms, clock from spawnedAt')
  })
})
