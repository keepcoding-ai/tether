// The plan's rules (extensions/issues/plan-rules.ts): the derived states, parking, and the acts that add, mark, move and remove
// through the verb `item`. The changed items of every act are applied to the old plan as a screen does, and must give the new one.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { applyItem } from '../../extensions/issues/item-rules.ts'
import { applyOutline, formatOutline } from '../../extensions/issues/outline-rules.ts'
import type { ActResult } from '../../extensions/issues/plan-rules.ts'
import { derivePlan } from '../../extensions/issues/plan-walk.ts'
import { IssueError, LIMITS } from '../../extensions/issues/rules.ts'
import { ChangedItem, emptyItems, ItemsDoc, type ItemArgs, type PlanItem } from '../../extensions/issues/schema.ts'
import { blocking, planOf } from './issues-hold-fixture.ts'

const ANA = { by: 'a1', byName: 'ana', at: '2026-12-12T10:00:00.000Z' }
const BIA = { by: 'b1', byName: 'bia', at: '2026-12-12T10:30:00.000Z' }
const GUGA = { by: 'user', byName: 'Guga', at: '2026-12-12T11:00:00.000Z' }
const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))
const planned = (outline: string): ItemsDoc => planOf(emptyItems(ANA), outline, ANA)

/** What a screen does with the event: takes out what was removed, then puts each changed item, with its branch, after `prev`. */
function patched(plan: readonly PlanItem[], r: ActResult): PlanItem[] {
  let list = plan.filter((i) => !r.removed.includes(i.id))
  const indexOf = (id: string): number => list.findIndex((i) => i.id === id)
  const branchEnd = (start: number): number => derivePlan(list).nodes[start]!.end
  for (const c of r.changed) {
    if (!c.id.startsWith('p')) continue
    const { prev, ...item } = c as PlanItem & { prev?: string }
    const from = indexOf(item.id)
    const branch = from < 0 ? [item] : [item, ...list.slice(from + 1, branchEnd(from))]
    list = list.filter((i) => !branch.some((b) => b.id === i.id))
    const at = prev !== undefined ? branchEnd(indexOf(prev)) : item.parent !== undefined ? indexOf(item.parent) + 1 : 0
    list.splice(at, 0, ...branch)
  }
  return list
}

/** One act as Bia, checked: the given document stands, the file accepts the new one, and the changes alone rebuild the plan. */
function act(doc: ItemsDoc, args: ItemArgs): ActResult {
  const before = JSON.stringify(doc)
  const r = applyItem(doc, args, BIA)
  assert.equal(JSON.stringify(doc), before)
  ItemsDoc.parse(r.doc)
  for (const c of r.changed) ChangedItem.parse(c)
  assert.deepEqual(patched(doc.plan, r), r.doc.plan)
  return r
}
const states = (doc: ItemsDoc): Record<string, string> => Object.fromEntries(derivePlan(doc.plan).nodes.map((n) => [n.item.text, n.state]))
const outline = (doc: ItemsDoc): string => formatOutline(doc.plan)

