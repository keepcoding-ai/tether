// The broadcast's screen (P8b), its pure rules: the seals of the next target (filters, packs from a poll or a round, by hand), the
// target the daemon gets and the agents it reaches, the owner's message (n/m, "leram", the breakdown, the waves, the boxes), the quick
// question's list (as written, never grouped), the identity's state and the create command.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addSeal, breakdownOf, desksOf, NEW_BROADCAST_ROW, toggleSeal, BROADCAST_TEXT, agentsCount, reachedAgents, broadcastCreateRow, BROADCAST_NAME_PICK, channelLabel, firstLine, ownerView, packLabel, quickReplySeqs, quickRows,
  removeSeal, resolveSeals, roundDot, sealKey, sealsOfSpec, specOf, tallyOn, tallyRows, targetPage, targetTags, toggleTally, wavesOf,
  chaseMissing, dropAsleep, dropPlus, freshPacks, giveBack, includeAsleep, listRows, packKey, packRows, resolvePacks, roundGroups, roundMembers, roundPack, specOfPacks,
  toggleAgent, togglePack, warningsOf, type BroadcastAgent, type Pack, type Packs, type Reach, type RoundIds, type RoundPack, type Seal,
} from '../../extensions/channels/renderer/broadcast-rules.ts'
import { rowsOf } from '../../extensions/channels/renderer/view-model.ts'
import { manifest, CMD } from '../../extensions/channels/manifest.ts'
import type { BroadcastTarget, Line } from '../../extensions/channels/rules.ts'
import { parseTarget, resolveTarget, type RoundMember } from '../../extensions/channels/broadcast.ts'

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
  assert.deepEqual(sealsOfSpec({ desks: ['d1'], states: ['live'], from: { seq: 4, notReplied: true } }, id => (id === 'd1' ? 'kai' : undefined)), ['ativos', 'mesa kai', 'msg 4 · faltam'])
  assert.deepEqual(sealsOfSpec({ states: ['live', 'asleep'], from: [{ seq: 4, options: [2], received: true }, { seq: 6 }], except: ['a'], plus: ['b', 'c'] }, () => undefined, (_, what) => (what === 'option' ? 'sim' : undefined)),
    ['ativos', 'hibernados', 'msg 4 · sim', 'msg 4 · receberam', 'msg 6 · alvo', 'menos 1', 'mais 2'])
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
  assert.deepEqual(w.map(x => x.label), ['ativos', 'suspensos', 'hibernados'])
  assert.deepEqual(wavesOf([m('read')]).map(x => x.wave), ['live'])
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
  assert.deepEqual(Object.values(BROADCAST_TEXT.sealRow.states), ['ativo', 'suspenso', 'hibernando'])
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

// ---------- the packs ----------

const people: BroadcastAgent[] = [
  { id: 'a', name: 'ana', kind: 'claude', desk: { id: 'd1', name: 'Pix' }, state: 'live' },
  { id: 'b', name: 'bia', kind: 'claude', desk: { id: 'd1', name: 'Pix' }, state: 'suspended' },
  { id: 'c', name: 'caio', kind: 'soul', desk: { id: 'd2', name: 'Migração' }, state: 'asleep' },
  { id: 'd', name: 'duda', kind: 'codex', desk: { id: 'd2', name: 'Migração' }, state: 'live' },
  { id: 'e', name: 'eva', kind: 'claude', state: 'live' },
  { id: 'f', name: 'fim', kind: 'claude', desk: { id: 'd1', name: 'Pix' } },
]
const state = (s: 'live' | 'suspended' | 'asleep'): Pack => ({ kind: 'state', state: s })
const desk = (id: string, name: string): Pack => ({ kind: 'desk', id, name })
const round = (r: RoundPack): Pack => ({ kind: 'round', round: r })
const with_ = (...ps: Pack[]): Packs => ps.reduce(togglePack, freshPacks())
const groupsKnown: Record<string, string[]> = { 'round:5:notReplied': ['b', 'c'], 'round:5:received': ['a', 'b', 'c'], 'round:5:option:1': ['a'], 'round:9:replied': ['d', 'e'] }
const ids: RoundIds = p => { const k = groupsKnown[packKey(round(p))]; return k && new Set(k) }
const reachOf = (p: Packs): Reach => resolvePacks(p, people, ids)!

