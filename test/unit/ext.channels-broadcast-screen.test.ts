// The broadcast's screen (P8b), its pure rules: the seals of the next target (filters, packs from a poll or a round, by hand), the
// target the daemon gets and the agents it reaches, the owner's message (n/m, "leram", the breakdown, the waves, the boxes), the quick
// question's list (as written, never grouped), the identity's state and the create command.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addSeal, breakdownOf, desksOf, NEW_BROADCAST_ROW, toggleSeal, BROADCAST_TEXT, agentsCount, reachedAgents, broadcastCreateRow, BROADCAST_NAME_PICK, channelLabel, firstLine, ownerView, packLabel, quickReplySeqs, quickRows,
  removeSeal, resolveSeals, roundDot, sealKey, sealsOfSpec, specOf, tallyOn, tallyRows, targetPage, targetTags, toggleTally, wavesOf,
  type BroadcastAgent, type Seal,
} from '../../extensions/channels/renderer/broadcast-rules.ts'
import { rowsOf } from '../../extensions/channels/renderer/view-model.ts'
import { manifest, CMD } from '../../extensions/channels/manifest.ts'
import type { Line } from '../../extensions/channels/rules.ts'
import type { RoundMember } from '../../extensions/channels/broadcast.ts'

const agents: BroadcastAgent[] = [
  { id: 'a', name: 'ana', kind: 'claude', desk: { id: 'd1', name: 'kai' }, state: 'live' },
  { id: 'b', name: 'bia', kind: 'claude', desk: { id: 'd1', name: 'kai' }, state: 'suspended' },
  { id: 'c', name: 'caio', kind: 'soul', desk: { id: 'd2', name: 'tether' }, state: 'asleep' },
  { id: 'd', name: 'duda', kind: 'codex', desk: { id: 'd2', name: 'tether' }, state: 'live' },
]
const pack = (seq: number, what: 'option' | 'replied' | 'notReplied', n?: number): Extract<Seal, { kind: 'pack' }> =>
  ({ kind: 'pack', seq, what, ...(n !== undefined ? { n } : {}), label: packLabel(seq, what, n !== undefined ? `opção ${n}` : undefined, n !== undefined) })

test('seals: no seal is everyone; filters of one kind add up, kinds narrow together', () => {
  assert.deepEqual(specOf([]), {})
  assert.deepEqual(resolveSeals([], agents, () => undefined), ['a', 'b', 'c', 'd'])
  const seals: Seal[] = [{ kind: 'desk', id: 'd1', name: 'kai' }, { kind: 'state', state: 'live' }, { kind: 'state', state: 'suspended' }]
  assert.deepEqual(specOf(seals), { desks: ['d1'], states: ['live', 'suspended'] })
  assert.deepEqual(resolveSeals(seals, agents, () => undefined), ['a', 'b'])
  assert.deepEqual(resolveSeals([{ kind: 'desk', id: 'd2', name: 'tether' }, { kind: 'state', state: 'live' }], agents, () => undefined), ['d'])
})

test('seals from a poll result: marking options makes packs of that message; another message replaces them', () => {
  let seals: Seal[] = [{ kind: 'state', state: 'live' }]
  seals = toggleTally(seals, pack(5, 'option', 1))
  seals = toggleTally(seals, pack(5, 'option', 2))
  assert.ok(tallyOn(seals, 5, 'option', 1) && tallyOn(seals, 5, 'option', 2))
  assert.deepEqual(specOf(seals), { states: ['live'], from: { seq: 5, options: [1, 2] } })
  const voters = new Map([[1, new Set(['a', 'c'])], [2, new Set(['d'])]])
  assert.deepEqual(resolveSeals(seals, agents, p => voters.get(p.n!)), ['a', 'd'])
  // Off again: the seal goes.
  seals = toggleTally(seals, pack(5, 'option', 2))
  assert.equal(tallyOn(seals, 5, 'option', 2), false)
  // A box of another message: the packs of message 5 go (a target comes from one round), the filters stay.
  seals = toggleTally(seals, pack(9, 'notReplied'))
  assert.deepEqual(specOf(seals), { states: ['live'], from: { seq: 9, notReplied: true } })
  // Not known yet: the count waits.
  assert.equal(resolveSeals(seals, agents, () => undefined), undefined)
})

