// The members' box of a channel (extensions/channels/renderer/members-box.ts): the chips, the arguments of a page of the daemon's
// `members` request, and the local pages of every agent (the pack off). Pure.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MEMBERS_PACK, agentBoxItem, agentsPage, boxTags, chipsOf, membersArgs, membersDesks, outsideAgents, packLabel, type BoxAgent } from '../../extensions/channels/renderer/members-box.ts'
import { memberItem, memberItems } from '../../extensions/channels/renderer/texts.ts'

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
  assert.deepEqual(membersArgs('c1', { query: '  ', tags: [] }), { channel: 'c1', agents: true, limit: 50 })
  assert.deepEqual(membersArgs('c1', { query: ' ana ', tags: ['desk:d1', 'state:live', 'state:bogus', MEMBERS_PACK], cursor: 'k' }, 10),
    { channel: 'c1', agents: true, limit: 10, cursor: 'k', query: 'ana', desks: ['d1'], states: ['live'] })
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

test('a row of the box: the identity and the state; an ended one says "parado" and shows no state', () => {
  const r = agentBoxItem({ id: 's1', name: 'ana', kind: 'codex', state: 'busy' })
  assert.deepEqual([r.value, r.label, r.engine, r.letter, r.state, r.detail], ['s1', 'ana · codex', 'codex', 'A', 'busy', undefined])
  const e = agentBoxItem({ id: 's2', name: 'bia', kind: 'claude', state: 'idle', ended: true })
  assert.deepEqual([e.state, e.detail], [undefined, 'parado'])
})

test('calling offers only the agents outside the channel, and none when all are in', () => {
  const all = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  assert.deepEqual(outsideAgents(all, new Set(['a', 'c'])), [{ id: 'b' }])
  assert.deepEqual(outsideAgents(all, new Set()), all)
  assert.deepEqual(outsideAgents(all, new Set(['a', 'b', 'c'])), [])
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

test('the box with every agent groups by desk as the join did, and marks who the channel took out', () => {
  const all: BoxAgent[] = [
    { id: 'p', name: 'parado', kind: 'claude', desk: 'd1', deskTitle: 'Obra', ended: true },
    { id: 'z', name: 'zz', kind: 'claude', desk: 'd2', deskTitle: 'Dois', deskAsleep: true },
    { id: 'n', name: 'solto', kind: 'soul', noDesk: true },
    { id: 'g', name: 'gaveta', kind: 'claude' },
    { id: 'o', name: 'outra', kind: 'codex', desk: 'd3', deskTitle: 'Tres', removed: true },
    { id: 'a', name: 'aqui', kind: 'claude', desk: 'd1', deskTitle: 'Obra' },
    { id: 'b', name: 'bi', kind: 'claude', desk: 'd2', deskTitle: 'Dois' },
  ]
  const order = { active: 'd1', desks: ['d1', 'd3', 'd2'] }
  const page = agentsPage(all, { query: '', tags: [] }, 50, order)
  assert.deepEqual(page.items.map(a => a.id), ['a', 'o', 'b', 'g', 'n', 'p', 'z'])
  const items = page.items.map(a => agentBoxItem(a, undefined, order))
  assert.deepEqual(items.map(i => i.group), ['Nesta mesa · Obra', 'Mesa · Tres', 'Mesa · Dois', 'Gaveta e blocos', 'Sem mesa', 'Parados', 'Parados'])
  assert.equal(items[0]!.detail, undefined)
  assert.equal(items[1]!.detail, 'tirado deste canal')
  assert.equal(items[4]!.detail, 'sem mesa')
  assert.equal(items[5]!.detail, 'parado')
  assert.match(items[6]!.detail!, /^mesa /)
  // A page boundary keeps each group one run.
  const p1 = agentsPage(all, { query: '', tags: [] }, 3, order)
  const p2 = agentsPage(all, { query: '', tags: [], cursor: p1.next! }, 3, order)
  assert.deepEqual([...p1.items, ...p2.items].map(a => a.id), ['a', 'o', 'b', 'g', 'n', 'p'])
})

test('the beings: a group by what each says it is, ahead of the desks, with whether it is connected; found by name, out when members', () => {
  const all: BoxAgent[] = [
    { id: 'a', name: 'aqui', kind: 'claude', desk: 'd1', deskTitle: 'Obra', state: 'idle' },
    { id: 'being-robo', name: 'Robô', kind: '', type: 'agent', online: true },
    { id: 'being-nic', name: 'Nic', kind: '', type: 'soul', online: false, removed: true },
    { id: 'being-kai', name: 'Kai', kind: '', type: 'soul', online: true },
  ]
  const order = { active: 'd1', desks: ['d1'] }
  const rows = agentsPage(all, { query: '', tags: [] }, 50, order).items.map(a => agentBoxItem(a, undefined, order))
  assert.deepEqual(rows.map(r => [r.value, r.label, r.group, r.type, r.engine, r.detail]), [
    ['being-kai', 'Kai', 'Almas', 'soul', undefined, 'no ar'],
    ['being-nic', 'Nic', 'Almas', 'soul', undefined, 'tirado deste canal · fora do ar'],
    ['being-robo', 'Robô', 'Agentes de fora', 'agent', undefined, 'no ar'],
    ['a', 'aqui · claude', 'Nesta mesa · Obra', undefined, 'claude', undefined],
  ])
  assert.deepEqual(agentsPage(all, { query: 'nic', tags: [] }, 50, order).items.map(a => a.id), ['being-nic'])
  assert.deepEqual(agentsPage(all, { query: '', tags: ['state:live'] }, 50, order).items.map(a => a.id), ['being-kai', 'being-robo', 'a'])
  assert.deepEqual(outsideAgents(all, new Set(['being-kai'])).map(a => a.id), ['a', 'being-robo', 'being-nic'])
})

test('the row of a member that is a being says whether it is connected; one of a pane says nothing of it', () => {
  const row = (online?: boolean) => memberItem({ id: 'being-noite', type: 'soul', name: 'Noite', muted: true, by: 'user', ...(online !== undefined ? { online } : {}) }, undefined).detail
  assert.deepEqual([row(true), row(false), row()], ['calado · no ar', 'calado · fora do ar', 'calado'])
})
