// The board's one timer (extensions/boards/renderer/deadline.ts): aimed at the nearest deadline, never two at once, let go on hide.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DeadlineTimer } from '../../extensions/boards/renderer/deadline.ts'

function rig() {
  const waiting = new Map<number, { fn: () => void; ms: number }>()
  let last = 0, passed = 0
  const timer = new DeadlineTimer(() => { passed++ }, { set: (fn, ms) => { waiting.set(++last, { fn, ms }); return last }, clear: (h) => { waiting.delete(h as number) } })
  return {
    timer, waits: () => [...waiting.values()].map((w) => w.ms), set: () => last, passed: () => passed,
    fire: () => { const [k, w] = [...waiting][0]!; waiting.delete(k); w.fn() },
  }
}

describe('the board\'s deadline timer', () => {
  test('one timer, moved to the nearest; the same moment again keeps it; nothing to wait for lets it go', () => {
    const r = rig()
    r.timer.aim(5000, 1000)
    r.timer.aim(5000, 2000)
    assert.deepEqual([r.waits(), r.set()], [[4000], 1])
    r.timer.aim(3000, 2000)
    assert.deepEqual(r.waits(), [1000])
    r.timer.aim(undefined, 2000)
    assert.deepEqual(r.waits(), [])
  })

  test('it tells once, and may be aimed at the same moment again', () => {
    const r = rig()
    r.timer.aim(5000, 1000)
    r.fire()
    assert.deepEqual([r.passed(), r.waits()], [1, []])
    r.timer.aim(5000, 4999)
    assert.deepEqual(r.waits(), [1], 'a timer that fired early waits for the rest')
  })

  test('disposed on hide, armed again in sight; a far deadline waits no longer than a timer can', () => {
    const r = rig()
    r.timer.aim(5000, 1000)
    r.timer.dispose()
    assert.deepEqual(r.waits(), [])
    r.timer.aim(5000, 2000)
    assert.deepEqual(r.waits(), [3000])
    r.timer.aim(30 * 86_400_000, 0)
    assert.deepEqual(r.waits(), [2 ** 31 - 1])
  })
})
