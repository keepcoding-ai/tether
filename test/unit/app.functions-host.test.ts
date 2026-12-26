// The app's side of tether's functions (app/main/functions/host.ts), over a fake connection and a fake window.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AppFunctions, FunctionError, type FunctionConnection, type MainFunction } from '../../app/main/functions/host.ts'
import type { FunctionCall, FunctionInfo, FunctionResult, FunctionsOffer } from '../../app/shared/functions.ts'

const fn = (id: string, run: MainFunction['run']): MainFunction => ({ id, title: id, description: id, input: { type: 'object' }, output: {}, scope: 'house', run })
const ofWindow = (id: string): FunctionInfo => ({ id, title: id, description: id, input: { type: 'object' }, output: {}, scope: 'house', host: 'window' })

function link() {
  const offers: FunctionsOffer[] = []
  const results: FunctionResult[] = []
  const connection: FunctionConnection = { offer: async o => { offers.push(o); return [] }, result: async r => { results.push(r) } }
  return { connection, offers, results }
}

function setup(open = true, quitting = () => false) {
  let list = [
    fn('a.ok', input => ({ got: input })), fn('a.none', () => undefined),
    fn('a.throw', () => { throw new Error('broke') }), fn('a.code', async () => { throw new FunctionError('own-code', 'no') }),
  ]
  const calls: FunctionCall[] = []
  const app = new AppFunctions({ functions: () => list, toWindow: c => { if (open) calls.push(c); return open }, log: () => {}, delayMs: 5, quitting })
  return { app, calls, add: (f: MainFunction) => { list = [...list, f]; app.changed() } }
}

test('both lists are offered on every connection, and nothing of `run` travels', () => {
  const { app } = setup()
  app.windowOffers([ofWindow('command.x.y')])
  for (let i = 0; i < 2; i++) {
    const l = link()
    app.connected(l.connection)
    assert.deepEqual(l.offers.map(o => [o.host, o.functions.map(f => f.id)]), [['main', ['a.ok', 'a.none', 'a.throw', 'a.code']], ['window', ['command.x.y']]])
    assert.ok(l.offers[0]!.functions.every(f => f.host === 'main' && !('run' in f)))
    app.lost(l.connection)
  }
})

test('a burst of changes is one offer', async () => {
  const { app, add } = setup()
  const l = link()
  app.connected(l.connection)
  add(fn('b.one', () => 1)); add(fn('b.two', () => 2))
  await new Promise(r => setTimeout(r, 40))
  assert.equal(l.offers.length, 2)
  assert.ok(l.offers[1]!.functions.some(f => f.id === 'b.two'))
})

test('one answer per call, a throw included, on the connection that called', async () => {
  const { app } = setup()
  const [one, two] = [link(), link()]
  app.connected(one.connection)
  app.connected(two.connection)
  for (const id of ['a.ok', 'a.none', 'a.throw', 'a.code', 'a.gone']) await app.call(one.connection, { call: id, id, input: { n: 1 } })
  assert.deepEqual(one.results, [
    { call: 'a.ok', ok: true, output: { got: { n: 1 } } }, { call: 'a.none', ok: true, output: null },
    { call: 'a.throw', ok: false, code: 'failed', message: 'broke' }, { call: 'a.code', ok: false, code: 'own-code', message: 'no' },
    { call: 'a.gone', ok: false, code: 'unknown-function', message: 'the app has no function "a.gone" now' },
  ])
  assert.deepEqual(two.results, [])
})

test('a call goes to the window and back once; the window that goes ends its calls and says it is away, with its list', async () => {
  const { app, calls } = setup()
  const l = link()
  app.connected(l.connection)
  app.windowOffers([ofWindow('command.x.y')])
  const first = app.call(l.connection, { call: 'c1', id: 'command.x.y', input: { arg: 1 } })
  const second = app.call(l.connection, { call: 'c2', id: 'command.x.y', input: {} })
  assert.deepEqual(calls.map(c => c.input), [{ arg: 1 }, {}])
  assert.deepEqual(calls.map(c => c.proof), ['c1', 'c2'], 'the window can hand back the name tetherd knows')
  app.windowAnswers({ call: calls[0]!.call, ok: true, output: 7 })
  app.windowAnswers({ call: calls[0]!.call, ok: true, output: 8 })
  await first
  app.windowGone()
  await second
  assert.equal(l.results.length, 2)
  assert.deepEqual(l.results[0], { call: 'c1', ok: true, output: 7 })
  const gone = l.results[1]!
  assert.ok(!gone.ok && gone.call === 'c2' && gone.code === 'app-gone')
  const away = { host: 'window', functions: [ofWindow('command.x.y')], away: true }
  assert.deepEqual(l.offers.at(-1), away)
  const said = l.offers.length
  app.windowGone()
  assert.equal(l.offers.length, said, 'away is said once')
  const next = link()
  app.connected(next.connection)
  assert.deepEqual(next.offers.at(-1), away, 'a new tetherd learns it too')
  app.windowOffers([ofWindow('command.x.y')])
  assert.deepEqual(next.offers.at(-1), { host: 'window', functions: [ofWindow('command.x.y')] })
})