test('seals from a round: responderam and não responderam together are the union', () => {
  const seals = toggleTally(toggleTally([], pack(3, 'replied')), pack(3, 'notReplied'))
  assert.deepEqual(specOf(seals), { from: { seq: 3, replied: true, notReplied: true } })
  const ids = { replied: new Set(['a']), notReplied: new Set(['b']) } as const
  assert.deepEqual(resolveSeals(seals, agents, p => ids[p.what as 'replied' | 'notReplied']), ['a', 'b'])
})

test('a target by hand is the whole target and goes as names; a new filter starts over from the filters', () => {
  let seals: Seal[] = addSeal([{ kind: 'desk', id: 'd1', name: 'kai' }], { kind: 'chosen', ids: ['c', 'a'] })
  assert.deepEqual(seals.map(sealKey), ['chosen'])
  assert.deepEqual(specOf(seals), { names: ['c', 'a'] })
  assert.deepEqual(resolveSeals(seals, agents, () => undefined), ['a', 'c'])
  seals = addSeal(seals, { kind: 'state', state: 'asleep' })
  assert.deepEqual(specOf(seals), { states: ['asleep'] })
  assert.deepEqual(removeSeal(seals, 'state:asleep'), [])
})

test('the seals a sent message shows, from its filter', () => {
  assert.deepEqual(sealsOfSpec({}, () => undefined), ['todos os agentes'])
  assert.deepEqual(sealsOfSpec({ desks: ['d1'], states: ['live'], from: { seq: 4, notReplied: true } }, id => (id === 'd1' ? 'kai' : undefined)), ['msg 4 · não responderam', 'mesa kai', 'vivos'])
  assert.deepEqual(sealsOfSpec({ names: ['a', 'b', 'c'] }, () => undefined), ['3 por nome'])
})

test('the owner message: n/m counts who replied, "leram" apart, the breakdown counts each target once', () => {
  const counts = { targets: 12, delivered: 11, read: 11, thinking: 10, replied: 9 }
  assert.equal(breakdownOf(counts), '9 respondeu · 1 leu, sem resposta · 1 pensando · 1 não recebeu')
  const v = ownerView(12, counts)
  assert.deepEqual([v.n, v.m, v.read], [9, 12, 11])
  assert.equal(v.waves, undefined)
  assert.equal(breakdownOf({ targets: 3, delivered: 2, read: 0, thinking: 0, replied: 0 }), '2 recebeu · 1 não recebeu')
  // Before the round is read: zeros over the line's own targets.
  assert.deepEqual(ownerView(4, undefined), { n: 0, m: 4, read: 0, breakdown: '4 não recebeu' })
})

test('the waves: who ran, who was suspended, who was hibernated, with got/tot', () => {
  const m = (state: RoundMember['state'], prev?: RoundMember['prev'], wake?: RoundMember['wake']): Pick<RoundMember, 'state' | 'prev' | 'wake'> => ({ state, ...(prev ? { prev } : {}), ...(wake ? { wake } : {}) })
  const w = wavesOf([m('replied'), m('read'), m('queued', 'suspended', 'waking'), m('delivered', 'suspended', 'back'), m('queued', 'asleep')])
  assert.deepEqual(w.map(x => [x.wave, x.got, x.tot, x.status]), [['live', 2, 2, 'entregue'], ['suspended', 1, 2, 'acordando'], ['asleep', 0, 1, 'na fila']])
  assert.equal(wavesOf([])[0]!.status, 'vazia')
})

test('the boxes: a poll counts per option and who did not reply; a question who replied and who did not', () => {
  const counts = { targets: 100, delivered: 100, read: 95, thinking: 92, replied: 90 }
  const poll = tallyRows({ poll: [{ n: 1, text: 'sim', voters: ['a'] }, { n: 2, text: 'não', voters: ['b', 'c'] }], counts, targets: 100 })
  assert.deepEqual(poll.map(r => [r.what, r.n, r.label, r.count]), [['option', 1, 'sim', 1], ['option', 2, 'não', 2], ['notReplied', undefined, 'não responderam', 10]])
  const q = tallyRows({ counts, targets: 100 })
  assert.deepEqual(q.map(r => [r.label, r.count]), [['responderam', 90], ['não responderam', 10]])
})

