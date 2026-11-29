// The desk of an effort (M6 T10): the owner of the effort owns the desk for real, through for-agents' port. A real efforts
// store on a temp home, a real OwnershipStore over in-memory objects (what the door's `objects` does, change events included)
// and the real feed of desk owners; slots and the desk map are fakes. No tetherd, no pipe, nothing of the user's.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, describe, test } from 'node:test'
import { OwnershipStore } from '../../extensions/for-agents/daemon/ownership.ts'
import type { DeskPort } from '../../extensions/for-agents/daemon.ts'
import { bindDeskOwners, createDeskOwnerFeed } from '../../extensions/for-agents/desk-owners.ts'
import { reconcileDesks, watchDeskOwners } from '../../extensions/efforts/daemon/desk.ts'
import { createEffort, listEfforts, readEffort, setEffort, setOwner, type EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import type { Author } from '../../extensions/efforts/rules.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { DeskMap, SlotState } from '../../src/daemon/protocol.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const GUGA: Author = { id: 'user', name: 'Guga' }
const slot = (slotId: string, name: string): SlotState => ({ slotId, kind: 'claude', name, cwd: '/x' }) as unknown as SlotState

type Change = (e: { kind: 'desk' | 'pane'; id: string; key: string; value: unknown }) => void

/** The door's objects, in memory: `set` tells the listeners before it resolves, as the door does. */
function fakeObjects() {
  const data = new Map<string, unknown>()
  const listeners = new Set<Change>()
  return {
    ready: Promise.resolve(),
    get: (kind: string, id: string, key: string) => data.get(`${kind}:${id}:${key}`),
    set: async (kind: 'desk' | 'pane', id: string, key: string, value: unknown) => {
      if (value === undefined) data.delete(`${kind}:${id}:${key}`); else data.set(`${kind}:${id}:${key}`, value)
      for (const l of [...listeners]) l({ kind, id, key, value })
    },
    entries: (kind: string, key: string): [string, unknown][] =>
      [...data].filter(([k]) => k.startsWith(`${kind}:`) && k.endsWith(`:${key}`)).map(([k, v]) => [k.split(':')[1]!, v]),
    onDidChange: (l: Change) => { listeners.add(l); return { dispose: () => { listeners.delete(l) } } },
    onDidDrop: () => ({ dispose: () => {} }),
  }
}

async function bench() {
  const home = await mkdtemp(join(tmpdir(), 'tether-efforts-desk-'))
  homes.push(home)
  const store = openEffortsStore({ io: fsIo, home })
  await store.ready
  const slots = new Map([['a1', slot('a1', 'Ana')], ['a2', slot('a2', 'Beto')]])
  let map: DeskMap = { desks: [{ id: 'd1', name: 'Casa', kind: 'queue', panes: [] }, { id: 'd2', name: 'Obra', kind: 'queue', panes: [] }, { id: 'sys', name: 'Sistema', kind: 'system', panes: [] }], drawer: [] }
  const desks = { map: () => map, ready: Promise.resolve() }
  const objects = fakeObjects()
  const owners = new OwnershipStore(objects as never, desks as never)
  const port: DeskPort = {
    giveDesk: (d, s, by) => owners.giveDeskFor(d, s, by),
    revokeDesk: (d, by) => owners.revokeDeskFor(d, by),
    ownerOf: (d) => owners.deskOwnership(d),
  }
  const feed = createDeskOwnerFeed()
  bindDeskOwners(objects as never, feed)
  await feed.ready
  const state = { on: true }
  const logs: string[] = []
  const ctx: EffortsCtx = {
    store, slots: { get: (id: string) => slots.get(id), list: () => [...slots.values()] } as never, channels: () => undefined, desks: desks as never,
    deskPort: () => (state.on ? port : undefined), log: (m) => logs.push(m),
  }
  const off = watchDeskOwners(ctx, feed)
  const notes = async (id: string): Promise<string[]> => (await store.activity(id, { limit: 100 })).filter((a) => a.kind === 'note' || a.field === 'desk-owner').map((a) => (a as { text: string }).text)
  return { ctx, store, objects, port, state, notes, off, dropDesk: (id: string) => { map = { ...map, desks: map.desks.filter((d) => d.id !== id) } }, ownerOf: (d: string) => owners.deskOwnership(d) }
}

const until = async (fn: () => Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 20)) }
  assert.fail('condition not reached')
}

