// The session vocabulary (src/daemon/sessions-vocab.ts), pure: each state and the precedence, each bucket.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { SlotState } from '../../src/daemon/protocol.ts'
import {
  SESSION_STATES, SESSION_STATE_LABEL, ageBucketOf, ageBucketOfDay, callReasonOf, creatorBucketOf, deskBucketOf, isLiveState,
  kindClassOf, lastActivityOf, localDayOf, personTouchOf, sessionStateOf,
} from '../../src/daemon/sessions-vocab.ts'

const mk = (extra: Partial<SlotState> = {}): SlotState => ({ slotId: 's', kind: 'claude', cwd: '/w', status: 'running', ...extra })

describe('sessionStateOf', () => {
  test('the seven states and their screen words', () => {
    assert.deepEqual(SESSION_STATES.map((s) => SESSION_STATE_LABEL[s]), ['Chama você', 'Trabalhando', 'Ociosa', 'Dormindo', 'Suspensa', 'Interrompida', 'Encerrada'])
  })

  test('alive: idle, working, calling', () => {
    assert.equal(sessionStateOf(mk()), 'idle')
    assert.equal(sessionStateOf(mk({ status: 'starting' })), 'idle')
    assert.equal(sessionStateOf(mk({ turn: 'busy' })), 'working')
    assert.equal(sessionStateOf(mk({ attention: 'waiting' })), 'calling')
    assert.equal(sessionStateOf(mk({ attention: 'done' })), 'calling')
  })

  test('calling beats working (a finished turn with background subagents is still busy)', () => {
    assert.equal(sessionStateOf(mk({ turn: 'busy', background: 2, attention: 'done' })), 'calling')
    assert.equal(callReasonOf(mk({ attention: 'waiting' })), 'asked')
    assert.equal(callReasonOf(mk({ attention: 'done' })), 'finished')
    assert.equal(callReasonOf(mk()), undefined)
  })

  test('asleep (Dormindo) is not ended (Encerrada)', () => {
    const asleep = mk({ status: 'exited', want: 'asleep' })
    const ended = mk({ status: 'exited', want: 'ended' })
    assert.equal(sessionStateOf(asleep), 'asleep')
    assert.equal(sessionStateOf(ended), 'ended')
    assert.notEqual(sessionStateOf(asleep), sessionStateOf(ended))
  })

  test('suspended, interrupted and ended', () => {
    assert.equal(sessionStateOf(mk({ status: 'exited', want: 'suspended' })), 'suspended')
    assert.equal(sessionStateOf(mk({ status: 'exited', want: 'run' })), 'interrupted')
    assert.equal(sessionStateOf(mk({ status: 'queued', want: 'run' })), 'interrupted')
    assert.equal(sessionStateOf(mk({ status: 'error', want: 'run' })), 'interrupted')
    assert.equal(sessionStateOf(mk({ status: 'error' })), 'ended')
    assert.equal(sessionStateOf(mk({ status: 'exited' })), 'ended') // a slot from before `want`
    assert.equal(sessionStateOf(mk({ status: 'unconfirmed' })), 'ended')
  })

  test('precedence: intent asleep/suspended beats a process still going down; a stop that waits keeps it alive', () => {
    assert.equal(sessionStateOf(mk({ want: 'asleep', turn: 'busy' })), 'asleep')
    assert.equal(sessionStateOf(mk({ want: 'suspended', attention: 'done' })), 'suspended')
    assert.equal(sessionStateOf(mk({ want: 'ended', stopping: true, turn: 'busy' })), 'working')
    // no process: attention and turn mean nothing
    assert.equal(sessionStateOf(mk({ status: 'exited', want: 'run', attention: 'done', turn: 'busy' })), 'interrupted')
  })

  test('live states', () => {
    assert.deepEqual(SESSION_STATES.filter(isLiveState), ['calling', 'working', 'idle'])
  })
})

