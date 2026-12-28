// The broadcast's screen (P8b), its pure rules: the packs of the next target (states, desks, groups of a round, by hand), the
// target the daemon gets and the agents it reaches, the owner's message (n/m, "leram", the closed scoreboard's words, the waves, the boxes), the quick
// question's list (as written, never grouped; what starts folded), the identity's state and the create command.
import assert from 'node:assert/strict'
import { before, describe, test } from 'node:test'
import {
  desksOf, foldsReply, summaryWords, NEW_BROADCAST_ROW, agentsCount, reachedAgents, broadcastCreateRow, BROADCAST_NAME_PICK, channelLabel, ownerView, quickReplySeqs, quickRows,
  roundDot, sealsOfSpec, wavesOf, hitParts,
  chaseMissing, dropAsleep, dropPlus, freshPacks, giveBack, includeAsleep, listRows, packKey, packRows, resolvePacks, roundGroups, roundMembers, roundPack, specOfPacks,
  toggleAgent, togglePack, warningsOf, type BroadcastAgent, type Pack, type Packs, type Reach, type RoundIds, type RoundPack,
} from '../../extensions/channels/renderer/broadcast-rules.ts'
import { rowsOf } from '../../extensions/channels/renderer/view-model.ts'
import { manifest, CMD } from '../../extensions/channels/manifest.ts'
import type { BroadcastTarget, Line } from '../../extensions/channels/rules.ts'
import { FakeElement, loadView, page } from './support/channel-dom.ts'
import type { BroadcastBox, BroadcastBoxOptions } from '../../extensions/channels/renderer/broadcast-box.ts'
import { parseTarget, resolveTarget, type RoundMember } from '../../extensions/channels/broadcast.ts'

const agents: BroadcastAgent[] = [
  { id: 'a', name: 'ana', kind: 'claude', desk: { id: 'd1', name: 'kai' }, state: 'live' },
  { id: 'b', name: 'bia', kind: 'claude', desk: { id: 'd1', name: 'kai' }, state: 'suspended' },
  { id: 'c', name: 'caio', kind: 'soul', desk: { id: 'd2', name: 'tether' }, state: 'asleep' },
  { id: 'd', name: 'duda', kind: 'codex', desk: { id: 'd2', name: 'tether' }, state: 'live' },
]
test('the seals a sent message shows, from its filter', () => {
  assert.deepEqual(sealsOfSpec({}, () => undefined), ['todos os agentes'])
  assert.deepEqual(sealsOfSpec({ desks: ['d1'], states: ['live'], from: { seq: 4, notReplied: true } }, id => (id === 'd1' ? 'kai' : undefined)), ['ativos', 'mesa kai', 'msg 4 · faltam'])
  assert.deepEqual(sealsOfSpec({ states: ['live', 'asleep'], from: [{ seq: 4, options: [2], received: true }, { seq: 6 }], except: ['a'], plus: ['b', 'c'] }, () => undefined, (_, what) => (what === 'option' ? 'sim' : undefined)),
    ['ativos', 'hibernados', 'msg 4 · sim', 'msg 4 · receberam', 'msg 6 · alvo', 'menos 1', 'mais 2'])
  assert.deepEqual(sealsOfSpec({ names: ['a', 'b', 'c'] }, () => undefined), ['3 por nome'])
})

test('the owner message: n/m counts who replied, "leram" apart', () => {
  assert.deepEqual(ownerView(12, { targets: 12, delivered: 11, read: 11, thinking: 10, replied: 9 }), { n: 9, m: 12, read: 11 })
  // Before the round is read: zeros over the line's own targets.
  assert.deepEqual(ownerView(4, undefined), { n: 0, m: 4, read: 0 })
})

test('the closed scoreboard: n/m, who is missing only while somebody is, the round only once known', () => {
  assert.deepEqual(summaryWords({ n: 4, m: 7 }, 'open'), { count: '4/7', missing: 'faltam 3', round: 'rodada aberta' })
  assert.deepEqual(summaryWords({ n: 6, m: 7 }, 'closed'), { count: '6/7', missing: 'falta 1', round: 'rodada fechada' })
  assert.deepEqual(summaryWords({ n: 7, m: 7 }, 'open'), { count: '7/7', round: 'rodada aberta' })
  assert.deepEqual(summaryWords({ n: 0, m: 2 }, undefined), { count: '0/2', missing: 'faltam 2' })
})

