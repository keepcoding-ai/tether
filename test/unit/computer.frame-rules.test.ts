// The frame's rules (extensions/computer/frame-rules.ts): when it shows and hides, the app's one clock, the shortcut's choice,
// the page and its signals. No screen: the windows and the timer are fakes.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { ComputerState } from '../../extensions/computer/control.ts'
import {
  BATCH_RECHECK_MS, FrameDriver, frameHtml, frameSignal, frameText, frameView, nextWake, pickShortcut, renameScript, SHORTCUT_CANDIDATES,
  shortcutLabel,
} from '../../extensions/computer/frame-rules.ts'

const state = (over: Partial<ComputerState> = {}): ComputerState => ({
  control: 'agent', pausedAt: null, person: { active: false, at: null, hook: 'ok' }, turn: null, now: 1_000, ...over,
})
const turn = (until: number | null, name = 'Sonda') => ({ slotId: 's1', name, since: 900, until })

describe('frameView', () => {
  test('nothing without a state, without a turn, or while paused', () => {
    assert.deepEqual(frameView(null, 0, 0), { show: false })
    assert.deepEqual(frameView(state(), 1_000, 1_000), { show: false })
    assert.deepEqual(frameView(state({ control: 'paused', pausedAt: 950, turn: turn(4_000) }), 1_000, 1_000), { show: false })
  })

  test('a live turn shows until its `until`, on the app clock', () => {
    // The daemon took the snapshot at its 1000; the app got it at its 5000: the daemon's 4000 is the app's 8000.
    const s = state({ turn: turn(4_000) })
    assert.deepEqual(frameView(s, 5_000, 5_000), { show: true, slotId: 's1', name: 'Sonda', hideAt: 8_000 })
    assert.deepEqual(frameView(s, 5_000, 7_999), { show: true, slotId: 's1', name: 'Sonda', hideAt: 8_000 })
    assert.deepEqual(frameView(s, 5_000, 8_000), { show: false })
  })

  test('a batch (until null) shows with no lapse of its own', () => {
    assert.deepEqual(frameView(state({ turn: turn(null) }), 1_000, 99_000), { show: true, slotId: 's1', name: 'Sonda', hideAt: null })
  })

  test('the next look: at the lapse, the batch recheck, or none', () => {
    assert.equal(nextWake({ show: false }, 0), undefined)
    assert.equal(nextWake({ show: true, slotId: 's1', name: 'x', hideAt: 3_000 }, 1_000), 2_000)
    assert.equal(nextWake({ show: true, slotId: 's1', name: 'x', hideAt: 3_000 }, 5_000), 0)
    assert.equal(nextWake({ show: true, slotId: 's1', name: 'x', hideAt: null }, 1_000), BATCH_RECHECK_MS)
  })
})

class Fake {
  t = 10_000
  timers: { fn: () => void; at: number; id: number }[] = []
  next = 1
  log: string[] = []
  driver = new FrameDriver({
    now: () => this.t,
    setTimer: (fn, ms) => { const id = this.next++; this.timers.push({ fn, at: this.t + ms, id }); return id },
    clearTimer: h => { this.timers = this.timers.filter(x => x.id !== h) },
    show: n => this.log.push(`show ${n}`),
    hide: () => this.log.push('hide'),
    refresh: () => this.log.push('refresh'),
  })
  /** Moves the clock and fires the timers that are due. */
  advance(ms: number): void {
    this.t += ms
    for (;;) {
      const due = this.timers.filter(x => x.at <= this.t).sort((a, b) => a.at - b.at)[0]
      if (!due) return
      this.timers = this.timers.filter(x => x !== due)
      due.fn()
    }
  }
}