describe('derived states', () => {
  const group = (children: string): string => derivePlan(planned(`M\n${children.split(' ').map((m) => `  ${m} i`).join('\n')}`).plan).nodes[0]!.state
  test('a group by its children, the rules in their order', () => {
    assert.equal(group('- -'), 'parked', 'no live child')
    assert.equal(group('x x'), 'done')
    assert.equal(group('x -'), 'done', 'a parked child does not count')
    assert.equal(group('x ! >'), 'doing', 'doing beats blocked')
    assert.equal(group('x ! .'), 'blocked', 'blocked beats some done')
    assert.equal(group('x .'), 'doing', 'some done')
    assert.equal(group('. -'), 'planned')
  })

  test('it climbs: a group of groups; depth, branch, siblings and counts come in the same walk', () => {
    const doc = planned('M\n  N\n    x a\n    b\n  ! c\nO\n  x d')
    const v = derivePlan(doc.plan)
    assert.deepEqual(states(doc), { M: 'doing', N: 'doing', a: 'done', b: 'planned', c: 'blocked', O: 'done', d: 'done' })
    assert.deepEqual(v.nodes.map((n) => [n.depth, n.kids, n.end, n.prev]), [
      [1, 2, 5, undefined], [2, 2, 4, undefined], [3, 0, 3, undefined], [3, 0, 4, 'p3'], [2, 0, 5, 'p2'], [1, 1, 7, 'p1'], [2, 0, 7, undefined],
    ])
    assert.deepEqual(v.counts, { planned: 1, doing: 0, blocked: 1, done: 2, parked: 0 })
    assert.equal(v.now, undefined)
  })

  test('parking a group shows everything in it parked and keeps what each one was; planned brings it back', () => {
    const doc = planned('M\n  x a\n  > b\n  N\n    ! c\n  - d\ne')
    const parked = act(doc, { ids: ['p1'], state: 'parked' })
    assert.equal(parked.changed.length, 1)
    assert.deepEqual(states(parked.doc), { M: 'parked', a: 'parked', b: 'parked', N: 'parked', c: 'parked', d: 'parked', e: 'planned' })
    assert.deepEqual(parked.doc.plan.slice(1), doc.plan.slice(1))
    assert.equal(derivePlan(parked.doc.plan).counts.parked, 4)
    const back = act(parked.doc, { ids: ['p1'], state: 'planned' })
    assert.deepEqual(states(back.doc), states(doc))
  })

  test('an act costs a pass over the plan: twice the items, about twice the reads', () => {
    const doc = planned(Array.from({ length: LIMITS.plan }, (_, i) => (i % 10 === 0 ? `M${i}` : `  i${i}`)).join('\n'))
    const reads = (n: number): number => {
      let count = 0
      const plan = doc.plan.slice(0, n).map((i) => new Proxy(i, { get: (o, k) => { count++; return Reflect.get(o, k) } }))
      const leaves = plan.filter((i) => i.parent).map((i) => i.id)
      applyItem({ ...doc, plan }, { ids: leaves, state: 'done' }, ANA)
      applyItem({ ...doc, plan }, { ids: leaves.slice(0, n / 2), move: { under: '' } }, ANA)
      applyItem({ ...doc, plan }, { ids: plan.map((i) => i.id), remove: true }, ANA)
      return count
    }
    const half = reads(LIMITS.plan / 2)
    const whole = reads(LIMITS.plan)
    assert.ok(whole < half * 2.2, `${half} reads for half the plan, ${whole} for the whole`)
  })
})

describe('marking', () => {
  test('a leaf takes any state; the document moves one revision and says who', () => {
    const doc = planned('a')
    for (const state of ['doing', 'done', 'parked'] as const) assert.equal(act(doc, { ids: ['p1'], state }).doc.plan[0]!.state, state)
    assert.equal(act(doc, blocking('p1')).doc.plan[0]!.state, 'blocked')
    const r = act(doc, { ids: ['p1'], state: 'doing' })
    assert.deepEqual([r.doc.rev, r.doc.updated, r.doc.updatedBy, r.doc.updatedByName], [doc.rev + 1, BIA.at, 'b1', 'bia'])
    assert.deepEqual(r.entries, [{ at: BIA.at, by: 'b1', byName: 'bia', act: 'state', item: 'p1', text: 'marcou "a" como fazendo' }])
    assert.deepEqual([r.doc.plan[0]!.by, r.doc.plan[0]!.at, r.doc.plan[0]!.updated], ['a1', ANA.at, BIA.at], 'who wrote it stays')
  })

  test('what changes nothing gives the same document back', () => {
    const doc = planned('M\n  > a')
    for (const args of [{ ids: ['p2'], state: 'doing' }, { ids: ['p2'], text: ' a ' }, { ids: ['p2'], why: '' }, { ids: ['p2'], move: { under: 'p1' } }] as ItemArgs[]) {
      const r = act(doc, args)
      assert.equal(r.doc, doc)
      assert.deepEqual([r.changed, r.removed, r.entries], [[], [], []])
    }
  })

  test('a group refuses a state written on it, saying what it is and what to do', () => {
    const doc = planned('M\n  x a\n  b')
    for (const state of ['done', 'doing', 'blocked', 'planned'] as const) assert.throws(() => act(doc, { ids: ['p1'], state }), code('group-state', /p1 "M".*fazendo.*itens/))
    const parked = act(doc, { ids: ['p1'], state: 'parked' }).doc
    assert.throws(() => act(parked, { ids: ['p1'], state: 'done' }), code('group-state', /state planned/))
    assert.equal(act(parked, { ids: ['p1'], state: 'parked' }).doc, parked)
  })

  test('several ids are one act, and one bad id refuses all', () => {
    const doc = planned('a\nb\nc')
    const r = act(doc, { ids: ['p1', 'p3', 'p1'], state: 'done' })
    assert.equal(r.doc.rev, doc.rev + 1)
    assert.deepEqual(r.changed.map((c) => c.id), ['p1', 'p3'])
    assert.throws(() => act(doc, { ids: ['p1', 'p9'], state: 'done' }), code('no-item', /p9/))
    assert.throws(() => act(doc, { ids: ['p1', 'p2'], text: 'x' }), code('bad-arg', /text/))
  })

  test('the person does not touch the plan, by any way', () => {
    const doc = planned('a\nb')
    const refused = code('agent-only', /o plano é do agente; discuta o item com ele/)
    for (const args of [{ ids: ['p1'], state: 'done' }, { ids: ['p1'], text: 'x' }, { ids: ['p1'], move: { after: 'p2' } }, { ids: ['p1'], remove: true }, { add: { section: 'plan', text: 'x' } }] as ItemArgs[]) {
      assert.throws(() => applyItem(doc, args, GUGA), refused)
    }
    assert.throws(() => applyOutline(doc, { outline: 'x' }, GUGA), refused)
  })
})

