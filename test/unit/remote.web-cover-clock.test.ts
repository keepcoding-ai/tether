// The page's own 12 h (remote/web/src/afar/cover-clock.ts): counted again from each proof the house accepts as an unlock, so a
// screen whose person proved herself during the day is still covered, at the hour the house locks, and never left with no clock.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { coverClock, tellingOpen } from '../../remote/web/src/afar/cover-clock.ts'
import type { Prover } from '../../remote/web/src/manage.ts'
import { ABS_LOCK_MS } from '../../src/remote/index.ts'
import { DevicePresence } from '../../src/remoted/uv.ts'

const HOUR = 3_600_000, T = 1_800_000_000_000

test('each accepted proof counts the 12 h again, as the house does; a refused one, or the proof of one act, does not', async () => {
  let now = T, at: number | undefined, covered: number[] = [], accepted = true
  let timer: { at: number; f: () => void } | undefined
  const clock = coverClock({
    at: () => at, over: () => { at = undefined; covered.push(now - T) }, now: () => now,
    setTimer: (f, ms) => { assert.equal(timer, undefined, 'one at a time'); return timer = { at: now + ms, f } }, clearTimer: () => { timer = undefined },
  })
  const house = new DevicePresence()
  const opened = (): void => { at = now; clock.arm() }
  const prover = tellingOpen({
    act: async () => ({ ok: true, uvProof: {} }),
    window: async () => { if (accepted) house.elevate(now, 'lock'); return accepted ? { ok: true } : { ok: false, fail: 'cancelled' } },
  } as unknown as Prover, opened)
  const until = (t: number): void => {
    for (; now < t; now += HOUR / 2) {
      house.gesture(now)
      if (timer && timer.at <= now) { const { f } = timer; timer = undefined; f() }
    }
    now = t
    if (timer && timer.at <= now) { const { f } = timer; timer = undefined; f() }
  }
  const s = {} as never, id = new Uint8Array(16)

  house.unlock(now, 'lock')
  opened()
  until(T + 6 * HOUR)
  assert.deepEqual(await prover.window(s, id), { ok: true })
  until(T + 10 * HOUR)
  await prover.act(s, 1, id, id)
  accepted = false
  await prover.window(s, id)
  until(T + 18 * HOUR - 1)
  assert.deepEqual([covered, house.presence(now)], [[], 1], 'open there, in sight here')
  until(T + 18 * HOUR)
  assert.deepEqual([covered, house.presence(now)], [[18 * HOUR], 0], 'both, at the same hour')

  // Unlocked again: a clock again.
  accepted = true
  house.unlock(now, 'lock')
  opened()
  covered = []
  until(now + ABS_LOCK_MS)
  assert.equal(covered.length, 1)
  clock.arm()
  assert.equal(timer, undefined, 'nothing known, nothing counted')
})
