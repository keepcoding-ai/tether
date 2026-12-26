// A board split into the files that travel and joined back (extensions/boards/travel-rules.ts), and what the rules of the filter and of
// the deliveries say of what is of another machine.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Summary } from '../../extensions/issues/schema.ts'
import { agentRef, deskWord, manyOf } from '../../extensions/boards/away-refs.ts'
import { lineOf, passes, type Filter } from '../../extensions/boards/filter-rules.ts'
import { handLine, keepAway, lateOf, mergeHands, withLate, type Hand } from '../../extensions/boards/hand-rules.ts'
import { orderItems } from '../../extensions/boards/order-rules.ts'
import { readBoard, type BoardRecord } from '../../extensions/boards/schema.ts'
import { besideOf, boardOf, filesOf, healed, hashesOf, mergeBoards, otherName, saidOf, type Place } from '../../extensions/boards/travel-rules.ts'

type Desks = Record<string, string>
const place = (machine: string, desks: Desks = {}, agents: Desks = {}): Place => ({
  machine, desks: () => Object.entries(desks).map(([id, name]) => ({ id, name })), deskName: (id) => desks[id], agentName: (s) => agents[s],
})
const AT = '2026-12-12T10:00:00.000Z'
const LATER = '2026-12-20T10:00:00.000Z'
const board = (o: Partial<BoardRecord> = {}): BoardRecord => readBoard(JSON.stringify({ version: 1, id: 'b_abcdefg', name: 'Meu dia', view: 'kanban', filter: {}, created: AT, updated: AT, rev: 3, ...o }), 'x')
const hand = (o: Partial<Hand> = {}): Hand => ({ id: 'h_1', agent: 's_a', name: 'knot', ids: ['i_1', 'i_2'], had: ['i_1', 'i_2'], at: AT, moved: [{ id: 'i_1', from: 's_b' }], ...o })
const go = (b: BoardRecord, from: Place, to: Place, mine?: BoardRecord): BoardRecord => boardOf(b.id, filesOf(b, new Map(), from), mine, to, LATER) as BoardRecord
/** What is of the person: all but the fold, the count of changes and the day of the last one. */
const hers = (b: BoardRecord): string => { const { fold: _f, rev: _r, updated: _u, ...rest } = b; return JSON.stringify(rest) }

const A = place('machine-a', { 'desk-2': 'Site', 'desk-3': 'Obra' }, { s_a: 'knot' })
const B = place('machine-b', { 'desk-5': 'Site', 'desk-2': 'Casa' })

/** The records the suites of the boards use, each shape once. */
const RECORDS: Partial<BoardRecord>[] = [
  {}, { filter: { me: 'any' } }, { filter: { me: 'q' } }, { filter: { text: 'lentidão' } }, { filter: { mom: ['planning', 'impeded', 'doing', 'presenting'] } },
  { filter: { mom: ['doing', 'hibernated'] } }, { filter: { me: 'any', agent: { role: 'owner', not: false, v: ['s_a'] } } }, { filter: { agent: { role: 'to', not: true, v: ['user', 's_z'] } } },
  { filter: { tags: { how: 'all', v: ['guias', 'área'] } } }, { filter: { date: { by: 'opened', k: 'range', a: '2026-12-01', b: '2026-12-10' } } }, { filter: { date: { by: 'changed', k: '>7' } } },
  { filter: { desk: ['here'] } }, { filter: { desk: ['none', 'desk-2', 'drawer-2'] }, pinDesk: 'desk-3' }, { filter: { dir: ['C:\\w\\tether', 'C:/w/site'] } }, { filter: { desk: [], dir: [], mom: [] } },
  { filter: { mom: ['planning', 'doing'], text: 'x' }, moments: 2 }, { filter: { me: 'q' }, view: 'list', grp: 'agent', fold: ['agent.x'] },
  { view: 'list', grp: 'tag', fold: ['tag.guias'] }, { view: 'panel', kn: 'vertical', look: 'compact' }, { kn: 'tabs', order: ['i_3', 'i_1'] }, { order: [] }, { hands: [hand()] }, { hands: [hand(), hand({ id: 'h_2', agent: 's_c', name: 'rivet', ids: ['i_9'], moved: [] })], pinDesk: 'drawer' },
  // Closed long ago: nobody knows its name.
  { filter: { desk: ['desk-9'] }, pinDesk: 'desk-9' },
]