test('the identity: woken and working pulses; put back says "voltou a dormir"; otherwise its state now', () => {
  assert.deepEqual(roundDot({ prev: 'asleep', wake: 'waking' }, 'live'), { dot: 'acordado', back: false })
  assert.deepEqual(roundDot({ prev: 'asleep', wake: 'back' }, 'asleep'), { dot: 'hibernando', back: true })
  assert.deepEqual(roundDot({}, 'suspended'), { dot: 'suspenso', back: false })
  assert.deepEqual(roundDot({ prev: 'suspended' }, undefined), { dot: 'suspenso', back: false })
})

test('the quick list: one row per agent, replies in their order, the first line exactly as written, never grouped', () => {
  const line = (seq: number, body: string): Line => ({ seq, at: '', kind: 'message', from: { id: 'x', name: 'x', role: 'member' }, body } as Line)
  const lines = new Map([[20, line(20, 'eu não')], [21, line(21, '\nrefatorando o pane\ncom detalhes')], [22, line(22, 'eu não')]])
  const members = [
    { id: 'a', name: 'ana', state: 'replied' as const, replies: [21] },
    { id: 'b', name: 'bia', state: 'read' as const },
    { id: 'c', name: 'caio', state: 'replied' as const, replies: [20], prev: 'asleep' as const, wake: 'back' as const },
    { id: 'd', name: 'duda', state: 'replied' as const, replies: [22] },
    { id: 'x', name: 'zeca', state: 'queued' as const },
  ]
  const r = quickRows(members, new Map(agents.map(a => [a.id, a])), seq => lines.get(seq))
  assert.deepEqual(r.replied.map(x => [x.id, x.reply?.line, x.reply?.more]), [['c', 'eu não', false], ['a', 'refatorando o pane', true], ['d', 'eu não', false]])
  assert.equal(r.replied[0]!.desk, 'tether')
  assert.equal(r.replied[0]!.back, true)
  assert.deepEqual(r.missing.map(x => [x.id, x.state]), [['b', 'read'], ['x', 'queued']])
  assert.deepEqual(firstLine('  \nola\n'), { line: 'ola', more: false })
})

test('a quick question\'s replies leave the timeline; a common question\'s stay', () => {
  const base = { at: '', body: '' }
  const lines = [
    { ...base, seq: 1, kind: 'message', from: { id: 'user', name: 'Você', role: 'moderator' }, target: { ids: ['a'] }, quick: true },
    { ...base, seq: 2, kind: 'message', from: { id: 'a', name: 'ana', role: 'member' }, replyTo: 1 },
    { ...base, seq: 3, kind: 'message', from: { id: 'user', name: 'Você', role: 'moderator' }, target: { ids: ['a'] } },
    { ...base, seq: 4, kind: 'message', from: { id: 'a', name: 'ana', role: 'member' }, replyTo: 3 },
  ] as unknown as Line[]
  assert.deepEqual([...quickReplySeqs(lines)], [2])
})

test('the target box: chips of desks, states and packs; pages filter by them', () => {
  const packs = [{ key: 'pack:5:option:1', label: 'msg 5 · sim', ids: ['a', 'c'] }]
  const tags = targetTags(agents, packs)
  assert.deepEqual(tags.map(t => t.id), ['desk:d1', 'desk:d2', 'state:live', 'state:suspended', 'state:asleep', 'pack:pack:5:option:1'])
  assert.equal(tags.at(-1)!.label, 'msg 5 · sim · 2')
  assert.deepEqual(targetPage(agents, packs, { query: '', tags: ['pack:pack:5:option:1'] }).items.map(a => a.id), ['a', 'c'])
  assert.deepEqual(targetPage(agents, packs, { query: '', tags: ['desk:d2', 'state:live'] }).items.map(a => a.id), ['d'])
  const p = targetPage(agents, packs, { query: '', tags: [] }, 3)
  assert.equal(p.next, '3')
  assert.deepEqual(targetPage(agents, packs, { query: '', tags: [], cursor: p.next }).items.map(a => a.id), ['d'])
})

