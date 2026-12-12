// `onConnected` of the ext daemon API: runs at start and on every reconnection, right after the readers waiting for tetherd.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import type { Reply } from '../../src/daemon/protocol.ts'
import { ExtRequests } from '../../app/renderer/door/ext-requests.ts'

const OFFLINE: Reply = { t: 'error', id: -1, code: 'bad-request', message: 'sem conexão com o tetherd' } as Reply
const ask = async (): Promise<Reply> => OFFLINE

beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }) })
afterEach(() => { mock.timers.reset() })

test('listeners fire after the waiting retries, in order of registration', () => {
  const door = new ExtRequests(ask)
  const api = door.apiFor('x')
  const order: string[] = []
  const retry = api.retrier(() => { order.push('retry') })
  assert.equal(retry.failed({ message: 'sem conexão com o tetherd' }), true)
  api.onConnected!(() => { order.push('a') })
  api.onConnected!(() => { order.push('b') })
  door.connected()
  assert.deepEqual(order, ['retry', 'a', 'b'])
  door.connected()
  assert.deepEqual(order, ['retry', 'a', 'b', 'a', 'b'], 'every reconnection fires again; the retry only once')
})

test('dispose removes the listener, and the ext entry when it is the last', () => {
  const door = new ExtRequests(ask)
  const api = door.apiFor('x')
  let a = 0, b = 0
  const da = api.onConnected!(() => { a++ })
  const db = api.onConnected!(() => { b++ })
  door.connected()
  da.dispose()
  door.connected()
  assert.deepEqual([a, b], [1, 2])
  db.dispose()
  assert.equal((door as unknown as { connectedBy: Map<string, unknown> }).connectedBy.size, 0)
  door.connected()
  assert.deepEqual([a, b], [1, 2])
})

test('a listener that throws does not stop the others', () => {
  const door = new ExtRequests(ask)
  const api = door.apiFor('x')
  const other = door.apiFor('y')
  const seen: string[] = []
  const err = mock.method(console, 'error', () => {})
  api.onConnected!(() => { throw new Error('boom') })
  api.onConnected!(() => { seen.push('same ext') })
  other.onConnected!(() => { seen.push('other ext') })
  door.connected()
  assert.deepEqual(seen, ['same ext', 'other ext'])
  assert.equal(err.mock.callCount(), 1)
  err.mock.restore()
})
