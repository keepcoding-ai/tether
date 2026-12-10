// The kill wait follows the screen: it goes on while the pane keeps changing (past the old 30 s), ends when the
// screen stops, and never passes the hard ceiling. Fake clock and fake screen, no daemon.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { KILL_STALL_MS, KILL_WAIT_CAP_MS, MIN_AGENT_AGE_MS } from '../../src/daemon/protocol.ts'
import { checkKill, describeCapReason, ScreenProgress, type KillCheck } from '../../src/daemon/stop-guard.ts'

const T0 = 1_000_000
const clock = { aliveSince: T0 } // old enough early on; never reports, so the guard always has something to wait for

/** Runs the wait loop on a fake clock; `screen(now)` is the fake screen signature. Returns the verdict and when. */
function run(screen: (now: number) => number, stepMs = 250): { at: number; check: KillCheck; progress: ScreenProgress } {
  const progress = new ScreenProgress(T0)
  for (let now = T0; ; now += stepMs) {
    progress.sample(now, screen(now))
    const check = checkKill(clock, { minAgeMs: MIN_AGENT_AGE_MS, now, reported: false, capAt: T0 + KILL_WAIT_CAP_MS, lastChangeAt: progress.lastChangeAt, stallMs: KILL_STALL_MS })
    if (check.verdict !== 'wait') return { at: now - T0, check, progress }
  }
}

describe('stop guard follows the screen', () => {
  test('constants: the ceiling is 120 s and the stall limit outlasts the minimum age', () => {
    assert.equal(KILL_WAIT_CAP_MS, 120_000)
    assert.ok(KILL_STALL_MS > MIN_AGENT_AGE_MS)
  })

  test('(a) a screen that keeps changing is still waited on well past 30 s', () => {
    const r = run((now) => Math.floor((now - T0) / 1000)) // a new frame every second
    assert.ok(r.at > 30_000, `waited ${r.at} ms`)
  })

  test('(b) a screen that stops ends the wait after the stall limit', () => {
    const r = run((now) => Math.min(Math.floor((now - T0) / 1000), 40)) // paints for 40 s, then freezes
    assert.equal(r.check.reason, 'stalled')
    assert.equal(r.at, 40_000 + KILL_STALL_MS)
  })

  test('(c) never past 120 s, however busy the screen', () => {
    const r = run((now) => now - T0)
    assert.equal(r.check.verdict, 'cap')
    assert.equal(r.check.reason, 'hard-cap')
    assert.equal(r.at, KILL_WAIT_CAP_MS)
  })

  test('the log line names the cause, the data and the next step', () => {
    const now = T0 + KILL_WAIT_CAP_MS
    const text = describeCapReason({ reason: 'hard-cap', waitedMs: KILL_WAIT_CAP_MS, capMs: KILL_WAIT_CAP_MS, stallMs: KILL_STALL_MS, now, lastChangeAt: now - 250 })
    assert.match(text, /hard ceiling of 120000 ms/)
    assert.match(text, /waiting 120000 ms/)
    assert.match(text, /changed 250 ms ago/)
    assert.match(text, /next step/)
  })
})
