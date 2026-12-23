// Where what the person opens is born: the table of each path's decision (app/renderer/person-desk-rules.ts).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { DeskInfo } from '../../src/core/desk-affinity.ts'
import { defaultDesk, linkDesk, personBirth, rememberedDesk } from '../../app/renderer/person-desk-rules.ts'

const desks: DeskInfo[] = [
  { id: 'q1', kind: 'queue' },
  { id: 'q2', kind: 'queue' },
  { id: 'sys.browser', kind: 'system' },
  { id: 'sys.regency', kind: 'system' },
]

describe('where a link the person follows is born', () => {
  const row = [{ id: 'q1' }, { id: 'q2', default: true }]
  test('the default desk, from any other desk, the drawer or a pad', () => {
    assert.equal(linkDesk({ onScreen: 'q1' }, row), 'q2')
    assert.equal(linkDesk({ onScreen: 'drawer' }, row), 'q2')
    assert.equal(linkDesk({ onScreen: 'q1', fromPad: true }, row), 'q2')
    assert.equal(linkDesk({ onScreen: 'q2', fromPad: true }, row), 'q2')
  })
  test('already on the screen: placement as always', () => {
    assert.equal(linkDesk({ onScreen: 'q2' }, row), undefined)
  })
  test('no default desk, or one marked on an agent desk: placement as always', () => {
    assert.equal(linkDesk({ onScreen: 'q1', fromPad: true }, [{ id: 'q1' }, { id: 'q2' }]), undefined)
    assert.equal(linkDesk({ onScreen: 'q1' }, [{ id: 'q1' }, { id: 'a', default: true, agent: true }]), undefined)
  })
  test('the app\'s own navigation (a row, card, button or menu item) is not a link: placement as always', () => {
    assert.equal(linkDesk({ onScreen: 'q1', navigation: true }, row), undefined)
    assert.equal(linkDesk({ onScreen: 'q1', fromPad: true, navigation: true }, row), undefined)
  })
  test('a place named by the row or the link, and an agent link, keep their own', () => {
    assert.equal(linkDesk({ onScreen: 'q1', side: true }, row), undefined)
    assert.equal(linkDesk({ onScreen: 'q1', thisDesk: true }, row), undefined)
    assert.equal(linkDesk({ onScreen: 'q1', pad: true }, row), undefined)
    assert.equal(linkDesk({ onScreen: 'q1', asker: 'slot-1' }, row), undefined)
  })
})

describe('what the person opens without pointing', () => {
  test('an ordinary desk on the screen: born there, no trip', () => {
    assert.deepEqual(personBirth({ here: 'q2', desks, lastQueue: 'q1' }), { deskId: 'q2', why: 'here', goThere: false })
  })
  test('the reference is the active pane of the desk on the screen: the same', () => {
    assert.deepEqual(personBirth({ here: 'q2', reference: 'q2', desks }), { deskId: 'q2', why: 'pointed', goThere: false })
  })
  for (const sys of ['sys.browser', 'sys.regency']) {
    test(`${sys} on the screen: the last ordinary desk, and she goes there`, () => {
      assert.deepEqual(personBirth({ here: sys, desks, lastQueue: 'q2' }), { deskId: 'q2', why: 'system-fallback', goThere: true })
    })
    test(`${sys} on the screen, its own active tab as the reference: not a choice, the same`, () => {
      assert.deepEqual(personBirth({ here: sys, reference: sys, desks, lastQueue: 'q2' }), { deskId: 'q2', why: 'system-fallback', goThere: true })
    })
    test(`${sys} on the screen, no last desk known: the first ordinary desk`, () => {
      assert.deepEqual(personBirth({ here: sys, desks }), { deskId: 'q1', why: 'system-fallback', goThere: true })
    })
  }
})

