// The pure rules of an effort's checklist (extensions/efforts/checklist-rules.ts): the five gestures, their refusals, the count
// of leaves, the lenient reader of the file and the lines of the terminal.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyCheck, CHECK_DEPTH_MAX, CHECK_ITEMS_MAX, CHECK_TEXT_MAX, ChecklistError, checklistLines, checklistOf, countChecklist, emptyChecklist, findItem, normalizeChecklist,
  type CheckOp, type ChecklistDoc,
} from '../../extensions/efforts/checklist-rules.ts'

const ANA = { by: 'a1', byName: 'ana', at: '2026-11-29T10:00:00.000Z' }
const BIA = { by: 'b1', byName: 'bia', at: '2026-11-29T10:30:00.000Z' }
const GUGA = { by: 'user', byName: 'Guga', at: '2026-11-29T11:00:00.000Z' }
const code = (c: string) => (e: unknown): boolean => e instanceof ChecklistError && e.code === c

/** Applies several gestures in turn (as Ana), giving back the last document. */
function run(ops: CheckOp[], doc: ChecklistDoc = emptyChecklist()): ChecklistDoc {
  for (const op of ops) doc = applyCheck(doc, op, ANA).doc
  return doc
}
const ids = (items: { id: string; items?: unknown[] }[]): string[] => items.map((i) => i.id)

describe('add', () => {
  test('ids are s1, s2… across both lists; agent is the default list; the stamp is who added it', () => {
    const a = applyCheck(emptyChecklist(), { op: 'add', text: '  Montar\n a base ' }, ANA)
    assert.deepEqual(a.item, { id: 's1', text: 'Montar a base', state: 'queued', by: 'a1', byName: 'ana', at: ANA.at })
    assert.deepEqual(a.entry, { kind: 'change', field: 'checklist', to: 's1: Montar a base', text: 'acrescentou o passo "Montar a base" em Marcos' })
    const b = applyCheck(a.doc, { op: 'add', text: 'Aprovar o layout', list: 'user' }, BIA)
    assert.equal(b.item.id, 's2')
    assert.equal(b.entry!.text, 'acrescentou o passo "Aprovar o layout" em Fica para você')
    assert.deepEqual(ids(b.doc.agent), ['s1'])
    assert.deepEqual(ids(b.doc.user), ['s2'])
    assert.equal(b.doc.seq, 2)
  })

  test('the given document is left as it was', () => {
    const doc = run([{ op: 'add', text: 'a' }])
    const before = JSON.stringify(doc)
    applyCheck(doc, { op: 'add', text: 'b' }, ANA)
    applyCheck(doc, { op: 'set', item: 's1', state: 'done' }, ANA)
    assert.equal(JSON.stringify(doc), before)
  })

  test('position puts it among its siblings; past the end is the end; negative or broken is refused', () => {
    let doc = run([{ op: 'add', text: 'a' }, { op: 'add', text: 'b' }])
    doc = applyCheck(doc, { op: 'add', text: 'first', position: 0 }, ANA).doc
    doc = applyCheck(doc, { op: 'add', text: 'last', position: 99 }, ANA).doc
    assert.deepEqual(doc.agent.map((i) => i.text), ['first', 'a', 'b', 'last'])
    assert.throws(() => applyCheck(doc, { op: 'add', text: 'x', position: -1 }, ANA), code('bad-position'))
    assert.throws(() => applyCheck(doc, { op: 'add', text: 'x', position: 1.5 }, ANA), code('bad-position'))
  })

  test('under a parent: the list follows the parent; at least three levels; a wrong list is refused', () => {
    let doc = run([{ op: 'add', text: 'top', list: 'user' }])
    let r = applyCheck(doc, { op: 'add', text: 'mid', parent: 's1' }, ANA)
    assert.equal(r.entry!.text, 'acrescentou o passo "mid" dentro de "top"')
    doc = r.doc
    r = applyCheck(doc, { op: 'add', text: 'leaf', parent: 's2' }, ANA)
    doc = r.doc
    assert.equal(doc.user[0]!.items![0]!.items![0]!.text, 'leaf')
    assert.equal(findItem(doc, 's3')!.depth, 3)
    assert.equal(findItem(doc, 's3')!.list, 'user')
    assert.throws(() => applyCheck(doc, { op: 'add', text: 'x', parent: 's1', list: 'agent' }, ANA), code('bad-list'))
    assert.throws(() => applyCheck(doc, { op: 'add', text: 'x', parent: 's99' }, ANA), code('no-item'))
  })

  test('text: empty, blank or too long is refused; a bad list is refused', () => {
    const doc = emptyChecklist()
    assert.throws(() => applyCheck(doc, { op: 'add', text: '' }, ANA), code('empty-text'))
    assert.throws(() => applyCheck(doc, { op: 'add', text: ' \n\t ' }, ANA), code('empty-text'))
    assert.throws(() => applyCheck(doc, { op: 'add', text: 'x'.repeat(CHECK_TEXT_MAX + 1) }, ANA), code('long-text'))
    assert.throws(() => applyCheck(doc, { op: 'add', text: 'x', list: 'both' as never }, ANA), code('bad-list'))
  })

  test('depth and size caps', () => {
    let doc = run([{ op: 'add', text: 'l1' }])
    for (let d = 2; d <= CHECK_DEPTH_MAX; d++) doc = applyCheck(doc, { op: 'add', text: `l${d}`, parent: `s${d - 1}` }, ANA).doc
    assert.throws(() => applyCheck(doc, { op: 'add', text: 'too deep', parent: `s${CHECK_DEPTH_MAX}` }, ANA), code('too-deep'))
    let big = emptyChecklist()
    for (let i = 0; i < CHECK_ITEMS_MAX; i++) big = applyCheck(big, { op: 'add', text: `p${i}`, list: i % 2 ? 'user' : 'agent' }, ANA).doc
    assert.throws(() => applyCheck(big, { op: 'add', text: 'one more' }, ANA), code('too-many'))
  })
})