test('a reply starts folded only past 12 lines, written or wrapped', () => {
  const lines = (n: number): string => Array.from({ length: n }, (_, i) => `linha ${i}`).join('\n')
  assert.equal(foldsReply(''), false)
  assert.equal(foldsReply(lines(12)), false)
  assert.equal(foldsReply(lines(13)), true)
  assert.equal(foldsReply(lines(12).replaceAll('\n', '\n\n')), false, 'blank lines do not count')
  assert.equal(foldsReply('x'.repeat(90 * 12)), false)
  assert.equal(foldsReply('x'.repeat(90 * 12 + 1)), true, 'one paragraph that wraps past the limit')
})

test('the waves: who ran, who was suspended, who was hibernated, with got/tot', () => {
  const m = (state: RoundMember['state'], prev?: RoundMember['prev'], wake?: RoundMember['wake']): Pick<RoundMember, 'state' | 'prev' | 'wake'> => ({ state, ...(prev ? { prev } : {}), ...(wake ? { wake } : {}) })
  const w = wavesOf([m('replied'), m('read'), m('queued', 'suspended', 'waking'), m('delivered', 'suspended', 'back'), m('queued', 'asleep')])
  assert.deepEqual(w.map(x => [x.wave, x.got, x.tot, x.status]), [['live', 2, 2, 'entregue'], ['suspended', 1, 2, 'acordando'], ['asleep', 0, 1, 'na fila']])
  assert.deepEqual(w.map(x => x.label), ['ativos', 'suspensos', 'hibernados'])
  assert.deepEqual(wavesOf([m('read')]).map(x => x.wave), ['live'])
})

test('the identity: woken and working pulses; put back says "voltou a dormir"; otherwise its state now', () => {
  assert.deepEqual(roundDot({ prev: 'asleep', wake: 'waking' }, 'live'), { dot: 'acordado', back: false })
  assert.deepEqual(roundDot({ prev: 'asleep', wake: 'back' }, 'asleep'), { dot: 'hibernando', back: true })
  assert.deepEqual(roundDot({}, 'suspended'), { dot: 'suspenso', back: false })
  assert.deepEqual(roundDot({ prev: 'suspended' }, undefined), { dot: 'suspenso', back: false })
})

test('the quick list: one row per agent, replies in their order, never grouped', () => {
  const line = (seq: number, body: string): Line => ({ seq, at: '', kind: 'message', from: { seat: 'x', id: 'x', name: 'x', role: 'member' }, body } as Line)
  const lines = new Map([[20, line(20, 'eu não')], [21, line(21, 'refatorando o pane\n'.repeat(20))], [22, line(22, 'eu não')]])
  const members = [
    { id: 'a', name: 'ana', state: 'replied' as const, replies: [21] },
    { id: 'b', name: 'bia', state: 'read' as const },
    { id: 'c', name: 'caio', state: 'replied' as const, replies: [20], prev: 'asleep' as const, wake: 'back' as const },
    { id: 'd', name: 'duda', state: 'replied' as const, replies: [22] },
    { id: 'x', name: 'zeca', state: 'queued' as const },
    { id: 'y', name: 'yuri', state: 'replied' as const, replies: [99] },
  ]
  const r = quickRows(members, new Map(agents.map(a => [a.id, a])), seq => lines.get(seq))
  assert.deepEqual(r.replied.map(x => [x.id, x.reply]), [['c', { seq: 20, long: false }], ['a', { seq: 21, long: true }], ['d', { seq: 22, long: false }], ['y', undefined]], 'a reply the pane does not hold has none')
  assert.equal(r.replied[0]!.desk, 'tether')
  assert.equal(r.replied[0]!.back, true)
  assert.deepEqual(r.missing.map(x => [x.id, x.state]), [['b', 'read'], ['x', 'queued']])
})