test('packs: the target opens on the live only; same kind adds, kinds cross, no state on is nobody', () => {
  assert.deepEqual(specOfPacks(freshPacks()), { states: ['live'] })
  assert.deepEqual(reachOf(freshPacks()).ids, ['a', 'd', 'e'])
  assert.deepEqual(reachOf(with_(state('suspended'))).ids, ['a', 'b', 'd', 'e'])
  assert.deepEqual(reachOf(with_(desk('d2', 'Migração'))).ids, ['d'])
  const none = with_(state('live'), desk('d1', 'Pix'))
  assert.deepEqual(reachOf(none).ids, [])
  assert.equal(specOfPacks(none), undefined)
  assert.deepEqual(specOfPacks({ ...none, plus: ['c'] }), { plus: ['c'] })
  assert.equal(resolvePacks(with_(round(roundPack(77, 'replied'))), people, ids), undefined)
})

test('packs: the counts of each state follow the desks and groups, of each desk the states and groups', () => {
  const r = reachOf(with_(desk('d1', 'Pix')))
  assert.deepEqual(r.states, { live: { n: 1, of: 3 }, suspended: { n: 1, of: 1 }, asleep: { n: 0, of: 1 } })
  assert.deepEqual([...r.desks], [['d1', { name: 'Pix', n: 1, of: 3 }], ['d2', { name: 'Migração', n: 1, of: 2 }]])
})

test('packs: the hand marks stay out of the packs, which recalculate; giving back and dropping', () => {
  let p = toggleAgent(freshPacks(), reachOf(freshPacks()), 'a')
  p = toggleAgent(p, reachOf(p), 'c')
  let r = reachOf(p)
  assert.deepEqual([r.ids, r.minus, r.plus, r.asleep], [['c', 'd', 'e'], ['a'], ['c'], ['c']])
  p = togglePack(p, state('suspended'))
  assert.deepEqual(reachOf(p).ids, ['b', 'c', 'd', 'e'])
  assert.deepEqual(specOfPacks(p), { states: ['live', 'suspended'], except: ['a'], plus: ['c'] })
  r = reachOf(p)
  assert.deepEqual(reachOf(toggleAgent(p, r, 'a')).ids, ['a', 'b', 'c', 'd', 'e'])
  assert.deepEqual(reachOf(toggleAgent(p, r, 'c')).ids, ['b', 'd', 'e'])
  assert.deepEqual([giveBack(p).minus, dropPlus(p).plus], [[], []])
  assert.deepEqual(reachOf(dropAsleep(p, r)).asleep, [])
})

test('packs: the warnings say who is woken, who stays out hibernated and that nobody receives', () => {
  const group = with_(round(roundPack(5, 'notReplied')))
  assert.deepEqual(warningsOf(reachOf(group)).map(w => [w.kind, w.text]), [['nobody', 'Ninguém vai receber: marque um estado.'], ['leftOut', '1 desse grupo está hibernado e fica de fora.']])
  const woken = warningsOf(reachOf(includeAsleep(group)))
  assert.deepEqual(woken.map(w => [w.kind, w.action?.act]), [['asleep', 'dropAsleep']])
  const all = { ...freshPacks(), minus: ['a', 'd', 'e'] }
  assert.equal(warningsOf(reachOf(all))[0]!.text, 'Ninguém vai receber: você tirou todos.')
})

test('packs: "falar só com quem falta" is the group with its states, never the hibernated', () => {
  const { packs, leftOut } = chaseMissing(5, new Set(['b', 'c']), people)
  assert.equal(leftOut, 1)
  assert.deepEqual(specOfPacks(packs), { states: ['suspended'], from: { seq: 5, notReplied: true } })
  const r = reachOf(packs)
  assert.deepEqual([r.ids, r.leftOut], [['b'], 1])
})