test('a call answered `pending` stays until the window says it settled, or goes: tetherd hears it by the name it knows', async () => {
  const { app, calls } = setup()
  const l = link()
  app.connected(l.connection)
  app.windowOffers([ofWindow('command.x.y')])
  const runs = ['c1', 'c2', 'c3'].map(call => app.call(l.connection, { call, id: 'command.x.y', input: {} }))
  const [w1, w2, w3] = calls.map(c => c.call)
  for (const call of [w1!, w2!]) app.windowAnswers({ call, pending: true, ok: true, output: 'waiting' })
  await Promise.all(runs.slice(0, 2))
  assert.deepEqual(l.results.splice(0), ['c1', 'c2'].map(call => ({ call, pending: true, ok: true, output: 'waiting' })))
  app.windowAnswers({ call: w1!, ok: true, output: null })
  app.windowAnswers({ call: w1!, ok: true, output: null })
  assert.deepEqual(l.results.splice(0), [{ call: 'c1', ok: true, output: null }], 'settled is said once')
  app.windowGone()
  await runs[2]
  assert.deepEqual(l.results.splice(0).map(r => [r.call, r.pending, !r.ok && r.code]).sort(), [['c2', undefined, 'app-gone'], ['c3', undefined, 'app-gone']])
  app.windowAnswers({ call: w3!, ok: true, output: null })

  app.windowOffers([ofWindow('command.x.y')])
  const open = app.call(l.connection, { call: 'c4', id: 'command.x.y', input: {} })
  app.windowAnswers({ call: calls[3]!.call, pending: true, ok: true, output: 'waiting' })
  await open
  l.results.length = 0
  app.lost(l.connection)
  app.windowAnswers({ call: calls[3]!.call, ok: true, output: null })
  assert.deepEqual(l.results, [], 'the connection took its calls along')
})

test('before the window offers, nothing is said of it: the list of the last run stands', () => {
  const { app } = setup()
  const l = link()
  app.connected(l.connection)
  app.windowGone()
  assert.ok(!l.offers.some(o => o.host === 'window' && !o.away))
  assert.ok(!l.offers.some(o => o.functions.length === 0 && o.host === 'main'))
})

test('while the app quits nothing is offered, not even a change waiting its turn', async () => {
  const state = { quitting: false }
  const { app, add } = setup(true, () => state.quitting)
  const l = link()
  app.connected(l.connection)
  const said = l.offers.length
  add(fn('b.one', () => 1))
  state.quitting = true
  app.windowOffers([])
  app.windowGone()
  await new Promise(r => setTimeout(r, 40))
  assert.equal(l.offers.length, said)
})

test('a window that cannot be reached is told', async () => {
  const { app } = setup(false)
  const l = link()
  app.windowOffers([ofWindow('command.x.y')])
  await app.call(l.connection, { call: 'c', id: 'command.x.y', input: {} })
  assert.ok(!l.results[0]!.ok && l.results[0]!.code === 'no-app')
})

test('a page that is still loading is asked nothing: nobody there would answer', async () => {
  const { app, calls } = setup()
  const l = link()
  app.connected(l.connection)
  app.windowOffers([ofWindow('command.x.y')])
  app.windowGone()
  await app.call(l.connection, { call: 'c1', id: 'command.x.y', input: {} })
  assert.ok(!l.results[0]!.ok && l.results[0]!.code === 'no-app')
  assert.equal(calls.length, 0)
  app.windowOffers([ofWindow('command.x.y')])
  void app.call(l.connection, { call: 'c2', id: 'command.x.y', input: {} })
  assert.equal(calls.length, 1)
})

test('an answer that cannot travel is told as a failure, for tetherd waits for one', async () => {
  const { app } = setup()
  const l = link()
  const told: FunctionResult[] = []
  const connection: FunctionConnection = { offer: l.connection.offer, result: async r => { if (r.ok) throw new Error('not JSON'); told.push(r) } }
  await app.call(connection, { call: 'c1', id: 'a.ok', input: {} })
  assert.equal(told.length, 1)
  assert.ok(!told[0]!.ok && told[0]!.call === 'c1' && told[0]!.code === 'failed' && /before repeating/.test(told[0]!.message))
})
