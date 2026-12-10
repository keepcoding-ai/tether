// The young-agent guard's clock, with plain numbers: no real time, no daemon. The age counts from the pid's
// arrival (the process exists), not from the spawn request stamped ~0.5-1 s earlier.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { MIN_AGENT_AGE_MS } from '../../src/daemon/protocol.ts'
import { ageDeadline, ageOrigin, checkKill, describeAge, describeUnconfirmed } from '../../src/daemon/stop-guard.ts'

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

  // The e2e's 30817 ms case: the process was old enough at 12.7 s, but the agent never reported; the stop gave up
  // at its 30 s cap and killed. Before, the log said only "still not safe to kill after 30000 ms".
  describe('a stop that outlives the agent boot', () => {
    const capAt = PID_AT + 30_000
    const at = (ms: number, reported: boolean) => checkKill(clock, { minAgeMs: MIN_AGENT_AGE_MS, now: PID_AT + ms, reported, capAt })

    test('young and unreported: waits for both', () => assert.deepEqual(at(3_000, false), { verdict: 'wait', missing: ['age', 'report'] }))
    test('old but unreported: still waits, and says the report is what is missing', () => assert.deepEqual(at(20_000, false), { verdict: 'wait', missing: ['report'] }))
    test('reported but young: waits for the age only', () => assert.deepEqual(at(5_000, true), { verdict: 'wait', missing: ['age'] }))
    test('old and reported: released', () => assert.deepEqual(at(12_000, true), { verdict: 'release', missing: [] }))
    test('the cap forces the kill and keeps what was missing', () => assert.deepEqual(at(30_000, false), { verdict: 'cap', missing: ['report'], reason: 'hard-cap' }))
    test('a report that lands on the cap turn still releases (no false unconfirmed)', () => assert.equal(at(30_000, true).verdict, 'release'))

    test('the unconfirmed reason names what was missing, the process age and the wait', () => {
      const why = describeUnconfirmed(clock, { minAgeMs: MIN_AGENT_AGE_MS, now: PID_AT + 30_077, missing: ['report'], waitedMs: 30_077 })
      assert.equal(why, 'faltava o relatório de início da sessão (30077 ms old, minimum 12000 ms, clock from pid; o stop esperou 30077 ms e matou mesmo assim)')
    })
    test('without a cap kill (the agent died by itself) the reason still says no report came', () => {
      assert.match(describeUnconfirmed(clock, { minAgeMs: MIN_AGENT_AGE_MS, now: PID_AT + 4_000, missing: [] }), /^nenhum relatório de início da sessão chegou \(4000 ms old/)
    })
  })
})
