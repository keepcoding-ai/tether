// The sessions summary of a real daemon: asked in one call, kept current as slots are created, ended and forgotten,
// pushed as `sessions-changed` (throttled, trailing), and rebuilt from the stored slots after a restart.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { SessionsSummary } from '../../src/daemon/sessions-index.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

let home: string
let cwd: string
let daemon: Daemon
let c: Recorder
const pushes: number[] = []

const ask = async (): Promise<SessionsSummary> => (await c.client.request({ t: 'sessions-summary' })).summary!
const attach = (r: Recorder): void => { r.client.on('sessions-changed', (v) => pushes.push(v)) }

before(async () => {
  home = tempHome()
  cwd = join(home, 'work')
  mkdirSync(cwd)
  daemon = await startDaemon({ home, pipe: uniquePipe(home) })
  c = await Recorder.connect(daemon.pipe)
  attach(c)
})
after(async () => {
  c.close()
  await daemon.close()
  await removeHome(home)
})

describe('the sessions summary', () => {
  test('counts match the slots; create, end and forget each change it', async () => {
    const empty = await ask()
    assert.equal(empty.total, 0)
    const a = (await c.client.request({ t: 'create', kind: 'shell', cwd, start: true })).slot!
    const b = (await c.client.request({ t: 'create', kind: 'shell', cwd })).slot!
    const created = await ask()
    assert.equal(created.total, 2)
    assert.ok(created.v > empty.v)
    assert.equal(created.live, 1)
    assert.equal(Object.values(created.byState).reduce((x, y) => x + y, 0), 2)

    await c.client.request({ t: 'stop', slotId: a.slotId })
    await c.state(a.slotId, (s) => s.status === 'exited')
    const ended = await ask()
    assert.equal(ended.live, 0)
    assert.ok(ended.v > created.v)

    await c.client.request({ t: 'forget', slotId: a.slotId })
    await c.client.request({ t: 'forget', slotId: b.slotId })
    const gone = await ask()
    assert.equal(gone.total, 0)
    assert.ok(gone.v > ended.v)
  })

  test('the change event arrives after a change and carries the new version; a change that leaves the summary alone sends none', async () => {
    pushes.length = 0
    const slot = (await c.client.request({ t: 'create', kind: 'shell', cwd })).slot!
    await waitUntil(() => pushes.length > 0, 5_000, 'sessions-changed')
    const s = await ask()
    assert.equal(pushes[pushes.length - 1], s.v)
    assert.ok(!s.recent.some((r) => r.slotId === slot.slotId) && !s.calling.some((r) => r.slotId === slot.slotId), 'an ended slot shows in no list')
    await sleep(1_300)
    pushes.length = 0
    await c.client.request({ t: 'rename-slot', slotId: slot.slotId, name: 'outro nome' })
    await sleep(1_500)
    assert.deepEqual(pushes, [])
    await c.client.request({ t: 'forget', slotId: slot.slotId })
  })

  test('a burst of 50 changes inside a second pushes at most twice', async () => {
    await sleep(1_300)
    pushes.length = 0
    const t0 = Date.now()
    const made = await Promise.all(Array.from({ length: 50 }, () => c.client.request({ t: 'create', kind: 'shell', cwd })))
    const took = Date.now() - t0
    await sleep(1_500)
    assert.ok(pushes.length >= 1)
    assert.ok(pushes.length <= Math.ceil(took / 1_000) + 1, `${pushes.length} pushes in ${took} ms`)
    const s = await ask()
    assert.equal(pushes[pushes.length - 1], s.v, 'the last change is never lost')
    assert.equal(s.total, 50)
    assert.equal(made.length, 50)
  })

  test('after a restart on the same home the summary matches the stored slots', async () => {
    const before = await ask()
    c.close()
    await daemon.close()
    daemon = await startDaemon({ home, pipe: uniquePipe(home) })
    c = await Recorder.connect(daemon.pipe)
    attach(c)
    const after = await ask()
    assert.equal(after.total, before.total)
    assert.deepEqual(after.byState, before.byState)
    assert.equal((await c.client.request({ t: 'list' })).slots!.length, after.total)
  })
})
