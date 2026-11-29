// The house ceiling of the portal's photos (RR6 debt B-9): every device together, at most 2 photos on their way and 60 accepted
// in a sliding minute; the device's own pace still counts first and a house refusal neither flies nor prevents the tab.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { SHOT_GAP_MS } from '../../src/remote/peek-browser.ts'
import { ShotKeeper } from '../../src/remoted/shots.ts'

/** What the house does for one ask: pace, then admit; the photo lands at once unless `hold`. */
function ask(k: ShotKeeper, device: string, pane: string, hold = false): 'ok' | 'slow-down' | 'busy' {
  if (!k.pace(device)) return 'slow-down'
  const full = k.admit(pane, device)
  if (full) return full
  if (!hold) k.land(pane, device)
  return 'ok'
}

describe('house ceiling of photos', () => {
  test('three devices at their top pace: the house accepts 60 a minute and never 2+ on their way', () => {
    let t = 0
    const k = new ShotKeeper({ now: () => t })
    let accepted = 0
    let maxFlying = 0
    const flying = new Set<string>()
    for (t = 0; t < 60_000; t += SHOT_GAP_MS) {
      for (const [i, d] of ['a', 'b', 'c'].entries()) {
        const pane = `web:${i}`
        const r = ask(k, d, pane, true)
        if (r === 'ok') { accepted++; flying.add(pane); maxFlying = Math.max(maxFlying, flying.size) }
        // the photo lands before the next ask of the same instant batch only for the first device, to stress both ceilings
        if (r === 'ok' && i === 0) { k.land(pane, d); flying.delete(pane) }
      }
      for (const p of flying) { k.land(p, 'abc'[Number(p.slice(4))]); flying.delete(p) }
    }
    assert.equal(accepted, 60)
    assert.ok(maxFlying <= 2, `flying ${maxFlying}`)
  })

  test('the in-flight ceiling is busy, and a refused ask does not hold the tab', () => {
    let t = 0
    const k = new ShotKeeper({ now: () => t })
    assert.equal(ask(k, 'a', 'web:1', true), 'ok')
    assert.equal(ask(k, 'b', 'web:2', true), 'ok')
    assert.equal(ask(k, 'c', 'web:3', true), 'busy')
    k.land('web:1', 'a')
    t += SHOT_GAP_MS
    assert.equal(ask(k, 'c', 'web:3', true), 'ok')
    k.land('web:2', 'b'); k.land('web:3', 'c')
  })

  test('one photo on its way per device: another tab of it is busy, another device is accepted, land frees it', () => {
    let t = 0
    const k = new ShotKeeper({ now: () => t })
    assert.equal(ask(k, 'a', 'web:1', true), 'ok')
    t += SHOT_GAP_MS
    assert.equal(ask(k, 'a', 'web:2', true), 'busy')
    assert.equal(ask(k, 'b', 'web:3', true), 'ok')
    k.land('web:1', 'a')
    t += SHOT_GAP_MS
    assert.equal(ask(k, 'a', 'web:2', true), 'ok')
    k.land('web:2', 'a'); k.land('web:3', 'b')
  })

  test('a forgotten device with a photo on its way leaves no slot held; its late land frees nobody else', () => {
    let t = 0
    const k = new ShotKeeper({ now: () => t })
    assert.equal(ask(k, 'a', 'web:1', true), 'ok')
    k.forget('a')
    assert.equal(ask(k, 'b', 'web:1', true), 'ok')
    k.land('web:1', 'a')
    t += SHOT_GAP_MS
    assert.equal(ask(k, 'c', 'web:1', true), 'busy', "b's slot survived a's late land")
    k.land('web:1', 'b')
  })

  test('lock and unlock with a photo on its way opens no second slot; only its own land frees it', () => {
    let t = 0
    const k = new ShotKeeper({ now: () => t })
    assert.equal(ask(k, 'a', 'web:1', true), 'ok')
    k.keep('a', new Uint8Array(10) as never)
    k.drop('a')
    assert.equal(k.keptCount, 0)
    t += SHOT_GAP_MS
    assert.equal(ask(k, 'a', 'web:2', true), 'busy')
    k.land('web:1', 'b')
    t += SHOT_GAP_MS
    assert.equal(ask(k, 'a', 'web:2', true), 'busy', "another device's land frees nothing of a")
    k.land('web:1', 'a')
    t += SHOT_GAP_MS
    assert.equal(ask(k, 'a', 'web:2', true), 'ok')
    k.land('web:2', 'a')
  })

  test('the minute ceiling is slow-down, and the window walks: 60 accepted, then refused, then accepted again', () => {
    let t = 0
    const k = new ShotKeeper({ now: () => t, gapMs: 0, perMin: 1000 })
    for (let i = 0; i < 60; i++) { t = i * 100; assert.equal(ask(k, `d${i % 5}`, 'web:1'), 'ok') }
    t = 6_000
    assert.equal(ask(k, 'z', 'web:1'), 'slow-down')
    t = 60_000
    assert.equal(ask(k, 'z', 'web:1'), 'ok')
    t = 60_050
    assert.equal(ask(k, 'z', 'web:1'), 'slow-down')
    t = 60_100
    assert.equal(ask(k, 'z', 'web:1'), 'ok')
  })

  test('a refused ask does not spend the house quota', () => {
    let t = 0
    const k = new ShotKeeper({ now: () => t, housePerMin: 3 })
    assert.equal(ask(k, 'a', 'web:1'), 'ok')
    // the device's own pace refuses the next ones: the house never sees them
    for (let i = 0; i < 10; i++) assert.equal(ask(k, 'a', 'web:1'), 'slow-down')
    t += SHOT_GAP_MS
    assert.equal(ask(k, 'a', 'web:1'), 'ok')
    t += SHOT_GAP_MS
    assert.equal(ask(k, 'a', 'web:1'), 'ok')
    t += SHOT_GAP_MS
    assert.equal(ask(k, 'a', 'web:1'), 'slow-down')
  })

  test('one device alone at its own pace (30 a minute) is never stopped by the house', () => {
    let t = 0
    const k = new ShotKeeper({ now: () => t })
    for (let i = 0; i < 90; i++) { t = i * SHOT_GAP_MS; assert.equal(ask(k, 'a', 'web:1'), 'ok', `ask ${i}`) }
  })
})