describe('set and rename', () => {
  test('set changes the state and the stamp; the same state is no change; a bad state or id is refused', () => {
    const doc = run([{ op: 'add', text: 'a' }])
    const r = applyCheck(doc, { op: 'set', item: 's1', state: 'done' }, BIA)
    assert.equal(r.item.state, 'done')
    assert.deepEqual([r.item.by, r.item.byName, r.item.at], ['b1', 'bia', BIA.at])
    assert.deepEqual(r.entry, { kind: 'change', field: 'checklist', from: 's1: queued', to: 's1: done', text: 'marcou o passo "a" como feito' })
    assert.equal(applyCheck(r.doc, { op: 'set', item: 's1', state: 'done' }, ANA).entry, undefined)
    assert.equal(applyCheck(r.doc, { op: 'set', item: 's1', state: 'doing' }, ANA).entry!.text, 'marcou o passo "a" como fazendo')
    assert.throws(() => applyCheck(doc, { op: 'set', item: 's1', state: 'stalled' as never }, ANA), code('bad-state'))
    assert.throws(() => applyCheck(doc, { op: 'set', item: 'nope', state: 'done' }, ANA), code('no-item'))
  })

  test('a group has no state of its own: set is refused, even to the state it shows', () => {
    const doc = run([{ op: 'add', text: 'g' }, { op: 'add', text: 'k', parent: 's1' }])
    for (const state of ['done', 'queued'] as const) {
      assert.throws(() => applyCheck(doc, { op: 'set', item: 's1', state }, ANA), (e: unknown) => code('group-state')(e) && /"g" é um grupo/.test((e as Error).message))
    }
  })

  test('a group shows what its leaves are, at every level', () => {
    // s1 > (s2 > (s3, s4), s5)
    let doc = run([{ op: 'add', text: 'g' }, { op: 'add', text: 'sub', parent: 's1' }, { op: 'add', text: 'a', parent: 's2' }, { op: 'add', text: 'b', parent: 's2' }, { op: 'add', text: 'c', parent: 's1' }])
    const states = (): string[] => ['s1', 's2'].map((id) => findItem(doc, id)!.item.state)
    const set = (item: string, state: 'queued' | 'doing' | 'done'): void => { doc = run([{ op: 'set', item, state }], doc) }
    assert.deepEqual(states(), ['queued', 'queued'])
    set('s3', 'done') // done and queued, none of them doing
    assert.deepEqual(states(), ['doing', 'doing'])
    set('s4', 'done')
    assert.deepEqual(states(), ['doing', 'done'])
    set('s5', 'done')
    assert.deepEqual(states(), ['done', 'done'])
    set('s4', 'doing')
    assert.deepEqual(states(), ['doing', 'doing'])
  })

  test('rename: one line; same text is no change; empty is refused', () => {
    const doc = run([{ op: 'add', text: 'old' }])
    const r = applyCheck(doc, { op: 'rename', item: 's1', text: ' new\nname ' }, BIA)
    assert.equal(r.item.text, 'new name')
    assert.equal(r.item.by, 'b1')
    assert.deepEqual(r.entry, { kind: 'change', field: 'checklist', from: 's1: old', to: 's1: new name', text: 'renomeou o passo "old" → "new name"' })
    assert.equal(applyCheck(r.doc, { op: 'rename', item: 's1', text: 'new name' }, ANA).entry, undefined)
    assert.throws(() => applyCheck(doc, { op: 'rename', item: 's1', text: '  ' }, ANA), code('empty-text'))
    assert.throws(() => applyCheck(doc, { op: 'rename', item: 's7', text: 'x' }, ANA), code('no-item'))
  })
})

