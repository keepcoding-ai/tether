// "Many at once", "change on the row" and "tidy up" (extensions/boards/many-rules.ts): the choice (toggle, Shift range, Ctrl+A, a whole
// group), the block that moves together, what a batch act fits ("3 de 5"), the half state of a tag, the plan of each act with the
// way back of each issue, the groups' count of the tidy-up and the order of what the quiet line says. Pure: the screen runs the same code.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Summary } from '../../extensions/issues/schema.ts'
import {
  ASK_ABOVE, asksFirst, batchView, blockStep, fitCount, fitWord, gapOf, groupChosen, joinPlans, keepKnown, landing, orderLine, ownerRows, deskRows, planClose, planDesk, planOwner,
  planSuspend, planTag, rangeOf, tagOf, tagRows, tidyCount, tidyText, toggled, togetherOf, type LineKind,
} from '../../extensions/boards/many-rules.ts'
import { moveInOrder } from '../../extensions/boards/order-rules.ts'

const NOW = new Date(2026, 11, 12, 15, 0).getTime()
const day = (n: number): string => new Date(2026, 11, 12 - n, 12, 0).toISOString()
const mk = (id: string, o: Partial<Summary> = {}): Summary => ({
  id, number: 1, title: `T ${id}`, stage: 'doing', to: 'user', toName: 'você', openedBy: 'user', openedByName: 'você', tags: [], created: day(30), updated: day(0),
  withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0, counts: { planned: 0, doing: 1, blocked: 0, done: 0, parked: 0 }, ...o,
} as Summary)

describe('choosing', () => {
  const shown = ['a', 'b', 'c', 'd', 'e']
  test('toggle gives a new set and lets go of what was chosen', () => {
    const s = new Set(['a'])
    const t = toggled(s, 'b')
    assert.deepEqual([...t], ['a', 'b'])
    assert.deepEqual([...s], ['a'], 'the old set is untouched')
    assert.deepEqual([...toggled(t, 'a')], ['b'])
  })
  test('Shift range runs from the anchor to the row in the order shown, either way, and adds to what was chosen', () => {
    assert.deepEqual([...rangeOf(shown, 'b', 'd', new Set(['a']))].sort(), ['a', 'b', 'c', 'd'])
    assert.deepEqual([...rangeOf(shown, 'd', 'b', new Set())].sort(), ['b', 'c', 'd'])
    assert.deepEqual([...rangeOf(shown, undefined, 'c', new Set())], ['c'], 'no anchor: the row alone')
    assert.deepEqual([...rangeOf(shown, 'zz', 'c', new Set())], ['c'], 'an anchor out of sight: the row alone')
    assert.deepEqual([...rangeOf(shown, 'a', 'zz', new Set(['e']))], ['e'], 'a row that is not shown changes nothing')
  })
  test('a whole group: all of it chosen lets all of it go, else the rest is added', () => {
    assert.deepEqual([...groupChosen(new Set(['a']), ['a', 'b'])].sort(), ['a', 'b'])
    assert.deepEqual([...groupChosen(new Set(['a', 'b', 'x']), ['a', 'b'])], ['x'])
    assert.deepEqual([...groupChosen(new Set(), [])], [])
  })
  test('what no longer exists is let go, and the same set comes back when nothing was missing', () => {
    const s = new Set(['a', 'b'])
    assert.equal(keepKnown(s, () => true), s)
    assert.deepEqual([...keepKnown(s, (x) => x === 'b')], ['b'])
  })
})

