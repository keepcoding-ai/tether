// The effort pane's layout rules (extensions/efforts/renderer/frente-layout-rules.ts): the params read back, the limits of the
// two dividers (the effort between its rail and 70% of the pane, the channel never under 360 px) and the plan of each tier.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  CHANNEL_MIN, CHANNEL_READ, DEFAULT_FRENTE, DIVIDER, FRONT_RAIL, GEST_MAX, GEST_MIN, GEST_RAIL,
  dragFront, dragGest, foldFront, frenteParams, frontMax, openFront, planOf, readFrente, setFront, toggleGest,
} from '../../extensions/efforts/renderer/frente-layout-rules.ts'

describe('effort pane layout rules', () => {
  test('the params: absent or broken fall to the default; the effort id stays in what is written', () => {
    assert.deepEqual(readFrente(undefined), DEFAULT_FRENTE)
    assert.deepEqual(readFrente({ effortId: 'e1', frente: 'x' }), DEFAULT_FRENTE)
    assert.deepEqual(readFrente({ frente: { front: 'wide', gest: null } }), DEFAULT_FRENTE)
    const l = { front: 610, frontOpen: 610, gest: 330, gestFolded: true }
    const p = frenteParams('e1', l)
    assert.equal(p.effortId, 'e1')
    assert.deepEqual(readFrente(p), l)
    // A width under the rail's cut reads as the rail; the management stays within its limits.
    assert.equal(readFrente({ frente: { front: 120 } }).front, FRONT_RAIL)
    assert.equal(readFrente({ frente: { gest: 9999 } }).gest, GEST_MAX)
    assert.equal(readFrente({ frente: { gest: 10 } }).gest, GEST_MIN)
  })

  test('the effort\'s divider: at most 70% of the pane and never past the channel\'s 360 px; under 180 px it is the rail', () => {
    // 1366 with a management of 300: the channel's floor wins (1366 - 300 - 360 - 12 = 694 < 956).
    assert.equal(frontMax(1366, 300), 1366 - 300 - CHANNEL_MIN - 2 * DIVIDER)
    assert.equal(dragFront(5000, 1366, 300), frontMax(1366, 300))
    // A wide pane with the management folded: 70% wins.
    assert.equal(frontMax(2000, GEST_RAIL), 1400)
    assert.equal(dragFront(179, 1366, 300), FRONT_RAIL)
    assert.equal(dragFront(181, 1366, 300), 181)
    assert.equal(dragFront(-50, 1366, 300), FRONT_RAIL)
  })

  test('the management\'s divider stays within its limits and leaves the channel its floor', () => {
    assert.equal(dragGest(10, 1366, 520), GEST_MIN)
    assert.equal(dragGest(9999, 1600, 300), GEST_MAX)
    assert.equal(dragGest(400, 1366, 600), 1366 - 600 - CHANNEL_MIN - 2 * DIVIDER)
  })

  test('folding the effort keeps its width; opening the rail goes back to it; a drag to the rail remembers the width before', () => {
    const l = { ...DEFAULT_FRENTE, front: 640, frontOpen: 640 }
    const f = foldFront(l)
    assert.equal(f.front, FRONT_RAIL)
    assert.equal(openFront(f).front, 640)
    const dragged = setFront(l, FRONT_RAIL)
    assert.equal(dragged.front, FRONT_RAIL)
    assert.equal(dragged.frontOpen, 640)
    assert.equal(setFront(l, 400).frontOpen, 400)
    assert.equal(toggleGest(l).gestFolded, true)
  })

  test('the four tiers by the pane\'s width', () => {
    const m = planOf(455, DEFAULT_FRENTE)
    assert.deepEqual([m.tier, m.front, m.gest, m.channelWidth], ['mobile', 'over', 'over', 455])
    const t = planOf(1000, DEFAULT_FRENTE)
    assert.deepEqual([t.tier, t.front, t.gest, t.gestWidth], ['tablet', 'region', 'rail', GEST_RAIL])
    assert.ok(t.channelWidth >= CHANNEL_MIN)
    const d = planOf(1366, DEFAULT_FRENTE)
    assert.deepEqual([d.tier, d.front, d.gest, d.frontWidth, d.gestWidth], ['desktop', 'region', 'region', 520, 300])
    assert.equal(d.frontWidth + d.gestWidth + d.channelWidth + 2 * DIVIDER, 1366)
    // The management folded on the desktop: its rail.
    assert.deepEqual([planOf(1366, { ...DEFAULT_FRENTE, gestFolded: true }).gest], ['rail'])
    // An unmeasured pane reads as the desktop.
    assert.equal(planOf(0, DEFAULT_FRENTE).tier, 'desktop')
  })

  test('the channel never goes under 360 px, whatever was kept', () => {
    for (const w of [800, 1000, 1280, 1366, 1600, 2560, 3840]) {
      for (const front of [FRONT_RAIL, 300, 520, 900, 3000]) {
        const p = planOf(w, { ...DEFAULT_FRENTE, front, frontOpen: front })
        assert.ok(p.channelWidth >= CHANNEL_MIN, `${w}/${front}: ${JSON.stringify(p)}`)
        assert.ok(p.frontWidth <= Math.floor(w * 0.7), `${w}/${front} 70%`)
      }
    }
  })

  test('the TV: the channel keeps a reading width and the effort takes the rest (no void in the middle); the rail stays a rail', () => {
    const p = planOf(2560, DEFAULT_FRENTE)
    assert.equal(p.tier, 'wide')
    assert.equal(p.channelWidth, CHANNEL_READ)
    assert.equal(p.frontWidth, 2560 - 300 - CHANNEL_READ - 2 * DIVIDER)
    const rail = planOf(2560, { ...DEFAULT_FRENTE, front: FRONT_RAIL })
    assert.equal(rail.front, 'rail')
    // A huge TV: the effort stops at 70% and the channel takes the rest.
    const huge = planOf(5000, DEFAULT_FRENTE)
    assert.equal(huge.frontWidth, 3500)
  })
})