describe('move', () => {
  const base = (): ChecklistDoc => run([
    { op: 'add', text: 'A' }, { op: 'add', text: 'B' }, { op: 'add', text: 'C' }, // s1 s2 s3 in agent
    { op: 'add', text: 'A1', parent: 's1' }, { op: 'add', text: 'A2', parent: 's1' }, // s4 s5 under A
    { op: 'add', text: 'U', list: 'user' }, // s6
  ])

  test('reorder among siblings: the position is where it lands', () => {
    const r = applyCheck(base(), { op: 'move', item: 's3', position: 0 }, ANA)
    assert.deepEqual(ids(r.doc.agent), ['s3', 's1', 's2'])
    assert.equal(r.entry!.text, 'mudou a ordem do passo "C"')
    const down = applyCheck(base(), { op: 'move', item: 's1', position: 2 }, ANA)
    assert.deepEqual(ids(down.doc.agent), ['s2', 's3', 's1'])
  })

  test('to the same place is no change and leaves the parent intact', () => {
    const r = applyCheck(base(), { op: 'move', item: 's4', position: 0 }, ANA)
    assert.equal(r.entry, undefined)
    assert.deepEqual(ids(r.doc.agent[0]!.items!), ['s4', 's5'])
    assert.equal(applyCheck(base(), { op: 'move', item: 's2' }, ANA).entry!.text, 'mudou a ordem do passo "B"')
  })

  test('into another parent, to the top, to the other list (the id stays, the subtree goes along)', () => {
    let r = applyCheck(base(), { op: 'move', item: 's3', parent: 's2' }, BIA)
    assert.deepEqual(ids(r.doc.agent), ['s1', 's2'])
    assert.deepEqual(ids(r.doc.agent[1]!.items!), ['s3'])
    assert.equal(r.entry!.text, 'moveu o passo "C" para dentro de "B"')
    assert.equal(r.item.by, 'b1')
    r = applyCheck(base(), { op: 'move', item: 's4', parent: null }, ANA)
    assert.deepEqual(ids(r.doc.agent), ['s1', 's2', 's3', 's4'])
    assert.deepEqual(ids(r.doc.agent[0]!.items!), ['s5'])
    r = applyCheck(base(), { op: 'move', item: 's1', list: 'user', position: 0 }, ANA)
    assert.deepEqual(ids(r.doc.user), ['s1', 's6'])
    assert.deepEqual(ids(r.doc.user[0]!.items!), ['s4', 's5'])
    assert.equal(r.entry!.text, 'moveu o passo "A" para Fica para você')
    assert.deepEqual([r.entry!.from, r.entry!.to], ['s1: agent/0', 's1: user/0'])
    r = applyCheck(base(), { op: 'move', item: 's5', parent: 's6' }, ANA)
    assert.deepEqual(ids(r.doc.agent[0]!.items!), ['s4'])
    assert.deepEqual(ids(r.doc.user[0]!.items!), ['s5'])
  })

  test('the last child leaving takes the empty group away', () => {
    let doc = base()
    doc = applyCheck(doc, { op: 'move', item: 's4', parent: null }, ANA).doc
    doc = applyCheck(doc, { op: 'move', item: 's5', parent: null }, ANA).doc
    assert.equal(doc.agent[0]!.items, undefined)
  })

  test('refusals: into itself or its own subtree, unknown step or parent, wrong list, too deep', () => {
    const doc = base()
    assert.throws(() => applyCheck(doc, { op: 'move', item: 's1', parent: 's1' }, ANA), code('into-itself'))
    assert.throws(() => applyCheck(doc, { op: 'move', item: 's1', parent: 's4' }, ANA), code('into-itself'))
    assert.throws(() => applyCheck(doc, { op: 'move', item: 's99', parent: null }, ANA), code('no-item'))
    assert.throws(() => applyCheck(doc, { op: 'move', item: 's2', parent: 's99' }, ANA), code('no-item'))
    assert.throws(() => applyCheck(doc, { op: 'move', item: 's2', parent: 's6', list: 'agent' }, ANA), code('bad-list'))
    assert.throws(() => applyCheck(doc, { op: 'move', item: 's2', list: 'x' as never }, ANA), code('bad-list'))
    assert.throws(() => applyCheck(doc, { op: 'move', item: 's2', position: -2 }, ANA), code('bad-position'))
    let deep = run([{ op: 'add', text: 'r' }])
    for (let d = 2; d <= CHECK_DEPTH_MAX; d++) deep = applyCheck(deep, { op: 'add', text: `l${d}`, parent: `s${d - 1}` }, ANA).doc
    deep = applyCheck(deep, { op: 'add', text: 'pair' }, ANA).doc
    deep = applyCheck(deep, { op: 'add', text: 'kid', parent: `s${CHECK_DEPTH_MAX + 1}` }, ANA).doc
    // A two-level subtree under the deepest step would make CHECK_DEPTH_MAX + 2 levels.
    assert.throws(() => applyCheck(deep, { op: 'move', item: `s${CHECK_DEPTH_MAX + 1}`, parent: `s${CHECK_DEPTH_MAX - 1}` }, ANA), code('too-deep'))
  })
})

