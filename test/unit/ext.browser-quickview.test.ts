// The quick view of a browser tab from its own bar (extensions/browser/bar-rules.ts barOpensQuickview): the
// double click on the bar's background (and the header's ⤢) open the tab in the large card, lent alive (no reload) even while in view; Esc closes it
// and the page goes back to its place.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { barOpensQuickview } from '../../extensions/browser/bar-rules.ts'
import { loanStep, lendRefusal, paneLendPlan } from '../../app/renderer/pane-loan-rules.ts'
import { paneRoute } from '../../app/renderer/peek-rules.ts'
import { quickEscAction } from '../../app/renderer/quick-card-rules.ts'
import { readFileSync } from 'node:fs'

const bg = { onControl: false, inAddress: false, inCard: false } as const

describe('browser bar: the quick view (the ⤢ is the header\'s, the double click is the bar\'s)', () => {
  test('the bar has no ⤢ button of its own any more: the pane\'s header carries it (peek-header-rules.ts)', () => {
    const src = readFileSync(new URL('../../extensions/browser/renderer.ts', import.meta.url), 'utf8')
    assert.doesNotMatch(src, /expandBtn|br-web-expand/)
    const css = readFileSync(new URL('../../extensions/browser/browser.css', import.meta.url), 'utf8')
    assert.doesNotMatch(css, /br-web-expand/)
  })

  test('a double click on the background opens it; on a control or on the address it does not', () => {
    assert.equal(barOpensQuickview(bg), true)
    assert.equal(barOpensQuickview({ ...bg, onControl: true }), false, 'pill, navigation, ⓘ and actions act as before')
    assert.equal(barOpensQuickview({ ...bg, inAddress: true }), false, 'a double click on the address still selects a word')
  })

  test('inside the card the big bar opens nothing', () => {
    assert.equal(barOpensQuickview({ ...bg, inCard: true }), false)
  })

  test('only the double click is a gesture of the bar: no "click" gesture exists (a single click on the background keeps doing nothing)', () => {
    const src = readFileSync(new URL('../../extensions/browser/renderer.ts', import.meta.url), 'utf8')
    assert.doesNotMatch(src, /this\.bar\.addEventListener\('click'/)
    assert.match(src, /this\.bar\.addEventListener\('dblclick'/)
  })
})

describe('browser tab in the quick view: moved alive, closed back in place', () => {
  test('a tab in view is revealed as before; asked to be lent, it is lent', () => {
    assert.equal(paneRoute({ hasTab: true, inView: true, plan: 'move' }), 'reveal')
    assert.equal(paneRoute({ hasTab: true, inView: true, plan: 'move', lendVisible: true }), 'lend')
    assert.equal(paneRoute({ hasTab: true, inView: true, plan: 'none', lendVisible: true }), 'refuse')
  })

  test('the web pane moves whole (no copy: the page does not reload) and Esc closes the card, giving it back', () => {
    const plan = paneLendPlan({})
    assert.equal(plan, 'move', 'the browser declares no `peek: fresh` (a copy would reload the page)')
    assert.equal(lendRefusal('home', plan), undefined)
    assert.deepEqual(loanStep('home', 'lend'), { state: 'lent', act: 'move-out' })
    assert.equal(quickEscAction(true, 'large', 'opener'), 'close', 'Esc closes at once, no step to a smaller card')
    assert.equal(quickEscAction(true, 'docked', 'chrome'), 'close')
    assert.deepEqual(loanStep('lent', 'give-back'), { state: 'home', act: 'move-back' }, 'back to its place, size told again')
  })

  test('the browser pane type does not declare `peek: fresh`', () => {
    const src = readFileSync(new URL('../../extensions/browser/renderer.ts', import.meta.url), 'utf8')
    assert.doesNotMatch(src, /peek: 'fresh'/)
  })

  test('a tab lent from its own bar answers to Esc in the content too (the card sets it from `lendVisible`)', () => {
    const src = readFileSync(new URL('../../app/renderer/peek.ts', import.meta.url), 'utf8')
    assert.match(src, /this\.contentEsc = escInContentCloses\(opts\.lendVisible === true/)
    assert.equal(src.match(/this\.inContent\(target\) && !this\.contentEscCloses\(\)/g)?.length, 2, 'escClosesAt and escape')
  })
})