describe('FrameDriver (one timer for the app)', () => {
  test('shows on a live turn and hides at its lapse by itself', () => {
    const f = new Fake()
    f.driver.update(state({ now: 10_000, turn: turn(13_000) }))
    assert.deepEqual(f.log, ['show Sonda'])
    assert.equal(f.timers.length, 1)
    f.advance(2_999)
    assert.deepEqual(f.log, ['show Sonda'])
    f.advance(1)
    assert.deepEqual(f.log, ['show Sonda', 'hide'])
    assert.equal(f.timers.length, 0)
  })

  test('a renewed turn moves the one timer; another agent renames; a pause hides at once', () => {
    const f = new Fake()
    f.driver.update(state({ now: 10_000, turn: turn(13_000) }))
    f.advance(2_000)
    f.driver.update(state({ now: 12_000, turn: turn(15_000) }))
    assert.equal(f.timers.length, 1, 'never more than one timer')
    f.advance(2_000)
    assert.deepEqual(f.log, ['show Sonda'], 'still up past the first lapse')
    f.driver.update(state({ now: 14_000, turn: { slotId: 's2', name: 'Beta', since: 14_000, until: 17_000 } }))
    assert.deepEqual(f.log, ['show Sonda', 'show Beta'])
    f.driver.update(state({ now: 14_100, control: 'paused', pausedAt: 14_100, turn: turn(17_000) }))
    assert.deepEqual(f.log, ['show Sonda', 'show Beta', 'hide'])
    assert.equal(f.timers.length, 0)
    assert.equal(f.driver.showing(), undefined)
  })

  test('the driver exposes the slot the frame shows and follows the turn to another agent', () => {
    const f = new Fake()
    assert.equal(f.driver.shownSlot(), undefined)
    f.driver.update(state({ now: 10_000, turn: turn(13_000) }))
    assert.equal(f.driver.shownSlot(), 's1')
    f.driver.update(state({ now: 11_000, turn: { slotId: 's2', name: 'Beta', since: 11_000, until: 14_000 } }))
    assert.equal(f.driver.shownSlot(), 's2')
    f.advance(3_000)
    assert.equal(f.driver.showing(), undefined)
    assert.equal(f.driver.shownSlot(), undefined)
  })

  test('the same snapshot again does not show twice', () => {
    const f = new Fake()
    f.driver.update(state({ now: 10_000, turn: turn(13_000) }))
    f.driver.update(state({ now: 10_000, turn: turn(13_000) }))
    assert.deepEqual(f.log, ['show Sonda'])
  })

  test('a batch asks the daemon again at the recheck, until a snapshot ends it; losing the daemon hides', () => {
    const f = new Fake()
    f.driver.update(state({ now: 10_000, turn: turn(null) }))
    f.advance(BATCH_RECHECK_MS)
    assert.deepEqual(f.log, ['show Sonda', 'refresh'])
    assert.equal(f.timers.length, 1, 'rearmed')
    f.driver.update(null)
    assert.deepEqual(f.log, ['show Sonda', 'refresh', 'hide'])
    assert.equal(f.timers.length, 0)
  })

  test('dispose hides and stops the timer', () => {
    const f = new Fake()
    f.driver.update(state({ now: 10_000, turn: turn(13_000) }))
    f.driver.dispose()
    assert.deepEqual(f.log, ['show Sonda', 'hide'])
    assert.equal(f.timers.length, 0)
  })
})

describe('the global shortcut', () => {
  test('Ctrl+Alt+Esc first; the next one when the system refuses; null when it refuses all', () => {
    assert.equal(SHORTCUT_CANDIDATES[0], 'Control+Alt+Escape')
    assert.equal(pickShortcut(SHORTCUT_CANDIDATES, () => true), 'Control+Alt+Escape')
    assert.equal(pickShortcut(SHORTCUT_CANDIDATES, a => a !== 'Control+Alt+Escape'), SHORTCUT_CANDIDATES[1])
    assert.equal(pickShortcut(SHORTCUT_CANDIDATES, () => false), null)
    assert.equal(pickShortcut(SHORTCUT_CANDIDATES, () => { throw new Error('x') }), null)
  })

  test('as the person reads it', () => {
    assert.equal(shortcutLabel('Control+Alt+Escape'), 'Ctrl+Alt+Esc')
    assert.equal(shortcutLabel('Control+Alt+Shift+Escape'), 'Ctrl+Alt+Shift+Esc')
  })
})

describe('the frame page', () => {
  test('the sentence, the button, the name escaped', () => {
    assert.equal(frameText('Sonda'), 'Sonda está usando o computador')
    const html = frameHtml('<b>"Eu"</b>', 'Ctrl+Alt+Esc')
    assert.ok(html.includes('&lt;b&gt;&quot;Eu&quot;&lt;/b&gt; está usando o computador'))
    assert.ok(!html.includes('<b>"Eu"</b>'))
    assert.ok(html.includes('>Parar</button>'))
    assert.ok(html.includes('title="Para só este agente (todos: Ctrl+Alt+Esc)"'))
    assert.ok(html.includes("default-src 'none'"), 'a CSP with nothing from outside')
  })

  test('the signals of its title; the rename script carries the name as a JSON string', () => {
    assert.equal(frameSignal('hover:3'), 'hover')
    assert.equal(frameSignal('leave:4'), 'leave')
    assert.equal(frameSignal('stop:5'), 'stop')
    assert.equal(frameSignal('idle:0'), undefined)
    assert.equal(frameSignal('stop'), undefined)
    assert.equal(renameScript('a"b'), `document.getElementById('who').textContent = "a\\"b está usando o computador"`)
  })
})
