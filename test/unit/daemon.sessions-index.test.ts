// The sessions index (src/daemon/sessions-index.ts), pure. The property: after any run of upserts, updates and removes, the
// maintained index equals one rebuilt from scratch from the surviving slots (counts, order, calling list, summary).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { CALLING_MAX, RECENT_MAX, SessionsIndex } from '../../src/daemon/sessions-index.ts'

const NOW = new Date(2026, 10, 29, 15, 0).getTime()
const DAY = 86_400_000
const clock = { t: NOW }
const newIndex = (): SessionsIndex => new SessionsIndex({ now: () => clock.t })
const iso = (ms: number): string => new Date(ms).toISOString()

function prng(seed: number): () => number {
  let s = seed >>> 0
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32 }
}

const DESKS = [{ id: 'd1', name: 'Tether' }, { id: 'd2', name: 'Atrium' }, { id: 'd3', name: 'Soul' }]

/** A random but valid-looking slot; `r` drives every choice, so one seed gives one history. */
function randomSlot(r: () => number, id: string): SlotState {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  const s: SlotState = { slotId: id, kind: pick(['claude', 'claude', 'soul', 'shell', 'codex']), cwd: '/w', status: 'running' }
  const mode = pick(['idle', 'working', 'calling', 'asleep', 'suspended', 'interrupted', 'ended', 'ended'])
  const ago = (maxDays: number): string => iso(NOW - Math.floor(r() * r() * maxDays * DAY))
  if (mode === 'working') s.turn = 'busy'
  if (mode === 'calling') s.attention = pick(['done', 'waiting'] as const)
  if (mode === 'asleep') { s.status = 'exited'; s.want = 'asleep' }
  if (mode === 'suspended') { s.status = 'exited'; s.want = 'suspended' }
  if (mode === 'interrupted') { s.status = pick(['exited', 'queued', 'error'] as const); s.want = 'run' }
  if (mode === 'ended') { s.status = pick(['exited', 'error'] as const); if (r() < 0.7) s.want = 'ended' }
  if (r() < 0.9) s.createdAt = ago(90)
  if (r() < 0.5) s.lastPersonInputAt = ago(60)
  if (r() < 0.5) s.idleSince = ago(5)
  if (r() < 0.3) s.busySince = ago(2)
  if (mode === 'ended' && r() < 0.8) s.endedAt = ago(90)
  if (r() < 0.7) s.creator = r() < 0.5 ? { kind: 'person' } : { kind: 'agent', ext: 'cli' }
  if (r() < 0.4) s.name = `name-${Math.floor(r() * 50)}`
  if (r() < 0.3) s.conversationStart = `start ${Math.floor(r() * 50)}`
  if (r() < 0.6 && (mode === 'idle' || mode === 'working' || mode === 'calling')) s.memoryMB = Math.floor(100 + r() * 800)
  const d = pick(['desk', 'desk', 'drawer', 'none', 'unknown'])
  if (d === 'desk') s.desk = pick(DESKS)
  else if (d === 'drawer') s.inDrawer = true
  else if (d === 'none') s.noDesk = true
  return s
}

const askOf = (s: SlotState): { ask?: string } | undefined => (s.attention === 'waiting' ? { ask: `ask of ${s.slotId}` } : undefined)

