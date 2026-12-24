// How what the issue uses ends (extensions/issues/used-rules.ts): the owner says it, the milestone asks back, closing waits for it.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { addDeliverables, applyItem, deliver, passCheck, returnDeliverable } from '../../extensions/issues/item-rules.ts'
import { applyOutline } from '../../extensions/issues/outline-rules.ts'
import { derivePlan } from '../../extensions/issues/plan-walk.ts'
import { IssueError, noticesOf, openWork, openWorkLines } from '../../extensions/issues/rules.ts'
import { emptyItems, ItemsDoc, readArgs, readStored, type ArgsOf } from '../../extensions/issues/schema.ts'
import { applyUsed, closeUsed, endedMilestones, endedWords, endUsed, NO_AGENT_LEFT, USED_LIMITS } from '../../extensions/issues/used-rules.ts'

const ANA = { by: 'a1', byName: 'ana', at: '2026-12-12T10:00:00.000Z' }
const BIA = { by: 'b1', byName: 'bia', at: '2026-12-12T11:00:00.000Z' }
const GUGA = { by: 'user', byName: 'Guga', at: '2026-12-12T12:00:00.000Z' }
const LATER = { ...ANA, at: '2026-12-12T13:00:00.000Z' }
const ISSUE = { number: 7, owner: 'a1', ownerName: 'ana' }
type Args = Omit<ArgsOf<'resource'>, 'issue'>
const code = (c: string, ...words: RegExp[]) => (e: unknown): boolean => {
  assert.ok(e instanceof IssueError, String(e))
  assert.equal(e.code, c, e.message)
  for (const w of words) assert.match(e.message, w)
  return true
}
const run = (doc: ItemsDoc, args: Args, stamp = LATER) => {
  const was = JSON.stringify(doc)
  try { return applyUsed(doc, args, stamp, ISSUE) } finally { assert.equal(JSON.stringify(doc), was, 'the given document is untouched') }
}
const FOLDER = { what: 'pasta', kind: 'folder', where: 'C:/t', until: 'p2' }
const SERVER = { what: 'servidor', kind: 'process', where: 'localhost:4100', undo: 'parar', until: 'p1' }
/** p1 with p2 and p3 to do; u4 a folder for p2, u5 a process for p1. */
const doc = (): ItemsDoc => applyUsed(applyOutline(emptyItems(ANA), { outline: 'M\n  a\n  b' }, ANA).doc, { add: [FOLDER, SERVER] }, ANA, ISSUE).doc
const states = (d: ItemsDoc): string[] => d.used.map((u) => u.state)

