// The members' box of a channel (extensions/channels/renderer/members-box.ts): the chips, the arguments of a page of the daemon's
// `members` request, and the local pages of every agent (the pack off). Pure.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MEMBERS_PACK, agentBoxItem, agentsPage, boxTags, chipsOf, membersArgs, membersDesks, packLabel, type BoxAgent } from '../../extensions/channels/renderer/members-box.ts'
import { memberItems } from '../../extensions/channels/renderer/texts.ts'

test('the chips: the members\' desks, the four states and, for the count and the join, the pack "membros · N"', () => {
  const tree = [
    { id: 'd1', name: 'Obra', panes: [{ id: 'a' }, { id: 'x' }] },
    { id: 'd2', name: 'Casa', panes: [{ id: 'y' }] },
    { id: 'd3', name: 'Rua', panes: [{ id: 'b' }] },
  ]
  const desks = membersDesks(tree, new Set(['a', 'b']))
  assert.deepEqual(desks, [{ id: 'd1', name: 'Obra' }, { id: 'd3', name: 'Rua' }])
  const tags = boxTags(desks, 2)
  assert.deepEqual(tags.map(t => [t.id, t.label, t.group]), [
    ['desk:d1', 'Obra', 'Mesa'], ['desk:d3', 'Rua', 'Mesa'],
    ['state:live', 'vivo/ocupado', 'Estado'], ['state:waiting', 'espera você', 'Estado'], ['state:suspended', 'suspenso', 'Estado'], ['state:asleep', 'hibernando', 'Estado'],
    [MEMBERS_PACK, 'membros · 2', 'Pacote'],
  ])
  assert.equal(boxTags(desks).some(t => t.id === MEMBERS_PACK), false, 'the gestures on members have no pack')
  assert.equal(packLabel(1), 'membros · 1')
})

test('a page of the daemon: the text, the desks and states that are on, the cursor; the pack is the box\'s own', () => {
  assert.deepEqual(membersArgs('c1', { query: '  ', tags: [] }), { channel: 'c1', limit: 50 })
  assert.deepEqual(membersArgs('c1', { query: ' ana ', tags: ['desk:d1', 'state:live', 'state:bogus', MEMBERS_PACK], cursor: 'k' }, 10),
    { channel: 'c1', limit: 10, cursor: 'k', query: 'ana', desks: ['d1'], states: ['live'] })
  assert.deepEqual(chipsOf([MEMBERS_PACK]), { desks: [], states: [], pack: true })
})

test('the local pages of every agent: same filters and order, a cursor that walks them', () => {
  const all: BoxAgent[] = [
    { id: 's3', name: 'caio', kind: 'claude', desk: 'd1', state: 'busy' },
    { id: 's1', name: 'Ana', kind: 'codex', desk: 'd2', state: 'waiting' },
    { id: 's2', name: 'Bia', kind: 'claude', desk: 'd1', state: 'idle', ended: true },
  ]
  const p1 = agentsPage(all, { query: '', tags: [] }, 2)
  assert.deepEqual(p1.items.map(a => a.id), ['s1', 's2'])
  const p2 = agentsPage(all, { query: '', tags: [], cursor: p1.next! }, 2)
  assert.deepEqual([p2.items.map(a => a.id), p2.next], [['s3'], undefined])
  assert.deepEqual(agentsPage(all, { query: '', tags: ['desk:d1'] }).items.map(a => a.id), ['s2', 's3'])
  assert.deepEqual(agentsPage(all, { query: '', tags: ['state:live'] }).items.map(a => a.id), ['s3'], 'an ended process is not live')
  assert.deepEqual(agentsPage(all, { query: 'BI', tags: [] }).items.map(a => a.id), ['s2'])
})

test('a row of the box: the identity and the state; who is in says so, an ended one says "parado" and shows no state', () => {
  const r = agentBoxItem({ id: 's1', name: 'ana', kind: 'codex', state: 'busy' }, true)
  assert.deepEqual([r.value, r.label, r.engine, r.letter, r.state, r.detail], ['s1', 'ana · codex', 'codex', 'A', 'busy', 'no canal'])
  const e = agentBoxItem({ id: 's2', name: 'bia', kind: 'claude', state: 'idle', ended: true }, false)
  assert.deepEqual([e.state, e.detail], [undefined, 'parado'])
})

test('the members a gesture offers: Ensurdecer the ones that hear, Devolver a audição the deafened', () => {
  const m = [
    { id: 'a', name: 'ana', muted: false, since: '', by: 'user', alive: true, path: 'inside' as const },
    { id: 'b', name: 'bia', muted: false, deafened: true, since: '', by: 'user', alive: true, path: 'inside' as const },
  ]
  assert.deepEqual(memberItems(m, undefined, 'deafen').map(i => i.value), ['a'])
  const back = memberItems(m, undefined, 'undeafen')
  assert.deepEqual(back.map(i => [i.value, i.detail]), [['b', 'ensurdecido']])
})
