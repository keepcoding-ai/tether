// The issue's own rules (extensions/issues/rules.ts): references, ids, the acts on the issue, stage, what waits for the person,
// the summary, what stays open at closing and who is told of what.
import { before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { applyItem, approve, askQuestion, deliver, passCheck, resolveQuestion, returnDeliverable } from '../../extensions/issues/item-rules.ts'
import { applyOutline } from '../../extensions/issues/outline-rules.ts'
import { whenWords } from '../../extensions/issues/hold-view.ts'
import { derivePlan, milestoneCounts } from '../../extensions/issues/plan-walk.ts'
import {
  approvalFacts, closeIssue, IssueError, issueUrl, LIMITS, markStarted, newIssueId, startedOf,noticesOf, openIssue, openWork, openWorkLines, parseIssueRef, pauseIssue, reopenIssue, resumeIssue, setChannel, setDesk, setIssue, shownDeliverable, stageOf, summaryOf, withYouOf,
} from '../../extensions/issues/rules.ts'
import { emptyItems, Summary, type Issue, type ItemsDoc } from '../../extensions/issues/schema.ts'
import { blocking, planOf } from './issues-hold-fixture.ts'

const ANA = { by: 'a1', byName: 'ana', at: '2026-12-12T10:00:00.000Z' }
const BIA = { by: 'b1', byName: 'bia', at: '2026-12-12T10:30:00.000Z' }
const GUGA = { by: 'user', byName: 'Guga', at: '2026-12-12T11:00:00.000Z' }
const PERSON = { id: 'user', name: 'Guga' }
const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))

const issue = (over: Partial<Issue> = {}): Issue => ({ ...openIssue({ id: 'i_ab12cd3', number: 12, title: 'Deploy', person: PERSON }, ANA).issue, ...over })
const planned = (outline: string): ItemsDoc => planOf(emptyItems(ANA), outline, ANA)
const stage = (doc: ItemsDoc, i: Issue = issue()): string => stageOf(i, doc, derivePlan(doc.plan))
/** Passes every check of the deliverable `id` and delivers it. */
const give = (doc: ItemsDoc, id: string, stamp = ANA) => deliver(doc.deliverables.find((d) => d.id === id)!.passlist.reduce((now, c) => passCheck(now, { check: c.id }, stamp).doc, doc), { item: id }, stamp)
/** A new deliverable with one check, delivered. */
const deliverNew = (doc: ItemsDoc, text: string, stamp = ANA) => {
  const made = applyItem(doc, { add: { section: 'deliverables', text, passlist: ['abra'] } }, stamp).doc
  return give(made, made.deliverables.at(-1)!.id, stamp)
}

describe('who made the last change', () => {
  const who = (i: Issue): [string | undefined, string | undefined, string] => [i.updatedBy, i.updatedByName, i.updated]
  test('close, reopen, suspend, resume, channel and desk record the one who did it, person or agent', () => {
    const names = (id: string): string => id
    for (const by of [GUGA, BIA]) {
      const mine = [by.by, by.byName, by.at] as [string, string, string]
      const closed = closeIssue(issue(), undefined, by).issue
      assert.deepEqual(who(closed), mine)
      assert.deepEqual(who(reopenIssue(closed, undefined, by).issue), mine)
      const paused = pauseIssue(issue(), 'suspended', { reason: 'espera' }, by).issue
      assert.deepEqual(who(paused), mine)
      assert.deepEqual(who(resumeIssue(paused, undefined, by).issue), mine)
      assert.deepEqual(who(setChannel(issue(), 'c1', names, by).issue), mine)
      assert.deepEqual(who(setDesk(issue(), 'd1', names, by).issue), mine)
      assert.deepEqual(who(setIssue(issue(), { title: 'Outro' }, by).issue), mine)
    }
  })
})

describe('when the issue was tied to its channel', () => {
  const names = (id: string): string => id
  test('born in a channel, tied or moved: dated then; untied: gone; another act leaves it; the summary carries it', () => {
    assert.equal(issue().channelAt, undefined)
    const born = openIssue({ id: 'i_ab12cd3', number: 12, title: 'Deploy', person: PERSON, channel: 'c1' }, ANA).issue
    assert.equal(born.channelAt, ANA.at)
    const tied = setChannel(issue(), 'c1', names, BIA).issue
    assert.equal(tied.channelAt, BIA.at)
    const moved = setChannel(tied, 'c2', names, GUGA).issue
    assert.equal(moved.channelAt, GUGA.at)
    assert.equal(setIssue(moved, { title: 'Outro' }, BIA).issue.channelAt, GUGA.at)
    assert.equal(reopenIssue(closeIssue(moved, undefined, BIA).issue, undefined, BIA).issue.channelAt, GUGA.at)
    assert.equal('channelAt' in setChannel(moved, undefined, names, BIA).issue, false)
    const doc = emptyItems(ANA)
    assert.equal(summaryOf(moved, doc, derivePlan(doc.plan)).channelAt, GUGA.at)
    const old = summaryOf(issue({ channel: 'c1' }), doc, derivePlan(doc.plan))
    assert.equal('channelAt' in old, false, 'tied before the field: whoever reads counts from `created`')
  })
})

