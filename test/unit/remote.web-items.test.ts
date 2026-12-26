// The pocket app's items on the web (tether de bolso, M5 5b1): the pure rules (remote/web/src/items-rules.ts), read over
// bodies the real portal projects (src/remote/projection.ts resultBody), and the lists of "Itens" over a made-up session
// (remote/web/src/items-lists.ts). No DOM, no wire.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { opByName, RES_STATUS } from '../../src/remote/index.ts'
import { resultBody, type ResultSource } from '../../src/remote/projection.ts'
import type { OpName } from '../../src/remote/scopes.ts'
import { capsOf } from '../../remote/web/src/manage-rules.ts'
import { openNow } from '../../remote/web/src/bolso-rules.ts'
import { createItemLists } from '../../remote/web/src/items-lists.ts'
import {
  activityOf, boardIssuesOf, boardMoreOf, boardsOf, cardActsOf, decisionOf, effortDocOf, effortPageOf, effortSub, issueActsOf, issueDocOf,
  issueEditOf, issueListBody, issuePageOf, issueSub, itemChangedOf, joinPage, listsOfChange, refusalOf, tagsOf, touches,
  ISSUE_STAGES, STAGE_NAMES, STEP_NAMES, type IssueRow,
} from '../../remote/web/src/items-rules.ts'
import { ISSUE_STAGES as HOUSE_STAGES } from '../../src/remote/items.ts'
import type { Reply } from '../../remote/web/src/live.ts'

/** What the device receives for a line: the portal's projection of an extension's answer, as JSON. */
const projected = <K extends OpName>(op: K, answer: unknown): Record<string, unknown> =>
  JSON.parse(new TextDecoder().decode(resultBody(op, { answer, home: 'C:\\Users\\pessoa' } as ResultSource<K>))) as Record<string, unknown>

const summary = (o: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'i_abc1234', number: 7, title: 'Trocar a laje', stage: 'doing', tags: ['obra'], withYou: 1, questions: 1, delivered: 0, approved: 0, deliverables: 1,
  counts: { planned: 1, doing: 0, blocked: 0, done: 0, parked: 0 }, ownerName: 'conferente', updated: '2026-12-14T10:00:00.000Z', ...o,
})

const row = (o: Partial<IssueRow> = {}): IssueRow => ({ id: 'i_abc1234', number: 7, title: 'x', stage: 'doing', tags: [], withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0, ...o })

