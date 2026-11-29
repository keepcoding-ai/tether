// The desk port of for-agents (M6 T10): another extension gives and takes back a desk for real, `givenBy` naming it; the verbs'
// rule that only the person gives a desk is untouched. The store over in-memory objects; no tetherd.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { OwnershipRefusal, OwnershipStore } from '../../extensions/for-agents/daemon/ownership.ts'
import type { DeskMap } from '../../src/daemon/protocol.ts'

function make() {
  const data = new Map<string, unknown>()
  const objects = {
    ready: Promise.resolve(),
    get: (k: string, id: string, key: string) => data.get(`${k}:${id}:${key}`),
    set: async (k: string, id: string, key: string, v: unknown) => { if (v === undefined) data.delete(`${k}:${id}:${key}`); else data.set(`${k}:${id}:${key}`, v) },
    entries: (k: string, key: string): [string, unknown][] => [...data].filter(([p]) => p.startsWith(`${k}:`) && p.endsWith(`:${key}`)).map(([p, v]) => [p.split(':')[1]!, v]),
  }
  const map: DeskMap = { desks: [{ id: 'd1', name: 'Casa', kind: 'queue', panes: [] }, { id: 's', name: 'Sis', kind: 'system', panes: [] }], drawer: [] }
  return new OwnershipStore(objects as never, { map: () => map, ready: Promise.resolve() } as never)
}

describe('for-agents desk port', () => {
  test('gives a real ownership with the keeper in givenBy, and tells what it replaced', async () => {
    const s = make()
    const a = await s.giveDeskFor('d1', 'a1', 'effort:e_1')
    assert.equal(a.previous, undefined)
    assert.equal(s.deskOwnership('d1')?.givenBy, 'effort:e_1')
    assert.ok(s.ownedDesks().some(([id, o]) => id === 'd1' && o.owner === 'a1'))
    const b = await s.giveDeskFor('d1', 'a2', 'effort:e_2')
    assert.equal(b.previous?.owner, 'a1')
  })

  test('refuses a system desk, an unknown desk and the person as keeper; the old gesture still refuses an agent', async () => {
    const s = make()
    await assert.rejects(s.giveDeskFor('s', 'a1', 'effort:e_1'), (e: OwnershipRefusal) => e.code === 'system-desk')
    await assert.rejects(s.giveDeskFor('zz', 'a1', 'effort:e_1'), (e: OwnershipRefusal) => e.code === 'unknown-desk')
    await assert.rejects(s.giveDeskFor('d1', 'a1', 'user'), (e: OwnershipRefusal) => e.code === 'not-owner')
    await assert.rejects(s.giveDesk('d1', 'a1', 'a2'), (e: OwnershipRefusal) => e.code === 'not-owner')
  })

  test('takes back only from the keeper that gave it', async () => {
    const s = make()
    await s.giveDeskFor('d1', 'a1', 'effort:e_1')
    assert.equal(await s.revokeDeskFor('d1', 'effort:e_2'), false)
    assert.equal(s.deskOwnership('d1')?.owner, 'a1')
    assert.equal(await s.revokeDeskFor('d1', 'effort:e_1'), true)
    assert.equal(s.deskOwnership('d1'), undefined)
    assert.equal(await s.revokeDeskFor('d1', 'effort:e_1'), false)
  })
})