describe('remove', () => {
  test('takes the step and everything under it; the id is never given again', () => {
    let doc = run([{ op: 'add', text: 'g' }, { op: 'add', text: 'k1', parent: 's1' }, { op: 'add', text: 'k2', parent: 's1' }, { op: 'add', text: 'x' }])
    const r = applyCheck(doc, { op: 'remove', item: 's1' }, ANA)
    assert.deepEqual(ids(r.doc.agent), ['s4'])
    assert.deepEqual(r.entry, { kind: 'change', field: 'checklist', from: 's1: g', text: 'tirou o passo "g" e os 2 passos dentro dele' })
    doc = applyCheck(r.doc, { op: 'add', text: 'new' }, ANA).doc
    assert.equal(doc.agent[1]!.id, 's5')
    const one = applyCheck(run([{ op: 'add', text: 'g' }, { op: 'add', text: 'k', parent: 's1' }]), { op: 'remove', item: 's1' }, ANA)
    assert.equal(one.entry!.text, 'tirou o passo "g" e o passo dentro dele')
    const leaf = applyCheck(run([{ op: 'add', text: 'g' }, { op: 'add', text: 'k', parent: 's1' }]), { op: 'remove', item: 's2' }, ANA)
    assert.equal(leaf.doc.agent[0]!.items, undefined)
    assert.equal(leaf.entry!.text, 'tirou o passo "k"')
    assert.throws(() => applyCheck(doc, { op: 'remove', item: 's1' }, ANA), code('no-item'))
  })

  test('an unknown operation is refused', () => {
    assert.throws(() => applyCheck(emptyChecklist(), { op: 'toggle' } as never, ANA), code('bad-op'))
  })
})

describe('a step that becomes a group, and back', () => {
  const stateOf = (doc: ChecklistDoc, id: string): string => findItem(doc, id)!.item.state

  test('the first step under a done leaf makes it a group with the state of that step', () => {
    const doc = run([{ op: 'add', text: 'g' }, { op: 'set', item: 's1', state: 'done' }, { op: 'add', text: 'k', parent: 's1' }])
    assert.equal(stateOf(doc, 's1'), 'queued')
    assert.deepEqual(countChecklist(doc).agent, { done: 0, total: 1 })
  })

  test('in agent, the last step leaving (remove or move) leaves a leaf with the state it showed, which can be set again', () => {
    const base = run([{ op: 'add', text: 'g' }, { op: 'add', text: 'k', parent: 's1' }, { op: 'set', item: 's2', state: 'done' }])
    for (const op of [{ op: 'remove', item: 's2' }, { op: 'move', item: 's2', parent: null }] as CheckOp[]) {
      const doc = run([op], base)
      assert.equal(stateOf(doc, 's1'), 'done')
      assert.equal('items' in findItem(doc, 's1')!.item, false)
      const n = op.op === 'move' ? 2 : 1
      assert.deepEqual(countChecklist(doc).agent, { done: n, total: n })
      assert.equal(stateOf(run([{ op: 'set', item: 's1', state: 'queued' }], doc), 's1'), 'queued')
    }
  })

  test('a step removed or moved settles the group it left and the one it entered, and their parents', () => {
    // s1 > s2 > (s3 done, s4 queued); s5 > s6 queued
    const base = run([
      { op: 'add', text: 'g' }, { op: 'add', text: 'sub', parent: 's1' }, { op: 'add', text: 'a', parent: 's2' }, { op: 'add', text: 'b', parent: 's2' },
      { op: 'add', text: 'h' }, { op: 'add', text: 'c', parent: 's5' }, { op: 'set', item: 's3', state: 'done' },
    ])
    const removed = run([{ op: 'remove', item: 's4' }], base)
    assert.deepEqual(['s1', 's2'].map((id) => stateOf(removed, id)), ['done', 'done'])
    const moved = run([{ op: 'move', item: 's3', parent: 's5' }], base)
    assert.deepEqual(['s1', 's2', 's5'].map((id) => stateOf(moved, id)), ['queued', 'queued', 'doing'])
  })

  test('a file kept with a state of its own in a group reads with the state of the leaves', () => {
    const doc = normalizeChecklist({ seq: 3, agent: [{ id: 's1', text: 'g', state: 'done', items: [{ id: 's2', text: 'k', state: 'queued' }] }], user: [] })
    assert.equal(stateOf(doc, 's1'), 'queued')
    assert.equal(doc.seq, 3)
    assert.equal(stateOf(run([{ op: 'remove', item: 's2' }], doc), 's1'), 'queued')
  })
})