describe('there and back', () => {
  test('every record of the suites comes back byte for byte in what is of the person, through a machine that has none of it', () => {
    const empty = place('machine-c')
    for (const r of RECORDS) {
      const b = board(r)
      const there = go(b, A, empty)
      assert.equal(saidOf(there, empty), saidOf(b, A), JSON.stringify(r))
      const sent = filesOf(b, new Map(), A)
      const back = boardOf(b.id, new Map([...sent, ...filesOf(there, sent, empty)]), b, A, LATER) as BoardRecord
      assert.equal(hers(back), hers(board(JSON.parse(hers(b)) as BoardRecord)), JSON.stringify(r))
      assert.deepEqual(back.fold, b.fold, 'the fold is this machine\'s')
    }
  })

  test('the parts are the ones of the design, the record last, and what is local is in none', () => {
    const files = filesOf(board({ filter: { desk: ['desk-2'], mom: ['doing'], dir: ['C:\\w\\tether'] }, fold: ['tag.x'], hands: [hand()] }), new Map(), A)
    assert.deepEqual([...files.keys()], ['entregas/machine-a.json', 'partes/filtro.json', 'partes/mesa.json', 'partes/nome.json', 'partes/ordem.json', 'partes/vista.json', 'registro.json'])
    const text = [...files.values()].map((b) => new TextDecoder().decode(b)).join('')
    assert.deepEqual(JSON.parse(new TextDecoder().decode(files.get('partes/filtro.json'))), { desk: ['Site'], dir: ['tether'], mom: ['doing'], v: 1 })
    for (const local of ['desk-2', 'C:', 'fold', 'rev', 'updated']) assert.ok(!text.includes(local), local)
  })

  test('a part that says the same stays byte for byte, also when an agent has another name now', () => {
    const b = board({ filter: { agent: { role: 'owner', not: false, v: ['s_a'] } } })
    const files = filesOf(b, new Map(), A)
    const again = filesOf({ ...b, view: 'list' }, files, place('machine-a', {}, { s_a: 'outro nome' }))
    assert.deepEqual([...again].filter(([p, x]) => files.get(p) !== x).map(([p]) => p), ['partes/vista.json'])
  })

  test('files that did not all arrive wait; one of a newer tether is refused in words', () => {
    const files = filesOf(board(), new Map(), A)
    for (const p of files.keys()) assert.equal(boardOf('b_abcdefg', new Map([...files].filter(([x]) => x !== p)), undefined, B, LATER), 'waiting', p)
    assert.throws(() => boardOf('b_abcdefg', new Map([...files, ['partes/vista.json', new TextEncoder().encode('{"v":2}')]]), undefined, B, LATER), /mais novo/)
  })
})

describe('desks by name', () => {
  const pinned = board({ filter: { desk: ['desk-2', 'here'] }, pinDesk: 'desk-2' })
  test('on both with other numbers: the one of that name here, never the one of that number', () => {
    const b = go(pinned, A, B)
    assert.deepEqual([b.filter.desk, b.pinDesk], [['desk-5', 'here'], 'desk-5'])
  })
  test('on one side only: kept by its name, said in words, and found once it exists', () => {
    const none = place('machine-b', { 'desk-2': 'Casa' })
    const b = go(pinned, A, none)
    assert.deepEqual([b.filter.desk, b.pinDesk], [['fora:Site', 'here'], 'fora:Site'])
    assert.equal(lineOf(b.filter, (s) => s), 'da mesa Site, não existe nesta máquina ou desta mesa')
    assert.equal(healed(b, none), undefined)
    const found = healed(b, B)!
    assert.deepEqual([found.filter.desk, found.pinDesk], [['desk-5', 'here'], 'desk-5'])
    assert.equal(saidOf(found, B), saidOf(pinned, A), 'finding it is no change of the board')
  })
  test('twice: not guessed on arrival; the machine that has the two keeps the one it had', () => {
    const two = place('machine-b', { 'desk-5': 'Site', 'desk-6': 'Site' })
    const b = go(pinned, A, two)
    assert.deepEqual(b.filter.desk, ['fora:Site', 'here'])
    assert.equal(healed(b, two), undefined)
    assert.equal(lineOf({ desk: ['fora:Site'] }, (s) => s, (d) => d, manyOf(two.desks())), 'da mesa Site, há mais de uma mesa Site nesta máquina')
    const mine = board({ filter: { desk: ['desk-6'] } })
    assert.deepEqual(go(mine, two, two, mine).filter.desk, ['desk-6'])
  })
  test('a desk called as a word of the filter, or as one that is away, is still that desk', () => {
    for (const name of ['here', 'none', 'drawer', 'fora:x']) {
      const b = board({ filter: { desk: ['desk-1'] } })
      assert.deepEqual(go(b, place('a', { 'desk-1': name }), place('b', { 'desk-8': name })).filter.desk, ['desk-8'], name)
      assert.equal(deskWord(go(b, place('a', { 'desk-1': name }), place('b')).filter.desk![0]!), `${name}, não existe nesta máquina`)
    }
  })
})