test('create: "Criar broadcast…" in Canais, the name with the ! and the rules of the room', () => {
  const cmd = manifest.contributes!.commands!.find(c => c.command === CMD.createBroadcast)!
  assert.equal(CMD.createBroadcast, 'channels.create-broadcast')
  assert.equal(cmd.title, 'Criar broadcast…')
  assert.equal(cmd.category, 'Canais')
  assert.deepEqual(broadcastCreateRow('!todos'), { value: 'todos', label: 'Criar !todos', icon: 'plus', detail: 'um dono fala; cada mensagem escolhe quem atinge' })
  assert.equal(broadcastCreateRow('Todos X')!.detail, 'Só letras minúsculas, números e hífen (1 a 40)')
  assert.equal(broadcastCreateRow('  '), undefined)
  assert.match(BROADCAST_NAME_PICK.empty, /ninguém fala com ninguém/)
  assert.equal(channelLabel({ name: 'todos', kind: 'broadcast' }), '!todos')
  assert.equal(channelLabel({ name: 'obra' }), '#obra')
})

test('consecutive owner messages of a broadcast never join under one header; in a common channel they still do', () => {
  const at = '2026-12-12T10:00:00'
  const say = (seq: number, cast: boolean): Line => ({ seq, at, kind: 'message', from: { id: 'o', name: 'dono', role: 'owner' }, body: `fala ${seq}`, ...(cast ? { target: { ids: ['a', 'b'], spec: {} } } : {}) }) as Line
  const continued = (lines: Line[]) => rowsOf(lines, { now: new Date('2026-12-12T12:00:00') }).flatMap(r => (r.kind === 'say' ? [r.continued] : []))
  assert.deepEqual(continued([say(1, true), say(2, true), say(3, true)]), [false, false, false])
  assert.deepEqual(continued([say(1, false), say(2, false), say(3, false)]), [false, true, true])
})

test('the "+ selo" row: a desk or state chip toggles its seal in the target; the desks come once each, in the agents order', () => {
  assert.deepEqual(desksOf(agents), [{ id: 'd1', name: 'kai' }, { id: 'd2', name: 'tether' }])
  let seals: Seal[] = []
  seals = toggleSeal(seals, { kind: 'desk', id: 'd2', name: 'tether' })
  seals = toggleSeal(seals, { kind: 'state', state: 'live' })
  assert.deepEqual(specOf(seals), { desks: ['d2'], states: ['live'] })
  assert.deepEqual(resolveSeals(seals, agents, () => undefined), ['d'])
  seals = toggleSeal(seals, { kind: 'desk', id: 'd2', name: 'tether' })
  assert.deepEqual(specOf(seals), { states: ['live'] })
  assert.deepEqual(resolveSeals(seals, agents, () => undefined), ['a', 'd'])
  // A chip over a seal by hand starts over from the filters, as addSeal.
  assert.deepEqual(toggleSeal([{ kind: 'chosen', ids: ['a'] }], { kind: 'state', state: 'asleep' }), [{ kind: 'state', state: 'asleep' }])
  assert.deepEqual(Object.values(BROADCAST_TEXT.sealRow.states), ['vivo', 'suspenso', 'hibernando'])
})

test('the chooser row "Criar broadcast…" carries the "novo" seal, in the Novo section', () => {
  assert.equal(NEW_BROADCAST_ROW.name, 'Criar broadcast…')
  assert.equal(NEW_BROADCAST_ROW.seal, 'novo')
  assert.equal(NEW_BROADCAST_ROW.section.label, 'Novo')
})

test('reachedAgents: the distinct ids of every target, all waves added; a line with no target adds nothing', () => {
  assert.equal(reachedAgents([]), 0)
  assert.equal(reachedAgents([{ target: { ids: ['a', 'b'] } }, {}, { target: { ids: ['b', 'c'] } }]), 3)
  assert.equal(agentsCount(1), '1 agente')
  assert.equal(agentsCount(0), '0 agentes')
  assert.equal(agentsCount(2), '2 agentes')
})