describe('count, reader and lines', () => {
  test('count: only leaves, per list', () => {
    let doc = run([
      { op: 'add', text: 'g' }, { op: 'add', text: 'k1', parent: 's1' }, { op: 'add', text: 'k2', parent: 's1' }, { op: 'add', text: 'solo' },
      { op: 'add', text: 'u1', list: 'user' },
    ])
    doc = run([{ op: 'set', item: 's2', state: 'done' }, { op: 'set', item: 's4', state: 'doing' }], doc)
    assert.deepEqual(countChecklist(doc), { agent: { done: 1, total: 3 }, user: { done: 0, total: 1 } })
    assert.deepEqual(countChecklist(emptyChecklist()), { agent: { done: 0, total: 0 }, user: { done: 0, total: 0 } })
  })

  test('the reader drops what is broken, repeated ids and bad states, and keeps seq ahead of every id', () => {
    const doc = normalizeChecklist({
      seq: 1,
      agent: [
        { id: 's3', text: ' ok ', state: 'done', by: 'a1', byName: 'ana', at: 't', items: [{ id: 's4', text: 'kid', state: 'weird' }, { id: 's3', text: 'dup' }, 'junk'] },
        { id: 'x9', text: 'bad id' }, { id: 's5', text: '' }, null,
      ],
      user: [{ id: 's8', text: 'u' }],
    })
    assert.equal(doc.seq, 8)
    assert.deepEqual(ids(doc.agent), ['s3'])
    assert.equal(doc.agent[0]!.text, 'ok')
    assert.deepEqual(doc.agent[0]!.items, [{ id: 's4', text: 'kid', state: 'queued', by: '', byName: '', at: '' }])
    assert.deepEqual(ids(doc.user), ['s8'])
    assert.deepEqual(normalizeChecklist(undefined), emptyChecklist())
    assert.deepEqual(normalizeChecklist('nonsense'), emptyChecklist())
    assert.equal(normalizeChecklist({ seq: 40, agent: [{ id: 's2', text: 'a' }] }).seq, 40)
  })

  test('lines: one header per list that has steps, marks and indentation', () => {
    let doc = run([{ op: 'add', text: 'g' }, { op: 'add', text: 'k', parent: 's1' }, { op: 'add', text: 'u', list: 'user' }])
    doc = run([{ op: 'set', item: 's2', state: 'done' }, { op: 'add', text: 'now' }, { op: 'set', item: 's4', state: 'doing' }], doc)
    assert.deepEqual(checklistLines(doc), ['Marcos (1/2):', '  [x] s1 g', '    [x] s2 k', '  [~] s4 now', 'Fica para você (0/1):', '  [ ] s3 u'])
    assert.deepEqual(checklistLines(emptyChecklist()), [])
  })
})