const sum = (o: Partial<Summary>): Summary => ({ id: 'i_1', number: 1, title: 'Um', stage: 'doing', owner: 's_a', to: 'user', openedBy: 'user', tags: [], created: AT, updated: AT, withYou: 0, questions: 0, delivered: 0, ...o }) as unknown as Summary

describe('agents and folders of another machine', () => {
  test('an agent: by id, machine and name, and never the one here with the same id; the ones here never the issue of the other', () => {
    const f = go(board({ filter: { agent: { role: 'owner', not: false, v: ['s_a'] } } }), A, B).filter
    assert.deepEqual(agentRef(f.agent!.v[0]!), { id: 's_a', machine: 'machine-a', name: 'knot' })
    const own: Filter = { agent: { role: 'owner', not: false, v: ['s_a'] } }
    const [here, away] = [sum({}), sum({ away: { owner: true } })]
    assert.deepEqual([passes(f, here, 0), passes(f, away, 0), passes(own, here, 0), passes(own, away, 0)], [false, true, true, false])
    const at = (o: Partial<Summary>, role: 'owner' | 'to' | 'opened' | 'any'): boolean[] => [f.agent!.v[0]!, 's_a'].map((a) => passes({ agent: { role, not: false, v: [a] } }, sum(o), 0))
    for (const machine of ['machine-a', 'machine-c']) {
      const is = [machine === 'machine-a', false]
      assert.deepEqual(at({ away: { owner: true }, awayOn: { owner: machine } }, 'owner'), is, machine)
      assert.deepEqual(at({ to: 's_a', away: { to: true }, awayOn: { to: machine } }, 'to'), is, machine)
      assert.deepEqual(at({ owner: 's_x', openedBy: 's_a', awayOn: { openedBy: machine } }, 'opened'), is, machine)
      assert.deepEqual(at({ owner: 's_x', openedBy: 's_a', awayOn: { openedBy: machine } }, 'any'), is, machine)
    }
    assert.deepEqual(at({ openedBy: 's_a', away: { owner: true }, awayOn: { owner: 'machine-a' } }, 'opened'), [false, true], 'opened here, by the same id as an owner elsewhere')
    assert.equal(lineOf(f, () => 'errado'), 'dirigidas por knot, não está nesta máquina')
  })
  test('a folder: only its last name goes; the condition is off there and says why, and the path is still whole here', () => {
    const b = board({ filter: { dir: ['C:\\w\\tether'] } })
    const f = go(b, A, B).filter
    assert.deepEqual(f.dir, ['fora:tether'])
    assert.equal(passes(f, sum({}), 0), true)
    assert.equal(lineOf(f, (s) => s), 'do projeto tether (desligado aqui: a pasta é de outra máquina)')
    assert.equal(passes({ dir: ['fora:tether', 'D:/x'] }, sum({}), 0, undefined, { folderOf: () => 'D:/y' }), false, 'one of here is a condition again')
    assert.deepEqual(go(b, A, A, b).filter.dir, ['C:\\w\\tether'])
  })
})

