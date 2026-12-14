// The gestures of a link (app/renderer/link-gesture-rules.ts), pure: the table, what is no gesture, macOS, the plan of an
// event and the default tip.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { EXTERNAL_HINT, hasOutside, linkEventPlan, linkGesture, linkGestureTip, openHint, peekHint, viewHint, type LinkGestureEvent } from '../../app/renderer/link-gesture-rules.ts'

const ev = (o: Partial<LinkGestureEvent> = {}): LinkGestureEvent => ({ button: 0, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o })
const pc = { mac: false }
const mac = { mac: true }

describe('the table of gestures (Windows, Linux)', () => {
  test('Ctrl+click opens, Ctrl+Alt+click peeks, Ctrl+Shift+click views', () => {
    assert.equal(linkGesture(ev({ ctrlKey: true }), pc), 'open')
    assert.equal(linkGesture(ev({ ctrlKey: true, altKey: true }), pc), 'peek')
    assert.equal(linkGesture(ev({ ctrlKey: true, shiftKey: true }), pc), 'view')
  })
  test('the middle button opens outside, the right button asks the menu, whatever the keys', () => {
    assert.equal(linkGesture(ev({ button: 1 }), pc), 'external')
    assert.equal(linkGesture(ev({ button: 1, ctrlKey: true }), pc), 'external')
    assert.equal(linkGesture(ev({ button: 2 }), pc), 'menu')
    assert.equal(linkGesture(ev({ button: 2, shiftKey: true }), pc), 'menu')
  })
  test('AltGr arrives as Ctrl+Alt: it peeks', () => {
    assert.equal(linkGesture(ev({ ctrlKey: true, altKey: true }), pc), 'peek')
  })
})

describe('what is no gesture: the click belongs to the text', () => {
  test('without Ctrl, a plain, Shift or Alt click is nothing', () => {
    for (const o of [{}, { shiftKey: true }, { altKey: true }, { altKey: true, shiftKey: true }]) {
      assert.equal(linkGesture(ev(o), pc), undefined, JSON.stringify(o))
    }
  })
  test('Ctrl+Alt+Shift is nothing; the Win key with Ctrl is nothing; Cmd alone is nothing off macOS', () => {
    assert.equal(linkGesture(ev({ ctrlKey: true, altKey: true, shiftKey: true }), pc), undefined)
    assert.equal(linkGesture(ev({ ctrlKey: true, metaKey: true }), pc), undefined)
    assert.equal(linkGesture(ev({ metaKey: true }), pc), undefined)
  })
  test('the back and forward buttons are nothing', () => {
    assert.equal(linkGesture(ev({ button: 3 }), pc), undefined)
    assert.equal(linkGesture(ev({ button: 4, ctrlKey: true }), pc), undefined)
  })
})

describe('text rendered to be read (plainOpens)', () => {
  const read = { mac: false, plainOpens: true }
  test('a plain click opens too, as Ctrl+click', () => {
    assert.equal(linkGesture(ev(), read), 'open')
    assert.equal(linkGesture(ev({ ctrlKey: true }), read), 'open')
  })
  test('a drag that selected text over the link is no click on it; with Ctrl it still opens', () => {
    assert.equal(linkGesture(ev(), { ...read, selecting: true }), undefined)
    assert.equal(linkEventPlan(ev(), { ...read, selecting: true }).take, false)
    assert.equal(linkGesture(ev({ ctrlKey: true }), { ...read, selecting: true }), 'open')
  })
  test('Shift and Alt alone still belong to the text; the rest of the table stays', () => {
    assert.equal(linkGesture(ev({ shiftKey: true }), read), undefined)
    assert.equal(linkGesture(ev({ altKey: true }), read), undefined)
    assert.equal(linkGesture(ev({ ctrlKey: true, altKey: true }), read), 'peek')
    assert.equal(linkGesture(ev({ ctrlKey: true, shiftKey: true }), read), 'view')
    assert.equal(linkGesture(ev({ button: 1 }), read), 'external')
    assert.equal(linkGesture(ev({ button: 2 }), read), 'menu')
  })
})

describe('macOS: Cmd is the link key', () => {
  test('Cmd+click, Cmd+Option+click, Cmd+Shift+click', () => {
    assert.equal(linkGesture(ev({ metaKey: true }), mac), 'open')
    assert.equal(linkGesture(ev({ metaKey: true, altKey: true }), mac), 'peek')
    assert.equal(linkGesture(ev({ metaKey: true, shiftKey: true }), mac), 'view')
  })
  test('Ctrl is not the link key there (Ctrl+click is the system right click)', () => {
    assert.equal(linkGesture(ev({ ctrlKey: true }), mac), undefined)
    assert.equal(linkGesture(ev({ ctrlKey: true, metaKey: true }), mac), undefined)
    assert.equal(linkGesture(ev({ ctrlKey: true }), { mac: true, plainOpens: true }), undefined)
  })
})

describe('the plan of an event', () => {
  test('a gesture is taken from the text; anything else is left to it', () => {
    assert.deepEqual(linkEventPlan(ev({ ctrlKey: true }), pc), { act: 'open', take: true })
    assert.deepEqual(linkEventPlan(ev(), { mac: false, plainOpens: true }), { act: 'open', take: true, plain: true }, 'a plain click on text to be read says so')
    assert.deepEqual(linkEventPlan(ev({ ctrlKey: true }), { mac: false, plainOpens: true }), { act: 'open', take: true }, 'Ctrl+click is the follow gesture, not the plain one')
    assert.deepEqual(linkEventPlan(ev({ button: 1 }), pc), { act: 'external', take: true })
    assert.deepEqual(linkEventPlan(ev(), pc), { act: undefined, take: false })
    assert.deepEqual(linkEventPlan(ev({ shiftKey: true }), { mac: false, plainOpens: true }), { act: undefined, take: false })
  })
})

describe('hints and tip', () => {
  test('the hints the menu shows', () => {
    assert.equal(openHint(false), 'Ctrl+clique')
    assert.equal(peekHint(false), 'Ctrl+Alt+clique')
    assert.equal(viewHint(false), 'Ctrl+Shift+clique')
    assert.equal(openHint(true), 'Cmd+clique')
    assert.equal(peekHint(true), 'Cmd+Opção+clique')
    assert.equal(viewHint(true), 'Cmd+Shift+clique')
    assert.equal(EXTERNAL_HINT, 'botão do meio')
  })
  test('only an address or a path has an outside', () => {
    assert.equal(hasOutside({ kind: 'external', url: 'https://a.b' }), true)
    assert.equal(hasOutside({ kind: 'file', path: 'C:/a.ts' }), true)
    assert.equal(hasOutside({ kind: 'file', path: 'C:/a', isDirectory: true }), true)
    assert.equal(hasOutside({ kind: 'tether', url: 'tether://tab/x' }), false)
    assert.equal(hasOutside({ kind: 'channel', id: 'c1' }), false)
  })
  test('the default tip lists the gestures in one line; plain click and the outside only where they apply', () => {
    assert.equal(linkGestureTip(false), 'Ctrl+clique: abrir · Ctrl+Alt+clique: espiar · Ctrl+Shift+clique: visualizar · botão direito: menu')
    assert.equal(linkGestureTip(false, { plainOpens: true, outside: true }),
      'Clique: abrir · Ctrl+Alt+clique: espiar · Ctrl+Shift+clique: visualizar · botão do meio: abrir fora do tether · botão direito: menu')
    assert.match(linkGestureTip(true), /^Cmd\+clique: abrir · Cmd\+Opção\+clique: espiar/)
  })
})