describe('the owner says how it ended', () => {
  test('clean: what it undid itself; a folder is refused and nothing of the call stays', () => {
    const r = run(doc(), { ids: ['u5'], state: 'clean' })
    const { state, endedAt, endedBy, endedByName } = r.doc.used[1]!
    assert.deepEqual([state, endedAt, endedBy, endedByName], ['clean', LATER.at, 'a1', 'ana'])
    assert.deepEqual(r.entries.map((e) => [e.act, e.text]), [['end-used', 'limpou u5 "servidor"']])
    readStored(ItemsDoc, JSON.parse(JSON.stringify(r.doc)), 'items.json')
    assert.throws(() => run(doc(), { ids: ['u5', 'u4'], state: 'clean' }), code('bad-state', /u4 "pasta"/, /issues_clean/))
    assert.throws(() => run(r.doc, { ids: ['u5'], state: 'clean' }), code('settled'))
  })
  test('left: any kind, always with the reason; in-use brings it back without the marks of the end', () => {
    for (const left of [undefined, '  ']) assert.throws(() => run(doc(), { ids: ['u4'], state: 'left', left }), code('empty-text', /left/))
    const r = run(doc(), { ids: ['u4', 'u5'], state: 'left', left: 'travada\npor outro' })
    assert.deepEqual([states(r.doc), r.doc.used[0]!.left, r.entries.length], [['left', 'left'], 'travada\npor outro', 1])
    assert.match(r.entries[0]!.text, /deixou na máquina u4 "pasta": travada por outro; deixou na máquina u5/)
    const back = run(r.doc, { ids: ['u4'], state: 'in-use' })
    assert.deepEqual(back.doc.used[0], { ...doc().used[0]!, updated: LATER.at })
    assert.match(back.entries[0]!.text, /^voltou a contar como em uso u4/)
    assert.equal(run(back.doc, { ids: ['u4'], state: 'in-use' }).entries.length, 0, 'already in use: nothing')
  })
  test('nothing comes back from clean or kept, nor to a place linked again meanwhile', () => {
    const ended = endUsed(doc(), LATER, [{ id: 'u4', state: 'kept', file: 'a.zip' }, { id: 'u5', state: 'clean' }]).doc
    for (const id of ['u4', 'u5']) assert.throws(() => run(ended, { ids: [id], state: 'in-use' }), code('settled', /não volta/))
    const left = run(doc(), { ids: ['u4'], state: 'left', left: 'x' }).doc
    const again = run(left, { add: { ...FOLDER, where: 'C:/T' } }).doc
    assert.throws(() => run(again, { ids: ['u4'], state: 'in-use' }), code('already-used', /u6/))
  })
  test('coming back counts for the limit and takes in what the folder covers', () => {
    const left = run(doc(), { ids: ['u4'], state: 'left', left: 'x' }).doc
    const inside = run(left, { add: { ...FOLDER, kind: 'file', where: 'C:/t/a' } }).doc
    assert.deepEqual(run(inside, { ids: ['u4'], state: 'in-use' }).tookIn.map((t) => t.id), ['u6'])
    const full = run(left, { add: Array.from({ length: USED_LIMITS.inUse - 1 }, (_, i) => ({ ...FOLDER, where: `C:/x/${i}` })) }).doc
    assert.throws(() => run(full, { ids: ['u4'], state: 'in-use' }), code('too-many'))
  })
  test('alone with ids, and only by the owner', () => {
    for (const args of [{ ids: ['u5'], state: 'clean', what: 'x' }, { ids: ['u5'], state: 'clean', remove: true }, { ids: ['u5'], state: 'clean', left: 'x' }, { ids: ['u5'], left: 'x' }, { add: FOLDER, state: 'left', left: 'x' }, { state: 'clean' }] as Args[]) {
      assert.throws(() => run(doc(), args), code('bad-arg'), JSON.stringify(args))
    }
    for (const who of [BIA, GUGA]) assert.throws(() => run(doc(), { ids: ['u5'], state: 'clean' }, who), code('not-owner'))
    assert.throws(() => readArgs('resource', { issue: 1, ids: ['u5'], state: 'kept' }), code('bad-arg'))
  })
})

test('endUsed: one write, one entry naming each; what already ended or is not there is skipped', () => {
  const r = endUsed(doc(), LATER, [{ id: 'u4', state: 'kept', file: 'a.zip' }, { id: 'u5', state: 'left', left: 'preso' }, { id: 'u5', state: 'clean' }, { id: 'u9', state: 'clean' }])
  assert.deepEqual([states(r.doc), r.doc.used[0]!.file, r.doc.rev, r.entries.length], [['kept', 'left'], 'a.zip', doc().rev + 1, 1])
  assert.equal(r.entries[0]!.text, 'guardou na issue u4 "pasta" (anexo a.zip); deixou na máquina u5 "servidor": preso')
  const again = endUsed(r.doc, LATER, [{ id: 'u4', state: 'clean' }])
  assert.deepEqual([again.doc === r.doc, again.entries], [true, []])
})