describe('deliveries of another machine', () => {
  const b = go(board({ hands: [hand()] }), A, B)
  const theirs = b.hands![0]!
  const look = (id: string) => ({ number: 1, title: id, stage: id === 'i_1' ? 'closed' as const : 'doing' as const, withYou: 0, paused: false })
  test('said as of another machine, and gone from the line once all of it is closed', () => {
    assert.equal(handLine(b.hands!, look, 0, () => 'errado')!.text, 'Entregue a knot, em outra máquina: 1 de 2 já foi')
    assert.equal(handLine(b.hands!, () => ({ ...look('i_1') }), 0, (s) => s), undefined)
    assert.equal(theirs.moved[0]!.from, 's_b@machine-a/')
  })
  test('nothing done here changes it: another delivery, the late ones, an end', () => {
    const own = hand({ id: 'h_2', name: 'rivet', ids: ['i_1'] })
    const both = keepAway(b.hands, mergeHands(b.hands!, own))
    assert.deepEqual(both, [own, theirs])
    assert.deepEqual(keepAway(both, []), [theirs])
    assert.deepEqual(lateOf([theirs], [sum({ id: 'i_9' })]), [])
    assert.deepEqual(withLate(both, [sum({ id: 'i_9' })], []).map((h) => h.ids), [['i_1', 'i_9'], ['i_1', 'i_2']])
  })
  test('the order keeps the place of an issue that has not arrived', () => {
    const o = go(board({ order: ['i_3', 'i_2', 'i_1'] }), A, B).order
    assert.deepEqual(orderItems(o, [sum({ id: 'i_1' }), sum({ id: 'i_3' })]).map((s) => s.id), ['i_3', 'i_1'])
    assert.deepEqual(orderItems(o, [sum({ id: 'i_1' }), sum({ id: 'i_2' }), sum({ id: 'i_3' })]).map((s) => s.id), ['i_3', 'i_2', 'i_1'])
  })
})

describe('both changed it', () => {
  const base = board({ filter: { me: 'any' } })
  const was = hashesOf(base, A)
  test('each part from who changed it; the name and the filter of ours that give way are lost, the look and the order are not', () => {
    const one = mergeBoards({ ...base, view: 'list' }, { ...base, name: 'Outro' }, was, A)
    assert.deepEqual([one.board.name, one.board.view, one.lost], ['Outro', 'list', false])
    const two = mergeBoards({ ...base, view: 'list', order: ['i_1'] }, { ...base, view: 'panel', order: ['i_2'] }, was, A)
    assert.deepEqual([two.board.view, two.board.order, two.lost], ['panel', ['i_2'], false])
    assert.equal(mergeBoards({ ...base, filter: { me: 'q' } }, { ...base, filter: { me: 'd' } }, was, A).lost, true)
    assert.equal(mergeBoards({ ...base, name: 'X' }, { ...base, name: 'Y' }, undefined, A).lost, true, 'with no base it is taken as lost')
  })
  test('the desk it is pinned to: by rule, and nothing is lost', () => {
    const r = mergeBoards({ ...base, pinDesk: 'desk-2' }, { ...base, pinDesk: 'desk-3' }, was, A)
    assert.deepEqual([r.board.pinDesk, r.lost], ['desk-3', false])
    assert.equal(mergeBoards({ ...base, pinDesk: 'desk-2' }, { ...base, name: 'Y' }, was, A).board.pinDesk, 'desk-2')
  })
  test('the other version: always the same id for the same loss, its name within what a name holds, with no delivery', () => {
    const lost = { ...base, name: 'Meu dia', hands: [hand()] }
    const other = besideOf(lost, A)
    assert.equal(other.id, besideOf({ ...lost, view: 'list' }, A).id)
    assert.notEqual(other.id, besideOf({ ...lost, name: 'Y' }, A).id)
    assert.deepEqual([other.name, other.hands], ['Meu dia (outra versão)', undefined])
    assert.equal(otherName('v1.2'), 'v1.2 (outra versão)')
    assert.equal(otherName('x'.repeat(120)).length, 120)
    readBoard(JSON.stringify(other), 'x')
  })
})
