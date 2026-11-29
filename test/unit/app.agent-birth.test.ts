// Where what an agent opens in the app is born: the table of each path's decision (app/renderer/door/agent-birth-rules.ts) and the
// app's way to ask tetherd (app/renderer/door/agent-desks.ts): no answer, an error or a late one is "as before".
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { AgentDesks } from '../../app/renderer/door/agent-desks.ts'
import { browserTabDesk, linkBirth } from '../../app/renderer/door/agent-birth-rules.ts'

const known = ['d1', 'd2']
const at = (deskId: string, why = 'commands') => ({ deskId, why })

describe('a link followed in the app (tether focus <file>, tether://channel/<id>)', () => {
  test('with no slot (the person ran it from her shell): as today', () => {
    assert.deepEqual(linkBirth(undefined, at('d2'), 'd1', known), { at: 'as-today' })
  })
  test('with a slot and no answer from the service, no --front: born behind in the desk on the screen', () => {
    assert.deepEqual(linkBirth('a1b2c3d4', undefined, 'd1', known), { at: 'background', deskId: 'd1', front: false })
  })
  test('the desk the service names is the one on the screen, no --front: born there too, behind (nothing comes forward unasked)', () => {
    assert.deepEqual(linkBirth('a1b2c3d4', at('d1', 'own-pane'), 'd1', known), { at: 'background', deskId: 'd1', front: false })
  })
  test('another desk, no --front: born there, behind', () => {
    assert.deepEqual(linkBirth('a1b2c3d4', at('d2'), 'd1', known), { at: 'background', deskId: 'd2', front: false })
  })
  test('a desk the app does not have (the map is stale), no --front: behind in the desk on the screen', () => {
    assert.deepEqual(linkBirth('a1b2c3d4', at('gone'), 'd1', known), { at: 'background', deskId: 'd1', front: false })
  })
  test('no --front and the screen is no queue desk (a system desk) with no usable answer: as today', () => {
    assert.deepEqual(linkBirth('a1b2c3d4', undefined, 'browser', known), { at: 'as-today' })
    assert.deepEqual(linkBirth('a1b2c3d4', at('gone'), 'browser', known), { at: 'as-today' })
  })
  test('--front, the desk the service names is on the screen: as today, remembering it', () => {
    assert.deepEqual(linkBirth('a1b2c3d4', at('d1', 'own-pane'), 'd1', known, true), { at: 'as-today', onScreen: 'd1' })
  })
  test('--front, another desk: born there and brought forward', () => {
    assert.deepEqual(linkBirth('a1b2c3d4', at('d2'), 'd1', known, true), { at: 'background', deskId: 'd2', front: true })
  })
  test('--front with no answer, or a desk the app does not have: as today', () => {
    assert.deepEqual(linkBirth('a1b2c3d4', undefined, 'd1', known, true), { at: 'as-today' })
    assert.deepEqual(linkBirth('a1b2c3d4', at('gone'), 'd1', known, true), { at: 'as-today' })
  })
  test('with no slot --front changes nothing: as today', () => {
    assert.deepEqual(linkBirth(undefined, at('d2'), 'd1', known, true), { at: 'as-today' })
  })
})

describe('a new tab of an agent\'s browser', () => {
  test('the agent has a desk (commands it, or its own pane is in it): the tab is born there', () => {
    assert.equal(browserTabDesk(at('d2', 'commands'), known), 'd2')
    assert.equal(browserTabDesk(at('d2', 'own-pane'), known), 'd2')
  })
  test('on-screen (no desk of its own): the Browser desk, as before', () => {
    assert.equal(browserTabDesk(at('d1', 'on-screen'), known), undefined)
  })
  test('the rule had only a system desk to offer: the Browser desk', () => {
    assert.equal(browserTabDesk(at('d1', 'system-fallback'), known), undefined)
  })
  test('no answer, or a desk the app does not have: the Browser desk', () => {
    assert.equal(browserTabDesk(undefined, known), undefined)
    assert.equal(browserTabDesk(at('gone'), known), undefined)
  })
})

describe('AgentDesks (the app asks tetherd)', () => {
  test('place-for-agent: the desk and why; null, an error reply, a throw and a late reply are no answer', async () => {
    const sent: unknown[] = []
    const ok = new AgentDesks(async body => { sent.push(body); return { t: 'ok', id: 1, placement: { deskId: 'd2', why: 'commands' } } })
    assert.deepEqual(await ok.placeForAgent('a1b2c3d4'), { deskId: 'd2', why: 'commands' })
    assert.deepEqual(sent, [{ t: 'place-for-agent', slotId: 'a1b2c3d4' }])
    assert.equal(await new AgentDesks(async () => ({ t: 'ok', id: 1, placement: null })).placeForAgent('a1b2c3d4'), undefined)
    assert.equal(await new AgentDesks(async () => ({ t: 'error', id: 1, code: 'bad-request', message: 'x' })).placeForAgent('a1b2c3d4'), undefined)
    assert.equal(await new AgentDesks(async () => { throw new Error('down') }).placeForAgent('a1b2c3d4'), undefined)
    assert.equal(await new AgentDesks(() => new Promise(() => {}), 20).placeForAgent('a1b2c3d4'), undefined)
  })

  test('agent-opened is sent and never throws', async () => {
    const sent: unknown[] = []
    new AgentDesks(async body => { sent.push(body); return { t: 'ok', id: 1 } }).agentOpened('a1b2c3d4', 'd2')
    assert.deepEqual(sent, [{ t: 'agent-opened', slotId: 'a1b2c3d4', deskId: 'd2' }])
    new AgentDesks(async () => { throw new Error('down') }).agentOpened('a1b2c3d4', 'd2')
    await new Promise(r => setTimeout(r, 10))
  })
})
