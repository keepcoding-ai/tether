// Issues, boards and efforts from afar (tether de bolso, item 5). Proved here:
// - the arguments (src/remote/items.ts): the strict values a device may send, rebuilt under the names the extensions read;
// - the projectors (src/remote/projection.ts): the machine's paths out, attachments by name only, an effort's repositories
//   and a board's deliveries never sent, unknown fields dropped, the long text capped and marked cut;
// - ItemsFeed (src/remoted/feeds.ts): at most one `items.changed` per (kind, id) per gap, the latest held and sent once;
// - a real House: the gate by `items` / `items:write`, the pairs, the refusals by code, and `items.changed` only to the
//   devices that hold `items`, coalesced.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { OP_CODES, RES_STATUS, toHex } from '../../src/remote/index.ts'
import { ITEMS_ACTIVITY_MAX, ITEMS_PAGE_MAX, itemsArgs, itemsChangedOf } from '../../src/remote/items.ts'
import { ITEMS_DOC_MAX, ITEMS_ITEM_TEXT_MAX, resultBody } from '../../src/remote/projection.ts'
import { EVT } from '../../src/remote/scopes.ts'
import { ItemsFeed, ITEMS_NOTICE_GAP_MS } from '../../src/remoted/feeds.ts'
import { itemsFamily } from '../../src/remoted/afar/items.ts'
import type { AfarHouse } from '../../src/remoted/afar/kinds.ts'
import { pipeReads, ReadError } from '../../src/remoted/reads.ts'
import { pipeWrites } from '../../src/remoted/writes.ts'
import { actId, ORIGIN, registerAndUnlock } from './remoted.authenticator.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { until, type DeviceSession } from './remoted.helpers.ts'

const HOME = 'C:\\Users\\guga'
const LOGIN = 'guga'
const json = (b: Uint8Array): Record<string, any> => JSON.parse(new TextDecoder().decode(b)) as Record<string, any>
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))
const ISO = '2026-12-13T10:00:00.000Z'
const SUMMARY = { id: 'i_abc1234', number: 7, title: `conserta ${HOME}\\obra`, stage: 'doing', owner: 'a1', ownerName: 'knot', to: 'user', toName: 'Guga', openedBy: 'user', openedByName: 'Guga', tags: ['bolso'], created: ISO, updated: ISO, withYou: 1, questions: 1, delivered: 0, approved: 0, deliverables: 1, counts: { planned: 1, doing: 0, blocked: 0, done: 0, parked: 0 }, mtimes: { issue: 1, items: 2 }, secret: 'x' }

