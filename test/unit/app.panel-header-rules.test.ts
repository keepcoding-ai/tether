import { test } from 'node:test'
import assert from 'node:assert/strict'
import { headerKey, type HeaderFacts } from '../../app/renderer/panel-header-rules.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

const slot = { slotId: 's1', kind: 'shell', status: 'running', cwd: 'C:/x', memoryMB: 100 } as SlotState
const facts: HeaderFacts = { status: 'running', attentionLevel: undefined, attentionLines: [], routed: undefined, suspended: false, asleep: false }

test('headerKey: fields the header does not show leave the key alone', () => {
  const key = headerKey(slot, facts)
  assert.equal(headerKey({ ...slot, memoryMB: 250 }, { ...facts }), key)
  assert.equal(headerKey({ ...slot, turn: 'busy', idleSince: 'x', afar: { typedAt: 1 } } as SlotState, { ...facts }), key)
})

test('headerKey: every visible input changes the key', () => {
  const key = headerKey(slot, facts)
  const changed: Array<[SlotState, HeaderFacts]> = [
    [{ ...slot, cwd: 'C:/y' }, facts],
    [{ ...slot, profileName: 'p' }, facts],
    [{ ...slot, profileId: 'p' }, facts],
    [{ ...slot, unsafe: true }, facts],
    [{ ...slot, restarting: true }, facts],
    [{ ...slot, ronda: { intervalMs: 300_000, nextAt: '2026-01-01T00:10:00Z' } as SlotState['ronda'] }, facts],
    [slot, { ...facts, status: 'exited' }],
    [slot, { ...facts, attentionLevel: 'done', attentionLines: ['Terminou'] }],
    [slot, { ...facts, routed: { hue: 10, tooltip: 'Esperando a' } }],
    [slot, { ...facts, suspended: true }],
    [slot, { ...facts, asleep: true }],
  ]
  for (const [s, f] of changed) assert.notEqual(headerKey(s, f), key)
})

test('headerKey: the busy dot matters only with a ronda', () => {
  const ronda = { intervalMs: 300_000, nextAt: '2026-01-01T00:10:00Z' } as SlotState['ronda']
  assert.notEqual(headerKey({ ...slot, ronda, turn: 'busy' }, facts), headerKey({ ...slot, ronda }, facts))
  assert.equal(headerKey({ ...slot, turn: 'busy' }, facts), headerKey(slot, facts))
})

test('headerKey: the ronda countdown moves the key when the minute shown moves', () => {
  const s = { ...slot, ronda: { intervalMs: 300_000, nextAt: '2026-01-01T00:10:00Z' } } as SlotState
  const t0 = Date.parse('2026-01-01T00:00:00Z')
  assert.equal(headerKey(s, facts, t0), headerKey(s, facts, t0 + 10_000))
  assert.notEqual(headerKey(s, facts, t0), headerKey(s, facts, t0 + 120_000))
})