describe('moving together', () => {
  const scope = ['a', 'b', 'c', 'd', 'e', 'f']
  test('a chosen row carries the other chosen ones of its scope, in the order shown; an unchosen one goes alone', () => {
    assert.deepEqual(togetherOf(scope, new Set(['e', 'b', 'x']), 'e'), ['b', 'e'])
    assert.deepEqual(togetherOf(scope, new Set(['b']), 'd'), ['d'])
  })
  test('Alt+arrows on a block: one step past its edge, top, end; nothing at the edge', () => {
    assert.deepEqual(blockStep(scope, ['c', 'd'], 'up'), { before: 'b' })
    assert.deepEqual(blockStep(scope, ['c', 'd'], 'down'), { after: 'e' })
    assert.deepEqual(blockStep(scope, ['c', 'd'], 'top'), { top: true })
    assert.deepEqual(blockStep(scope, ['c', 'd'], 'end'), { end: true })
    assert.equal(blockStep(scope, ['a', 'b'], 'up'), undefined)
    assert.equal(blockStep(scope, ['a', 'b'], 'top'), undefined)
    assert.equal(blockStep(scope, ['e', 'f'], 'down'), undefined)
    assert.equal(blockStep(scope, ['e', 'f'], 'end'), undefined)
  })
  test('moved together they keep their order among themselves (one move, not one per row)', () => {
    const ids = ['b', 'e']
    const to = blockStep(scope, ids, 'down')!
    assert.deepEqual(to, { after: 'f' })
    assert.deepEqual(moveInOrder(scope, ids, to, scope), ['a', 'c', 'd', 'f', 'b', 'e'])
    assert.deepEqual(moveInOrder(scope, ['b', 'e'], { top: true }, scope), ['b', 'e', 'a', 'c', 'd', 'f'])
    assert.deepEqual(moveInOrder(scope, ['e', 'b'], { end: true }, scope), ['a', 'c', 'd', 'f', 'b', 'e'], 'the order of the list, not the order they were chosen')
  })
  test('a drop next to a row that moves too lands next to the nearest one that stays', () => {
    assert.deepEqual(landing(scope, ['b', 'c'], { after: 'b' }), { after: 'a' })
    assert.deepEqual(landing(scope, ['b', 'c'], { before: 'c' }), { before: 'd' })
    assert.deepEqual(landing(scope, ['a', 'b'], { after: 'a' }), { top: true })
    assert.deepEqual(landing(scope, ['e', 'f'], { before: 'f' }), { end: true })
    assert.deepEqual(landing(scope, ['b'], { after: 'd' }), { after: 'd' }, 'next to one that stays: as it is')
    assert.deepEqual(landing(scope, ['b', 'c'], { top: true }), { top: true })
  })
})

describe('what a batch act fits', () => {
  const xs = [mk('a'), mk('b', { stage: 'closed' }), mk('c', { owner: 'g1', ownerName: 'god' }), mk('d', { tags: ['x'] }), mk('e')]
  test('the tag fits all; who directs and close fit the open ones; "3 de 5" only when it fits some', () => {
    assert.equal(fitCount('tag', xs), 5)
    assert.equal(fitCount('owner', xs), 4)
    assert.equal(fitCount('close', xs), 4)
    assert.equal(fitCount('suspend', xs), 4)
    assert.equal(fitCount('suspend', [...xs, mk('p', { pause: { kind: 'suspended', by: 'user', byName: 'você', at: day(1) }, rest: 'suspended' } as Partial<Summary>)]), 4, 'one already paused is not fit again')
    assert.equal(fitWord(4, 5), '4 de 5')
    assert.equal(fitWord(5, 5), '')
  })
  test('the bar offers only the acts of the real issue: tag, mesa, who directs, hand-over, close, suspend', () => {
    const v = batchView(xs, 2)
    assert.deepEqual(v.acts.map((a) => [a.kind, a.fit]), [['tag', ''], ['desk', '4 de 5'], ['owner', '4 de 5'], ['hand', '4 de 5'], ['close', '4 de 5'], ['suspend', '4 de 5']])
    assert.deepEqual([v.n, v.hidden], [5, 2])
    assert.deepEqual(batchView(xs, 0, false).acts.map((a) => a.kind), ['tag', 'desk', 'owner', 'close', 'suspend'], 'no agent to give it to: no button')
    assert.match(v.acts[1]!.title, /Vale para 4 das 5/)
    const all = batchView([mk('z', { stage: 'closed' })], 0)
    assert.deepEqual(all.acts.map((a) => a.kind), ['tag'], 'a closed one has nothing but the tag')
  })
  test('suspend: the open ones not paused, each taken back by its own resume; the reason (or none) goes with each; the words say how many', () => {
    const paused = mk('p', { pause: { kind: 'suspended', by: 'user', byName: 'você', at: day(1) }, rest: 'suspended' } as Partial<Summary>)
    const p = planSuspend([...xs, paused], '  espera o cliente ')!
    assert.deepEqual(p.steps.map((s) => s.issue), ['a', 'c', 'd', 'e'])
    assert.deepEqual(p.steps[0], { issue: 'a', fwd: { issue: 'a', do: 'suspend', text: 'espera o cliente' }, back: { issue: 'a', do: 'resume' } })
    assert.equal(p.text, '4 de 6 suspensas: espera o cliente')
    assert.deepEqual(planSuspend([xs[0]!], '')!.steps[0]!.fwd, { issue: 'a', do: 'suspend' }, 'no reason: none is sent')
    assert.equal(planSuspend([xs[0]!], '')!.text, '“#1 T a” suspensa')
    assert.equal(planSuspend([xs[1]!, paused], ''), undefined, 'a closed one and a paused one: nothing fits')
  })
  test('above 20 the act asks first', () => {
    assert.equal(ASK_ABOVE, 20)
    assert.equal(asksFirst(20), false)
    assert.equal(asksFirst(21), true)
  })
})