describe('issues, boards and efforts from afar: arguments', () => {
  test('itemsArgs: ids by their rules, pages within their ceilings, texts within theirs, the names the extensions read', () => {
    assert.deepEqual(itemsArgs('issues.list', {}), { limit: ITEMS_PAGE_MAX })
    assert.deepEqual(itemsArgs('issues.list', { stage: ['doing', 'doing'], text: 'x', withYou: true, closed: false, limit: 5, cursor: 'c1' }), { stage: ['doing'], text: 'x', with_you: true, closed: false, cursor: 'c1', limit: 5 })
    for (const bad of [{ stage: ['done'] }, { stage: [] }, { limit: ITEMS_PAGE_MAX + 1 }, { withYou: 'yes' }, { text: 'a\nb' }]) assert.equal(itemsArgs('issues.list', bad), 'bad-request', JSON.stringify(bad))
    assert.deepEqual(itemsArgs('issues.read', { issue: 'i_abc1234' }), { issue: 'i_abc1234' })
    assert.deepEqual(itemsArgs('issues.read', { issue: 7, item: 'q2' }), { issue: 7 , item: 'q2' })
    for (const issue of ['../x', 'i_ABC', 0, -1, 1.5, 'tether://issue/i_abc1234']) assert.equal(itemsArgs('issues.read', { issue }), 'bad-request', String(issue))
    assert.deepEqual(itemsArgs('issues.activity', { issue: 7 }), { issue: 7, limit: ITEMS_ACTIVITY_MAX })
    assert.deepEqual(itemsArgs('efforts.activity', { effort: 'e1', before: 9, limit: 3 }), { effort: 'e1', limit: 3, before: 9 })
    assert.deepEqual(itemsArgs('issues.set', { issue: 7, title: 'novo', tags: ['a'] }), { issue: 7, title: 'novo', tags: ['a'] })
    assert.equal(itemsArgs('issues.set', { issue: 7 }), 'bad-request', 'a set that changes nothing')
    assert.equal(itemsArgs('issues.set', { issue: 7, tags: ['a\nb'] }), 'bad-request')
    assert.deepEqual(itemsArgs('issues.resolve', { issue: 7, item: 'q1', answer: 'sim' }), { issue: 7, item: 'q1', answer: 'sim' })
    assert.equal(itemsArgs('issues.resolve', { issue: 7, item: 'p1', answer: 'sim' }), 'bad-request', 'only a question is answered')
    assert.equal(itemsArgs('issues.resolve', { issue: 7, item: 'q1', answer: '  ' }), 'bad-request')
    assert.deepEqual(itemsArgs('issues.approve', { issue: 7, items: ['d1', 'd1', 'd2'] }), { issue: 7, items: ['d1', 'd2'] })
    assert.deepEqual(itemsArgs('issues.return', { issue: 7, item: 'd1', note: 'refaz' }), { issue: 7, item: 'd1', note: 'refaz' })
    assert.deepEqual(itemsArgs('issues.close', { issue: 7 }), { issue: 7 })
    assert.deepEqual(itemsArgs('boards.issues', { board: 'b_abc1234' }), { id: 'b_abc1234', per: 20 })
    assert.deepEqual(itemsArgs('boards.more', { board: 'b_abc1234', stage: 'doing', after: '2026|i_x', per: 5 }), { id: 'b_abc1234', stage: 'doing', after: '2026|i_x', per: 5 })
    assert.equal(itemsArgs('boards.more', { board: 'b_abc1234', stage: 'nope', after: 'x' }), 'bad-request')
    assert.deepEqual(itemsArgs('boards.more', { board: 'b_abc1234', stage: 'impeded', after: 'x' }), { id: 'b_abc1234', stage: 'impeded', after: 'x', per: 20 })
    const every = ['planning', 'impeded', 'doing', 'presenting', 'closed']
    assert.deepEqual(itemsArgs('issues.list', { stage: every }), { stage: every, limit: ITEMS_PAGE_MAX })
    assert.equal(itemsArgs('issues.list', { stage: [...every, 'doing'] }), 'bad-request', 'no more names than there are stages')
    assert.equal(itemsArgs('boards.read', { board: 'b/../x' }), 'bad-request')
    assert.deepEqual(itemsArgs('boards.act', { issue: 'i_abc1234', do: 'approve', item: 'd1' }), { issue: 'i_abc1234', do: 'approve', item: 'd1' })
    assert.deepEqual(itemsArgs('boards.act', { issue: 'i_abc1234', do: 'close' }), { issue: 'i_abc1234', do: 'close' })
    assert.deepEqual(itemsArgs('boards.act', { issue: 'i_abc1234', do: 'tags', tags: ['a'] }), { issue: 'i_abc1234', do: 'tags', tags: ['a'] })
    for (const bad of [{ do: 'owner' }, { do: 'desk' }, { do: 'suspend' }, { do: 'resume' }, { do: 'unanswer', item: 'q1' }, { do: 'answer', item: 'd1' }, { do: 'approve' }, { do: 'close', item: 'd1' }, { do: 'tags' }])
      assert.equal(itemsArgs('boards.act', { issue: 'i_abc1234', ...bad }), 'bad-request', JSON.stringify(bad))
    assert.deepEqual(itemsArgs('efforts.list', { status: 'doing' }), { status: 'doing', limit: ITEMS_PAGE_MAX })
    assert.deepEqual(itemsArgs('efforts.answer', { effort: 'e1', decision: 'd1', choice: 0, rev: 2 }), { effort: 'e1', decision: 'd1', choice: 0, rev: 2 })
    assert.deepEqual(itemsArgs('efforts.answer', { effort: 'e1', decision: 'd1', answer: 'azul' }), { effort: 'e1', decision: 'd1', answer: 'azul' })
    assert.equal(itemsArgs('efforts.answer', { effort: 'e1', decision: 'd1' }), 'bad-request', 'an answer or a choice')
    assert.equal(itemsArgs('efforts.answer', { effort: 'e1', decision: 'd1', answer: 'a', choice: 1 }), 'bad-request', 'never both')
    assert.equal(itemsArgs('efforts.read', { effort: '../x' }), 'bad-request')
  })

  test('itemsChangedOf: only the three stores\' events, only the kind and an id of their shape', () => {
    assert.deepEqual(itemsChangedOf('issues', 'issue', { id: 'i_abc1234', rev: 3, summary: SUMMARY }), { kind: 'issue', id: 'i_abc1234' })
    assert.deepEqual(itemsChangedOf('boards', 'board', { id: 'b_abc1234', board: {} }), { kind: 'board', id: 'b_abc1234' })
    assert.deepEqual(itemsChangedOf('efforts', 'effort', { id: 'e-1' }), { kind: 'effort', id: 'e-1' })
    assert.equal(itemsChangedOf('issues', 'workflow', { id: 'i_abc1234' }), undefined)
    assert.equal(itemsChangedOf('boards', 'board-issue', { id: 'i_abc1234' }), undefined)
    assert.equal(itemsChangedOf('efforts', 'labels', { labels: [] }), undefined)
    assert.equal(itemsChangedOf('issues', 'issue', { id: '../x' }), undefined)
    assert.equal(itemsChangedOf('channels', 'line', { id: 'i_abc1234' }), undefined)
  })
})