describe('efforts desk', () => {
  let b: Awaited<ReturnType<typeof bench>>
  beforeEach(async () => { b = await bench() })

  test('a desk given by id, or by name, goes to the owner of the effort and is stored by id', async () => {
    const e = await createEffort(b.ctx, GUGA, { title: 'Um', owner: 'a1' })
    const byId = await setEffort(b.ctx, GUGA, e.id, { desk: 'd1' })
    assert.equal(byId.desk, 'd1')
    assert.deepEqual({ owner: b.ownerOf('d1')?.owner, by: b.ownerOf('d1')?.givenBy }, { owner: 'a1', by: `effort:${e.id}` })
    const f = await createEffort(b.ctx, GUGA, { title: 'Dois', owner: 'a2' })
    const byName = await setEffort(b.ctx, GUGA, f.id, { desk: ' obra ' })
    assert.equal(byName.desk, 'd2')
    assert.equal(b.ownerOf('d2')?.owner, 'a2')
  })

  test('an unknown desk is refused with the list of desks, and a system desk with the port\'s reason', async () => {
    const e = await createEffort(b.ctx, GUGA, { title: 'Um', owner: 'a1' })
    await assert.rejects(setEffort(b.ctx, GUGA, e.id, { desk: 'nada' }), (x: Error & { code?: string }) => x.code === 'unknown-desk' && /Casa \(d1\)/.test(x.message) && /Obra \(d2\)/.test(x.message))
    await assert.rejects(setEffort(b.ctx, GUGA, e.id, { desk: 'sys' }), (x: Error & { code?: string }) => x.code === 'system-desk' && /de sistema/.test(x.message))
    assert.equal((await readEffort(b.ctx, e.id)).effort.desk, undefined)
  })

  test('taking a desk from another owner is told in Activity of the effort', async () => {
    await b.objects.set('desk', 'd1', 'owner', { owner: 'a2', since: 'x', givenBy: 'user' })
    const e = await createEffort(b.ctx, GUGA, { title: 'Um', owner: 'a1', desk: 'd1' })
    assert.equal(b.ownerOf('d1')?.owner, 'a1')
    assert.ok((await b.notes(e.id)).some((t) => /^a mesa Casa passou de Beto para .*Ana.* \(pelo effort\)$/.test(t)))
    const entry = (await b.store.activity(e.id, { limit: 100 })).find((a) => a.field === 'desk-owner')
    assert.equal(entry?.kind, 'change')
    assert.equal(entry?.from, 'Beto')
    assert.match(entry?.to ?? '', /Ana/)
  })

  test('changing the owner of the effort passes the desk along; the old owner loses it', async () => {
    const e = await createEffort(b.ctx, GUGA, { title: 'Um', owner: 'a1', desk: 'd1' })
    await setOwner(b.ctx, GUGA, e.id, 'a2')
    assert.equal(b.ownerOf('d1')?.owner, 'a2')
    assert.equal(b.ownerOf('d1')?.givenBy, `effort:${e.id}`)
    // its own writes are not "from outside"
    await new Promise((r) => setTimeout(r, 80))
    assert.equal((await b.notes(e.id)).filter((t) => /por fora/.test(t)).length, 0)
  })

  test('taking the desk off the effort takes the ownership only if this effort gave it', async () => {
    const e = await createEffort(b.ctx, GUGA, { title: 'Um', owner: 'a1', desk: 'd1' })
    await setEffort(b.ctx, GUGA, e.id, { desk: null })
    assert.equal(b.ownerOf('d1'), undefined)
    const f = await createEffort(b.ctx, GUGA, { title: 'Dois', owner: 'a1', desk: 'd2' })
    await b.objects.set('desk', 'd2', 'owner', { owner: 'a2', since: 'x', givenBy: 'user' })
    await setEffort(b.ctx, GUGA, f.id, { desk: null })
    assert.equal(b.ownerOf('d2')?.owner, 'a2')
    assert.equal((await readEffort(b.ctx, f.id)).effort.desk, undefined)
  })

  test('a change from outside is told in Activity; the link stays and the next owner change takes the desk back', async () => {
    const e = await createEffort(b.ctx, GUGA, { title: 'Um', owner: 'a1', desk: 'd1' })
    await b.objects.set('desk', 'd1', 'owner', { owner: 'a2', since: 'x', givenBy: 'user' })
    await until(async () => (await b.notes(e.id)).some((t) => /mudou por fora/.test(t)))
    assert.equal((await readEffort(b.ctx, e.id)).effort.desk, 'd1')
    await setOwner(b.ctx, GUGA, e.id, 'a2')
    assert.equal(b.ownerOf('d1')?.givenBy, `effort:${e.id}`)
    await b.objects.set('desk', 'd1', 'owner', undefined)
    await until(async () => (await b.notes(e.id)).some((t) => /ficou sem dono/.test(t)))
  })

  test('two efforts on one desk: the last assignment holds it, the other tells and does not release it', async () => {
    const e = await createEffort(b.ctx, GUGA, { title: 'Um', owner: 'a1', desk: 'd1' })
    const f = await createEffort(b.ctx, GUGA, { title: 'Dois', owner: 'a2', desk: 'd1' })
    assert.equal(b.ownerOf('d1')?.owner, 'a2')
    assert.ok((await b.notes(e.id)).some((t) => /tomada por outro effort/.test(t)))
    await setEffort(b.ctx, GUGA, e.id, { desk: null })
    assert.equal(b.ownerOf('d1')?.givenBy, `effort:${f.id}`)
  })

  test('the start reconciles a missing or stale ownership once, and leaves a desk the person holds', async () => {
    const e = await createEffort(b.ctx, GUGA, { title: 'Um', owner: 'a1', desk: 'd1' })
    await b.objects.set('desk', 'd1', 'owner', { owner: 'a2', since: 'x', givenBy: `effort:${e.id}` })
    const f = await createEffort(b.ctx, GUGA, { title: 'Dois', owner: 'a1', desk: 'd2' })
    await b.objects.set('desk', 'd2', 'owner', { owner: 'a2', since: 'x', givenBy: 'user' })
    await reconcileDesks(b.ctx)
    assert.equal(b.ownerOf('d1')?.owner, 'a1')
    assert.equal(b.ownerOf('d2')?.owner, 'a2')
    const before = (await b.notes(e.id)).length
    await reconcileDesks(b.ctx)
    assert.equal((await b.notes(e.id)).length, before)
    assert.equal((await b.notes(f.id)).filter((t) => /pelo effort/.test(t)).length, 0)
  })

  test('with for-agents off, set keeps the link and says the ownership was not given', async () => {
    b.state.on = false
    const e = await createEffort(b.ctx, GUGA, { title: 'Um', owner: 'a1' })
    const s = await setEffort(b.ctx, GUGA, e.id, { desk: 'd1' })
    assert.equal(s.desk, 'd1')
    assert.ok((await b.notes(e.id)).some((t) => /posse da mesa Casa não foi dada/.test(t)))
    await setEffort(b.ctx, GUGA, e.id, { desk: null })
    await reconcileDesks(b.ctx)
  })

  test('read and list bring the current desk name, or deskGone when it is gone', async () => {
    const e = await createEffort(b.ctx, GUGA, { title: 'Um', owner: 'a1', desk: 'd1' })
    const r = await readEffort(b.ctx, e.id)
    assert.equal(r.effort.deskName, 'Casa')
    assert.equal((await listEfforts(b.ctx, {})).efforts[0]!.deskName, 'Casa')
    b.dropDesk('d1')
    assert.equal((await readEffort(b.ctx, e.id)).effort.deskGone, true)
    const row = (await listEfforts(b.ctx, {})).efforts[0]!
    assert.deepEqual({ desk: row.desk, gone: row.deskGone, name: row.deskName }, { desk: 'd1', gone: true, name: undefined })
    b.off()
  })
})