describe('the mesa', () => {
  const a = mk('a', { desk: 'd_1' }), b = mk('b'), c = mk('c', { desk: 'd_2' }), z = mk('z', { stage: 'closed', desk: 'd_1' })
  test('the open ones that are in another desk go to it; each goes back to its own desk, none is ""', () => {
    const p = planDesk([a, b, c, z], 'd_1', 'Loja')!
    assert.deepEqual(p.steps.map((s) => s.issue), ['b', 'c'], 'a is there already, z is closed')
    assert.deepEqual(p.steps[0]!.fwd, { issue: 'b', do: 'desk', desk: 'd_1' })
    assert.deepEqual(p.steps[0]!.back, { issue: 'b', do: 'desk', desk: '' })
    assert.deepEqual(p.steps[1]!.back, { issue: 'c', do: 'desk', desk: 'd_2' })
    assert.equal(p.text, '2 de 4 issues na mesa Loja')
    assert.equal(planDesk([a], 'd_1', 'Loja'), undefined)
  })
  test('out of every desk: "" goes, and each one\'s desk comes back', () => {
    const p = planDesk([a, b, c], '', 'Sem mesa')!
    assert.deepEqual(p.steps.map((s) => [s.fwd.desk, s.back.desk]), [['', 'd_1'], ['', 'd_2']])
    assert.equal(p.text, '2 de 3 issues sem mesa')
  })
  test('the chooser lists "sem mesa" first and how many of the issues are in each desk', () => {
    const rows = deskRows([a, b, c], '', [{ id: 'd_1', name: 'Loja' }, { id: 'd_2', name: 'Site' }])
    assert.deepEqual(rows.map((r) => [r.v, r.t, r.on]), [['', 'Sem mesa', 2], ['d_1', 'Loja', 2], ['d_2', 'Site', 2]])
    assert.deepEqual(deskRows([a], 'lo', [{ id: 'd_1', name: 'Loja' }]).map((r) => [r.v, r.on]), [['d_1', 1]])
  })
})