describe('issues, boards and efforts from afar: projectors', () => {
  test('an issue: the home out of every text, attachments by name, unknown fields dropped, a long description cut', () => {
    const doc = json(resultBody('issues.read', { home: HOME, answer: {
      summary: SUMMARY, description: `veja ${HOME}\\obra\\plano.md\n` + 'x'.repeat(ITEMS_DOC_MAX + 10), rev: 4,
      questions: [{ id: 'q1', text: `qual pasta? ${HOME}`, state: 'open', at: ISO, by: 'a1', byName: 'knot', updated: ISO, options: ['a', `C:/Users/${LOGIN}/b`] }],
      plan: [{ id: 'p1', text: 'faz', state: 'doing', at: ISO, by: 'a1', byName: 'knot', updated: ISO, path: 'C:/x' }],
      yours: [{ id: 'y1', text: 'confere', done: false, at: ISO, by: 'a1', byName: 'knot', updated: ISO }],
      deliverables: [{ id: 'd1', text: 'entrega', state: 'delivered', round: 1, at: ISO, by: 'a1', byName: 'knot', updated: ISO }],
      attachments: [{ name: 'shot.png', size: 9, at: ISO, path: `${HOME}\\issues\\i_abc1234\\shot.png` }],
      wf: { from: 'w_x' }, extra: { k: 'v' },
    } }))
    const text = JSON.stringify(doc)
    assert.equal(text.includes(LOGIN), false, `no home: ${text.slice(0, 400)}`)
    assert.equal(doc.cut, true)
    assert.equal(doc.description.length, ITEMS_DOC_MAX)
    assert.ok(doc.description.startsWith('veja ~'))
    assert.deepEqual(Object.keys(doc.summary).includes('mtimes') || Object.keys(doc.summary).includes('secret'), false)
    assert.deepEqual(doc.attachments, [{ name: 'shot.png', size: 9, at: ISO }])
    assert.equal(doc.plan[0].path, undefined)
    assert.equal(doc.wf, undefined)
    assert.deepEqual(doc.questions[0].options, ['a', '~/b'])
  })

  test('a deliverable: its description and passlist, of each check only id, words and whether it passed; capped', () => {
    const doc = json(resultBody('issues.read', { home: HOME, answer: { summary: SUMMARY, description: '', rev: 1, questions: [], plan: [], yours: [], deliverables: [
      { id: 'd1', text: 'tela', description: `em ${HOME}\\obra`, how: 'velho', state: 'delivered', round: 1, passlist: [
        { id: 'c1', text: `abre ${HOME}`, passed: { at: ISO, by: 'a1', byName: 'knot' } }, { id: 'c2', text: 'x'.repeat(ITEMS_ITEM_TEXT_MAX + 5), extra: 1 }, { text: 'sem id' }] },
    ] } }))
    const d = doc.deliverables[0]
    assert.equal(JSON.stringify(doc).includes(LOGIN), false)
    assert.equal(d.how, undefined)
    assert.equal(d.description, 'em ~\\obra')
    assert.deepEqual(d.passlist[0], { id: 'c1', text: 'abre ~', passed: true })
    assert.deepEqual([d.passlist.length, d.passlist[1].passed, d.passlist[1].text.length, Object.keys(d.passlist[1])], [2, false, ITEMS_ITEM_TEXT_MAX, ['id', 'text', 'passed']])
  })

  test('a board: its filter field by field (the folders with the home out), never its deliveries; an effort never carries its repositories', () => {
    const b = json(resultBody('boards.read', { home: HOME, answer: { board: { version: 1, id: 'b_abc1234', name: 'quadro', view: 'kanban', filter: { dir: [`${HOME}\\obra`], text: 'x', mom: ['doing'] }, hands: [{ id: 'h', agent: 'a1' }], fold: ['x'], rev: 2, created: ISO, updated: ISO } } }))
    assert.deepEqual(b, { board: { id: 'b_abc1234', name: 'quadro', view: 'kanban', filter: { mom: ['doing'], text: 'x', dir: ['~\\obra'] }, rev: 2, created: ISO, updated: ISO } })
    const e = json(resultBody('efforts.read', { home: HOME, answer: {
      effort: { id: 'e1', title: 'frente', status: 'doing', owner: 'a1', ownerName: 'knot', labels: [], code: [{ repo: `${HOME}\\repo`, branch: 'x' }], created: ISO, updated: ISO, extra: { k: 1 } },
      body: `corpo em ${HOME}`, decisions: [{ id: 'd1', question: 'cor?', options: ['azul', 'verde'], askedBy: 'a1', askedByName: 'knot', askedAt: ISO }],
      attachments: [{ name: 'a.txt', size: 3, modified: ISO }], activity: [{ n: 1, at: ISO, by: 'user', byName: 'Guga', kind: 'note', text: 'oi' }],
      checklist: { agent: [{ id: 'c1', text: 'passo', state: 'done', by: 'a1', byName: 'k', at: ISO }], user: [] }, checklistCount: { agent: { done: 1, total: 1 }, user: { done: 0, total: 0 } },
    } }))
    assert.equal(JSON.stringify(e).includes(LOGIN), false)
    assert.equal(JSON.stringify(e).includes('repo'), false, 'no repositories')
    assert.equal(e.effort.openDecisions, 1)
    const done = { id: 'e1', title: 'feita', status: 'done', labels: [], updated: ISO, closedAt: ISO }
    assert.equal(json(resultBody('efforts.list', { answer: { efforts: [done] } })).efforts[0].closedAt, ISO)
    assert.equal(json(resultBody('efforts.read', { answer: { effort: done } })).effort.closedAt, ISO)
    assert.deepEqual(e.decisions[0], { id: 'd1', question: 'cor?', rev: 0, options: ['azul', 'verde'], askedByName: 'knot', askedAt: ISO })
    assert.deepEqual(e.attachments, [{ name: 'a.txt', size: 3, at: ISO }])
    assert.deepEqual(e.checklist.agent, [{ id: 'c1', text: 'passo', state: 'done' }])
    assert.deepEqual(json(resultBody('issues.set', { answer: { acted: true, rev: 5, summary: SUMMARY, items: [{ id: 'q1' }], entries: [{ text: 'x' }] } })).rev, 5)
    assert.deepEqual(Object.keys(json(resultBody('issues.set', { answer: { acted: true, rev: 5, summary: SUMMARY, items: [] } }))).sort(), ['acted', 'rev', 'summary'])
  })

  // A phone released before the stage `impeded`: it knows these four names and these field names, nothing else.
  test('the stage impeded, read as an older phone reads it: no issue is lost and the totals add up', () => {
    const OLD = ['planning', 'doing', 'presenting', 'closed']
    const issue = (id: string, stage: string): Record<string, unknown> => ({ ...SUMMARY, id, stage })
    const known = (rows: { id: string; stage: string }[]): string[] => rows.filter((r) => OLD.includes(r.stage)).map((r) => r.id)

    const list = json(resultBody('issues.list', { home: HOME, answer: { issues: [issue('i_imp0001', 'impeded'), issue('i_doi0001', 'doing')], total: 2, counts: { planning: 0, impeded: 1, doing: 1, presenting: 0, closed: 0 } } }))
    assert.deepEqual(known(list.issues), ['i_imp0001', 'i_doi0001'])
    assert.deepEqual(list.issues.map((r: any) => [r.stage, r.moment]), [['doing', 'impeded'], ['doing', undefined]])
    assert.deepEqual(OLD.map((k) => list.counts[k]), [0, 2, 0, 0])
    assert.equal(list.counts.impeded, 1)

    const stage = (name: string, id: string, total: number, next?: string): Record<string, unknown> => ({ stage: name, issues: [issue(id, name)], total, ...(next ? { next } : {}) })
    const board = json(resultBody('boards.issues', { home: HOME, answer: { id: 'b_abc1234', rev: 1, stages: [
      stage('planning', 'i_pla0001', 1), stage('impeded', 'i_imp0001', 4, 'ci'), stage('doing', 'i_doi0001', 2, 'cd'), stage('presenting', 'i_pre0001', 1), stage('closed', 'i_clo0001', 1),
    ] } }))
    assert.deepEqual(board.stages.map((p: any) => p.stage), OLD, 'every page is one the old phone keeps')
    assert.deepEqual(board.stages.flatMap((p: any) => known(p.issues)), ['i_pla0001', 'i_doi0001', 'i_imp0001', 'i_pre0001', 'i_clo0001'], 'the doing rows first')
    assert.equal(board.stages.reduce((n: number, p: any) => n + p.total, 0), 9)
    assert.deepEqual([board.stages[1].total, board.stages[1].next, board.stages[1].impeded], [6, 'cd', { total: 4, next: 'ci' }])

    const alone = json(resultBody('boards.issues', { home: HOME, answer: { id: 'b_abc1234', rev: 1, stages: [stage('impeded', 'i_imp0001', 3, 'ci')] } }))
    assert.deepEqual(alone.stages.map((p: any) => [p.stage, p.total, p.next, p.impeded, known(p.issues)]), [['doing', 3, undefined, { total: 3, next: 'ci' }, ['i_imp0001']]])

    const without = json(resultBody('boards.issues', { home: HOME, answer: { id: 'b_abc1234', rev: 1, stages: [stage('doing', 'i_doi0001', 1, 'cd')] } }))
    assert.deepEqual([without.stages[0].total, without.stages[0].next, without.stages[0].impeded], [1, 'cd', undefined])

    const more = json(resultBody('boards.more', { home: HOME, answer: { id: 'b_abc1234', stage: 'impeded', issues: [issue('i_imp0002', 'impeded')] } }))
    assert.deepEqual([more.stage, more.issues[0].stage, more.issues[0].moment], ['impeded', 'doing', 'impeded'])
    const acted = json(resultBody('boards.act', { answer: { stage: 'impeded', withYou: 1 } }))
    assert.deepEqual(acted, { withYou: 1, stage: 'doing', moment: 'impeded' })
    assert.deepEqual(json(resultBody('boards.act', { answer: { stage: 'closed', withYou: 0 } })), { withYou: 0, stage: 'closed' })
    const set = json(resultBody('issues.set', { answer: { acted: true, rev: 2, summary: issue('i_imp0001', 'impeded') } }))
    assert.deepEqual([set.summary.stage, set.summary.moment], ['doing', 'impeded'])
  })
})

