// The "machine" helper of the issues tests (synced-machine.ts): exchange, conflict, removal, a disputed claim, restart, crashes.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SyncedChange } from '../../src/daemon/ext-api.ts'
import { machine, type Machine } from './synced-machine.ts'

const two = (): [Machine, Machine] => [machine('a'), machine('b')]
const heard = (m: Machine): SyncedChange[] => {
  const all: SyncedChange[] = []
  m.synced.onDidChange((e) => all.push(e))
  return all
}
const lost = async (m: Machine): Promise<string[][]> => Promise.all((await m.synced.conflicts()).map(async (c) => [c.path, Buffer.from(await m.synced.readLost(c.id)).toString()]))

test('exchange: what changed on one side arrives and is told, what changed only here stays', async () => {
  const [a, b] = two()
  const told = heard(b)
  await a.synced.write('x/1.json', 'one')
  assert.equal(await a.synced.isSent('x/1.json'), false)
  assert.deepEqual(await b.arrive(a), ['x/1.json'])
  assert.equal(await b.synced.readText('x/1.json'), 'one')
  assert.equal(await a.synced.isSent('x/1.json'), true)
  assert.equal(await b.synced.isSent('x/1.json'), true)

  await b.synced.write('x/1.json', 'two')
  assert.deepEqual(await b.arrive(a), [])
  assert.equal(await b.synced.readText('x/1.json'), 'two')
  assert.equal(await b.synced.isSent('x/1.json'), false)
  await a.arrive(b)
  assert.equal(await a.synced.readText('x/1.json'), 'two')

  await a.synced.write('2.json', 'other')
  await b.arrive(a, undefined, { readAll: true })
  assert.deepEqual(told, [{ paths: ['x/1.json'] }, {}])
  assert.deepEqual(await lost(b), [])
})

test('conflict: the version exchanged first stays, the other one is in the trash until settled', async () => {
  const [a, b] = two()
  await a.synced.write('1.json', 'base')
  await b.arrive(a)
  await a.synced.write('1.json', 'of a')
  await b.synced.write('1.json', 'of b')
  const told = heard(b)
  await b.arrive(a)
  assert.equal(await b.synced.readText('1.json'), 'of a')
  assert.deepEqual(told, [{ paths: ['1.json'] }])
  assert.deepEqual(await lost(b), [['1.json', 'of b']])
  assert.deepEqual(await lost(a), [])
  const [conflict] = await b.synced.conflicts()
  await b.synced.settle(conflict!.id)
  assert.deepEqual(await b.synced.conflicts(), [])
})

test('removal: what was removed there goes away; removed there and changed here is a conflict', async () => {
  const [a, b] = two()
  await a.synced.write('x/1.json', 'one')
  await a.synced.write('2.json', 'two')
  await b.arrive(a)
  await a.synced.rm('x')
  await a.synced.rm('2.json')
  await b.synced.write('2.json', 'changed')
  assert.deepEqual(await b.arrive(a), ['2.json', 'x/1.json'])
  assert.deepEqual(await b.synced.list(), [])
  assert.equal(await b.synced.exists('x'), false)
  assert.deepEqual(await lost(b), [['2.json', 'changed']])
})

test('a number claimed by both machines is kept by one, by the steps of DaemonSynced', async () => {
  const [a, b] = two()
  const claim = async (m: Machine, n: number) => m.synced.write(`blocks/${n}.json`, JSON.stringify({ machine: await m.synced.machine(), v: 1 }), { was: null })
  const mine = async (m: Machine, n: number): Promise<boolean> =>
    JSON.parse(await m.synced.readText(`blocks/${n}.json`)).machine === await m.synced.machine() && await m.synced.isSent(`blocks/${n}.json`)
  let notices = 0
  b.synced.onDidSend(() => notices++)
  assert.deepEqual([await claim(a, 1), await claim(b, 1)], [{ changed: true }, { changed: true }])
  assert.equal(await mine(a, 1), false)
  await a.sent()
  assert.equal(await mine(a, 1), true)

  await b.arrive(a)
  await b.sent()
  assert.equal(notices, 1)
  assert.equal(await mine(b, 1), false)
  for (const c of await b.synced.conflicts()) await b.synced.settle(c.id)
  await assert.rejects(claim(b, 1), { code: 'changed' })
  await claim(b, 2)
  await b.sent()
  assert.equal(await mine(b, 2), true)
})

test('restart: the folder and what was sent stay, the listeners do not', async () => {
  const [a, b] = two()
  const told = heard(b)
  await b.synced.write('mine.json', 'm')
  await b.sent()
  const before = b.synced
  assert.notEqual(b.restart(), before)
  await a.synced.write('1.json', 'one')
  await b.arrive(a)
  assert.deepEqual(told, [])
  assert.deepEqual((await b.synced.list()).map((f) => f.path), ['1.json', 'mine.json'])
  assert.equal(await b.synced.isSent('mine.json'), true)
})

test('writes: the Nth one fails once, and something can happen just before one', async () => {
  const [a, b] = two()
  a.failWrite(2)
  await a.synced.write('1.json', 'one')
  await assert.rejects(a.synced.appendLine('log', 'line'), /injected failure: appendLine/)
  assert.deepEqual((await a.synced.list()).map((f) => f.path), ['1.json'])
  await a.synced.appendLine('log', 'line')

  await b.synced.write('1.json', 'of b')
  a.beforeWrite(() => a.arrive(b, ['1.json']))
  await assert.rejects(a.synced.write('1.json', 'of a', { was: 'one' }), { code: 'changed' })
  assert.equal(await a.synced.readText('1.json'), 'of b')
})

test('not connected: nothing is sent and nothing arrives', async () => {
  const a = machine('a', { connected: false })
  await a.synced.write('1.json', 'one')
  assert.equal(await a.synced.connected(), false)
  await assert.rejects(a.sent(), /connected/)
  await assert.rejects(machine('b').arrive(a), /connected/)
  a.connected = true
  await a.sent()
  assert.equal(await a.synced.isSent('1.json'), true)
})