describe('who may do what', () => {
  // agent: s1 doing, s2 > s3 queued; user: s4 queued, s5 > s6 done, s7 done
  const raw = () => normalizeChecklist({
    agent: [{ id: 's1', text: 'a', state: 'doing' }, { id: 's2', text: 'ag', items: [{ id: 's3', text: 'ak' }] }],
    user: [{ id: 's4', text: 'u' }, { id: 's5', text: 'ug', items: [{ id: 's6', text: 'uk', state: 'done' }] }, { id: 's7', text: 'ud', state: 'done' }],
  })
  const refused = (op: CheckOp, who: typeof ANA, c: string, doc = raw()): void => assert.throws(() => applyCheck(doc, op, who), code(c), JSON.stringify(op))
  const stateOf = (doc: ChecklistDoc, id: string): string => findItem(doc, id)!.item.state

  test('the person: nothing in agent, in any form', () => {
    for (const op of [
      { op: 'add', text: 'x' }, { op: 'add', text: 'x', parent: 's1' }, { op: 'set', item: 's1', state: 'done' }, { op: 'set', item: 's1', state: 'doing' },
      { op: 'set', item: 's2', state: 'queued' }, { op: 'rename', item: 's1', text: 'x' }, { op: 'move', item: 's1', position: 1 },
      { op: 'move', item: 's3', list: 'user' }, { op: 'remove', item: 's1' },
    ] as CheckOp[]) refused(op, GUGA, 'agent-only')
  })

  test('the person: in user, only queued and done, only on a leaf', () => {
    for (const op of [
      { op: 'add', text: 'x', list: 'user' }, { op: 'add', text: 'x', parent: 's4' }, { op: 'rename', item: 's4', text: 'x' },
      { op: 'move', item: 's4', list: 'agent' }, { op: 'move', item: 's4', position: 1 }, { op: 'remove', item: 's4' },
    ] as CheckOp[]) refused(op, GUGA, 'mark-only')
    refused({ op: 'set', item: 's4', state: 'doing' }, GUGA, 'person-state')
    refused({ op: 'set', item: 's5', state: 'done' }, GUGA, 'group-state')
    assert.equal(applyCheck(raw(), { op: 'set', item: 's4', state: 'done' }, GUGA).item.state, 'done')
    assert.equal(applyCheck(raw(), { op: 'set', item: 's7', state: 'queued' }, GUGA).item.state, 'queued')
  })

  test('an agent: never set in user (leaf or group, even to the state it has); add there takes no state', () => {
    for (const item of ['s4', 's5', 's7']) for (const state of ['queued', 'doing', 'done'] as const) refused({ op: 'set', item, state }, ANA, 'person-only')
    for (const state of ['done', 'queued', 'weird']) {
      refused({ op: 'add', text: 'x', list: 'user', state }, ANA, 'add-state')
      refused({ op: 'add', text: 'x', parent: 's4', state }, ANA, 'add-state')
      assert.equal(applyCheck(raw(), { op: 'add', text: 'x', state }, ANA).item.state, 'queued')
    }
    assert.equal(applyCheck(raw(), { op: 'add', text: 'x', list: 'user' }, ANA).item.state, 'queued')
    assert.equal(applyCheck(raw(), { op: 'rename', item: 's4', text: 'x' }, ANA).item.state, 'queued')
    assert.equal(applyCheck(raw(), { op: 'move', item: 's7', position: 0 }, ANA).item.state, 'done')
    assert.equal(applyCheck(raw(), { op: 'remove', item: 's7' }, ANA).item.id, 's7')
  })

  test('changing lists, by list or by parent alone: only what is queued through and through', () => {
    for (const to of [{ list: 'user' }, { parent: 's4' }] as const) refused({ op: 'move', item: 's1', ...to }, ANA, 'marked-move')
    for (const to of [{ list: 'agent' }, { parent: 's1' }] as const) for (const item of ['s5', 's6', 's7']) refused({ op: 'move', item, ...to }, ANA, 'marked-move')
    const busy = run([{ op: 'add', text: 'k2', parent: 's2' }, { op: 'set', item: 's8', state: 'doing' }], raw())
    refused({ op: 'move', item: 's2', list: 'user' }, ANA, 'marked-move', busy)
    for (const to of [{ list: 'user' }, { parent: 's4' }] as const) {
      const r = applyCheck(raw(), { op: 'move', item: 's2', ...to }, ANA)
      assert.equal(findItem(r.doc, 's3')!.list, 'user')
      assert.deepEqual([stateOf(r.doc, 's2'), stateOf(r.doc, 's3')], ['queued', 'queued'])
    }
    assert.equal(stateOf(applyCheck(raw(), { op: 'move', item: 's4', parent: 's2' }, ANA).doc, 's4'), 'queued')
  })

  test('a group of user that loses its last step is a queued leaf, and so are the groups above it', () => {
    const gone = applyCheck(raw(), { op: 'remove', item: 's6' }, ANA).doc
    assert.deepEqual([stateOf(gone, 's5'), findItem(gone, 's5')!.item.items], ['queued', undefined])
    const nested = normalizeChecklist({ user: [{ id: 's1', text: 'g', items: [{ id: 's2', text: 'h', items: [{ id: 's3', text: 'k', state: 'done' }] }] }] })
    const doc = run([{ op: 'remove', item: 's3' }], nested)
    assert.deepEqual([stateOf(doc, 's1'), stateOf(doc, 's2')], ['queued', 'queued'])
    const out = normalizeChecklist({ user: [{ id: 's1', text: 'g', items: [{ id: 's2', text: 'k' }] }] })
    assert.equal(stateOf(run([{ op: 'move', item: 's2', list: 'agent' }], out), 's1'), 'queued')
  })

  test('a leaf of user keeps its state: nothing goes into a done one, nothing marked goes into a queued one', () => {
    refused({ op: 'add', text: 'x', parent: 's7' }, ANA, 'done-parent')
    refused({ op: 'move', item: 's4', parent: 's7' }, ANA, 'done-parent')
    refused({ op: 'move', item: 's3', parent: 's7' }, ANA, 'done-parent')
    refused({ op: 'move', item: 's7', parent: 's4' }, ANA, 'marked-parent')
    refused({ op: 'move', item: 's5', parent: 's4' }, ANA, 'marked-parent')
  })
})

