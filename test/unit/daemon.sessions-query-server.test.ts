// The sessions query of a real daemon: view, state filter, text, paging and forgetting.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { QueryResult, SessionsQuery } from '../../src/daemon/sessions-query.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

let home: string
let cwd: string
let daemon: Daemon
let c: Recorder

const ask = async (query: SessionsQuery): Promise<QueryResult> => (await c.client.request({ t: 'sessions-query', query })).sessions!

before(async () => {
  home = tempHome()
  cwd = join(home, 'work')
  mkdirSync(cwd)
  daemon = await startDaemon({ home, pipe: uniquePipe(home) })
  c = await Recorder.connect(daemon.pipe)
})
after(async () => {
  c.close()
  await daemon.close()
  await removeHome(home)
})

describe('the sessions query', () => {
  test('all, state filter, text, paging and forget', async () => {
    const a = (await c.client.request({ t: 'create', kind: 'shell', cwd, name: 'alpha zebra' })).slot!
    const b = (await c.client.request({ t: 'create', kind: 'shell', cwd, name: 'beta' })).slot!
    const d = (await c.client.request({ t: 'create', kind: 'shell', cwd, name: 'gamma' })).slot!

    const all = await ask({ view: 'all' })
    assert.equal(all.total, 3)
    assert.equal(all.rows.length, 3)

    const state = all.rows[0]!.state
    const narrowed = await ask({ view: 'all', filters: { state: [state] } })
    assert.ok(narrowed.total >= 1 && narrowed.total <= 3)
    assert.ok(narrowed.rows.every((r) => r.state === state))
    const none = await ask({ view: 'all', filters: { state: ['calling'] } })
    assert.equal(none.total, 0)

    const found = await ask({ view: 'all', text: 'zebra' })
    assert.equal(found.total, 1)
    assert.equal(found.rows[0]!.slotId, a.slotId)

    const p1 = await ask({ view: 'all', order: 'name', limit: 2, offset: 0 })
    const p2 = await ask({ view: 'all', order: 'name', limit: 2, offset: 2 })
    assert.equal(p1.rows.length, 2)
    assert.equal(p2.rows.length, 1)
    const ids = [...p1.rows, ...p2.rows].map((r) => r.slotId)
    assert.equal(new Set(ids).size, 3)

    await c.client.request({ t: 'forget', slotId: b.slotId })
    const after1 = await ask({ view: 'all' })
    assert.equal(after1.total, 2)
    assert.ok(!after1.rows.some((r) => r.slotId === b.slotId))
    await c.client.request({ t: 'forget', slotId: a.slotId })
    await c.client.request({ t: 'forget', slotId: d.slotId })
  })
})