describe('items: the bodies, as the portal projects them', () => {
  test('issues.list: the rows, the cursor; a row without its id is dropped', () => {
    const body = projected('issues.list', { issues: [summary(), { title: 'sem id' }], total: 2, counts: {}, next: '2026|i_x' })
    const page = issuePageOf(body)!
    assert.equal(page.rows.length, 1)
    assert.deepEqual([page.rows[0]!.id, page.rows[0]!.number, page.rows[0]!.stage, page.rows[0]!.withYou, page.rows[0]!.ownerName], ['i_abc1234', 7, 'doing', 1, 'conferente'])
    assert.equal(page.next, '2026|i_x')
    assert.equal(issuePageOf({}), undefined, 'not a list')
  })

  test('issues.read: the questions, the deliveries, the plan, the description', () => {
    const body = projected('issues.read', {
      summary: summary(), description: '# Laje\n\ncom **ferro**', rev: 3,
      questions: [{ id: 'q1', text: 'Qual cor?', state: 'open', options: ['azul', 'verde'] }, { id: 'q2', text: 'Já?', state: 'resolved', answer: 'sim', resolvedByName: 'Guga' }],
      plan: [{ id: 'p1', text: 'medir', state: 'done' }], yours: [{ id: 'y1', text: 'assinar', done: false }],
      deliverables: [{ id: 'd1', text: 'a entrega', state: 'delivered', round: 1 }],
    })
    const doc = issueDocOf(body)!
    assert.equal(doc.description, '# Laje\n\ncom **ferro**')
    assert.equal(doc.rev, 3)
    assert.deepEqual(doc.questions.map(q => [q.id, q.open, q.options.length]), [['q1', true, 2], ['q2', false, 0]])
    assert.equal(doc.questions[1]!.answer, 'sim')
    assert.deepEqual(doc.deliverables.map(d => [d.id, d.state]), [['d1', 'delivered']])
    assert.deepEqual(doc.plan.map(p => p.state), ['done'])
    assert.equal(issueDocOf({}), undefined)
  })

  test('issues.read: a delivery with its description and passlist; an older server\'s `how` is shown as the description', () => {
    const doc = issueDocOf(projected('issues.read', { summary: summary(), description: '', rev: 1, questions: [], plan: [], yours: [], deliverables: [
      { id: 'd1', text: 'tela', description: 'o que é', state: 'delivered', round: 1, passlist: [{ id: 'c1', text: 'abre', passed: { at: 'x', by: 'a', byName: 'a' } }, { id: 'c2', text: 'fecha' }] },
    ] }))!
    assert.equal(doc.deliverables[0]!.description, 'o que é')
    assert.deepEqual(doc.deliverables[0]!.passlist, [{ id: 'c1', text: 'abre', passed: true }, { id: 'c2', text: 'fecha', passed: false }])
    const old = issueDocOf({ summary: summary(), deliverables: [{ id: 'd1', text: 'tela', how: 'abra', state: 'delivered' }] })!
    assert.deepEqual([old.deliverables[0]!.description, old.deliverables[0]!.passlist], ['abra', []])
  })

  test('activity: newest first, an effort\'s change says the field', () => {
    const lines = activityOf(projected('issues.activity', [{ n: 3, act: 'resolve', text: 'respondeu' }, { n: 2, act: 'ask', text: 'perguntou', byName: 'Kai' }]))!
    assert.deepEqual(lines.map(l => l.n), [3, 2])
    assert.equal(lines[1]!.byName, 'Kai')
    const effort = activityOf(projected('efforts.activity', [{ n: 1, kind: 'change', field: 'status', from: 'queued', to: 'doing' }]))!
    assert.match(effort[0]!.text, /situação: queued → doing/)
  })

  test('boards: the list, the stages in order, a page more joins each issue once', () => {
    const list = boardsOf(projected('boards.list', { boards: [{ id: 'b_0000001', name: 'Obra', rev: 2 }], broken: [] }))!
    assert.deepEqual(list.rows, [{ id: 'b_0000001', name: 'Obra', rev: 2 }])
    const stages = boardIssuesOf(projected('boards.issues', { id: 'b_0000001', rev: 2, stages: [
      { stage: 'closed', issues: [], total: 0 }, { stage: 'planning', issues: [summary({ stage: 'planning' })], total: 3, next: 'c1' },
    ] }))!
    assert.deepEqual(stages.map(s => s.stage), ['planning', 'closed'])
    assert.equal(stages[0]!.next, 'c1')
    const more = boardMoreOf(projected('boards.more', { id: 'b_0000001', stage: 'planning', issues: [summary({ id: 'i_abc1234' }), summary({ id: 'i_zzz9999', number: 8 })] }))!
    assert.deepEqual(joinPage(stages[0]!.rows, more.rows).map(r => r.id), ['i_abc1234', 'i_zzz9999'])
  })

  test('the stage impeded: the row says it, and a board of five stages is whole, the doing page split in two', () => {
    const issue = (id: string, stage: string): Record<string, unknown> => summary({ id, stage })
    const list = issuePageOf(projected('issues.list', { issues: [issue('i_imp0001', 'impeded'), issue('i_doi0001', 'doing')], total: 2, counts: {} }))!
    assert.deepEqual(list.rows.map(r => r.stage), ['impeded', 'doing'])
    assert.equal(issueDocOf(projected('issues.read', { summary: issue('i_imp0001', 'impeded') }))!.summary.stage, 'impeded')

    const stage = (name: string, ids: string[], total: number, next?: string): Record<string, unknown> => ({ stage: name, issues: ids.map(i => issue(i, name)), total, ...(next ? { next } : {}) })
    const board = (...stages: Record<string, unknown>[]) => boardIssuesOf(projected('boards.issues', { id: 'b_0000001', rev: 1, stages }))!
      .map(p => [p.stage, p.rows.map(r => r.id), p.total, p.next])
    assert.deepEqual(board(
      stage('planning', ['i_pla0001'], 1), stage('impeded', ['i_imp0001'], 4, 'ci'), stage('doing', ['i_doi0001'], 2, 'cd'), stage('presenting', ['i_pre0001'], 1), stage('closed', ['i_clo0001'], 1),
    ), [
      ['planning', ['i_pla0001'], 1, undefined], ['impeded', ['i_imp0001'], 4, 'ci'], ['doing', ['i_doi0001'], 2, 'cd'],
      ['presenting', ['i_pre0001'], 1, undefined], ['closed', ['i_clo0001'], 1, undefined],
    ])
    // A board of the impeded only: the answer cannot say there is no doing column, so an empty one is drawn.
    assert.deepEqual(board(stage('impeded', ['i_imp0001'], 1)), [['impeded', ['i_imp0001'], 1, undefined], ['doing', [], 0, undefined]])
    assert.deepEqual(board(stage('doing', ['i_doi0001'], 1)), [['doing', ['i_doi0001'], 1, undefined]])

    const more = boardMoreOf(projected('boards.more', { id: 'b_0000001', stage: 'impeded', issues: [issue('i_imp0002', 'impeded')] }))!
    assert.deepEqual(more.rows.map(r => r.stage), ['impeded'])
    assert.deepEqual(ISSUE_STAGES.map(s => STAGE_NAMES[s]), ['Planejando', 'Impedida', 'Fazendo', 'Apresentando', 'Fechada'])
    assert.equal(STEP_NAMES.blocked, 'impedido')
    assert.deepEqual(ISSUE_STAGES, HOUSE_STAGES, 'one order on both ends')
  })

  test('efforts: the list, the document, an answered decision says its answer', () => {
    const page = effortPageOf(projected('efforts.list', { efforts: [{ id: 'f1', title: 'Frente', status: 'doing', labels: [], openDecisions: 1 }] }))!
    assert.equal(page.rows[0]!.openDecisions, 1)
    assert.match(effortSub(page.rows[0]!), /1 decisão espera você/)
    const doc = effortDocOf(projected('efforts.read', {
      effort: { id: 'f1', title: 'Frente', status: 'doing', labels: ['x'] }, body: 'corpo',
      decisions: [{ id: 'dc1', question: 'Azul ou verde?', options: ['azul', 'verde'], rev: 2 }, { id: 'dc2', question: 'Já?', choice: 1, options: ['não', 'sim'], answeredAt: '2026-12-14T10:00:00Z', rev: 1 }],
      checklist: { agent: [{ id: 'c1', text: 'a', state: 'done', items: [{ id: 'c2', text: 'b', state: 'queued' }] }], user: [] }, activity: [],
    }))!
    assert.deepEqual(doc.decisions.map(d => [d.id, d.open, d.rev]), [['dc1', true, 2], ['dc2', false, 1]])
    assert.equal(doc.decisions[1]!.answer, 'sim')
    assert.deepEqual(doc.checklist.agent.map(c => [c.id, c.depth]), [['c1', 0], ['c2', 1]])
    assert.equal(decisionOf({}), undefined)
  })

  test('items.changed: the kind and the id; which lists and which open thing it touches', () => {
    assert.deepEqual(itemChangedOf({ kind: 'issue', id: 'i_abc1234' }), { kind: 'issue', id: 'i_abc1234' })
    assert.equal(itemChangedOf({ kind: 'x', id: 'i' }), undefined)
    assert.deepEqual(listsOfChange({ kind: 'issue', id: 'i' }), ['issues'])
    assert.deepEqual(listsOfChange({ kind: 'note', id: 'n' }), [])
    assert.equal(touches({ kind: 'issue', id: 'a' }, { kind: 'issue', id: 'b' }), false)
    assert.equal(touches({ kind: 'board', id: 'b' }, { kind: 'issue', id: 'any' }), true, 'any issue may be a card of the board')
    assert.equal(touches({ kind: 'board', id: 'b' }, { kind: 'board', id: 'c' }), false)
    assert.equal(touches({ kind: 'effort', id: 'f' }, { kind: 'effort', id: 'f' }), true)
  })
})