describe('adding and moving', () => {
  test('add at the end, under, before and after; a changed item says its parent and the sibling before it', () => {
    let doc = planned('M\n  a\nN')
    doc = act(doc, { add: { section: 'plan', text: 'b', under: 'p1', state: 'doing', why: 'w' } }).doc
    doc = act(doc, { add: { section: 'plan', text: 'first', before: 'p1' } }).doc
    const r = act(doc, { add: { section: 'plan', text: 'mid', after: 'p2' } })
    assert.equal(outline(r.doc), 'first\nM\n  a\n  mid\n  > b | w\nN')
    const c = r.changed[0] as PlanItem & { prev?: string }
    assert.deepEqual([r.changed.length, c.id, c.parent, c.prev], [1, 'p6', 'p1', 'p2'])
  })

  test('a leaf that gets children stops having a state of its own; alone again it keeps what it showed', () => {
    let doc = planned('> M')
    doc = act(doc, { add: { section: 'plan', text: 'a', under: 'p1', state: 'done' } }).doc
    assert.equal(doc.plan[0]!.state, 'planned')
    assert.equal(states(doc).M, 'done')
    const alone = act(doc, { ids: ['p2'], remove: true })
    assert.equal(states(alone.doc).M, 'done')
    assert.deepEqual(alone.changed.map((c) => c.id), ['p1'])
    assert.equal(states(act(doc, { ids: ['p2'], move: { under: '' } }).doc).M, 'done')
  })

  test('a move carries the branch; several go in the order they are named', () => {
    const doc = planned('A\n  a\n    > aa\nB\nC')
    assert.equal(outline(act(doc, { ids: ['p2'], move: { under: 'p4' } }).doc), '> A\nB\n  a\n    > aa\nC')
    assert.equal(outline(act(doc, { ids: ['p1'], move: { after: 'p5' } }).doc), 'B\nC\nA\n  a\n    > aa')
    assert.equal(outline(act(doc, { ids: ['p5', 'p4'], move: { before: 'p1' } }).doc), 'C\nB\nA\n  a\n    > aa')
    assert.equal(outline(act(doc, { ids: ['p1', 'p4'], move: { after: 'p5' } }).doc), 'C\nA\n  a\n    > aa\nB')
    assert.equal(outline(act(doc, { ids: ['p3'], move: { under: '' }, state: 'done' }).doc), 'A\n  > a\nB\nC\nx aa', 'state and place in one act')
  })

  test('no place, two places, inside itself, too deep: refused', () => {
    const doc = planned('A\n  a\nB')
    assert.throws(() => act(doc, { ids: ['p1'], move: {} }), code('bad-arg', /under/))
    assert.throws(() => act(doc, { ids: ['p1'], move: { before: 'p3', after: 'p3' } }), code('bad-arg'))
    assert.throws(() => act(doc, { ids: ['p3'], move: { under: 'p1', after: 'p1' } }), code('bad-arg', /p1 não está logo abaixo/))
    assert.throws(() => act(doc, { ids: ['p3'], move: { under: 'p9' } }), code('no-item', /p9/))
    assert.throws(() => act(doc, { ids: ['p1'], move: { under: 'p2' } }), code('into-itself', /p2 está dentro de p1/))
    assert.throws(() => act(doc, { ids: ['p1'], move: { after: 'p1' } }), code('into-itself'))
    assert.throws(() => act(doc, { ids: ['p1', 'p2'], move: { after: 'p3' } }), code('bad-arg', /p2 está dentro de p1/))
    const deep = planned('1\n  2\n    3\n      4\n        5\n          6\nX\n  y')
    assert.throws(() => act(deep, { add: { section: 'plan', text: '7', under: 'p6' } }), code('too-deep', /nível 7/))
    assert.throws(() => act(deep, { ids: ['p7'], move: { under: 'p5' } }), code('too-deep', /nível 7/))
    assert.equal(act(deep, { ids: ['p8'], move: { under: 'p5' } }).doc.plan.length, 8)
  })

  test('any sequence of moves can be followed from the changes alone', () => {
    let doc = planned('A\n  a\n    aa\n  b\nB\n  c\n  d\nC')
    let seed = 7
    const pick = (n: number): number => { seed = (seed * 48271) % 2147483647; return seed % n }
    let moved = 0
    for (let i = 0; i < 400; i++) {
      const id = (): string => doc.plan[pick(doc.plan.length)]!.id
      const where = [{ under: id() }, { before: id() }, { after: id() }, { under: '' }][pick(4)]!
      try { doc = act(doc, { ids: [...new Set([id(), id()])], move: where }).doc; moved++ } catch (e) { if (!(e instanceof IssueError)) throw e }
    }
    assert.ok(moved > 50, `${moved} moves`)
  })
})