describe('SessionsIndex: property', () => {
  for (const seed of [1, 42, 20261129]) {
    test(`1000 random changes keep the index equal to a rebuild (seed ${seed})`, () => {
      const r = prng(seed)
      const index = newIndex()
      const alive = new Map<string, SlotState>()
      for (let step = 0; step < 1000; step++) {
        const roll = r()
        const ids = [...alive.keys()]
        try {
          if (roll < 0.25 && ids.length) {
            const id = ids[Math.floor(r() * ids.length)]!
            alive.delete(id)
            index.remove(id)
          } else if (roll < 0.35) {
            index.remove(`ghost-${step}`) // removing the unknown is a no-op
          } else {
            // half new ids, half updates of an existing one (a new random shape, so every field may move)
            const id = roll < 0.65 && ids.length ? ids[Math.floor(r() * ids.length)]! : `s${Math.floor(r() * 400)}`
            const slot = randomSlot(r, id)
            alive.set(id, slot)
            index.upsert(slot, askOf(slot))
          }
          if (step % 97 === 0) index.summary() // reads in between must not disturb anything
        } catch (e) {
          throw new Error(`seed ${seed}, step ${step}: ${(e as Error).message}`)
        }
      }
      const rebuilt = newIndex()
      for (const slot of alive.values()) rebuilt.upsert(slot, askOf(slot))
      try {
        assert.deepEqual(index.dump(), rebuilt.dump())
        assert.equal(index.size, alive.size)
      } catch (e) {
        throw new Error(`seed ${seed}: ${(e as Error).message}`)
      }
    })
  }

  test('the order is by last activity, most recent first, and pages', () => {
    const index = newIndex()
    for (let i = 0; i < 700; i++) index.upsert({ slotId: `s${i}`, kind: 'claude', cwd: '/w', status: 'exited', createdAt: iso(NOW - i * 60_000) })
    const all = index.order()
    assert.equal(all.length, 700)
    assert.equal(all[0], 's0')
    assert.equal(all[699], 's699')
    assert.deepEqual(index.order(250, 5), ['s250', 's251', 's252', 's253', 's254'])
    assert.deepEqual(index.order(698, 10), ['s698', 's699'])
  })

  test('the clock: age buckets move with `now` and need no event', () => {
    const index = newIndex()
    clock.t = NOW
    index.upsert({ slotId: 'a', kind: 'claude', cwd: '/w', status: 'exited', endedAt: iso(NOW - 3600_000) })
    assert.equal(index.summary().byAge.today, 1)
    const v = index.summary().v
    clock.t = NOW + 2 * DAY
    const s = index.summary()
    assert.equal(s.byAge.today, 0)
    assert.equal(s.byAge.week, 1)
    assert.ok(s.v > v, 'the version bumps when a read sees the buckets moved')
    clock.t = NOW + 40 * DAY
    assert.equal(index.summary().byAge.older, 1)
    clock.t = NOW
  })
})