test('a quick question\'s replies leave the timeline; a common question\'s stay', () => {
  const base = { at: '', body: '' }
  const lines = [
    { ...base, seq: 1, kind: 'message', from: { seat: 'user', id: 'user', name: 'Você', role: 'moderator' }, target: { ids: ['a'] }, quick: true },
    { ...base, seq: 2, kind: 'message', from: { seat: 'a', id: 'a', name: 'ana', role: 'member' }, replyTo: 1 },
    { ...base, seq: 3, kind: 'message', from: { seat: 'user', id: 'user', name: 'Você', role: 'moderator' }, target: { ids: ['a'] } },
    { ...base, seq: 4, kind: 'message', from: { seat: 'a', id: 'a', name: 'ana', role: 'member' }, replyTo: 3 },
  ] as unknown as Line[]
  assert.deepEqual([...quickReplySeqs(lines)], [2])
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
  const say = (seq: number, cast: boolean): Line => ({ seq, at, kind: 'message', from: { seat: 'o', id: 'o', name: 'dono', role: 'owner' }, body: `fala ${seq}`, ...(cast ? { target: { ids: ['a', 'b'], spec: {} } } : {}) }) as Line
  const continued = (lines: Line[]) => rowsOf(lines, { now: new Date('2026-12-12T12:00:00') }).flatMap(r => (r.kind === 'say' ? [r.continued] : []))
  assert.deepEqual(continued([say(1, true), say(2, true), say(3, true)]), [false, false, false])
  assert.deepEqual(continued([say(1, false), say(2, false), say(3, false)]), [false, true, true])
})