describe('items: what the person may do', () => {
  const doc = issueDocOf(projected('issues.read', {
    summary: summary(), description: 'd', rev: 1,
    questions: [{ id: 'q1', text: 'Q', state: 'open' }, { id: 'q2', text: 'R', state: 'resolved' }],
    deliverables: [{ id: 'd1', text: 'D', state: 'delivered' }, { id: 'd2', text: 'E', state: 'approved' }], plan: [], yours: [],
  }))!

  test('without items:write, nothing; with it, the open questions, the delivered items, close (or reopen once closed)', () => {
    assert.deepEqual(issueActsOf(doc, false), { edit: false, close: false, reopen: false, answer: [], decide: [] })
    assert.deepEqual(issueActsOf(doc, true), { edit: true, close: true, reopen: false, answer: ['q1'], decide: ['d1'] })
    const closed = { ...doc, summary: { ...doc.summary, stage: 'closed' as const } }
    assert.deepEqual(issueActsOf(closed, true), { edit: true, close: false, reopen: true, answer: [], decide: [] })
  })

  test('a card: open always; the acts by its stage and what waits in it', () => {
    assert.deepEqual(cardActsOf(row({ questions: 1, delivered: 1 }), false), ['open'])
    assert.deepEqual(cardActsOf(row({ questions: 1, delivered: 1 }), true), ['open', 'answer', 'approve', 'return', 'close', 'tags'])
    assert.deepEqual(cardActsOf(row({ stage: 'closed' }), true), ['open', 'reopen', 'tags'])
  })

  test('items:write is a cap of a device with a presence credential', () => {
    assert.equal(capsOf(['items', 'items:write'], true).items, true)
    assert.equal(capsOf(['items'], true).items, false)
    assert.equal(capsOf(['items', 'items:write'], false).items, false)
  })

  test('an edit sends only what changed; a bad title or bad tags are said, not sent', () => {
    const base = { summary: { id: 'i_abc1234', title: 'T', tags: ['a', 'b'] }, description: 'd' }
    assert.equal(issueEditOf(base, { title: 'T', description: 'd', tags: 'a, b' }), 'nothing')
    assert.deepEqual(issueEditOf(base, { title: ' Novo ', description: 'd', tags: 'a,b,a' }), { issue: 'i_abc1234', title: 'Novo' })
    assert.deepEqual(issueEditOf(base, { title: 'T', description: 'nova', tags: 'c' }), { issue: 'i_abc1234', description: 'nova', tags: ['c'] })
    assert.equal(issueEditOf(base, { title: '  ', description: 'd', tags: '' }), 'bad-title')
    assert.equal(issueEditOf(base, { title: 'T', description: 'd', tags: 'x'.repeat(65) }), 'bad-tags')
    assert.deepEqual(tagsOf(' a , ,b,a'), ['a', 'b'])
    assert.equal(tagsOf(Array.from({ length: 41 }, (_, i) => `t${i}`).join(',')), undefined)
  })

  test('the filters of the issues\' list become the line\'s body', () => {
    assert.deepEqual(issueListBody('open', 30), { limit: 30 })
    assert.deepEqual(issueListBody('with-you', 30, 'c'), { withYou: true, limit: 30, cursor: 'c' })
    assert.deepEqual(issueListBody('closed', 30), { stage: ['closed'], limit: 30 })
  })

  test('the house\'s refusals in words, never a code', () => {
    assert.match(refusalOf(RES_STATUS.failed, { error: 'conflict' }), /mudou no tether/)
    assert.match(refusalOf(RES_STATUS.failed, { error: 'too-large' }), /grande demais/)
    assert.match(refusalOf(RES_STATUS.failed, { error: 'refused' }), /recusou/)
    assert.match(refusalOf(RES_STATUS.noScope, {}), /permissão/)
    assert.match(refusalOf(RES_STATUS.presenceRequired, {}), /biometria/)
    assert.match(refusalOf(-1, {}), /sem conexão/)
    assert.match(refusalOf(RES_STATUS.failed, { error: 'whatever' }), /não respondeu/)
  })

  test('an issue, a board or an effort open stays while its screen says nothing else', () => {
    assert.equal(openNow({ kind: 'issue', id: 'i_abc1234' }, undefined, []), 'there')
    assert.equal(openNow({ kind: 'item', id: 'issues' }, undefined, []), 'gone')
  })

  test('the second line of an issue\'s row', () => {
    assert.equal(issueSub(row({ number: 3, stage: 'presenting', withYou: 2 })), '#3 · Apresentando · 2 com você')
    assert.equal(issueSub(row({ number: 3, now: 'medindo' })), '#3 · Fazendo · medindo')
    assert.equal(issueSub(row({ number: 0, now: 'medindo' })), 'sem número ainda · Fazendo · medindo')
    assert.deepEqual(issuePageOf(projected('issues.list', { issues: [summary({ number: 0 })], total: 1 }))!.rows.map((r) => r.number), [0], 'one with no number yet is not left out')
  })
})