describe('SessionsIndex: the summary', () => {
  const live = (id: string, extra: Partial<SlotState> = {}): SlotState => ({ slotId: id, kind: 'claude', cwd: '/w', status: 'running', createdAt: iso(NOW - 3600_000), ...extra })

  test('calling: oldest first, capped, with what they ask; the total stays exact', () => {
    clock.t = NOW
    const index = newIndex()
    for (let i = 0; i < 9; i++) index.upsert(live(`c${i}`, { attention: 'waiting', idleSince: iso(NOW - (i + 1) * 60_000), name: `n${i}` }), { ask: `Posso ${i}?` })
    const s = index.summary()
    assert.equal(s.byState.calling, 9)
    assert.equal(s.calling.length, CALLING_MAX)
    assert.deepEqual(s.calling.map((c) => c.slotId), ['c8', 'c7', 'c6', 'c5', 'c4'])
    assert.equal(s.calling[0]!.ask, 'Posso 8?')
    assert.equal(s.calling[0]!.reason, 'asked')
    assert.equal(index.callingAll().length, 9)
  })

  test('recent: by the person\'s touch, capped, without the calling ones shown', () => {
    clock.t = NOW
    const index = newIndex()
    for (let i = 0; i < 20; i++) index.upsert(live(`r${i}`, { lastPersonInputAt: iso(NOW - i * 60_000) }))
    index.upsert(live('call', { attention: 'done', lastPersonInputAt: iso(NOW - 1000), idleSince: iso(NOW - 5000) }))
    const s = index.summary()
    assert.equal(s.recent.length, RECENT_MAX)
    assert.ok(!s.recent.some((x) => x.slotId === 'call'))
    assert.deepEqual(s.recent.map((x) => x.slotId), ['r0', 'r1', 'r2', 'r3', 'r4', 'r5'])
  })

  test('recent never holds an ended session; asleep still can; one that ends leaves', () => {
    clock.t = NOW
    const index = newIndex()
    index.upsert(live('a', { lastPersonInputAt: iso(NOW - 60_000) }))
    index.upsert({ slotId: 'z', kind: 'claude', cwd: '/w', status: 'exited', want: 'ended', lastPersonInputAt: iso(NOW - 1000) })
    index.upsert({ slotId: 'sl', kind: 'claude', cwd: '/w', status: 'exited', want: 'asleep', lastPersonInputAt: iso(NOW - 120_000) })
    assert.deepEqual(index.summary().recent.map((x) => x.slotId), ['a', 'sl'])
    index.upsert(live('b', { lastPersonInputAt: iso(NOW - 500) }))
    assert.deepEqual(index.summary().recent.map((x) => x.slotId), ['b', 'a', 'sl'])
    index.upsert({ slotId: 'b', kind: 'claude', cwd: '/w', status: 'exited', want: 'ended', lastPersonInputAt: iso(NOW - 500) })
    assert.deepEqual(index.summary().recent.map((x) => x.slotId), ['a', 'sl'])
  })

  test('loose: live sessions in no desk, with their weight', () => {
    clock.t = NOW
    const index = newIndex()
    index.upsert(live('a', { noDesk: true, memoryMB: 130 }))
    index.upsert(live('b', { noDesk: true, memoryMB: 260, turn: 'busy' }))
    index.upsert(live('c', { desk: { id: 'd1', name: 'Tether' }, memoryMB: 500 }))
    index.upsert({ slotId: 'd', kind: 'claude', cwd: '/w', status: 'exited', noDesk: true })
    const s = index.summary()
    assert.deepEqual(s.loose, { count: 2, memoryMB: 390 })
    assert.equal(s.memoryMB, 890)
    index.remove('a')
    assert.deepEqual(index.summary().loose, { count: 1, memoryMB: 260 })
  })

  test('the version bumps only when the summary content changes', () => {
    clock.t = NOW
    const index = newIndex()
    for (let i = 0; i < 40; i++) index.upsert({ slotId: `e${i}`, kind: 'claude', cwd: '/w', status: 'exited', want: 'ended', endedAt: iso(NOW - (i + 1) * 3600_000), createdAt: iso(NOW - 30 * DAY) })
    index.upsert(live('w', { turn: 'busy', lastPersonInputAt: iso(NOW - 1000) }))
    const v = index.summary().v
    // an old ended session gets a new title and a later end, same day, same state/desk/creator/kind: not in the summary
    index.upsert({ slotId: 'e30', kind: 'claude', cwd: '/other', status: 'exited', want: 'ended', endedAt: iso(NOW - 26 * 3600_000), createdAt: iso(NOW - 30 * DAY), title: 'renamed' })
    assert.equal(index.summary().v, v)
    // a change and its undo within one burst leaves the summary as it was
    index.upsert(live('w', { attention: 'done', lastPersonInputAt: iso(NOW - 1000) }))
    index.upsert(live('w', { turn: 'busy', lastPersonInputAt: iso(NOW - 1000) }))
    assert.equal(index.summary().v, v)
    // removing an unknown id changes nothing
    index.remove('nope')
    assert.equal(index.summary().v, v)
    // a state change does
    index.upsert(live('w', { attention: 'done', lastPersonInputAt: iso(NOW - 1000) }))
    assert.equal(index.summary().v, v + 1)
    // the same object comes back while nothing changes
    assert.equal(index.summary(), index.summary())
  })

  test('the summary has a fixed shape whatever the number of sessions', () => {
    clock.t = NOW
    const small = newIndex()
    const big = newIndex()
    const r = prng(7)
    for (let i = 0; i < 30; i++) small.upsert(randomSlot(r, `s${i}`))
    for (let i = 0; i < 3000; i++) big.upsert(randomSlot(r, `s${i}`))
    assert.deepEqual(Object.keys(small.summary()), Object.keys(big.summary()))
    assert.ok(big.summary().calling.length <= CALLING_MAX)
    assert.ok(big.summary().recent.length <= RECENT_MAX)
  })
})
