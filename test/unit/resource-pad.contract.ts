// The contract every adapter of the resources pad mold keeps (app/renderer/resource-pad-rules.ts ResourceAdapter), as one
// check an adopting pad runs against its own adapter (Browser, Computador, Processos, in their milestones). `make` gets a
// fresh world with: one owner `a` holding closed `c1`, `c2` and active `x1`; and reserved `d1`, `d2` (owner `a`).
import assert from 'node:assert/strict'
import type { ResourceAdapter } from '../../app/renderer/resource-pad-rules.ts'

export async function checkResourceAdapter(make: () => Promise<ResourceAdapter> | ResourceAdapter): Promise<void> {
  // counts: the lifecycle's three numbers, whole and not negative.
  {
    const a = await make()
    const c = await a.counts()
    assert.deepEqual([c.active, c.closed, c.reserved], [1, 2, 2], 'counts: active, closed, reserved')
    if (c.bytes !== undefined) assert.ok(Number.isFinite(c.bytes) && c.bytes >= 0, 'counts: bytes, when given, is a size')
  }
  // reserved: the deleted ones only, newest first, each with its owner.
  {
    const a = await make()
    const list = await a.reserved()
    assert.deepEqual(list.map(r => r.id).sort(), ['d1', 'd2'])
    assert.ok(list.every(r => r.state === 'deleted' && r.owner === 'a'))
    for (let i = 1; i < list.length; i++) assert.ok(list[i - 1]!.at >= list[i]!.at, 'reserved: newest first')
  }
  // restore: one back (closed again, out of the reserve); a second time, or an id not reserved, is false.
  {
    const a = await make()
    assert.equal(await a.restore('d1'), true)
    assert.equal(await a.restore('d1'), false)
    assert.equal(await a.restore('c1'), false, 'restore: a closed record is not in the reserve')
    assert.equal(await a.restore('nope'), false)
    const c = await a.counts()
    assert.deepEqual([c.closed, c.reserved], [3, 1])
    assert.deepEqual((await a.reserved()).map(r => r.id), ['d2'])
  }
  // emptyReserved: the ids given only, then all; never a record outside the reserve.
  {
    const a = await make()
    assert.equal(await a.emptyReserved(['d1', 'c1']), 1)
    assert.deepEqual((await a.reserved()).map(r => r.id), ['d2'])
    assert.equal(await a.emptyReserved(), 1)
    assert.equal(await a.emptyReserved(), 0)
    const c = await a.counts()
    assert.deepEqual([c.active, c.closed, c.reserved], [1, 2, 0])
  }
  // release: closed → reserve, for that owner only; an active id or another owner's is left alone.
  {
    const a = await make()
    assert.equal(await a.release('a', ['c1', 'x1']), 1)
    assert.equal(await a.release('b', ['c2']), 0)
    const c = await a.counts()
    assert.deepEqual([c.active, c.closed, c.reserved], [1, 1, 3])
    assert.ok((await a.reserved()).some(r => r.id === 'c1'))
  }
}