test('the desks come once each, in the agents order', () => {
  assert.deepEqual(desksOf(agents), [{ id: 'd1', name: 'kai' }, { id: 'd2', name: 'tether' }])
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
  assert.deepEqual(warningsOf(reachOf(group)).map(w => [w.kind, w.text]), [['nobody', 'Ninguém vai receber: não há agente com o que está marcado.'], ['leftOut', '1 desse grupo está hibernado e fica de fora.']])
  const woken = warningsOf(reachOf(includeAsleep(group)))
  assert.deepEqual(woken.map(w => [w.kind, w.action?.act]), [['asleep', 'dropAsleep']])
  const all = { ...freshPacks(), minus: ['a', 'd', 'e'] }
  assert.equal(warningsOf(reachOf(all))[0]!.text, 'Ninguém vai receber: você tirou todos.')
  assert.equal(warningsOf(reachOf(with_(state('live'))))[0]!.text, 'Ninguém vai receber: marque um estado.')
  assert.equal(warningsOf(resolvePacks(freshPacks(), [], ids)!)[0]!.text, 'Ninguém vai receber: não há agente com o que está marcado.')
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

test('the search hit keeps the name as written, whatever the accents and the case', () => {
  assert.deepEqual(hitParts('Migração do Pix', 'cao'), ['Migra', 'ção', ' do Pix'])
  assert.deepEqual(hitParts('Pix', ''), ['Pix', '', ''])
  assert.deepEqual(hitParts('Pix', 'z'), ['Pix', '', ''])
})

describe('the box "Quem recebe"', () => {
  let openBroadcastBox: (o: BroadcastBoxOptions) => BroadcastBox
  before(async () => {
    ({ openBroadcastBox } = await loadView<{ openBroadcastBox: typeof openBroadcastBox }>('extensions/channels/renderer/broadcast-box.ts'))
    Object.assign(FakeElement.prototype, { showModal(this: { open: boolean }) { this.open = true }, close(this: { open: boolean }) { this.open = false } })
  })

  function rig(o: Partial<BroadcastBoxOptions> = {}) {
    let now: readonly BroadcastAgent[] = people
    const answers: Array<Packs | undefined> = []
    const box = openBroadcastBox({ packs: freshPacks(), column: 'list', agents: () => now, groups: () => [roundPack(5, 'notReplied')], roundIds: ids, cells: () => [], done: p => { answers.push(p) }, ...o })
    const root = page.body.children.at(-1)!
    const input = root.querySelector('input')!
    return {
      box, root, input, answers,
      press: (...keys: string[]) => { for (const key of keys) input.fire('keydown', { key }) },
      type: (text: string) => { input.value = text; input.fire('input') },
      become: (next: readonly BroadcastAgent[]) => { now = next; box.refresh() },
      cursor: (col: string) => root.querySelector(`[data-col="${col}"]`)!.querySelector('.selected')?.dataset.key,
      row: (key: string) => root.querySelector(`[data-key="${key}"]`),
      list: (col: string) => root.querySelector(`[data-col="${col}"]`)!.querySelector('ul')!,
      confirm: () => root.querySelector('.pk-confirm')!.textContent,
    }
  }

  test('Space marks the row under the cursor, whose element stays; Enter answers with the copy and Esc with nothing', () => {
    const r = rig()
    assert.equal(r.confirm(), 'Pronto · 3 vão receber')
    assert.equal(r.cursor('list'), 'd')
    const li = r.row('d')
    r.press(' ')
    assert.equal(r.row('d'), li)
    assert.equal(li!.classList.contains('out'), true)
    assert.equal(r.cursor('list'), 'd', 'the row "Devolver" that came above does not take the cursor')
    assert.equal(r.confirm(), 'Pronto · 2 vão receber')
    r.press('Home')
    assert.equal(r.cursor('list'), 'giveBack')
    r.press(' ')
    assert.equal(r.confirm(), 'Pronto · 3 vão receber')
    r.press('End', ' ', 'Enter')
    assert.deepEqual(r.answers, [{ ...freshPacks(), minus: ['e'] }])
    assert.equal(r.root.isConnected, false)
    const left = rig()
    left.press(' ', 'Escape')
    assert.deepEqual(left.answers, [undefined])
  })

  test('Tab changes column; it opens on a pack, on the first desk, or on an exact key', () => {
    const r = rig({ column: 'packs', at: 'desk:' })
    assert.equal(r.cursor('packs'), 'desk:d2', 'the first by name')
    r.press(' ')
    assert.equal(r.confirm(), 'Pronto · 1 vai receber')
    r.press('Tab', ' ', 'Tab', ' ')
    assert.deepEqual(r.box.packs, { ...freshPacks(), minus: ['d'] })
    r.press('Escape')
    const chip = rig({ column: 'packs', at: 'round:5:notReplied' })
    assert.equal(chip.cursor('packs'), 'round:5:notReplied')
    chip.press('Escape')
  })

  test('the search narrows both columns, keeps the marks, and puts in by hand who is out of the packs', () => {
    const r = rig()
    r.press(' ')
    r.type('caio')
    assert.deepEqual(r.box.packs.minus, ['d'])
    assert.equal(r.list('packs').children.length, 0)
    assert.equal(r.cursor('list'), 'c')
    r.press(' ')
    assert.deepEqual([r.box.packs.plus, r.confirm()], [['c'], 'Pronto · 3 vão receber'])
    assert.match(r.root.querySelector('.bc-box-warn')!.textContent, /1 hibernado será acordado/)
    r.root.querySelector('.bc-warn-b')!.click()
    assert.deepEqual(r.box.packs.plus, [])
    r.press('Escape')
  })

  test('an agent that changes state recounts without moving the cursor or the row under it', () => {
    const r = rig()
    r.press('End')
    const list = r.list('list')
    list.clientHeight = 90
    list.scrollTop = 90
    const li = r.row('e')
    r.become(people.map(a => (a.id === 'b' ? { ...a, state: 'live' as const } : a)))
    assert.equal(r.confirm(), 'Pronto · 4 vão receber')
    assert.equal(r.cursor('list'), 'e')
    assert.equal(r.row('e'), li)
    assert.equal(list.scrollTop, 120, 'one row came in above')
    r.become(people.filter(a => a.id !== 'e'))
    assert.equal(r.cursor('list'), 'a', 'gone: the cursor goes to the row nearest its place')
    r.press('Escape')
  })
})
