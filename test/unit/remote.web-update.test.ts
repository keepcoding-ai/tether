// The notice of a new version and the swap it starts (remote/web/src/update-rules.ts), pure rules.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
// @ts-expect-error a plain .mjs module of the build, with no types
import { webDir } from '../../remote/web/bundle.mjs'
import {
  isSkipWaiting, isTyping, mayAskUpdate, offerUpdate, onControllerChange, SKIP_WAITING, updateCheckDue, UPDATE_CHECK_MS,
} from '../../remote/web/src/update-rules.ts'

describe('the new-version notice', () => {
  test('offers only a waiting worker on a page that already has a controller', () => {
    assert.equal(offerUpdate({ waiting: true, controlled: true }), true)
    assert.equal(offerUpdate({ waiting: true, controlled: false }), false, 'first install is not an update')
    assert.equal(offerUpdate({ waiting: false, controlled: true }), false)
  })

  test('reloads once, only after a tap, and never while typing', () => {
    const base = { wasControlled: true, asked: true, reloaded: false }
    assert.equal(onControllerChange(base, false), 'reload')
    assert.equal(onControllerChange(base, true), 'wait')
    assert.equal(onControllerChange({ ...base, asked: false }, false), 'ignore', 'never by itself')
    assert.equal(onControllerChange({ ...base, wasControlled: false }, false), 'ignore', 'the first claim is not an update')
    assert.equal(onControllerChange({ ...base, reloaded: true }, false), 'ignore', 'once')
  })

  test('typing is a text field or an editable region, not a button', () => {
    assert.equal(isTyping(undefined), false)
    assert.equal(isTyping({ tagName: 'TEXTAREA' }), true)
    assert.equal(isTyping({ tagName: 'input', type: 'text' }), true)
    assert.equal(isTyping({ tagName: 'INPUT' }), true)
    assert.equal(isTyping({ tagName: 'INPUT', type: 'checkbox' }), false)
    assert.equal(isTyping({ tagName: 'BUTTON' }), false)
    assert.equal(isTyping({ tagName: 'DIV', isContentEditable: true }), true)
  })

  test('the worker answers only to the exact message from a window of its scope', () => {
    assert.equal(isSkipWaiting({ type: SKIP_WAITING }), true)
    for (const bad of [undefined, null, 'x', [], {}, { type: 'other' }, { type: SKIP_WAITING, extra: 1 }]) assert.equal(isSkipWaiting(bad), false)
    assert.equal(mayAskUpdate('https://t.example/app/?c=1', 'https://t.example/app/'), true)
    assert.equal(mayAskUpdate('https://evil.example/app/', 'https://t.example/app/'), false)
    assert.equal(mayAskUpdate(undefined, 'https://t.example/app/'), false)
  })

  test('a page back on the screen asks for a new worker at most every half hour', () => {
    assert.equal(updateCheckDue(undefined, 1000), true)
    assert.equal(updateCheckDue(1000, 1000 + UPDATE_CHECK_MS - 1), false)
    assert.equal(updateCheckDue(1000, 1000 + UPDATE_CHECK_MS), true)
    assert.equal(updateCheckDue(5000, 1000), true, 'a clock that went back')
  })

  test('the page registers the worker without the HTTP cache', () => {
    const main = readFileSync(join(webDir as string, 'src', 'main.ts'), 'utf8')
    assert.match(main, /updateViaCache: 'none'/)
  })
})