describe('items.changed: the pace', () => {
  test('the first change goes now; more of the same item inside the gap go once after it; other items are apart', () => {
    const f = new ItemsFeed(ITEMS_NOTICE_GAP_MS)
    const a = { kind: 'issue', id: 'i_abc1234' } as const
    const b = { kind: 'board', id: 'b_abc1234' } as const
    assert.deepEqual(f.note(a, 0), a)
    assert.deepEqual(f.note(b, 10), b)
    for (let t = 20; t < 200; t += 10) assert.equal(f.note(a, t), undefined, `held at ${t}`)
    assert.deepEqual(f.take(100), [], 'inside the gap')
    assert.deepEqual(f.take(ITEMS_NOTICE_GAP_MS), [a], 'one, after the gap')
    assert.deepEqual(f.take(ITEMS_NOTICE_GAP_MS + 10), [], 'only once')
    assert.equal(f.note(a, ITEMS_NOTICE_GAP_MS + 20), undefined, 'the trailing one counts as sent')
    assert.deepEqual(f.take(2 * ITEMS_NOTICE_GAP_MS + 20), [a])
    f.take(10_000)
    assert.equal(f.size, 0, 'nothing kept once the gaps are over')
    f.hold(b)
    assert.deepEqual(f.take(10_001), [b], 'a held change (congestion) goes at the next take')
  })
})