describe('the milestone asks back', () => {
  const ended = (a: ItemsDoc, b: ItemsDoc) => endedMilestones(a, b).map((m) => [m.id, m.how, m.used.map((u) => u.id)])
  test('done by its own state, and the group by its last child', () => {
    const one = applyItem(doc(), { ids: ['p2'], state: 'done' }, ANA).doc
    assert.deepEqual(ended(doc(), one), [['p2', 'done', ['u4']]])
    const all = applyItem(one, { ids: ['p3'], state: 'done' }, ANA).doc
    assert.deepEqual(ended(one, all), [['p1', 'done', ['u5']]], 'p2 already had ended')
    assert.deepEqual(ended(one, applyItem(one, { ids: ['p3'], state: 'parked' }, ANA).doc), [['p1', 'done', ['u5']]], 'parking the last one left')
    assert.deepEqual(ended(one, applyItem(one, { ids: ['p3'], remove: true }, ANA).doc), [['p1', 'done', ['u5']]], 'removing the last one left')
  })
  test('out of the plan; another state, or nothing in use for it, says nothing', () => {
    assert.deepEqual(ended(doc(), applyItem(doc(), { ids: ['p2'], remove: true }, ANA).doc), [['p2', 'gone', ['u4']]])
    assert.deepEqual(ended(doc(), applyItem(doc(), { ids: ['p2'], state: 'doing' }, ANA).doc), [])
    const left = run(doc(), { ids: ['u4'], state: 'left', left: 'x' }).doc
    assert.deepEqual(ended(left, applyItem(left, { ids: ['p2'], state: 'done' }, ANA).doc), [])
  })
  test('a delivery that finishes the rework ends it too', () => {
    // d1 with the check c2; the return takes its mark off and makes the rework p3, which u4 serves until.
    const pass = (d: ItemsDoc): ItemsDoc => passCheck(d, { check: 'c2' }, ANA).doc
    const first = deliver(pass(addDeliverables(emptyItems(ANA), [{ text: 'PDF', passlist: ['abrir'] }], ANA).doc), { item: 'd1' }, ANA).doc
    const back = returnDeliverable(first, { item: 'd1', note: 'x' }, GUGA, 'user').doc
    const using = pass(run(back, { add: { ...FOLDER, until: 'p3' } }).doc)
    assert.deepEqual(ended(using, deliver(using, { item: 'd1' }, ANA).doc), [['p3', 'done', ['u4']]])
  })
  test('the words name the milestone, the entries and the gesture of each kind', () => {
    const before = run(doc(), { add: { ...SERVER, where: 'x', until: 'p2' } }).doc
    const words = endedWords(endedMilestones(before, applyItem(before, { ids: ['p2'], state: 'done' }, ANA).doc))!
    for (const w of [/o marco p2 "a" terminou/, /u4 "pasta" \(pasta, C:\/t\); u6 "servidor" \(process, x\)/, /issues_clean/, /state clean/, /state left/, /outro until/]) assert.match(words, w)
    assert.equal(endedWords([]), undefined)
  })
  test('the notice goes to the owner, never to who did it nor to nobody', () => {
    const { entries } = applyItem(doc(), { ids: ['p2'], state: 'done' }, BIA)
    const facts = { allApproved: false, planLeft: 1, ended: 'o marco p2' }
    const issue = { number: 7, title: 'T', to: 'user' }
    assert.deepEqual(noticesOf({ ...issue, owner: 'a1' }, entries, facts).map((n) => n.slot), ['a1'])
    for (const owner of ['b1', 'user']) assert.deepEqual(noticesOf({ ...issue, owner }, entries, facts), [])
    assert.deepEqual(noticesOf(issue, entries, facts), [])
  })
})

describe('closing', () => {
  test('refused to everybody while an agent can clean, and each one hears what to do', () => {
    assert.throws(() => closeUsed(doc(), ISSUE, ANA, true), code('in-use', /2 coisas em uso/, /u4 "pasta"/, /u5 "servidor"/, /issues_clean/))
    for (const who of [BIA, GUGA]) assert.throws(() => closeUsed(doc(), ISSUE, who, true), code('in-use', /Quem limpa é o dono, ana/))
    assert.throws(() => closeUsed(doc(), { number: 7 }, BIA, false), code('in-use', /sem dono/, /fique com ela/))
    assert.throws(() => closeUsed(doc(), ISSUE, BIA, false), code('in-use', /ana, não existe mais/))
    const many = run(doc(), { add: Array.from({ length: 8 }, (_, i) => ({ ...FOLDER, where: `C:/x/${i}` })) }).doc
    assert.throws(() => closeUsed(many, ISSUE, ANA, true), code('in-use', /10 coisas/, /e mais 5/))
  })
  test('the person closes when no agent is left, and what was in use is left behind', () => {
    const r = closeUsed(doc(), ISSUE, GUGA, false)!
    assert.deepEqual(r.doc.used.map((u) => [u.state, u.left, u.endedBy]), [['left', NO_AGENT_LEFT, 'user'], ['left', NO_AGENT_LEFT, 'user']])
    assert.deepEqual(openWorkLines(openWork(r.doc, derivePlan(r.doc.plan))).at(-1), '2 coisas deixadas na máquina: u4 "pasta", u5 "servidor"')
  })
  test('what ended never blocks', () => {
    const d = endUsed(run(doc(), { add: { ...SERVER, where: 'y' } }).doc, ANA, [{ id: 'u4', state: 'kept' }, { id: 'u5', state: 'clean' }, { id: 'u6', state: 'left', left: 'x' }]).doc
    assert.equal(closeUsed(d, ISSUE, ANA, true), undefined)
  })
})