describe('an agent does not change what a mark of the person means', () => {
  // user: s1 > (s2 > (s3 done, s4 queued), s5 done); s6 done; s7 queued; s8 > s9 queued. agent: s10 queued, s11 > s12 done
  const raw = () => normalizeChecklist({
    agent: [{ id: 's10', text: 'a' }, { id: 's11', text: 'ag', items: [{ id: 's12', text: 'ak', state: 'done' }] }],
    user: [
      { id: 's1', text: 'top', items: [{ id: 's2', text: 'sub', items: [{ id: 's3', text: 'd', state: 'done' }, { id: 's4', text: 'q' }] }, { id: 's5', text: 'e', state: 'done' }] },
      { id: 's6', text: 'f', state: 'done' }, { id: 's7', text: 'x' }, { id: 's8', text: 'g', items: [{ id: 's9', text: 'k' }] },
    ],
  })
  const refused = (op: CheckOp, c: string, doc = raw(), text = /./): void => {
    const before = JSON.stringify(doc)
    assert.throws(() => applyCheck(doc, op, ANA), (e: unknown) => code(c)(e) && text.test((e as Error).message), JSON.stringify(op))
    assert.equal(JSON.stringify(doc), before)
  }
  const stateOf = (doc: ChecklistDoc, id: string): string => findItem(doc, id)!.item.state

  test('rename: refused on a done leaf and on a group holding one, at any level; allowed on what is to do and in agent', () => {
    // s6 a leaf (also to the text it has), s2 holds one directly, s1 of `only` just holds one two levels down
    for (const text of ['new', 'f']) refused({ op: 'rename', item: 's6', text }, 'marked-rename', raw(), /acrescente outro passo, a fazer/)
    refused({ op: 'rename', item: 's2', text: 'new' }, 'marked-rename')
    const only = normalizeChecklist({ user: [{ id: 's1', text: 'a', items: [{ id: 's2', text: 'b', items: [{ id: 's3', text: 'c', state: 'done' }, { id: 's4', text: 'd' }] }] }] })
    refused({ op: 'rename', item: 's1', text: 'new' }, 'marked-rename', only)
    for (const item of ['s4', 's7', 's8', 's11', 's12']) assert.equal(applyCheck(raw(), { op: 'rename', item, text: 'new' }, ANA).item.text, 'new')
  })

  test('move of what holds a done: another parent, into a group, out to the top are refused; the order among siblings is not', () => {
    for (const op of [
      { op: 'move', item: 's3', parent: 's1' }, { op: 'move', item: 's3', parent: 's8' }, { op: 'move', item: 's2', parent: 's8' },
      { op: 'move', item: 's6', parent: 's8' }, { op: 'move', item: 's1', parent: 's8' },
      { op: 'move', item: 's3', parent: null }, { op: 'move', item: 's2', parent: null }, { op: 'move', item: 's3', list: 'user' },
    ] as CheckOp[]) refused(op, 'marked-parent')
    for (const item of ['s1', 's3', 's6']) refused({ op: 'move', item, list: 'agent' }, 'marked-move')
    for (const op of [
      { op: 'move', item: 's3', position: 1 }, { op: 'move', item: 's3', parent: 's2', position: 1 }, { op: 'move', item: 's2', parent: 's1', list: 'user', position: 1 },
      { op: 'move', item: 's1', position: 1 }, { op: 'move', item: 's6', parent: null, position: 0 }, { op: 'move', item: 's6', list: 'user', position: 0 },
    ] as CheckOp[]) assert.ok(applyCheck(raw(), op, ANA).entry, JSON.stringify(op))
    assert.ok(applyCheck(raw(), { op: 'move', item: 's7', parent: 's8' }, ANA).entry)
    assert.ok(applyCheck(raw(), { op: 'move', item: 's12', parent: 's10' }, ANA).entry)
  })

  test('no gesture leaves a group showing as done: remove and move out, one and two levels up', () => {
    const outs = (item: string): CheckOp[] => [
      { op: 'remove', item }, { op: 'move', item, parent: null }, { op: 'move', item, parent: 's8' }, { op: 'move', item, list: 'agent' }, { op: 'move', item, parent: 's10' },
    ]
    // s4 is all that is to do in s2 and, through it, in s1: the message names the deepest.
    for (const op of outs('s4')) refused(op, 'unmarked-done', raw(), /s2 "sub" apareceria como feito/)
    // A whole subgroup to do leaving has the same effect.
    const nested = normalizeChecklist({ agent: [{ id: 's10', text: 'a' }], user: [
      { id: 's1', text: 'top', items: [{ id: 's2', text: 'mid', items: [{ id: 's3', text: 'd', state: 'done' }, { id: 's4', text: 'sub', items: [{ id: 's5', text: 'q' }] }] }, { id: 's6', text: 'e', state: 'done' }] },
      { id: 's8', text: 'g', items: [{ id: 's9', text: 'k' }] },
    ] })
    for (const op of outs('s4')) refused(op, 'unmarked-done', nested, /s2 "mid"/)
    // The emptied group is a leaf to do, so nothing above it is done.
    assert.deepEqual(['s1', 's2', 's4'].map((id) => stateOf(run([{ op: 'remove', item: 's5' }], nested), id)), ['doing', 'doing', 'queued'])
    // An old doing counts as to do.
    const old = normalizeChecklist({ user: [{ id: 's1', text: 'g', items: [{ id: 's2', text: 'd', state: 'done' }, { id: 's3', text: 'o', state: 'doing' }] }] })
    refused({ op: 'remove', item: 's3' }, 'unmarked-done', old)
    // With another step to do there, it may go.
    assert.equal(stateOf(run([{ op: 'add', text: 'n', parent: 's2' }, { op: 'remove', item: 's4' }], raw()), 's2'), 'doing')
  })

  test('taking out a done step or a whole group is allowed, unless a group above would become done; agent is as before', () => {
    assert.equal(stateOf(run([{ op: 'remove', item: 's3' }], raw()), 's2'), 'queued')
    assert.equal(stateOf(run([{ op: 'remove', item: 's5' }], raw()), 's1'), 'doing')
    assert.equal(findItem(run([{ op: 'remove', item: 's1' }], raw()), 's1'), undefined)
    refused({ op: 'remove', item: 's2' }, 'unmarked-done', raw(), /s1 "top"/)
    const done = normalizeChecklist({ user: [{ id: 's1', text: 'g', items: [{ id: 's2', text: 'a', state: 'done' }, { id: 's3', text: 'b', state: 'done' }] }] })
    assert.equal(stateOf(run([{ op: 'remove', item: 's2' }], done), 's1'), 'done') // it already showed done
    const agent = run([{ op: 'add', text: 'n', parent: 's11' }], raw())
    assert.equal(stateOf(run([{ op: 'remove', item: 's13' }], agent), 's11'), 'done')
  })

  test('step by step: a new step under X, a done one moved into X, the new one out: it stops at the move, the marks intact', () => {
    const withNew = run([{ op: 'add', text: 'n', parent: 's7' }], raw()) // s13
    refused({ op: 'move', item: 's6', parent: 's7' }, 'marked-parent', withNew)
    const doc = run([{ op: 'remove', item: 's13' }], withNew)
    assert.deepEqual(['s3', 's5', 's6', 's7'].map((id) => stateOf(doc, id)), ['done', 'done', 'done', 'queued'])
  })
})

