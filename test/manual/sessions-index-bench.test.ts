// Manual bench of the sessions index (src/daemon/sessions-index.ts): summary() and upsert() with 30, 300 and 3000 fake
// sessions. Opens no app. Run (one node --test at a time on the machine):
//   env -u TETHER_USER_DIR -u TETHER_SLOT_ID node --test --test-timeout=120000 test/manual/sessions-index-bench.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { SessionsIndex } from '../../src/daemon/sessions-index.ts'

const NOW = Date.now()
const DAY = 86_400_000

function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32 }
}

function fake(n: number): SlotState[] {
  const r = rng(n * 31 + 5)
  const out: SlotState[] = []
  for (let i = 0; i < n; i++) {
    const x = r()
    const s: SlotState = {
      slotId: `s${i}`, kind: r() < 0.1 ? 'shell' : 'claude', cwd: 'C:\\atrium', status: 'exited',
      createdAt: new Date(NOW - 90 * DAY * r()).toISOString(),
      lastPersonInputAt: new Date(NOW - 60 * DAY * r() * r()).toISOString(),
      creator: r() < 0.5 ? { kind: 'person' } : { kind: 'agent', ext: 'cli' },
    }
    if (x < 0.03) { s.status = 'running'; s.attention = 'waiting'; s.idleSince = new Date(NOW - r() * DAY).toISOString() }
    else if (x < 0.09) { s.status = 'running'; s.turn = 'busy'; s.memoryMB = 400 }
    else if (x < 0.14) { s.status = 'running'; s.memoryMB = 130; s.noDesk = true }
    else if (x < 0.3) s.want = 'asleep'
    else { s.want = 'ended'; s.endedAt = new Date(NOW - 90 * DAY * r()).toISOString() }
    if (s.status === 'running' && r() < 0.7) s.desk = { id: `d${Math.floor(r() * 6)}`, name: `Mesa ${i % 6}` }
    out.push(s)
  }
  return out
}

test('summary() stays under 1 ms and the same size with 30, 300 and 3000 sessions', () => {
  const rows: Record<string, number>[] = []
  const bytes: number[] = []
  for (const n of [30, 300, 3000]) {
    const slots = fake(n)
    const t0 = performance.now()
    const index = new SessionsIndex()
    for (const s of slots) index.upsert(s)
    index.summary()
    const loadMs = performance.now() - t0

    // summary() after one change (the dirty path: rebuild + compare), many times
    const REPS = 2000
    let worst = 0
    let total = 0
    for (let i = 0; i < REPS; i++) {
      const s = slots[i % n]!
      index.upsert({ ...s, turn: i % 2 ? 'busy' : undefined, status: 'running' })
      const t = performance.now()
      index.summary()
      const dt = performance.now() - t
      total += dt
      if (dt > worst) worst = dt
    }
    // upsert alone
    const u0 = performance.now()
    for (let i = 0; i < REPS; i++) index.upsert({ ...slots[(i * 7) % n]!, lastPersonInputAt: new Date(NOW - i * 1000).toISOString() })
    const upsertUs = ((performance.now() - u0) / REPS) * 1000
    // summary() with nothing changed
    const c0 = performance.now()
    for (let i = 0; i < 100_000; i++) index.summary()
    const cachedUs = ((performance.now() - c0) / 100_000) * 1000
    const size = JSON.stringify(index.summary()).length
    bytes.push(size)
    rows.push({ sessions: n, loadAllMs: +loadMs.toFixed(2), summaryAfterChangeAvgMs: +(total / REPS).toFixed(4), summaryAfterChangeWorstMs: +worst.toFixed(3), upsertAvgUs: +upsertUs.toFixed(1), summaryUnchangedUs: +cachedUs.toFixed(3), jsonBytes: size })
    assert.ok(total / REPS < 1, `average summary() after a change under 1 ms at ${n}`)
    assert.ok(cachedUs < 1000, `summary() with no change under 1 ms at ${n}`)
  }
  console.log(JSON.stringify(rows, null, 2))
  // Same shape: the byte counts differ only by what the fixed caps allow (names, ids), never by the number of sessions.
  assert.ok(Math.abs(bytes[2]! - bytes[0]!) < 4096, `JSON size within the fixed caps: ${bytes.join(' / ')}`)
})