describe('buckets', () => {
  test('creator', () => {
    assert.equal(creatorBucketOf(mk({ creator: { kind: 'person' } })), 'person')
    assert.equal(creatorBucketOf(mk({ creator: { kind: 'agent', ext: 'cli' } })), 'agent')
    assert.equal(creatorBucketOf(mk()), 'unrecorded')
  })

  test('kind: agent type vs shell', () => {
    assert.equal(kindClassOf(mk({ kind: 'shell' })), 'shell')
    assert.equal(kindClassOf(mk({ kind: 'soul' })), 'agent')
    assert.equal(kindClassOf(mk({ kind: 'claude' })), 'agent')
  })

  test('desk: desk id, drawer, no desk, unknown', () => {
    assert.equal(deskBucketOf(mk({ desk: { id: 'd1', name: 'Tether' } })), 'desk:d1')
    assert.equal(deskBucketOf(mk({ inDrawer: true })), 'drawer')
    assert.equal(deskBucketOf(mk({ noDesk: true })), 'none')
    assert.equal(deskBucketOf(mk()), 'unknown')
  })

  test('age: today, 7 dias, 30 dias, older, by local day', () => {
    const now = new Date(2026, 10, 29, 15, 0).getTime()
    const at = (daysBack: number, hour = 9): number => new Date(2026, 10, 29 - daysBack, hour, 0).getTime()
    assert.equal(ageBucketOf(at(0, 0), now), 'today')
    assert.equal(ageBucketOf(at(1, 23), now), 'week')
    assert.equal(ageBucketOf(at(6), now), 'week')
    assert.equal(ageBucketOf(at(7), now), 'month')
    assert.equal(ageBucketOf(at(29), now), 'month')
    assert.equal(ageBucketOf(at(30), now), 'older')
    assert.equal(ageBucketOf(undefined, now), 'older')
    assert.equal(ageBucketOf(0, now), 'older')
    assert.equal(ageBucketOf(now + 3 * 86_400_000, now), 'today') // clock skew reads as today
    assert.equal(ageBucketOfDay(localDayOf(now) - 3, localDayOf(now)), 'week')
  })

  test('the day changes at local midnight, whatever the length of the day', () => {
    const a = new Date(2026, 10, 29, 23, 59).getTime()
    const b = new Date(2026, 10, 30, 0, 1).getTime()
    assert.equal(localDayOf(b) - localDayOf(a), 1)
    assert.equal(ageBucketOf(a, b), 'week')
  })
})

describe('last activity and the person\'s touch', () => {
  test('the latest of the timestamps; 0 when none', () => {
    assert.equal(lastActivityOf(mk()), 0)
    const s = mk({ createdAt: '2026-11-01T10:00:00Z', idleSince: '2026-11-03T10:00:00Z', lastPersonInputAt: '2026-11-02T10:00:00Z' })
    assert.equal(lastActivityOf(s), Date.parse('2026-11-03T10:00:00Z'))
    assert.equal(lastActivityOf(mk({ endedAt: '2026-11-05T00:00:00Z', createdAt: '2026-11-01T00:00:00Z' })), Date.parse('2026-11-05T00:00:00Z'))
  })

  test('touch: last typed input, else the creation when the person created it, else none', () => {
    assert.equal(personTouchOf(mk({ lastPersonInputAt: '2026-11-02T10:00:00Z', createdAt: '2026-11-01T00:00:00Z' })), Date.parse('2026-11-02T10:00:00Z'))
    assert.equal(personTouchOf(mk({ createdAt: '2026-11-01T00:00:00Z', creator: { kind: 'person' } })), Date.parse('2026-11-01T00:00:00Z'))
    assert.equal(personTouchOf(mk({ createdAt: '2026-11-01T00:00:00Z', creator: { kind: 'agent' } })), undefined)
    assert.equal(personTouchOf(mk()), undefined)
  })
})