describe('who changed an item last', () => {
  test('a change leaves the author and records who changed it: the person in questions and deliverables, another agent in the plan', () => {
    let doc = askQuestion(planned('a'), { question: 'q?' }, BIA).doc
    doc = deliverNew(doc, 'PDF', BIA).doc
    const q = resolveQuestion(doc, { item: doc.questions[0]!.id, answer: 'sim' }, GUGA).doc.questions[0]!
    assert.deepEqual([q.by, q.updatedBy, q.updatedByName], ['b1', 'user', 'Guga'])
    const p = applyItem(doc, { ids: [doc.plan[0]!.id], state: 'parked' }, BIA).doc.plan[0]!
    assert.deepEqual([p.by, p.updatedBy, p.updatedByName], ['a1', 'b1', 'bia'])
    const d = approve(doc, { items: [doc.deliverables[0]!.id] }, GUGA, 'user').doc.deliverables[0]!
    assert.deepEqual([d.by, d.updatedBy, d.updatedByName], ['b1', 'user', 'Guga'])
    assert.deepEqual([doc.questions[0]!.updatedBy, doc.plan[0]!.updatedBy], ['b1', 'a1'])
  })
})

describe('references and ids', () => {
  test('every form is read', () => {
    assert.deepEqual(parseIssueRef('i_ab12cd3'), { id: 'i_ab12cd3' })
    for (const form of ['12', 12, '#12', 'issue#12', ' Issue#12 ']) assert.deepEqual(parseIssueRef(form), { number: 12 })
    assert.deepEqual(parseIssueRef('tether://issue/i_ab12cd3'), { id: 'i_ab12cd3' })
    assert.deepEqual(parseIssueRef('tether://issue/i_ab12cd3?pad=desk&item=p3&front=1'), { id: 'i_ab12cd3', item: 'p3' })
    assert.deepEqual(parseIssueRef(issueUrl('i_ab12cd3', 'd2')), { id: 'i_ab12cd3', item: 'd2' })
    assert.deepEqual(parseIssueRef(issueUrl('i_ab12cd3')), { id: 'i_ab12cd3' })
  })

  test('what is not a reference is refused, showing it and the forms', () => {
    for (const bad of ['', '0', '-1', '1.5', 'issue12', 'i_AB12CD3', 'i_short', 'canal#7', 'tether://channel/c1', 'tether://issue/../x', 'tether://issue/i_ab12cd3?item=z9']) {
      assert.throws(() => parseIssueRef(bad), code('bad-ref', /issue#12.*tether:\/\/issue/), bad)
    }
    assert.throws(() => parseIssueRef('canal#7'), /"canal#7"/)
  })

  test('an id is i_ and 7 base36 characters, however short the chunks of the random source', () => {
    const chunks = ['AB-', '12', 'cd3z']
    assert.equal(newIssueId(() => chunks.shift()!), 'i_ab12cd3')
    assert.throws(() => newIssueId(() => ''), /random/)
  })
})

describe('the issue itself', () => {
  test('opened by an agent it is the agent\'s and for the person; by the person, nobody\'s', () => {
    const a = openIssue({ id: 'i_ab12cd3', number: 1, title: '  Um\n título ', person: PERSON, tags: ['x', ' x', 'y'] }, ANA)
    assert.equal(a.issue.title, 'Um título')
    assert.deepEqual([a.issue.owner, a.issue.ownerName, a.issue.to, a.issue.toName], ['a1', 'ana', 'user', 'Guga'])
    assert.deepEqual(a.issue.tags, ['x', 'y'])
    assert.deepEqual(a.entries.map((e) => e.act), ['create'])
    assert.equal(openIssue({ id: 'i_ab12cd3', number: 1, title: 'x', person: PERSON }, GUGA).issue.owner, undefined)
    const given = openIssue({ id: 'i_ab12cd3', number: 1, title: 'x', person: PERSON, owner: { id: 'b1', name: 'bia' } }, GUGA)
    assert.deepEqual(given.entries.map((e) => e.act), ['create', 'owner'])
    assert.throws(() => openIssue({ id: 'i_ab12cd3', number: 1, title: ' ', person: PERSON }, ANA), code('empty-text'))
    assert.throws(() => openIssue({ id: 'i_ab12cd3', number: 1, title: 'x'.repeat(LIMITS.title + 1), person: PERSON }, ANA), code('long-text', /201.*200/))
  })

  test('set changes only what differs; nothing different gives the same issue back', () => {
    const i = issue({ tags: ['a'] })
    const same = setIssue(i, { title: 'Deploy', owner: { id: 'a1', name: 'ana' }, to: PERSON, tags: ['a'] }, BIA)
    assert.equal(same.issue, i)
    assert.deepEqual(same.entries, [])
    assert.deepEqual(setIssue(issue({ owner: undefined }), { owner: null }, BIA).entries, [])
    const r = setIssue(i, { title: 'Novo', owner: null, to: { id: 'b1', name: 'bia' }, tags: [], description: true }, BIA)
    assert.deepEqual([r.issue.title, 'owner' in r.issue, r.issue.to, r.issue.tags, r.issue.updated], ['Novo', false, 'b1', [], BIA.at])
    assert.equal(r.entries.length, 5)
  })

  test('close and reopen; the wrong one names who closed it and the verb that fits', () => {
    const closed = closeIssue(issue(), 'entregue', GUGA)
    assert.deepEqual([closed.issue.closedAt, closed.issue.closedBy], [GUGA.at, 'user'])
    assert.equal(closed.entries[0]!.text, 'fechou a issue: entregue')
    assert.throws(() => closeIssue(closed.issue, undefined, ANA), code('bad-state', /Guga.*`reopen`/))
    const open = reopenIssue(closed.issue, undefined, ANA)
    assert.deepEqual(['closedAt' in open.issue, 'closedBy' in open.issue, 'closedByName' in open.issue], [false, false, false])
    assert.throws(() => reopenIssue(open.issue, undefined, ANA), code('bad-state', /`close`/))
  })
})

describe('stage', () => {
  /** A plan plus deliverables in the given states (`planned` is added with applyItem, the others are walked to from there). */
  const make = (outline: string, ...states: Array<'planned' | 'delivered' | 'approved' | 'returned' | 'parked'>): ItemsDoc => {
    let doc = outline === '' ? emptyItems(ANA) : planned(outline)
    for (const [i, state] of states.entries()) {
      doc = applyItem(doc, { add: { section: 'deliverables', text: `D${i}`, passlist: ['abra'] } }, ANA).doc
      const id = doc.deliverables[doc.deliverables.length - 1]!.id
      if (state === 'parked') doc = applyItem(doc, { ids: [id], state: 'parked' }, ANA).doc
      if (state !== 'planned' && state !== 'parked') doc = give(doc, id).doc
      if (state === 'approved') doc = approve(doc, { items: [id] }, GUGA, 'user').doc
      if (state === 'returned') doc = returnDeliverable(doc, { item: id }, GUGA, 'user').doc
    }
    return doc
  }
  test('planning: nothing, only planned, only parked', () => {
    assert.equal(stage(emptyItems(ANA)), 'planning')
    assert.equal(stage(planned('a\n- b')), 'planning')
    assert.equal(stage(planned('- M\n  a\n  b')), 'planning')
    assert.equal(stage(make('', 'planned', 'parked')), 'planning')
    assert.equal(stage(make('', 'parked')), 'planning', 'a parked deliverable is ignored')
  })
  test('impeded: it started and nobody is working on it, whatever the reason', () => {
    assert.equal(stage(planned('x a\nb')), 'impeded', 'done and others planned, none doing')
    assert.equal(stage(planned('x a\nx b')), 'impeded', 'all steps done and no deliverable')
    assert.equal(stage(planned('! a')), 'impeded', 'a blocked step alone, no question')
    assert.equal(stage(planned('x a\n! b\nc')), 'impeded')
    assert.equal(stage(planned('- M\n  > a\n  x b')), 'impeded', 'what is inside a parked branch is not going on, but it was started')
  })
  test('the record says whether it started, before any item: started and stopped with nothing registered; taken back to planning', () => {
    const at = (started: string | false): Issue => issue({ started })
    assert.equal(stage(planned('a'), at(ANA.at)), 'impeded', 'no item shows the start any more')
    assert.equal(stage(emptyItems(ANA), at(ANA.at)), 'impeded')
    assert.equal(stage(planned('x a\nb'), at(false)), 'planning', 'taken back')
    assert.equal(stage(planned('x a\n> b'), at(false)), 'doing', 'somebody is working')
    assert.equal(stage(make('', 'returned'), at(ANA.at)), 'doing')
    assert.equal(stage(planned('a'), { ...at(ANA.at), pause: pauseIssue(issue(), 'suspended', {}, GUGA).issue.pause }), 'impeded', 'suspended after it started')
    assert.equal(stage(planned('x a'), { ...at(false), pause: pauseIssue(issue(), 'suspended', {}, GUGA).issue.pause }), 'planning', 'suspended and never started')
  })
  test('doing: a live leaf is doing', () => {
    assert.equal(stage(planned('M\n  x a\n  > b')), 'doing')
    assert.equal(stage(planned('x a\n! b\n> c')), 'doing')
    assert.equal(stage(planned('> a')), 'doing')
  })
  test('an open question works for nobody: planning before the start (it waits for the person all the same), impeded after it', () => {
    const asked = (outline: string): ItemsDoc => askQuestion(outline === '' ? emptyItems(ANA) : planned(outline), { question: 'q?' }, ANA).doc
    assert.equal(stage(asked('')), 'planning')
    assert.equal(withYouOf(issue(), asked('')), 1)
    assert.equal(stage(asked('a')), 'planning')
    assert.equal(stage(asked('! a')), 'impeded', 'blocked plus an open question')
    assert.equal(stage(asked('x a\nb')), 'impeded')
    assert.equal(stage(asked('> a')), 'doing', 'somebody is working meanwhile')
  })
  test('presenting: every deliverable is delivered or approved and nothing is pending', () => {
    assert.equal(stage(make('', 'delivered')), 'presenting')
    assert.equal(stage(make('x a', 'delivered')), 'presenting')
    assert.equal(stage(make('', 'approved', 'delivered')), 'presenting', 'some approved, the rest delivered')
    assert.equal(stage(make('', 'approved')), 'presenting', 'all approved, only the closing is missing')
    assert.equal(stage(make('', 'approved', 'approved')), 'presenting')
    assert.equal(stage(make('- a', 'delivered')), 'presenting', 'a parked step is not pending')
    assert.equal(stage(make('', 'delivered', 'parked')), 'presenting', 'a parked deliverable is ignored')
    assert.equal(stage(askQuestion(make('', 'delivered'), { question: 'q?' }, ANA).doc), 'presenting', 'an open question does not take it out')
  })
  test('impeded: delivered or approved in part, or with a step still to do', () => {
    assert.equal(stage(make('a', 'delivered')), 'impeded', 'a plan step to do')
    assert.equal(stage(make('! a', 'delivered')), 'impeded', 'a blocked step, no question')
    assert.equal(stage(make('', 'delivered', 'planned')), 'impeded', 'a deliverable still planned')
    assert.equal(stage(make('', 'approved', 'planned')), 'impeded')
    assert.equal(stage(make('a', 'approved')), 'impeded', 'all approved, a step planned')
  })
  test('doing: a plan step doing beats a delivered deliverable; a returned deliverable is doing', () => {
    assert.equal(stage(make('> a', 'delivered')), 'doing')
    assert.equal(stage(make('', 'delivered', 'returned')), 'doing')
    assert.equal(stage(make('', 'returned')), 'doing')
  })
  test('a returned deliverable is doing with nothing else moving: its rework parked', () => {
    let doc = deliverNew(emptyItems(ANA), 'PDF').doc
    doc = returnDeliverable(doc, { item: 'd1' }, GUGA, 'user').doc
    doc = applyItem(doc, { ids: ['p3'], state: 'parked' }, ANA).doc
    assert.equal(derivePlan(doc.plan).counts.doing, 0)
    assert.equal(stage(doc), 'doing')
    assert.equal(stage(applyItem(doc, { ids: ['d1'], state: 'parked' }, ANA).doc), 'impeded', 'given up on, after it started')
  })
  test('real cases: issue#20 rev 10, issue#20 rev 6 and 7 and issue#30 and issue#32 rev 1', () => {
    assert.equal(stage(make('x a\nx b\nc\nd', 'planned', 'planned')), 'impeded', 'issue#20 rev 10: steps done, others planned, none doing, deliverables planned')
    assert.equal(stage(make('! a\nb\nc', 'planned', 'planned')), 'impeded', 'issue#20 rev 6 and 7: one blocked, the rest planned, deliverables planned')
    assert.equal(stage(planned('! a\nb\nc')), 'impeded', 'issue#30 and issue#32 rev 1: one blocked step, no deliverable')
  })
  test('a paused issue is never doing; presenting and closed do not change', () => {
    const paused = (kind: 'suspended' | 'hibernated'): Issue => pauseIssue(issue(), kind, {}, GUGA).issue
    assert.equal(stage(planned('> a'), paused('suspended')), 'impeded', 'paused + a leaf doing')
    assert.equal(stage(askQuestion(emptyItems(ANA), { question: 'q?' }, ANA).doc, paused('hibernated')), 'planning', 'hibernated + an open question')
    assert.equal(stage(make('', 'returned'), paused('suspended')), 'impeded', 'paused + returned')
    assert.equal(stage(make('', 'delivered'), paused('suspended')), 'presenting', 'paused + all delivered')
    assert.equal(stage(planned('> a'), { ...issue({ closedAt: ANA.at }), pause: paused('suspended').pause }), 'closed')
    const back = resumeIssue(paused('suspended'), undefined, GUGA).issue
    assert.equal(stage(planned('> a'), back), 'doing', 'resumed')
  })
  test('real case Transition#3: suspended, 14 steps done, 3 planned, 2 deliverables planned', () => {
    const outline = `${Array.from({ length: 14 }, (_, i) => `x s${i}`).join('\n')}\na\nb\nc`
    assert.equal(stage(make(outline, 'planned', 'planned'), pauseIssue(issue(), 'suspended', {}, GUGA).issue), 'impeded')
  })
  test('closed beats everything; reopening goes back to what the items say', () => {
    const doc = planned('> a')
    const closed = closeIssue(issue(), undefined, ANA).issue
    assert.equal(stage(doc, closed), 'closed')
    assert.equal(stage(doc, reopenIssue(closed, undefined, ANA).issue), 'doing')
  })
})

describe('what is computed', () => {
  const doc = ((): ItemsDoc => {
    let d = askQuestion(emptyItems(ANA), { question: 'Qual?' }, ANA).doc // q1
    d = askQuestion(d, { question: 'Quando?' }, ANA).doc // q2
    d = resolveQuestion(d, { item: 'q1' }, GUGA).doc
    d = deliverNew(d, 'PDF').doc // d3 (c4)
    d = applyItem(d, { add: { section: 'deliverables', text: 'Deck' } }, ANA).doc // d5
    d = applyItem(d, { add: { section: 'deliverables', text: 'Velho' } }, ANA).doc // d6
    d = applyItem(d, { ids: ['d6'], state: 'parked' }, ANA).doc
    return applyOutline(d, { outline: 'M\n  x a\n  > b\n  > c\n- d' }, BIA).doc // p7 to p11
  })()

  test('withYou: open questions, and deliveries only when the issue is for the person; closed or resting is zero', () => {
    assert.equal(withYouOf(issue(), doc), 2)
    assert.equal(withYouOf(issue({ to: 'b1' }), doc), 1)
    assert.equal(withYouOf(issue({ closedAt: ANA.at }), doc), 0)
    assert.equal(withYouOf(issue({ pause: { kind: 'suspended', by: 'a1', byName: 'ana', at: ANA.at, seen: true } }), doc), 0)
    assert.equal(withYouOf(issue({ pause: { kind: 'hibernated', by: 'a1', byName: 'ana', at: ANA.at, seen: true } }), doc), 0)
    assert.equal(withYouOf(issue({ pause: { kind: 'suspended', by: 'a1', byName: 'ana', at: ANA.at } }), doc), 1, 'an agent pause the person has not seen waits for her')
  })

  test('the summary carries counts, the first leaf being done and the first open question, and fits its schema', () => {
    const s = summaryOf(issue({ channel: 'c1' }), doc, derivePlan(doc.plan))
    assert.deepEqual(Summary.strict().parse(s), s)
    assert.deepEqual(s.counts, { planned: 0, doing: 2, blocked: 0, done: 1, parked: 1 })
    assert.deepEqual([s.withYou, s.questions, s.delivered, s.approved, s.deliverables, s.now, s.question, s.stage], [2, 1, 1, 0, 2, 'b', 'Quando?', 'doing'])
    assert.equal(s.updated, BIA.at, 'the later of the issue and its items')
  })

  test('milestones: the first level not parked, by state; absent when no first-level item has steps', () => {
    const of = (outline: string) => {
      const d = planned(outline)
      const s = summaryOf(issue(), d, derivePlan(d.plan))
      assert.deepEqual(Summary.strict().parse(s), s)
      assert.deepEqual(milestoneCounts(derivePlan(d.plan)), s.milestones)
      return s.milestones
    }
    assert.equal(of('x a\nb'), undefined)
    assert.equal('milestones' in summaryOf(issue(), emptyItems(ANA), derivePlan([])), false)
    assert.deepEqual(of('A\n  x a\n  b\nB\n  ! c\nC\n  . d\nD\n  - e\n- E\n  f'), { done: 0, doing: 1, blocked: 1, all: 3 }, 'parked milestones are left out')
    assert.deepEqual(of('A\n  x a\nB\n  x b\nx c'), { done: 3, doing: 0, blocked: 0, all: 3 }, 'all done, a first-level leaf included')
  })

  test('summary updatedBy: the newer of the issue and its items file; unknown when old files lack it', () => {
    const d = emptyItems(ANA)
    const base = issue()
    const view = derivePlan(d.plan)
    const iss = { ...base, updated: '2026-12-10T10:00:00Z', updatedBy: 'u1', updatedByName: 'Gu' }
    const old = { ...d, updated: '2026-12-10T09:00:00Z', updatedBy: 'a1', updatedByName: 'ana' }
    const a = summaryOf(iss, old, view)
    assert.deepEqual([a.updatedBy, a.updatedByName], ['u1', 'Gu'], 'issue-only change: the issue stamp')
    const b = summaryOf(iss, { ...old, updated: '2026-12-10T11:00:00Z' }, view)
    assert.deepEqual([b.updatedBy, b.updatedByName], ['a1', 'ana'], 'the items file is newer')
    const { updatedBy: _a, updatedByName: _b, ...bare } = iss
    const { updatedBy: _c, updatedByName: _d, ...oldBare } = old
    assert.equal('updatedBy' in summaryOf(bare as Issue, { ...oldBare, updated: '2026-12-09T00:00:00Z' } as typeof old, view), false, 'old files: absent')
  })

  test('a planned deliverable shows its milestone; a finished milestone is still doing', () => {
    const at = (outline: string): string => {
      const d = applyItem(planned(outline), { add: { section: 'deliverables', text: 'PDF', milestone: 'p1' } }, ANA).doc
      return shownDeliverable(d.deliverables[0]!, derivePlan(d.plan))
    }
    assert.equal(at('M\n  a'), 'planned')
    assert.equal(at('M\n  ! a'), 'blocked')
    assert.equal(at('M\n  x a'), 'doing')
    assert.equal(at('- M\n  x a'), 'parked')
    assert.equal(shownDeliverable(doc.deliverables[0]!, derivePlan(doc.plan)), 'delivered')
  })

  test('closing tells what stays open: questions, live leaves, deliverables not approved', () => {
    const work = openWork(doc, derivePlan(doc.plan))
    assert.deepEqual([work.questions.map((i) => i.id), work.plan.map((i) => i.text), work.deliverables.map((i) => i.id)], [['q2'], ['b', 'c'], ['d3', 'd5']])
    assert.deepEqual(openWorkLines(work), [
      '1 pergunta em aberto: q2 "Quando?"', '2 itens do plano por terminar: p9 "b", p10 "c"', '2 entregáveis sem aprovação: d3 "PDF", d5 "Deck"',
    ])
    const many = planned('a\nb\nc\nd\ne\nf\ng')
    assert.match(openWorkLines(openWork(many, derivePlan(many.plan)))[0]!, /^7 itens .* e mais 2$/)
    assert.deepEqual(openWorkLines(openWork(emptyItems(ANA), derivePlan([]))), [])
  })
})

describe('notices: tudo aprovado', () => {
  let two: ItemsDoc
  before(() => { two = deliverNew(deliverNew(emptyItems(ANA), 'PDF').doc, 'Deck').doc }) // d1 (c2), d3 (c4)
  const facts = (i: Issue, d: ItemsDoc): { allApproved: boolean; planLeft: number } => approvalFacts(i, d, derivePlan(d.plan))
  const END = /; tudo aprovado: feche com issues_close \{"issue":"#12"\}$/
  test('aprovar o último fecha a conta e a última linha de approve leva o aviso', () => {
    const first = approve(two, { items: ['d1'] }, GUGA, 'user')
    assert.equal(facts(issue(), first.doc).allApproved, false, 'um entre dois')
    assert.doesNotMatch(noticesOf(issue(), first.entries, facts(issue(), first.doc))[0]!.line, /tudo aprovado/)
    const last = approve(first.doc, { items: ['d3'] }, GUGA, 'user')
    const lines = noticesOf(issue(), last.entries, facts(issue(), last.doc))
    assert.match(lines.at(-1)!.line, END)
    const both = approve(two, { items: ['d1', 'd3'] }, GUGA, 'user')
    const l2 = noticesOf(issue(), both.entries, facts(issue(), both.doc))
    assert.equal(l2.length, 2)
    assert.doesNotMatch(l2[0]!.line, /tudo aprovado/)
    assert.match(l2[1]!.line, END)
  })
  test('pergunta em aberto, entregável parado e issue sem entregável', () => {
    const asked = askQuestion(deliverNew(emptyItems(ANA), 'PDF').doc, { question: 'q?' }, ANA)
    const ok = approve(asked.doc, { items: ['d1'] }, GUGA, 'user')
    assert.equal(facts(issue(), ok.doc).allApproved, false)
    assert.doesNotMatch(noticesOf(issue(), ok.entries, facts(issue(), ok.doc))[0]!.line, /tudo aprovado/)
    const parked: ItemsDoc = { ...two, deliverables: two.deliverables.map((d, i) => i === 1 ? { ...d, state: 'parked' as const } : d) }
    const r = approve(parked, { items: ['d1'] }, GUGA, 'user')
    assert.equal(facts(issue(), r.doc).allApproved, true, 'o parado não conta')
    assert.match(noticesOf(issue(), r.entries, facts(issue(), r.doc))[0]!.line, END)
    assert.equal(facts(issue(), emptyItems(ANA)).allApproved, false)
    assert.equal(facts(issue({ closedAt: ANA.at }), r.doc).allApproved, false, 'fechada')
  })
  test('o plano decide o final: itens por fazer, parado, yours aberto, 1 e N, e o refazer que terminou sozinho', () => {
    const withPlan = (outline: string): ItemsDoc => ({ ...two, plan: applyOutline(emptyItems(ANA), { outline }, ANA).doc.plan })
    const text = (d: ItemsDoc): string => { const r = approve(d, { items: ['d1', 'd3'] }, GUGA, 'user'); return noticesOf(issue(), r.entries, facts(issue(), r.doc)).at(-1)!.line }
    assert.match(text(withPlan('a')), /; entregas aprovadas; o plano ainda tem 1 item: siga, ou marque o que já fez$/)
    assert.match(text(withPlan('a\nb\nc')), /o plano ainda tem 3 itens: siga/)
    assert.doesNotMatch(text(withPlan('a')), /feche com/)
    assert.match(text({ ...two, plan: [] }), END)
    const base = withPlan('a')
    const parked = { ...base, plan: base.plan.map((i) => ({ ...i, state: 'parked' as const })) }
    assert.match(text(parked), END)
    const done = { ...base, plan: base.plan.map((i) => ({ ...i, state: 'done' as const })) }
    assert.match(text(done), END)
    assert.match(text({ ...two, yours: [{ id: 'y1', text: 'data', state: 'open' } as never] }), END)
    const back = returnDeliverable(two, { item: 'd1', note: 'refaz' }, GUGA, 'user')
    const again = give(back.doc, 'd1')
    assert.match(text(again.doc), END, 'o item Refazer terminou sozinho')
  })
  test('issue de outro agente como to: o dono recebe o aviso, o próprio decisor não', () => {
    const r = approve(deliverNew(emptyItems(ANA), 'PDF').doc, { items: ['d1'] }, BIA, 'b1')
    const lines = noticesOf(issue({ to: 'b1' }), r.entries, facts(issue({ to: 'b1' }), r.doc))
    assert.deepEqual(lines.map((n) => n.slot), ['a1'])
    assert.match(lines[0]!.line, END)
    assert.deepEqual(noticesOf(issue({ to: 'b1', owner: 'b1' }), r.entries, { allApproved: true, planLeft: 0 }), [])
  })
})

describe('notices', () => {
  const doc = deliverNew(emptyItems(ANA), 'PDF')
  test('the owner hears of a decision by somebody else: who, the text, the words and how to read it', () => {
    const r = returnDeliverable(doc.doc, { item: 'd1', note: 'falta\na capa' }, GUGA, 'user')
    assert.deepEqual(noticesOf(issue(), r.entries), [{
      slot: 'a1', line: '#12 "Deploy" d1: Guga devolveu "PDF": falta a capa → issues_read {"issue":"#12","item":"d1"}',
    }])
    assert.deepEqual(noticesOf(issue({ owner: 'b1' }), approve(doc.doc, { items: ['d1'], said: 'Guga no canal' }, BIA, 'user').entries), [], 'never to who did it')
    assert.deepEqual(noticesOf(issue({ owner: undefined }), r.entries), [])
  })
  test('a delivery wakes the agent the issue is for, with how many checks passed, and never the person', () => {
    assert.deepEqual(noticesOf(issue(), doc.entries), [])
    const [n] = noticesOf(issue({ to: 'b1' }), doc.entries)
    assert.equal(n!.slot, 'b1')
    assert.match(n!.line, /ana entregou "PDF"\. Passou em 1 verificação/)
  })
  test('a step that starts to wait for a question is told to whom the issue is for, with all it takes to answer; the answer tells the owner whose turn it is', () => {
    const bias = issue({ to: 'b1', toName: 'bia' })
    const facts = (d: ItemsDoc) => approvalFacts(bias, d, derivePlan(d.plan))
    const asked = askQuestion(planned('a'), { question: 'Qual cor?', holds: 'p1', reason: 'a marca mudou.' }, ANA)
    const by = whenWords('2026-12-13T10:00:00.000Z')
    assert.deepEqual(noticesOf(bias, asked.entries, facts(asked.doc)), [{
      slot: 'b1', line: `#12 "Deploy" q2: ana precisa da sua resposta: "Qual cor?". A pergunta segura o passo p1 "a", por este motivo: a marca mudou. O prazo para rever é ${by}. → issues_resolve {"issue":"#12","item":"q2","answer":"a sua resposta"}`,
    }])
    const rich = askQuestion(planned('a'), { question: 'Qual cor?', holds: 'p1', options: ['azul'] }, ANA)
    assert.match(noticesOf(bias, rich.entries, facts(rich.doc))[0]!.line, /motivo: a própria pergunta\. .*; o resto da pergunta está em issues_read \{"issue":"#12","item":"q2"\}$/)
    assert.deepEqual(noticesOf(issue(), asked.entries, facts(asked.doc)), [], 'never the person')
    assert.deepEqual(noticesOf(issue({ to: 'a1' }), asked.entries, facts(asked.doc)), [], 'never the one who acted')

    const answered = resolveQuestion(asked.doc, { item: 'q2', answer: 'azul.' }, BIA)
    assert.deepEqual(noticesOf(bias, answered.entries, facts(answered.doc)), [{
      slot: 'a1', line: '#12 "Deploy" q2: bia resolveu a pergunta "Qual cor?": azul. A pergunta segura o passo p1 "a", que continua impedido: agora é a sua vez de pô-lo para andar, com issues_item {"issue":"#12","ids":["p1"],"state":"doing"} → issues_read {"issue":"#12","item":"q2"}',
    }])
  })
  test('resolved, made owner, closed and reopened reach the owner; the rest goes only to the activity', () => {
    const asked = askQuestion(emptyItems(ANA), { question: 'q?' }, BIA)
    assert.deepEqual(noticesOf(issue(), asked.entries), [])
    assert.match(noticesOf(issue(), resolveQuestion(asked.doc, { item: 'q1', answer: 'sim' }, GUGA).entries)[0]!.line, /resolveu a pergunta "q\?": sim/)
    const given = setIssue(issue(), { owner: { id: 'b1', name: 'bia' }, title: 'Outro' }, GUGA)
    const told = noticesOf(given.issue, given.entries)
    assert.deepEqual(told.map((n) => n.slot), ['b1'])
    assert.match(told[0]!.line, /Guga passou a issue para você.*issues_read .*; você é o regente dela: carregue a skill conduct-issue; sem visão escrita, descubra qual é antes de escrever entregáveis$/)
    assert.doesNotMatch(noticesOf(issue(), resolveQuestion(asked.doc, { item: 'q1', answer: 'sim' }, GUGA).entries)[0]!.line, /regente dela|conduct-issue/)
    assert.equal(noticesOf(issue(), closeIssue(issue(), undefined, GUGA).entries).length, 1)
    assert.equal(noticesOf(issue(), reopenIssue(issue({ closedAt: ANA.at }), undefined, GUGA).entries).length, 1)
    assert.equal(noticesOf(issue(), closeIssue(issue(), undefined, ANA).entries).length, 0)
    assert.deepEqual(noticesOf(issue(), applyOutline(emptyItems(ANA), { outline: 'a' }, BIA).entries), [])
  })
  test('a new description reaches the owner when somebody else wrote it; handed over in the same set, the owner hears once', () => {
    const wrote = setIssue(issue(), { description: true }, GUGA)
    assert.equal(wrote.entries[0]!.act, 'describe', 'its own act, so no text is read to know it')
    const told = noticesOf(wrote.issue, wrote.entries)
    assert.deepEqual(told.map((n) => n.slot), ['a1'])
    assert.match(told[0]!.line, /Guga mudou a descrição → issues_read \{"issue":"#12"\}/)
    assert.deepEqual(noticesOf(issue(), setIssue(issue(), { description: true }, ANA).entries), [], 'never to who wrote it')
    assert.deepEqual(noticesOf(issue({ owner: undefined }), wrote.entries), [], 'nobody to tell')
    const both = setIssue(issue({ owner: undefined }), { owner: { id: 'b1', name: 'bia' }, description: true }, GUGA)
    assert.equal(both.entries.length, 2)
    const one = noticesOf(both.issue, both.entries)
    assert.equal(one.length, 1, 'one line only')
    assert.deepEqual([one[0]!.slot, /passou a issue para você/.test(one[0]!.line)], ['b1', true])
  })
  test('long words are cut in the line, whole in the activity', () => {
    const r = returnDeliverable(doc.doc, { item: 'd1', note: 'x'.repeat(3000) }, GUGA, 'user')
    assert.ok(noticesOf(issue(), r.entries)[0]!.line.length < 800)
    assert.ok(r.entries[0]!.text.length > 3000)
  })
})

describe('the start of an issue', () => {
  const view = (doc: ItemsDoc) => derivePlan(doc.plan)
  const started = (doc: ItemsDoc, i: Issue = issue()): string | false => startedOf(i, doc, view(doc))
  const after = (before: ItemsDoc, next: ItemsDoc, i: Issue = issue()) => markStarted(i, before, next, BIA.at).started

  test('a leaf born or made doing, done or blocked starts it; planned and parked do not', () => {
    for (const mark of ['>', 'x', '!']) assert.equal(after(emptyItems(ANA), planned(`${mark} a`)), BIA.at, mark)
    assert.equal(after(emptyItems(ANA), planned('a\n- b')), undefined)
    const doc = planned('a')
    for (const args of [{ ids: ['p1'], state: 'doing' as const }, { ids: ['p1'], state: 'done' as const }, blocking('p1')]) assert.equal(after(doc, applyItem(doc, args, BIA).doc), BIA.at, args.state)
    assert.equal(after(doc, applyItem(doc, { ids: ['p1'], state: 'parked' }, BIA).doc), undefined)
    assert.equal(summaryOf(issue(), doc, view(doc)).started, false)
  })

  test('a deliverable delivered, returned or approved starts it; a new one still to deliver does not', () => {
    const none = emptyItems(ANA)
    const planned1 = applyItem(none, { add: { section: 'deliverables', text: 'PDF', passlist: ['abra'] } }, ANA).doc
    assert.equal(after(none, planned1), undefined)
    const sent = give(planned1, 'd1').doc
    assert.equal(after(planned1, sent), BIA.at)
    for (const next of [approve(sent, { items: ['d1'] }, GUGA, 'user').doc, returnDeliverable(sent, { item: 'd1', note: 'n' }, GUGA, 'user').doc]) assert.equal(after(sent, next, issue({ started: false })), BIA.at)
  })

  test('once set no later act moves it; taken back, only new work starts it again', () => {
    const doc = planned('x a\nb')
    const next = applyItem(doc, { ids: ['p2'], state: 'doing' }, BIA).doc
    assert.equal(after(doc, next, issue({ started: ANA.at })), ANA.at)
    assert.equal(after(doc, next, issue({ started: false })), BIA.at)
    assert.equal(after(doc, applyItem(doc, { ids: ['p2'], text: 'outro' }, BIA).doc, issue({ started: false })), false)
    assert.equal(started(doc, issue({ started: false })), false)
    const parked = applyItem(deliverNew(emptyItems(ANA), 'PDF').doc, { ids: ['d1'], state: 'parked' }, ANA).doc
    assert.equal(after(parked, applyItem(parked, { ids: ['d1'], state: 'planned' }, BIA).doc, issue({ started: false })), false, 'bringing a parked one back is no work')
  })

  test('an old record answers from its items, with the earliest instant they carry, and keeps it when the act removes them', () => {
    const early = planned('x a')
    const sent = deliverNew(early, 'PDF', BIA).doc
    assert.equal(started(sent), ANA.at)
    assert.equal(started(deliverNew(emptyItems(ANA), 'PDF', BIA).doc), BIA.at)
    assert.equal(started(planned('a')), false)
    assert.equal(after(early, applyItem(early, { ids: ['p1'], state: 'planned' }, BIA).doc), ANA.at)
    assert.equal(started(early, issue({ started: BIA.at })), BIA.at)
  })

  test('it stays through closing, reopening, pausing and resuming', () => {
    const i = issue({ started: ANA.at })
    const paused = pauseIssue(i, 'suspended', {}, GUGA).issue
    const closed = closeIssue(paused, undefined, GUGA).issue
    assert.deepEqual([paused, resumeIssue(paused, undefined, GUGA).issue, closed, reopenIssue(closed, undefined, GUGA).issue].map((x) => x.started), [ANA.at, ANA.at, ANA.at, ANA.at])
  })
})

describe('how the agents are told "#N"', () => {
  test('notices and refusals say #12, never issue#12', () => {
    const doc = deliverNew(emptyItems(ANA), 'PDF')
    const r = returnDeliverable(doc.doc, { item: 'd1', note: 'falta' }, GUGA, 'user')
    const lines = noticesOf(issue(), r.entries).map((n) => n.line)
    const closed = issue({ closedAt: '2026-12-12T12:00:00.000Z' })
    const errors: string[] = []
    for (const f of [() => closeIssue(closed, undefined, GUGA), () => reopenIssue(issue(), undefined, GUGA)]) { try { f() } catch (e) { errors.push((e as Error).message) } }
    assert.ok(lines.length > 0 && errors.length > 0)
    for (const text of [...lines, ...errors]) assert.ok(!text.includes('issue#'), text)
    assert.ok(lines[0]!.includes('#12'))
  })
})
