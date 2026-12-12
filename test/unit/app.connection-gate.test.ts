// The "Sem conexão" card deadline (app/renderer/connection-gate.ts), with a fake clock.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BOOT_GRACE_MS, RECONNECT_GRACE_MS, createConnectionGate, type GateClock } from '../../app/renderer/connection-gate.ts'

function fake() {
  let now = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  let id = 0
  const clock: GateClock = {
    after(ms, fn) { const k = ++id; timers.set(k, { at: now + ms, fn }); return () => { timers.delete(k) } },
  }
  const tick = (ms: number) => {
    const end = now + ms
    for (;;) {
      const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!next) break
      timers.delete(next[0]); now = next[1].at; next[1].fn()
    }
    now = end
  }
  const log: boolean[] = []
  const gate = createConnectionGate(v => log.push(v), clock)
  return { gate, tick, log, pending: () => timers.size }
}

test('boot: a fast connection never shows the card', () => {
  const t = fake()
  t.gate.update(false); t.tick(500); t.gate.update(true); t.tick(10_000)
  assert.ok(!t.log.includes(true)); assert.equal(t.pending(), 0)
})

test('boot: a slow connection shows the card only after 4 s in a row', () => {
  const t = fake()
  t.gate.update(false); t.tick(BOOT_GRACE_MS - 1); assert.ok(!t.log.includes(true))
  t.gate.update(false) // a repeat does not restart the clock
  t.tick(1); assert.deepEqual(t.log, [true])
  t.gate.update(true); assert.deepEqual(t.log, [true, false])
})

test('a drop after connecting: under 2 s shows nothing, longer shows after 2 s', () => {
  const t = fake()
  t.gate.update(true)
  t.gate.update(false); t.tick(RECONNECT_GRACE_MS - 1); t.gate.update(true); t.tick(10_000)
  assert.ok(!t.log.includes(true)); assert.equal(t.pending(), 0)
  t.gate.update(false); t.tick(RECONNECT_GRACE_MS - 1); assert.ok(!t.log.includes(true))
  t.tick(1); assert.ok(t.log.includes(true))
})