test('packs reach exactly whom the daemon resolves from their target', () => {
  const kinds: Pack[] = [state('live'), state('suspended'), state('asleep'), desk('d1', 'Pix'), desk('d2', 'Migração'),
    round(roundPack(5, 'notReplied')), round(roundPack(5, 'option', { option: { n: 1, text: 'sim' } })), round(roundPack(9, 'replied'))]
  for (let mask = 0; mask < 1 << kinds.length; mask++) {
    const base = with_(...kinds.filter((_, i) => mask & (1 << i)))
    for (const hand of [{}, { minus: ['a'] }, { plus: ['c', 'f'] }, { minus: ['d', 'b'], plus: ['c'] }]) {
      const p: Packs = { ...base, ...hand }
      const spec = specOfPacks(p)
      const from = p.rounds.length ? new Set(p.rounds.flatMap(x => [...ids(x)!])) : undefined
      assert.deepEqual(reachOf(p).ids, spec ? resolveTarget(parseTarget(spec) as BroadcastTarget, people, from) : [], JSON.stringify(p))
    }
  }
})

test('the groups of the owner message: receberam, the options, votaram, faltam', () => {
  const counts = { targets: 10, delivered: 8, read: 7, thinking: 6, replied: 5 }
  assert.deepEqual(roundGroups({ seq: 5, counts }).map(g => [g.label, g.count]), [['receberam', 8], ['responderam', 5], ['faltam', 5]])
  assert.deepEqual(roundGroups({ seq: 5, counts, poll: [{ n: 1, text: 'sim', voters: ['a'] }] }).map(g => [g.label, g.count]), [['receberam', 8], ['sim', 1], ['votaram', 5], ['faltam', 5]])
  const members = [{ id: 'a', state: 'replied' as const }, { id: 'b', state: 'read' as const }, { id: 'c', state: 'queued' as const }]
  assert.deepEqual((['received', 'replied', 'notReplied'] as const).map(w => [...roundMembers(w, members)]), [['a', 'b'], ['a'], ['b', 'c']])
})

test('the box rows: the search narrows both columns and never touches a mark', () => {
  const p: Packs = { ...freshPacks(), minus: ['a'], plus: ['c'] }
  const groups = [roundPack(9, 'replied'), roundPack(5, 'notReplied')]
  const left = packRows(p, people, reachOf(p), groups, ids).map(r => (r.kind === 'head' ? r.text : `${r.label} ${r.count}${r.on ? ' *' : ''}`))
  assert.deepEqual(left, ['Estado', 'ativos 3 *', 'suspensos 1', 'hibernados 1', 'Mesas · sem marcar, valem todas', 'Migração 1 de 2', 'Pix 1 de 3', 'Mensagens anteriores', 'msg 9 · responderam 2', 'msg 5 · faltam 0 de 2'])
  const words = (q: string): string[] => listRows(people, reachOf(p), q).map(r => (r.kind === 'head' ? `# ${r.text}` : r.kind === 'giveBack' ? r.label : `${r.agent.name}${r.on ? ' *' : ''}${r.detail ? ` (${r.detail})` : ''}`))
  assert.deepEqual(words(''), ['Devolver o que você tirou', '# Migração', 'caio * (posto à mão)', 'duda *', '# Pix', 'ana (você tirou)', '# sem mesa', 'eva *'])
  assert.deepEqual(words('pix').slice(1), ['# Pix', 'ana (você tirou)', '# Fora dos pacotes · 2', 'bia (Pix)', 'fim (Pix)'])
  assert.deepEqual(packRows(p, people, reachOf(p), groups, ids, 'migracao').map(r => (r.kind === 'head' ? r.text : r.key)), ['Mesas · sem marcar, valem todas', 'desk:d2'])
})
