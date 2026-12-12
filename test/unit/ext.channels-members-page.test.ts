// The members of a channel in pages (extensions/channels/daemon/members-page.ts): the back-compat switch, the stable order, the
// cursor, the filters and the total; the facts of a member are read only while a desk or state filter is on.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { MEMBERS_PAGE, MEMBERS_PAGE_MAX, membersPage, pageArgsOf, stateTagOf, type MemberFacts } from '../../extensions/channels/daemon/members-page.ts'

const M = [
  { id: 'p9', name: 'Zeca' }, { id: 'p2', name: 'ana' }, { id: 'p1', name: 'Ana' }, { id: 'p4', name: 'Ágata' },
  { id: 'p5', name: 'bruno 10' }, { id: 'p6', name: 'bruno 2' }, { id: 'p7', name: 'Caio' },
]
const FACTS: Record<string, MemberFacts> = {
  p9: { desk: 'd1', state: 'busy' }, p2: { desk: 'd1', state: 'waiting' }, p1: { desk: 'd2', state: 'idle' }, p4: { desk: 'd2', state: 'asleep' },
  p5: { desk: 'd1', state: 'suspended' }, p6: {}, p7: { desk: 'd2', state: 'idle', ended: true },
}
const facts = (id: string): MemberFacts => FACTS[id] ?? {}

describe('members in pages', () => {
  test('no page argument: the whole list as before (undefined args)', () => {
    assert.equal(pageArgsOf({ channel: 'c1' }), undefined)
    assert.deepEqual(pageArgsOf({ channel: 'c1', limit: 5 }), { limit: 5 })
    assert.deepEqual(pageArgsOf({ query: '  ' }), { limit: MEMBERS_PAGE })
    assert.deepEqual(pageArgsOf({ limit: 0 }), { limit: 1 })
    assert.deepEqual(pageArgsOf({ limit: 10_000 }), { limit: MEMBERS_PAGE_MAX })
    assert.deepEqual(pageArgsOf({ states: ['live', 'nope', 3], desks: ['d1', ''] }), { limit: MEMBERS_PAGE, states: ['live'], desks: ['d1'] })
  })

  test('stable order by display name (accents, case and numbers as people read them), then id', () => {
    const all = membersPage(M, { limit: 100 }, facts)
    assert.deepEqual(all.items.map(m => m.id), ['p4', 'p1', 'p2', 'p6', 'p5', 'p7', 'p9'])
    assert.equal(all.total, 7)
    assert.equal(all.next, undefined)
  })

  test('the cursor walks the pages without repeating or skipping', () => {
    const seen: string[] = []
    let cursor: string | undefined
    for (let i = 0; i < 10; i++) {
      const p = membersPage(M, { limit: 3, ...(cursor ? { cursor } : {}) }, facts)
      assert.equal(p.total, 7)
      seen.push(...p.items.map(m => m.id))
      cursor = p.next
      if (!cursor) break
    }
    assert.deepEqual(seen, ['p4', 'p1', 'p2', 'p6', 'p5', 'p7', 'p9'])
    // A member that left between pages does not shift the next page.
    const first = membersPage(M, { limit: 3 }, facts)
    const after = membersPage(M.filter(m => m.id !== 'p1'), { limit: 3, cursor: first.next! }, facts)
    assert.deepEqual(after.items.map(m => m.id), ['p6', 'p5', 'p7'])
    // A cursor that cannot be read starts over.
    assert.deepEqual(membersPage(M, { limit: 2, cursor: 'garbage' }, facts).items.map(m => m.id), ['p4', 'p1'])
  })

  test('filters: the text (name or id, no accents), desks and states, together; total counts what passes', () => {
    assert.deepEqual(membersPage(M, { limit: 50, query: 'AGA' }, facts).items.map(m => m.id), ['p4'])
    assert.deepEqual(membersPage(M, { limit: 50, query: 'p9' }, facts).items.map(m => m.id), ['p9'])
    const d1 = membersPage(M, { limit: 1, desks: ['d1'] }, facts)
    assert.deepEqual(d1.items.map(m => m.id), ['p2'])
    assert.equal(d1.total, 3)
    assert.ok(d1.next)
    assert.deepEqual(membersPage(M, { limit: 50, states: ['live'] }, facts).items.map(m => m.id), ['p1', 'p9'])
    assert.deepEqual(membersPage(M, { limit: 50, states: ['asleep', 'suspended'] }, facts).items.map(m => m.id), ['p4', 'p5'])
    assert.deepEqual(membersPage(M, { limit: 50, desks: ['d2'], states: ['live'], query: 'an' }, facts).items.map(m => m.id), ['p1'])
  })

  test('the facts are read only while a desk or state filter is on', () => {
    const asked: string[] = []
    membersPage(M, { limit: 2, query: 'a' }, id => { asked.push(id); return facts(id) })
    assert.equal(asked.length, 0)
    membersPage(M, { limit: 2, states: ['live'] }, id => { asked.push(id); return facts(id) })
    assert.equal(asked.length, M.length)
  })

  test('the state chip of a member: free and working are "live"; an ended process or no pane answers none', () => {
    assert.equal(stateTagOf({ state: 'busy' }), 'live')
    assert.equal(stateTagOf({ state: 'idle' }), 'live')
    assert.equal(stateTagOf({ state: 'waiting' }), 'waiting')
    assert.equal(stateTagOf({ state: 'idle', ended: true }), undefined)
    assert.equal(stateTagOf({}), undefined)
  })
})