describe('removing', () => {
  test('a group with children is refused; with the whole branch named, it goes', () => {
    const doc = planned('A\n  a\n    aa\nB')
    assert.throws(() => act(doc, { ids: ['p1'], remove: true }), code('has-children', /p1 não sai porque p2 "a"/))
    assert.throws(() => act(doc, { ids: ['p1', 'p2'], remove: true }), code('has-children', /p3/))
    const r = act(doc, { ids: ['p1', 'p2', 'p3'], remove: true })
    assert.deepEqual([r.removed, outline(r.doc)], [['p1', 'p2', 'p3'], 'B'])
  })

  test('an id is never used again, in any section', () => {
    let doc = planned('a\nb')
    doc = act(doc, { ids: ['p2'], remove: true }).doc
    doc = act(doc, { add: { section: 'plan', text: 'c' } }).doc
    doc = act(doc, { add: { section: 'yours', text: 'y' } }).doc
    assert.deepEqual([doc.plan.map((i) => i.id), doc.yours[0]!.id, doc.next], [['p1', 'p3'], 'y4', 5])
  })

  test('a deliverable loses the milestone that left', () => {
    const doc = act(planned('M'), { add: { section: 'deliverables', text: 'PDF', milestone: 'p1' } }).doc
    const r = act(doc, { ids: ['p1'], remove: true })
    assert.equal(r.doc.deliverables[0]!.milestone, undefined)
    assert.deepEqual(r.changed.map((c) => c.id), ['d2'])
  })
})

test('the plan has a limit, and an act that passes it adds nothing', () => {
  const doc = planned(Array.from({ length: LIMITS.plan }, (_, i) => `i${i}`).join('\n'))
  assert.throws(() => applyItem(doc, { add: { section: 'plan', text: 'x' } }, ANA), code('too-many', /2001.*2000/))
})
