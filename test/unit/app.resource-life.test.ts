// The shared lifecycle of agent resources (app/shared/resource-life.ts): the retention setting and its bounds, the one-time
// move of the browser's old closed-tab expiry, and the expiry queue (oldest first, lazy invalidation, no full scan).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DAY_MS, ExpiryQueue, isExpired, migrateRetention, RETENTION_DEFAULT_DAYS, RETENTION_KEY, RETENTION_MAX_DAYS, retentionDaysIn, retentionDaysOf, retentionMsOf,
} from '../../app/shared/resource-life.ts'
import { CORE_SETTINGS } from '../../app/shared/core-settings.ts'

describe('resources: the retention setting', () => {
  test('30 days by default; whole days within the bounds; anything else is the default', () => {
    assert.equal(RETENTION_DEFAULT_DAYS, 30)
    assert.equal(retentionDaysOf(undefined), 30)
    assert.equal(retentionDaysOf('7'), 30)
    assert.equal(retentionDaysOf(0), 1)
    assert.equal(retentionDaysOf(7.4), 7)
    assert.equal(retentionDaysOf(1e9), RETENTION_MAX_DAYS)
    assert.equal(retentionDaysIn({ resources: { retentionDays: 9 } }), 9)
    assert.equal(retentionDaysIn({}), 30)
    assert.equal(retentionMsOf(30), 30 * DAY_MS)
    assert.ok(isExpired(0, 30 * DAY_MS, 30 * DAY_MS))
    assert.equal(isExpired(1, 30 * DAY_MS, 30 * DAY_MS), false)
  })

  test('one core setting, in the settings page, with the same default and bounds', () => {
    const p = CORE_SETTINGS.properties[RETENTION_KEY]!
    assert.equal(p.type, 'integer')
    assert.equal(p.default, 30)
    assert.equal(p.max, RETENTION_MAX_DAYS)
  })

  test('the old browser setting moves once: a longer choice carries over, a shorter one does not; the old key goes', () => {
    const tree = (v: unknown, extra: Record<string, unknown> = {}) => ({ theme: 'dark', extensions: { disabled: [], browser: { closedHistory: v, debug: true } }, ...extra })
    const never = migrateRetention(tree('never'))
    assert.deepEqual(never.tree, { theme: 'dark', extensions: { disabled: [], browser: { debug: true } }, resources: { retentionDays: RETENTION_MAX_DAYS } })
    assert.match(never.moved!, /closedHistory → resources\.retentionDays/)
    for (const v of ['1d', '7d', '30d', 'junk']) assert.deepEqual(migrateRetention(tree(v)).tree, { theme: 'dark', extensions: { disabled: [], browser: { debug: true } } }, v)
    assert.deepEqual(migrateRetention(tree('never', { resources: { retentionDays: 5 } })).tree.resources, { retentionDays: 5 }, 'a retention already set wins')
    const none = { extensions: { browser: { debug: true } } }
    assert.equal(migrateRetention(none).tree, none, 'nothing to move: the same object')
    assert.equal(migrateRetention(none).moved, undefined)
  })
})

describe('resources: the expiry queue', () => {
  test('due takes out what is at or before the cutoff, oldest first; set again and delete are honoured', () => {
    const q = new ExpiryQueue<string>()
    q.set('a', 30); q.set('b', 10); q.set('c', 20); q.set('d', 50)
    q.set('c', 60) // entered a new state later
    q.delete('d') // active again
    assert.equal(q.oldest(), 10)
    assert.deepEqual(q.due(35), ['b', 'a'])
    assert.equal(q.size, 1)
    assert.deepEqual(q.due(59), [])
    assert.deepEqual(q.due(60), ['c'])
    assert.equal(q.oldest(), undefined)
  })

  test('thousands: a tick where nothing is due touches nothing; stale nodes do not pile up', () => {
    const q = new ExpiryQueue<number>()
    for (let i = 0; i < 5000; i++) q.set(i, 1000 + i)
    for (let r = 0; r < 20; r++) for (let i = 0; i < 5000; i++) q.set(i, 1000 + i + r)
    assert.deepEqual(q.due(999), [])
    assert.equal(q.size, 5000)
    assert.ok((q as unknown as { heap: unknown[] }).heap.length <= 2 * 5000 + 1, 'the heap is rebuilt from the live keys')
    const due = q.due(1000 + 19 + 9)
    assert.deepEqual(due, Array.from({ length: 10 }, (_, i) => i))
  })
})