describe('the plan of each act and its way back', () => {
  const a = mk('a', { tags: ['x'] }), b = mk('b', { tags: ['x', 'y'], owner: 'g1', ownerName: 'god' }), c = mk('c'), d = mk('d', { stage: 'closed', tags: [] })
  test('a tag is put only where it is missing; each issue goes back to its own tags', () => {
    const p = planTag([a, b, c], 'y', true)!
    assert.deepEqual(p.steps.map((s) => s.issue), ['a', 'c'], 'b has it already')
    assert.deepEqual(p.steps[0]!.fwd, { issue: 'a', do: 'tags', tags: ['x', 'y'] })
    assert.deepEqual(p.steps[0]!.back, { issue: 'a', do: 'tags', tags: ['x'] })
    assert.deepEqual(p.steps[1]!.back, { issue: 'c', do: 'tags', tags: [] })
    assert.equal(p.text, 'Etiqueta “y” posta em 2 de 3 issues')
  })
  test('a tag is taken off only where it is; one issue says its title', () => {
    const p = planTag([a, b, c], 'x', false)!
    assert.deepEqual(p.steps.map((s) => s.issue), ['a', 'b'])
    assert.deepEqual(p.steps[1]!.fwd.tags, ['y'])
    assert.deepEqual(p.steps[1]!.back.tags, ['x', 'y'])
    assert.equal(planTag([c], 'x', true)!.text, 'Etiqueta “x” posta em “#1 T c”')
    assert.equal(planTag([a], 'x', true), undefined, 'nothing to do')
  })
  test('who directs: the open ones that another directs; the way back is each one\'s own owner, or none', () => {
    const p = planOwner([a, b, c, d], 'g2', 'kai')!
    assert.deepEqual(p.steps.map((s) => s.issue), ['a', 'b', 'c'], 'the closed one stays')
    assert.deepEqual(p.steps.map((s) => s.back.owner), ['', 'g1', ''])
    assert.deepEqual(p.steps[0]!.fwd, { issue: 'a', do: 'owner', owner: 'g2' })
    assert.equal(p.text, '3 de 4 issues com kai')
    assert.equal(planOwner([b], 'g1', 'god'), undefined)
  })
  test('close is an act of the person; the way back is the reopen; the words say how many requests leave the queue', () => {
    const p = planClose([mk('a', { withYou: 2 }), mk('b', { withYou: 1 }), d])!
    assert.deepEqual(p.steps.map((s) => [s.fwd.do, s.back.do]), [['close', 'reopen'], ['close', 'reopen']])
    assert.equal(p.text, '2 de 3 fechadas; 3 pedidos saem da fila')
    assert.equal(planClose([mk('a')])!.text, '“#1 T a” fechada')
    assert.equal(planClose([d]), undefined)
  })
  test('the changes of one opening of the chooser are one act: the way back is the first one of each issue', () => {
    const one = planTag([a, c], 'y', true)!
    const two = planTag([a, c], 'z', true)!
    // as the screen sees it, the second reads the issues as the first left them
    const second = planTag([{ ...a, tags: ['x', 'y'] }, { ...c, tags: ['y'] }], 'z', true)!
    const j = joinPlans(one, second)
    assert.equal(j.text, 'Etiquetas mudadas: 2 issues')
    assert.deepEqual(j.steps.map((s) => [s.issue, s.back.tags]), [['a', ['x']], ['c', []]], 'each goes back to what it had before the first change')
    assert.deepEqual(j.steps.map((s) => s.fwd.tags), [['x', 'y', 'z'], ['y', 'z']])
    assert.ok(two)
  })
})