describe('the boards watched from afar', () => {
  test('over the ceiling, the watch renewed longest ago gives its place and is ended at tetherd; asked again, it comes back', async () => {
    const asked: string[] = []
    let now = 1_000
    let refuse = false
    const f = itemsFamily({
      reads: { read: async (op, args) => { asked.push(`${op.slice('items.board.'.length)} ${String(args.id)}`); if (refuse) throw new ReadError('refused', 'x'); return {} } },
      slots: () => [], extensions: [], home: HOME, now: () => now, log: () => {},
    } as AfarHouse)
    const watch = async (id: string, device = 'phone'): Promise<boolean> => (await f.serve('items.board.watch', { id }, () => false, [], device)).ok
    const id = (i: number): string => `b_${String(i).padStart(7, '0')}`
    for (let i = 0; i < 200; i++) assert.equal(await watch(id(i)), true)
    assert.equal(asked.length, 200)
    now += 120_000
    assert.equal(await watch(id(0)), true)
    asked.length = 0
    refuse = true
    assert.equal(await watch(id(998)), false)
    assert.deepEqual(asked.splice(0), [`watch ${id(998)}`], 'one that tetherd refuses takes no place')
    refuse = false
    assert.equal(await watch(id(200)), true)
    assert.deepEqual(asked.splice(0), [`watch ${id(200)}`, `unwatch ${id(1)}`], 'the first was said again')
    assert.equal(await watch(id(1)), true)
    assert.deepEqual(asked.splice(0), [`watch ${id(1)}`, `unwatch ${id(2)}`])
    f.take(now + 5 * 60_000 + 1, () => true)
    assert.equal(asked.length, 200, 'never more than the ceiling')
  })

  test('a device over its ceiling lets go of its own oldest, never of one another device watches; tetherd is told when the last lets go', async () => {
    const asked: string[] = []
    let now = 1_000
    const f = itemsFamily({
      reads: { read: async (op, args) => { asked.push(`${op.slice('items.board.'.length)} ${String(args.id)}`); return {} } },
      slots: () => [], extensions: [], home: HOME, now: () => now, log: () => {},
    } as AfarHouse)
    const watch = (device: string, id: string) => f.serve('items.board.watch', { id }, () => false, [], device)
    const id = (i: number): string => `b_${String(i).padStart(7, '0')}`
    await watch('quiet', 'b_quiet00')
    await watch('quiet', id(0))
    for (let i = 0; i < 200; i++) await watch('greedy', id(i))
    assert.equal(asked.filter((a) => a === `watch ${id(0)}`).length, 1, 'a board two devices watch is asked for once')
    asked.length = 0
    for (let i = 200; i < 500; i++) await watch('greedy', id(i))
    const ended = asked.filter((a) => a.startsWith('unwatch'))
    assert.deepEqual(ended, Array.from({ length: 299 }, (_, i) => `unwatch ${id(i + 1)}`), 'its own, the oldest first; the shared one stays for the other')
    asked.length = 0
    now += 4 * 60_000
    await watch('quiet', 'b_quiet00')
    assert.equal(asked.length, 0, 'still watched: tetherd is not asked again')
    f.take(now + 2 * 60_000, () => true)
    assert.equal(asked.length, 201, 'the ones nobody said again: the 200 of one, and the shared one')
    assert.ok(asked.includes(`unwatch ${id(0)}`) && !asked.includes('unwatch b_quiet00'))
  })
})

