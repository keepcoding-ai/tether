// tetherd ended with no warning in the middle of the first trip of 300 notes (#84), on the machine that sends and on the one that
// receives: the next start ends it, each note once.
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { before, describe, test } from 'node:test'
import { DaemonClient } from '../../src/daemon/client.ts'
import { pathsOf, SLOW, until } from './issues-homes.ts'
import { bareRemote } from './sync-homes.ts'
import { things, type ThingsHome } from './things-homes.ts'

const COUNT = 300

describe('the first trip cut', () => {
  const { root, home } = things()
  let remote: string
  let a: ThingsHome
  let b: ThingsHome
  let had: Record<string, string>

  before(() => {
    remote = bareRemote(root())
    ;[a, b] = [home('a'), home('b')]
    for (let i = 0; i < COUNT; i++) a.put(`p${i % 7}/nota ${i}.md`, `nota ${i}\r\n${'linha '.repeat(i)}`)
    had = a.here()
  })

  /** Ends tetherd once `n` says that a third of them went. */
  async function cut(m: ThingsHome, client: DaemonClient, n: () => number): Promise<void> {
    for (const end = Date.now() + 60_000; n() < COUNT / 3; await new Promise((r) => { setImmediate(r) })) assert.ok(Date.now() < end, 'it never got to a third')
    await m.kill(client)
    const done = n()
    console.log(`${m.name}: cut at ${done} of ${COUNT}`)
    assert.ok(done >= COUNT / 3 && done < COUNT, `cut in the middle, not at ${done}`)
  }

  test('on the machine that sends', SLOW, async () => {
    const client = await DaemonClient.connect({ home: a.home, pipe: a.pipe, client: 'test', env: a.env, startTimeoutMs: 60_000 })
    await cut(a, client, () => a.records('note').length)
    await a.start()
    await a.settle()
    assert.deepEqual(a.here(), had, 'her folder is as it was')
    assert.deepEqual([a.records('note').length, a.records('note', false).length], [COUNT, COUNT])
  })

  test('on the machine that receives; then all are there, on both, once', SLOW, async () => {
    await b.start()
    await a.connect(remote)
    await b.connect(remote)
    await cut(b, b.client!, () => (existsSync(b.notes) ? readdirSync(b.notes, { recursive: true, encoding: 'utf8' }).filter((n) => n.endsWith('.md')).length : 0))
    await b.start()
    await until('all of them on b', async () => { await b.settle(); return Object.keys(b.here()).length >= COUNT })
    assert.deepEqual(b.here(), had)
    await b.sync()
    await a.sync()
    await a.settle()
    assert.deepEqual(a.here(), had)
    assert.equal(pathsOf(remote).filter((p) => /extensions\/note\/registros\/[^/]+\/registro\.json$/.test(p)).length, COUNT)
  })
})