describe('an old doing kept in a leaf of user', () => {
  const old = () => normalizeChecklist({ agent: [{ id: 's9', text: 'a' }], user: [{ id: 's1', text: 'g', items: [{ id: 's2', text: 'k', state: 'doing' }, { id: 's3', text: 'q' }] }, { id: 's4', text: 'solo', state: 'doing' }] })
  const kept = (doc: ChecklistDoc, id: string): string => findItem(doc, id)!.item.state

  test('counts and shows as queued, in the view and the group, and the view does not change the document', () => {
    const doc = old()
    const before = JSON.stringify(doc)
    const view = checklistOf(doc)
    assert.deepEqual([view.user[0]!.state, view.user[0]!.items![0]!.state, view.user[1]!.state], ['queued', 'queued', 'queued'])
    view.user[1]!.text = 'changed'
    assert.ok(checklistLines(doc).every((l) => !l.includes('[~]')))
    assert.equal(JSON.stringify(doc), before)
    assert.deepEqual([kept(doc, 's2'), kept(doc, 's4')], ['doing', 'doing'])
  })

  test('a gesture on another step, a rename or a move in the list keeps it; the results show queued', () => {
    const doc = run([{ op: 'rename', item: 's3', text: 'q2' }, { op: 'add', text: 'n', list: 'user' }], old())
    assert.deepEqual([kept(doc, 's2'), kept(doc, 's4')], ['doing', 'doing'])
    for (const op of [{ op: 'rename', item: 's4', text: 'z' }, { op: 'move', item: 's4', position: 0 }] as CheckOp[]) {
      const r = applyCheck(old(), op, ANA)
      assert.deepEqual([r.item.state, kept(r.doc, 's4')], ['queued', 'doing'])
    }
    assert.equal(applyCheck(old(), { op: 'remove', item: 's4' }, ANA).item.state, 'queued')
  })

  test('the person marks it done; changing lists or becoming a group and back leaves it queued', () => {
    const r = applyCheck(old(), { op: 'set', item: 's4', state: 'done' }, GUGA)
    assert.deepEqual([r.item.state, r.entry!.from], ['done', 's4: queued'])
    const moved = run([{ op: 'move', item: 's1', parent: 's9' }], old())
    assert.deepEqual(['s1', 's2', 's3'].map((id) => kept(moved, id)), ['queued', 'queued', 'queued'])
    const group = run([{ op: 'add', text: 'n', parent: 's4' }], old())
    assert.equal(kept(group, 's4'), 'queued')
    assert.equal(kept(run([{ op: 'remove', item: 's10' }], group), 's4'), 'queued')
    assert.equal(kept(run([{ op: 'move', item: 's4', parent: 's3' }], old()), 's3'), 'queued')
  })
})