describe('issues, boards and efforts through a real House', () => {
  let bench: HouseBench
  let s: DeviceSession
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const deviceId = (): string => toHex(bench.device.result!.deviceId)
  const allScopes: string[] = []
  const scopes = (list: readonly string[]): void => {
    const d = bench.registry.get(deviceId())!
    d.scopes = [...list]
    bench.house.upsertDevice(structuredClone(d))
  }
  const OP = (n: keyof typeof OP_CODES): number => OP_CODES[n]
  const request = async (body: { name: string; args: Record<string, unknown> }): Promise<{ result: unknown }> => {
    calls.push({ name: body.name, args: body.args })
    if (body.args.issue === 404) throw Object.assign(new Error(`a issue não existe em ${HOME}`), { code: 'no-issue' })
    if (body.args.issue === 409) throw Object.assign(new Error('já resolvida'), { code: 'settled' })
    if (body.name === 'list') return { result: { issues: [SUMMARY], total: 1, counts: { planning: 0, doing: 1, presenting: 0, closed: 0 } } }
    if (body.name === 'resolve') return { result: { acted: true, rev: 5, summary: SUMMARY } }
    return { result: {} }
  }

  before(async () => {
    bench = await startHouseBench({
      origin: ORIGIN, reads: pipeReads(request as never), writes: pipeWrites(request as never), userHome: HOME,
      limits: { hsPerTicketPerMin: 1_000 },
    })
    allScopes.push(...bench.registry.get(deviceId())!.scopes)
    await registerAndUnlock(bench.fresh, bench.device.kD.pub)
    s = bench.fresh
  })
  after(async () => { await bench?.stop() })

  test('a new pairing holds items and items:write; a read and an act reach their pairs with the rebuilt arguments; refusals by code', async () => {
    assert.ok(allScopes.includes('items') && allScopes.includes('items:write'))
    calls.length = 0
    const listed = await s.request(OP('issues.list'), { withYou: true })
    assert.equal(listed.status, RES_STATUS.ok)
    assert.equal(JSON.stringify(listed.body).includes(LOGIN), false)
    assert.equal((listed.body.issues as { title: string }[])[0]!.title, 'conserta ~\\obra')
    const acted = await s.request(OP('issues.resolve'), { issue: 7, item: 'q1', answer: 'sim' }, { actId: actId() })
    assert.deepEqual([acted.status, acted.body.acted, acted.body.rev], [RES_STATUS.ok, true, 5])
    assert.deepEqual(calls.map((c) => [c.name, c.args]), [['list', { with_you: true, limit: ITEMS_PAGE_MAX }], ['resolve', { issue: 7, item: 'q1', answer: 'sim' }]])
    assert.deepEqual(await s.request(OP('issues.read'), { issue: 404 }), { status: RES_STATUS.notFound, body: { error: 'no-issue' } })
    assert.deepEqual(await s.request(OP('issues.close'), { issue: 409 }, { actId: actId() }), { status: RES_STATUS.failed, body: { error: 'settled' } })
    assert.equal((await s.request(OP('issues.read'), { issue: 7, extra: 1 })).status, RES_STATUS.badRequest)
    assert.equal((await s.request(OP('issues.read'), { issue: '../x' })).status, RES_STATUS.badRequest)
    assert.ok(bench.audits().some((n) => (n as { act?: string }).act === 'issues.resolve'))
    assert.equal(JSON.stringify(bench.notes).includes('sim'), false, 'the answer never reaches the audit')
  })

  test('items.changed: a burst on one item is one notice now and one after the gap; never the payload', async () => {
    const from = s.events.length
    const changed = (): Record<string, unknown>[] => s.events.slice(from).filter((e) => e.evt === EVT.itemsChanged.code).map((e) => e.body)
    for (let i = 0; i < 10; i++) bench.house.extEvent('issues', 'issue', { id: 'i_abc1234', rev: i, summary: SUMMARY })
    bench.house.extEvent('efforts', 'effort', { id: 'e1', summary: { title: HOME } })
    bench.house.extEvent('boards', 'board', { id: 'b_abc1234', board: { name: 'x' } })
    await until(() => (changed().length >= 4 ? true : undefined), 3_000, `the notices\n${JSON.stringify(changed())}`)
    await tick(ITEMS_NOTICE_GAP_MS + 300)
    assert.deepEqual(changed(), [
      { kind: 'issue', id: 'i_abc1234' }, { kind: 'effort', id: 'e1' }, { kind: 'board', id: 'b_abc1234' },
      { kind: 'issue', id: 'i_abc1234' },
    ], 'ten changes of one issue: two notices')
  })

  test('without items:write a device reads but does not act; without items it gets no notice and no read', async () => {
    scopes(allScopes.filter((x) => x !== 'items:write'))
    assert.equal((await s.request(OP('issues.close'), { issue: 7 }, { actId: actId() })).status, RES_STATUS.noScope)
    assert.equal((await s.request(OP('efforts.answer'), { effort: 'e1', decision: 'd1', choice: 0 }, { actId: actId() })).status, RES_STATUS.noScope)
    assert.equal((await s.request(OP('boards.list'), {})).status, RES_STATUS.ok)
    scopes(allScopes.filter((x) => x !== 'items:write' && x !== 'items'))
    assert.equal((await s.request(OP('issues.list'), {})).status, RES_STATUS.noScope)
    const from = s.events.length
    bench.house.extEvent('issues', 'issue', { id: 'i_zzz9999' })
    await tick(ITEMS_NOTICE_GAP_MS + 300)
    assert.deepEqual(s.events.slice(from).filter((e) => e.evt === EVT.itemsChanged.code), [])
    scopes(allScopes)
  })
})
