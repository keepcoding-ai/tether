// The agent's identity the person chose (emblem and hue) lives in the slot, not in a tab: stored in the meta by the
// daemon, broadcast to every client, kept across a daemon restart; a field left out stays and `null` removes it.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { slotMetaPath } from '../../src/core/paths.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

let home: string
let daemon: Daemon
let cwd: string

before(async () => {
  home = tempHome()
  cwd = join(home, 'work')
  mkdirSync(cwd)
  daemon = await startDaemon({ home, pipe: uniquePipe(home) })
})
after(async () => {
  await daemon.close()
  await removeHome(home)
})

const meta = (slotId: string): Record<string, unknown> => JSON.parse(readFileSync(slotMetaPath(home, slotId), 'utf8'))

test('set-slot-identity: emblem and hue land in the meta and the state, reach other clients, survive a restart, null removes', async () => {
  const a = await Recorder.connect(daemon.pipe)
  const b = await Recorder.connect(daemon.pipe)
  const created = await a.client.request({ t: 'create', kind: 'shell', cwd })
  const slotId = created.slot!.slotId
  assert.equal(created.slot!.emblem, undefined)
  assert.equal(created.slot!.hue, undefined)

  const set = await a.client.request({ t: 'set-slot-identity', slotId, emblem: 'reviewer', hue: 216 })
  assert.equal(set.slot!.emblem, 'reviewer')
  assert.equal(set.slot!.hue, 216)
  assert.equal(meta(slotId).emblem, 'reviewer')
  assert.equal(meta(slotId).hue, 216)
  await waitUntil(() => b.states.some((s) => s.slotId === slotId && s.emblem === 'reviewer' && s.hue === 216), 5_000, 'state event on the other client')

  // Only the hue: the emblem stays.
  const hueOnly = await a.client.request({ t: 'set-slot-identity', slotId, hue: 331 })
  assert.equal(hueOnly.slot!.emblem, 'reviewer')
  assert.equal(hueOnly.slot!.hue, 331)

  await assert.rejects(a.client.request({ t: 'set-slot-identity', slotId, hue: 400 }), { code: 'bad-request' })
  await assert.rejects(a.client.request({ t: 'set-slot-identity', slotId, emblem: '' }), { code: 'bad-request' })

  a.client.close()
  b.client.close()
  await daemon.close()
  daemon = await startDaemon({ home, pipe: uniquePipe(home) })

  const c = await Recorder.connect(daemon.pipe)
  const listed = (await c.client.request({ t: 'list' })).slots!.find((s) => s.slotId === slotId)
  assert.equal(listed?.emblem, 'reviewer')
  assert.equal(listed?.hue, 331)

  const cleared = await c.client.request({ t: 'set-slot-identity', slotId, emblem: null, hue: null })
  assert.equal(cleared.slot!.emblem, undefined)
  assert.equal(cleared.slot!.hue, undefined)
  assert.equal(Object.hasOwn(meta(slotId), 'emblem'), false)
  assert.equal(Object.hasOwn(meta(slotId), 'hue'), false)
  c.client.close()
})

test('set-slot-labels: replaces the labels in the meta and the state, survives a restart, [] clears', async () => {
  const a = await Recorder.connect(daemon.pipe)
  const slotId = (await a.client.request({ t: 'create', kind: 'shell', cwd })).slot!.slotId
  const set = await a.client.request({ t: 'set-slot-labels', slotId, labels: ['l-1', 'l-2', 'l-1'] })
  assert.deepEqual(set.slot!.labels, ['l-1', 'l-2'])
  await assert.rejects(a.client.request({ t: 'set-slot-labels', slotId, labels: [''] }), { code: 'bad-request' })

  a.client.close()
  await daemon.close()
  daemon = await startDaemon({ home, pipe: uniquePipe(home) })
  const b = await Recorder.connect(daemon.pipe)
  assert.deepEqual((await b.client.request({ t: 'list' })).slots!.find((s) => s.slotId === slotId)?.labels, ['l-1', 'l-2'])
  const cleared = await b.client.request({ t: 'set-slot-labels', slotId, labels: [] })
  assert.equal(cleared.slot!.labels, undefined)
  assert.deepEqual(meta(slotId).labels, [])
  b.client.close()
})
