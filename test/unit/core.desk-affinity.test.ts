// The one rule of "which desk": each step, each fall, the system-desk protection, absent ids and several commanded desks.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { placeFor, type DeskInfo, type Origin } from '../../src/core/desk-affinity.ts'

const desks: DeskInfo[] = [
  { id: 'q1', kind: 'queue' },
  { id: 'q2', kind: 'queue' },
  { id: 'q3', kind: 'queue', asleep: true },
  { id: 'sys.browser', kind: 'system' },
]
const agent = (o: Partial<Extract<Origin, { by: 'agent' }>> = {}): Origin => ({ by: 'agent', commands: [], ...o })

describe('placeFor: the person', () => {
  test('pointed wins, a system desk and a sleeping desk included', () => {
    assert.deepEqual(placeFor({ by: 'person', pointed: 'q2', here: 'q1' }, desks), { deskId: 'q2', why: 'pointed' })
    assert.deepEqual(placeFor({ by: 'person', pointed: 'sys.browser', here: 'q1' }, desks, 'q2'), { deskId: 'sys.browser', why: 'pointed' })
    assert.deepEqual(placeFor({ by: 'person', pointed: 'q3' }, desks), { deskId: 'q3', why: 'pointed' })
  })
  test('without pointing, the desk she is on', () => {
    assert.deepEqual(placeFor({ by: 'person', here: 'q2' }, desks), { deskId: 'q2', why: 'here' })
  })
  test('a pointed desk that does not exist falls to where she is', () => {
    assert.deepEqual(placeFor({ by: 'person', pointed: 'gone', here: 'q2' }, desks), { deskId: 'q2', why: 'here' })
  })
  test('where she is, when it is a system desk, goes to the last ordinary desk, else the first', () => {
    assert.deepEqual(placeFor({ by: 'person', here: 'sys.browser' }, desks, 'q2'), { deskId: 'q2', why: 'system-fallback' })
    assert.deepEqual(placeFor({ by: 'person', here: 'sys.browser' }, desks), { deskId: 'q1', why: 'system-fallback' })
    assert.deepEqual(placeFor({ by: 'person', here: 'sys.browser' }, desks, 'sys.browser'), { deskId: 'q1', why: 'system-fallback' })
    assert.deepEqual(placeFor({ by: 'person', here: 'sys.browser' }, desks, 'gone'), { deskId: 'q1', why: 'system-fallback' })
  })
  test('nothing known falls to the ordinary desk', () => {
    assert.deepEqual(placeFor({ by: 'person' }, desks, 'q2'), { deskId: 'q2', why: 'system-fallback' })
  })
})

describe('placeFor: an agent that does not point', () => {
  test('one commanded desk: it', () => {
    assert.deepEqual(placeFor(agent({ commands: ['q2'], ownPane: 'q1', onScreen: 'q1' }), desks), { deskId: 'q2', why: 'commands' })
  })
  test('several commanded: the one holding its own pane', () => {
    assert.deepEqual(placeFor(agent({ commands: ['q1', 'q2'], ownPane: 'q2', lastUsed: 'q1' }), desks), { deskId: 'q2', why: 'commands' })
  })
  test('several commanded, own pane elsewhere: the last used, if it is in the list', () => {
    assert.deepEqual(placeFor(agent({ commands: ['q1', 'q2'], ownPane: 'q3', lastUsed: 'q2' }), desks), { deskId: 'q2', why: 'commands' })
  })
  test('several commanded, last used not in the list or absent: the first of the list', () => {
    assert.deepEqual(placeFor(agent({ commands: ['q2', 'q1'], lastUsed: 'q3' }), desks), { deskId: 'q2', why: 'commands' })
    assert.deepEqual(placeFor(agent({ commands: ['q2', 'q1'] }), desks), { deskId: 'q2', why: 'commands' })
  })
  test('commanded ids that do not exist are dropped before counting', () => {
    assert.deepEqual(placeFor(agent({ commands: ['gone', 'q2'] }), desks), { deskId: 'q2', why: 'commands' })
    assert.deepEqual(placeFor(agent({ commands: ['gone', 'q2', 'q1'], ownPane: 'gone', lastUsed: 'gone' }), desks), { deskId: 'q2', why: 'commands' })
  })
  test('no commanded desk: the desk of its own pane, then the one on screen', () => {
    assert.deepEqual(placeFor(agent({ ownPane: 'q2', onScreen: 'q1' }), desks), { deskId: 'q2', why: 'own-pane' })
    assert.deepEqual(placeFor(agent({ commands: ['gone'], ownPane: 'gone', onScreen: 'q1' }), desks), { deskId: 'q1', why: 'on-screen' })
  })
  test('a commanded system desk is protected; so are own pane and screen', () => {
    assert.deepEqual(placeFor(agent({ commands: ['sys.browser'] }), desks, 'q2'), { deskId: 'q2', why: 'system-fallback' })
    assert.deepEqual(placeFor(agent({ ownPane: 'sys.browser' }), desks), { deskId: 'q1', why: 'system-fallback' })
    assert.deepEqual(placeFor(agent({ onScreen: 'sys.browser' }), desks, 'q3'), { deskId: 'q3', why: 'system-fallback' })
  })
  test('pointing wins over commands, even on a system desk', () => {
    assert.deepEqual(placeFor(agent({ pointed: 'sys.browser', commands: ['q1'] }), desks), { deskId: 'sys.browser', why: 'pointed' })
    assert.deepEqual(placeFor(agent({ pointed: 'gone', commands: ['q1'] }), desks), { deskId: 'q1', why: 'commands' })
  })
  test('nothing known: the ordinary-desk fallback', () => {
    assert.deepEqual(placeFor(agent(), desks, 'q2'), { deskId: 'q2', why: 'system-fallback' })
  })
})

describe('placeFor: a pane that comes back', () => {
  test('the desk it left, when it still exists (asleep too)', () => {
    assert.deepEqual(placeFor({ by: 'return', from: 'q3', here: 'q1' }, desks), { deskId: 'q3', why: 'returned' })
  })
  test('the desk it left is gone: where the person is', () => {
    assert.deepEqual(placeFor({ by: 'return', from: 'gone', here: 'q2' }, desks), { deskId: 'q2', why: 'here' })
    assert.deepEqual(placeFor({ by: 'return', here: 'q2' }, desks), { deskId: 'q2', why: 'here' })
  })
  test('it came from a system desk: the protection applies', () => {
    assert.deepEqual(placeFor({ by: 'return', from: 'sys.browser', here: 'q2' }, desks, 'q1'), { deskId: 'q1', why: 'system-fallback' })
  })
})

describe('placeFor: no ordinary desk', () => {
  test('undefined when there is none, or no desk at all', () => {
    const onlySystem: DeskInfo[] = [{ id: 's', kind: 'system' }]
    assert.equal(placeFor({ by: 'person', here: 's' }, onlySystem), undefined)
    assert.equal(placeFor({ by: 'person' }, []), undefined)
  })
  test('but a pointed system desk still stands', () => {
    assert.deepEqual(placeFor({ by: 'person', pointed: 's' }, [{ id: 's', kind: 'system' }]), { deskId: 's', why: 'pointed' })
  })
})
