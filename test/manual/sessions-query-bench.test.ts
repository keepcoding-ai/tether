// Manual bench of the sessions query (src/daemon/sessions-query.ts) with 3000 fake sessions. Opens no app. Run (one node --test at a time):
//   env -u TETHER_USER_DIR -u TETHER_SLOT_ID node --test --test-timeout=120000 test/manual/sessions-query-bench.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { SessionsIndex } from '../../src/daemon/sessions-index.ts'
import { runQuery, type QuerySource, type SessionsQuery } from '../../src/daemon/sessions-query.ts'

const NOW = Date.now()
const DAY = 86_400_000
const N = 3000

function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32 }
}

function fake(n: number): SlotState[] {
  const r = rng(n * 31 + 5)
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  const desks = [{ id: 'd1', name: 'Tether' }, { id: 'd2', name: 'Atrium' }, { id: 'd3', name: 'Soul' }, { id: 'd4', name: 'Kai' }]
  const out: SlotState[] = []
  for (let i = 0; i < n; i++) {
    const x = r()
    const s: SlotState = {
      slotId: `s${String(i).padStart(5, '0')}`, kind: pick(['claude', 'claude', 'claude', 'soul', 'shell', 'codex']), cwd: pick(['C:\\atrium', 'C:\\atrium\\workspace\\tether', 'C:\\atrium\\.tmp']),
      status: 'exited', want: 'ended',
      createdAt: new Date(NOW - 90 * DAY * r()).toISOString(),
      lastPersonInputAt: new Date(NOW - 60 * DAY * r() * r()).toISOString(),
      endedAt: new Date(NOW - 90 * DAY * r() * r()).toISOString(),
    }
    if (r() < 0.35) s.name = `sessão ${pick(['relay', 'build', 'docs', 'teste'])} ${i}`
    if (r() < 0.5) s.conversationStart = `corrige o ${pick(['teste', 'módulo', 'relay'])} número ${i}`
    if (r() < 0.7) s.creator = r() < 0.5 ? { kind: 'person' } : { kind: 'agent', ext: 'cli' }
    const d = pick(['desk', 'desk', 'drawer', 'none'])
    if (d === 'desk') s.desk = pick(desks)
    else if (d === 'drawer') s.inDrawer = true
    else s.noDesk = true
    if (x < 0.02) { s.status = 'running'; s.want = 'run'; s.turn = 'busy'; s.busySince = new Date(NOW - 600_000).toISOString(); s.memoryMB = 440; delete s.endedAt }
    else if (x < 0.03) { s.status = 'running'; s.want = 'run'; s.attention = 'waiting'; s.idleSince = new Date(NOW - 300_000).toISOString(); s.memoryMB = 200; delete s.endedAt }
    else if (x < 0.05) { s.status = 'running'; s.want = 'run'; s.idleSince = new Date(NOW - 900_000).toISOString(); s.memoryMB = 130; delete s.endedAt }
    else if (x < 0.1) { s.want = 'asleep'; delete s.endedAt }
    out.push(s)
  }
  return out
}

function bench(label: string, run: () => void, rounds: number): number {
  for (let i = 0; i < 5; i++) run()
  const t0 = performance.now()
  for (let i = 0; i < rounds; i++) run()
  const avg = (performance.now() - t0) / rounds
  console.log(`  ${label.padEnd(44)} ${avg.toFixed(3)} ms`)
  return avg
}

test(`sessions query with ${N} sessions`, () => {
  const slots = fake(N)
  const index = new SessionsIndex({ now: () => NOW })
  const map = new Map<string, SlotState>()
  for (const s of slots) { index.upsert(s); map.set(s.slotId, s) }
  const src: QuerySource = { index, slot: (id) => map.get(id), slots: () => map.values() }
  const go = (query: SessionsQuery) => (): void => { runQuery(src, query, NOW) }

  const pageA = bench('index page: all, 60 rows at offset 1200', go({ view: 'all', offset: 1200, limit: 60 }), 2000)
  const calling = bench('index page: calling', go({ view: 'calling', limit: 60 }), 2000)
  const text = bench('text search: "relay", limit 8', go({ text: 'relay', limit: 8 }), 200)
  const three = bench('three filters + order by name', go({ view: 'ended', filters: { kind: ['claude', 'soul'], desk: ['desk:d1', 'desk:d2'], age: ['older', 'month'] }, order: 'name', limit: 60 }), 200)
  const grouped = bench('grouped by desk, text, offset 300', go({ text: 'teste módulo', group: 'desk', offset: 300, limit: 60 }), 200)
  console.log(`  total of "all": ${runQuery(src, { limit: 0 }, NOW).total}, ended + three filters: ${runQuery(src, { view: 'ended', filters: { kind: ['claude', 'soul'], desk: ['desk:d1', 'desk:d2'], age: ['older', 'month'] }, limit: 0 }, NOW).total}`)

  assert.ok(pageA < 1, `the index-backed page took ${pageA} ms`)
  assert.ok(calling < 1, `the calling page took ${calling} ms`)
  for (const [name, ms] of [['text', text], ['three filters', three], ['grouped', grouped]] as const) assert.ok(ms < 16, `${name} took ${ms} ms on average`)
})
