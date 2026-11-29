// The desk of every session, said by the daemon from the desk map the app sent it (no question to the app): `desk` (now),
// `inDrawer`, `noDesk` (map known, in none) and nothing at all while there is no map (unknown); `originDesk` recorded once.
// Real tetherd on a test home and pipe; the user's tether is never touched.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'
import { slotMetaPath } from '../../src/core/paths.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { SlotPort } from '../../src/daemon/door/port.ts'
import type { DeskMap } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const mapOf = (shown: Record<string, string[]> = {}, drawer: string[] = [], names: Record<string, string> = {}): DeskMap => ({
  desks: ['d1', 'd2'].map((id) => ({ id, name: names[id] ?? `Mesa ${id}`, kind: 'queue' as const, panes: (shown[id] ?? []).map((p) => ({ id: p, type: 'terminal' })) })),
  drawer: drawer.map((id) => ({ id, type: 'terminal' })),
})

describe('the desk of a session (daemon side)', () => {
  let home: string
  let pipe: string
  let daemon: Daemon
  let door: DoorHost
  let rec: Recorder

  const boot = async (): Promise<void> => {
    door = new DoorHost({ log: () => {} })
    daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, door, log: () => {} })
    rec = await Recorder.connect(daemon.pipe)
  }
  const port = (): SlotPort => door.port as SlotPort
  const create = (extra: Record<string, unknown> = {}) => rec.client.request({ t: 'create', kind: 'shell', cwd: home, ...extra } as never).then((r) => r.slot!)
  const now = (id: string) => daemon.slots().find((s) => s.slotId === id)!
  const send = (map: DeskMap) => rec.client.request({ t: 'desk-map', map })
  const lastState = (id: string) => rec.states.filter((s) => s.slotId === id).at(-1)

  before(async () => {
    home = tempHome()
    pipe = uniquePipe(home)
    await boot()
  })
  after(async () => {
    rec?.close()
    await daemon?.close()
    await removeHome(home)
  })

  test('no map yet: unknown (no desk field at all), origin pending in the meta', async () => {
    const a = await create({ name: 'a' })
    const s = now(a.slotId)
    assert.equal(s.desk, undefined)
    assert.equal(s.noDesk, undefined)
    assert.equal(s.inDrawer, undefined)
    assert.equal(s.originDesk, undefined)
    assert.equal(port().meta(a.slotId)?.originPending, true)
  })

  let a: string
  let b: string
  let c: string
  let d: string

  test('a map derives the desk, the drawer and "no desk"; the first map shows the origin of a slot born with none named', async () => {
    a = (await create({ name: 'a' })).slotId
    b = (await create({ name: 'b' })).slotId
    c = (await create({ name: 'c' })).slotId
    d = (await create({ name: 'd' })).slotId
    await send(mapOf({ d1: [a], d2: [b] }, [c]))
    await waitUntil(() => lastState(a)?.desk !== undefined && lastState(b)?.desk !== undefined, 5000, 'states with the desk')
    assert.deepEqual(now(a).desk, { id: 'd1', name: 'Mesa d1' })
    assert.deepEqual(now(b).desk, { id: 'd2', name: 'Mesa d2' })
    assert.equal(now(c).inDrawer, true)
    assert.equal(now(c).desk, undefined)
    assert.equal(now(c).noDesk, undefined)
    assert.equal(now(d).noDesk, true)
    assert.equal(now(d).desk, undefined)
    // The origin is the desk of the first map that showed the slot.
    assert.deepEqual(now(a).originDesk, { id: 'd1', name: 'Mesa d1' })
    assert.deepEqual(now(b).originDesk, { id: 'd2', name: 'Mesa d2' })
    assert.equal(now(c).originDesk, undefined, 'the drawer is not a desk: no origin yet')
    assert.equal(now(d).originDesk, undefined)
  })

  test('moving a slot to another desk changes its state and broadcasts only that slot; the origin stays', async () => {
    const heard = rec.states.length
    await send(mapOf({ d1: [], d2: [a, b] }, [c]))
    await waitUntil(() => lastState(a)?.desk?.id === 'd2', 5000, 'a moved')
    assert.deepEqual(now(a).desk, { id: 'd2', name: 'Mesa d2' })
    assert.deepEqual(now(a).originDesk, { id: 'd1', name: 'Mesa d1' })
    // Let anything else that would be broadcast arrive, then check who was.
    await rec.client.request({ t: 'list' } as never)
    const who = new Set(rec.states.slice(heard).map((s) => s.slotId))
    assert.deepEqual([...who], [a])
  })

  test('a live slot whose pane left every desk is "no desk"; a rename of the desk reaches its slots', async () => {
    await send(mapOf({ d2: [b] }, [c]))
    await waitUntil(() => lastState(a)?.noDesk === true, 5000, 'a lost its desk')
    assert.equal(now(a).desk, undefined)
    assert.deepEqual(now(a).originDesk, { id: 'd1', name: 'Mesa d1' })
    await send(mapOf({ d2: [b] }, [c], { d2: 'Renomeada' }))
    await waitUntil(() => lastState(b)?.desk?.name === 'Renomeada', 5000, 'b sees the new name')
  })

  test('a slot created naming a desk records it as origin at once; a slot awaiting its pane is not "no desk"', async () => {
    const e = await create({ desk: 'd1' })
    const s = now(e.slotId)
    assert.deepEqual(s.originDesk, { id: 'd1', name: 'Mesa d1' })
    assert.deepEqual(s.paneRequest, { deskId: 'd1' })
    assert.equal(s.noDesk, undefined)
    assert.equal(port().meta(e.slotId)?.originPending, undefined)
    await send(mapOf({ d2: [b, e.slotId] }, [c]))
    await waitUntil(() => lastState(e.slotId)?.desk?.id === 'd2', 5000, 'e shown')
    assert.equal(now(e.slotId).originDesk?.id, 'd1', 'where it was asked to be born, not where it was first seen')
  })

  test('an old stored slot loads with the origin absent and never gets one', async () => {
    const old = await create({ name: 'old' })
    await door.desks.flush()
    rec.close()
    await daemon.close()
    const path = slotMetaPath(home, old.slotId)
    const meta = JSON.parse(readFileSync(path, 'utf8'))
    delete meta.originPending
    delete meta.originDesk
    writeFileSync(path, JSON.stringify(meta))
    await boot()
    await door.desks.ready
    await send(mapOf({ d1: [old.slotId] }))
    await waitUntil(() => lastState(old.slotId)?.desk?.id === 'd1', 5000, 'old shown')
    assert.equal(now(old.slotId).originDesk, undefined)
  })
})