describe('what the person points at', () => {
  test('a desk chosen in a menu or card wins over where she is, and she stays', () => {
    assert.deepEqual(personBirth({ here: 'q1', pointed: 'q2', desks }), { deskId: 'q2', why: 'pointed', goThere: false })
    assert.deepEqual(personBirth({ here: 'sys.browser', pointed: 'q2', desks, lastQueue: 'q1' }), { deskId: 'q2', why: 'pointed', goThere: false })
  })
  test('the desk of a pane (duplicate, Ctrl+click on a path, a tab menu) is the pointed one', () => {
    assert.deepEqual(personBirth({ here: 'q1', reference: 'q2', desks }), { deskId: 'q2', why: 'pointed', goThere: false })
  })
  test('a pointed system desk is taken as pointed', () => {
    assert.deepEqual(personBirth({ here: 'q1', pointed: 'sys.browser', desks }), { deskId: 'sys.browser', why: 'pointed', goThere: false })
    assert.deepEqual(personBirth({ here: 'q1', reference: 'sys.browser', desks }), { deskId: 'sys.browser', why: 'pointed', goThere: false })
  })
  test('a desk that is gone falls to where she is', () => {
    assert.deepEqual(personBirth({ here: 'q1', pointed: 'gone', desks }), { deskId: 'q1', why: 'here', goThere: false })
  })
})

describe('a pane that comes back (Ctrl+Shift+T, the bell, the sessions dialog)', () => {
  test('its desk is alive and is not the one on the screen: back there, and she goes', () => {
    assert.deepEqual(personBirth({ here: 'q1', returning: { from: 'q2' }, desks }), { deskId: 'q2', why: 'returned', goThere: true })
  })
  test('its desk is the one on the screen: no trip', () => {
    assert.deepEqual(personBirth({ here: 'q2', returning: { from: 'q2' }, desks }), { deskId: 'q2', why: 'returned', goThere: false })
  })
  test('its desk is gone: the desk on the screen', () => {
    assert.deepEqual(personBirth({ here: 'q1', returning: { from: 'gone' }, desks }), { deskId: 'q1', why: 'here', goThere: false })
  })
  test('it left from nowhere known: the desk on the screen', () => {
    assert.deepEqual(personBirth({ here: 'q1', returning: {}, desks }), { deskId: 'q1', why: 'here', goThere: false })
  })
  test('its desk is gone and a system desk is on the screen: the last ordinary desk', () => {
    assert.deepEqual(personBirth({ here: 'sys.browser', returning: { from: 'gone' }, desks, lastQueue: 'q2' }), { deskId: 'q2', why: 'system-fallback', goThere: true })
  })
  test('a reference does not hold a returning pane back from its desk', () => {
    assert.deepEqual(personBirth({ here: 'q1', reference: 'q1', returning: { from: 'q2' }, desks }), { deskId: 'q2', why: 'returned', goThere: true })
  })
})

describe('"Abrir canal da mesa X"', () => {
  test('born in X, pointed, whatever is on the screen', () => {
    assert.equal(personBirth({ here: 'q1', pointed: 'q2', desks })?.deskId, 'q2')
    assert.equal(personBirth({ here: 'sys.browser', pointed: 'q2', desks, lastQueue: 'q1' })?.deskId, 'q2')
  })
  test('X is gone: where she is', () => {
    assert.equal(personBirth({ here: 'q1', pointed: 'q9', desks })?.deskId, 'q1')
  })
})

describe('no ordinary desk at all', () => {
  test('nothing to answer', () => {
    assert.equal(personBirth({ here: 'sys.browser', desks: [{ id: 'sys.browser', kind: 'system' }] }), undefined)
  })
})

describe('the desk a closed pane remembers', () => {
  test('an ordinary desk is kept; a system desk, a missing one and none are not', () => {
    assert.equal(rememberedDesk('q2', desks), 'q2')
    assert.equal(rememberedDesk('sys.browser', desks), undefined)
    assert.equal(rememberedDesk('gone', desks), undefined)
    assert.equal(rememberedDesk(undefined, desks), undefined)
  })
})

describe('the default desk, named', () => {
  test("the marked desk, never an agent's; none marked, none", () => {
    assert.equal(defaultDesk([{ id: 'a' }, { id: 'b', default: true }])?.id, 'b')
    assert.equal(defaultDesk([{ id: 'a', default: true, agent: true }, { id: 'b' }]), undefined)
  })
})