describe('the chooser', () => {
  const xs = [mk('a', { tags: ['x', 'y'] }), mk('b', { tags: ['x'] }), mk('c')]
  test('a tag some have shows the half state, all of them have shows full; the ones in use first', () => {
    const rows = tagRows(xs, '', ['z', 'w'])
    assert.deepEqual(rows.map((r) => [r.t, r.on]), [['x', 2], ['y', 2], ['w', 0], ['z', 0]])
    assert.deepEqual(tagRows([xs[0]!, xs[1]!], '', [])[0], { v: 'x', t: 'x', on: 1 })
  })
  test('typing filters (case and accent folded) and a new tag is born last', () => {
    assert.deepEqual(tagRows(xs, 'X', []).map((r) => r.t), ['x'])
    const r = tagRows(xs, '  #Ação nova', ['acao'])
    assert.deepEqual(r.at(-1), { v: 'ação-nova', t: 'ação-nova', on: 0, make: true })
    assert.equal(tagRows(xs, 'x', []).some((q) => q.make), false, 'it exists: nothing to make')
    assert.equal(tagOf('  #Meu Teclado '), 'meu-teclado')
    assert.equal(tagOf('#'), '')
  })
  test('who directs: the agents, never "você", each with how many of them it directs', () => {
    const ys = [mk('a', { owner: 'g1' }), mk('b', { owner: 'g1' }), mk('c', { owner: 'g2' })]
    const agents = [{ slot: 'g1', name: 'god' }, { slot: 'g2', name: 'kai' }, { slot: 'user', name: 'você' }, { slot: 'g3', name: 'ink' }]
    assert.deepEqual(ownerRows(ys, '', agents).map((r) => [r.t, r.on]), [['god', 2], ['kai', 2], ['ink', 0]])
    assert.deepEqual(ownerRows([ys[0]!, ys[1]!], 'GO', agents).map((r) => [r.t, r.on]), [['god', 1]])
  })
})

describe('tidy up', () => {
  const items = [
    mk('a'), // no tag, no owner
    mk('b', { tags: ['t'], owner: 'g1' }), // in order
    mk('c', { tags: ['t'], updated: day(6) }), // no owner, still
    mk('d', { stage: 'closed' }), // closed: never to tidy
    mk('e', { owner: 'g1', tags: ['t'], updated: day(5) }), // still, 5 days is the line
    mk('f', { rest: 'suspended' } as Partial<Summary>), // resting: not alive
  ]
  test('the three groups and the issues in all: sem tag, sem dono, paradas (5 days), only the open and awake', () => {
    assert.deepEqual(tidyCount(items, NOW), { tag: 1, owner: 2, stale: 2, issues: 3 })
    assert.equal(tidyText(3), '3 a arrumar')
    assert.equal(tidyText(0), 'Tudo arrumado')
  })
  test('fixing a gap makes the issue leave its group and the count drop', () => {
    const fixed = items.map((s) => (s.id === 'a' ? { ...s, tags: ['t'], owner: 'g1' } : s))
    assert.deepEqual(tidyCount(fixed, NOW), { tag: 0, owner: 1, stale: 2, issues: 2 })
  })
  test('the cell that offers to fill is the one the group says is missing', () => {
    assert.equal(gapOf('tag', 'tidy'), 'tag')
    assert.equal(gapOf('owner', 'tidy'), 'owner')
    assert.equal(gapOf('stale', 'tidy'), undefined)
    assert.equal(gapOf('tag', 'agent'), undefined, 'outside the tidy-up nothing is offered')
  })
})

describe('the quiet line is one', () => {
  const kinds = (ks: LineKind[]): LineKind[] => orderLine(ks.map((kind) => ({ kind }))).map((x) => x.kind)
  test('what waits for him, then the news, then what is to tidy', () => {
    assert.deepEqual(kinds(['tidy', 'news', 'waits']), ['waits', 'news', 'tidy'])
  })
  test('a state he entered takes the line, the rest goes behind "mais"', () => {
    assert.deepEqual(kinds(['waits', 'news', 'tidy', 'tidyOn']), ['tidyOn', 'waits', 'news', 'tidy'])
    assert.deepEqual(kinds(['tidy', 'sort', 'waits', 'pass']), ['pass', 'sort', 'waits', 'tidy'])
    assert.deepEqual(kinds(['news', 'passEnd', 'tidyOn']), ['passEnd', 'tidyOn', 'news'])
  })
  test('equal ones keep the order they came in', () => {
    const xs = orderLine([{ kind: 'news' as const, n: 1 }, { kind: 'news' as const, n: 2 }])
    assert.deepEqual(xs.map((x) => x.n), [1, 2])
  })
})