describe('items: the lists of "Itens" over a session', () => {
  const OP_LIST = opByName('issues.list')!.code
  const fake = () => {
    const asked: { op: number; body: Record<string, unknown> }[] = []
    let pages: Record<string, unknown>[] = []
    return {
      asked,
      serve(...p: Record<string, unknown>[]) { pages = p },
      session: { request: async (op: number, body: Record<string, unknown>): Promise<Reply> => { asked.push({ op, body }); const b = pages.shift() ?? { issues: [] }; return { status: typeof b.status === 'number' ? b.status : RES_STATUS.ok, body: b } } },
    }
  }
  const page = (ids: string[], next?: string): Record<string, unknown> => ({ issues: ids.map((id, i) => summary({ id, number: i + 1 })), total: ids.length, ...(next ? { next } : {}) })
  const settle = (): Promise<void> => new Promise(r => setTimeout(r, 0))

  test('a list is read when it shows, paged by its cursor, and a change out of sight only marks it old', async () => {
    const f = fake()
    const lists = createItemLists(f.session)
    f.serve(page(['i_aaaaaaa'], 'n1'), page(['i_bbbbbbb']))
    lists.show('issues')
    await settle()
    assert.deepEqual(lists.issues.rows.map(r => r.id), ['i_aaaaaaa'])
    lists.more('issues')
    await settle()
    assert.deepEqual(lists.issues.rows.map(r => r.id), ['i_aaaaaaa', 'i_bbbbbbb'])
    assert.equal(f.asked[1]!.body.cursor, 'n1')
    assert.equal(lists.issues.next, undefined)
    // Out of sight: no reading, only old.
    lists.changed({ kind: 'issue', id: 'i_aaaaaaa' }, undefined)
    await settle()
    assert.equal(f.asked.length, 2)
    assert.equal(lists.issues.stale, true)
    // Shown again: read once, from the start, with as many rows as it held.
    f.serve(page(['i_aaaaaaa', 'i_bbbbbbb']))
    lists.show('issues')
    lists.show('issues')
    await settle()
    assert.equal(f.asked.length, 3)
    assert.equal(f.asked[2]!.body.limit, 30)
    assert.equal(f.asked[2]!.op, OP_LIST)
    // On screen: a change reads it at once; a change of another kind does not.
    f.serve(page(['i_aaaaaaa']))
    lists.changed({ kind: 'issue', id: 'i_aaaaaaa' }, 'issues')
    lists.changed({ kind: 'effort', id: 'f1' }, 'issues')
    await settle()
    assert.equal(f.asked.length, 4)
    lists.dispose()
  })

  test('a filter reads from the start with its body; a refusal is said in words', async () => {
    const f = fake()
    const lists = createItemLists(f.session)
    f.serve(page([]), { status: RES_STATUS.noScope })
    lists.show('issues')
    await settle()
    lists.setFilter('with-you')
    await settle()
    assert.equal(f.asked[1]!.body.withYou, true)
    assert.match(lists.issues.problem ?? '', /permissão/)
    lists.dispose()
  })
})
