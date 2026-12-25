// What an act does, on both records of the issues (issues-store-kits.ts): what it answers and announces, what it refuses, in what
// order acts land, and what is there when the store is opened again. What each record keeps in its files has tests of its own.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { applyItem, askQuestion } from '../../extensions/issues/item-rules.ts'
import { endHolds } from '../../extensions/issues/hold-rules.ts'
import { applyOutline } from '../../extensions/issues/outline-rules.ts'
import { closeIssue, pauseIssue, reopenIssue, resumeIssue, setIssue, takeBackToPlanning } from '../../extensions/issues/rules.ts'
import type { IssuesStore } from '../../extensions/issues/daemon/store.ts'
import { writeCalls } from '../../extensions/issues/hold-watch.ts'
import { ANA, askIn, BIA, code, create, GUGA, KITS } from './issues-store-kits.ts'

const step = (s: IssuesStore, id: string, state: 'planned' | 'doing' | 'done', p = 'p1') => s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids: [p], state }, stamp))

for (const kit of KITS) describe(kit.name, () => {
  test('an issue is born whole, with rev 1 and its items announced only by the summary; opened again it is the same', async () => {
    const home = await kit.home()
    const a = home.open()
    const r = await create(a.s, 'Deploy da loja', { description: '# Por quê\r\n\r\nporque sim  \n', plan: 'Marco\n  > um\n  dois', deliverables: [{ text: 'a tela', milestone: 'p1' }], tags: ['loja'], channel: 'c_1', desk: 'desk-2' })
    assert.deepEqual([r.doc.rev, r.issue.number, r.issue.owner, r.issue.to, r.issue.channel, r.issue.desk], [1, 1, 'a1', 'user', 'c_1', 'desk-2'])
    assert.deepEqual(r.doc.plan.map((i) => [i.id, i.parent, i.state]), [['p1', undefined, 'planned'], ['p2', 'p1', 'doing'], ['p3', 'p1', 'planned']])
    assert.deepEqual(a.events, [{ id: r.issue.id, rev: 1, summary: r.summary }])
    assert.deepEqual((await a.s.activity(r.issue.id)).map((e) => [e.n, e.act]), [[3, 'add'], [2, 'add'], [1, 'create']])
    const { changed: _c, removed: _r, entries: _e, ...born } = r
    const read = await a.s.get(r.issue.id)
    assert.deepEqual(read, born)
    assert.equal(read.description, '# Por quê\r\n\r\nporque sim  \n')
    const activity = await a.s.activity(r.issue.id)
    await a.s.dispose()
    const b = home.open()
    assert.deepEqual([await b.s.get(r.issue.id), await b.s.activity(r.issue.id), (await b.s.list()).issues, b.events], [born, activity, [r.summary], []])
  })

  test('refused, a birth leaves nothing and takes no number; two at once get their own', async () => {
    const { s, writes } = (await kit.home()).open()
    await assert.rejects(s.create({ title: 'x', person: GUGA, plan: 'um' }, GUGA), code('agent-only'))
    await assert.rejects(create(s, 'x', { plan: '   fora' }), code('bad-line'))
    assert.deepEqual([writes, (await s.list()).total], [[], 0])
    const [a, b] = await Promise.all([create(s, 'a'), create(s, 'b')])
    assert.deepEqual([a.issue.number, b.issue.number, s.idOfNumber(2), s.numberOf(a.issue.id), s.idOfNumber(3)], [1, 2, b.issue.id, 1, undefined])
  })

  test('an act on the items: the answer, the event and the list say the same; two at once both land', async () => {
    const { s, events } = (await kit.home()).open()
    const { issue: { id } } = await create(s)
    events.length = 0
    const r = await askIn(s, id, 'qual porta?')
    assert.equal(r.doc.rev, 2)
    assert.deepEqual(events, [{ id, rev: 2, summary: r.summary, items: r.doc.questions }])
    assert.deepEqual((await s.list()).issues[0], r.summary)
    const [a, b] = await Promise.all([askIn(s, id, 'uma?'), askIn(s, id, 'outra?', BIA)])
    assert.deepEqual([a.doc.rev, b.doc.rev], [3, 4])
    const { doc } = await s.get(id)
    assert.deepEqual([doc.rev, doc.updatedBy, doc.questions.map((q) => [q.id, q.text])], [4, 'b1', [['q1', 'qual porta?'], ['q2', 'uma?'], ['q3', 'outra?']]])
  })

  test('an act that changes nothing, or is refused, writes and announces nothing, and the queue goes on', async () => {
    const { s, writes, events } = (await kit.home()).open()
    const { issue: { id } } = await create(s, 'Deploy', { plan: 'um' })
    writes.length = events.length = 0
    const same = await step(s, id, 'planned')
    assert.deepEqual([same.doc.rev, same.entries], [1, []])
    await s.actOnIssue(id, ANA, ({ issue }, stamp) => setIssue(issue, { title: 'Deploy' }, stamp))
    await assert.rejects(step(s, id, 'done', 'p9'), code('no-item'))
    await assert.rejects(askIn(s, 'i_zzzzzzz', 'cadê?'), code('no-issue', /i_zzzzzzz não existe/))
    await assert.rejects(s.get('i_zzzzzzz'), code('no-issue'))
    await assert.rejects(s.activity('i_zzzzzzz'), code('no-issue'))
    assert.deepEqual([writes, events], [[], []])
    await askIn(s, id, 'a fila segue?')
  })

  test('an act on the issue itself leaves rev, and says when the description changed', async () => {
    const { s, events } = (await kit.home()).open()
    const { issue: { id } } = await create(s, 'Deploy', { description: 'antes' })
    events.length = 0
    const r = await s.actOnIssue(id, GUGA, ({ issue }, stamp) => ({ ...setIssue(issue, { title: 'Outro', description: true }, stamp), description: 'corpo' }))
    const t = await s.actOnIssue(id, GUGA, ({ issue }, stamp) => setIssue(issue, { title: 'Mais um', tags: ['x'], owner: BIA }, stamp))
    assert.deepEqual(events, [{ id, rev: 1, summary: r.summary, description: true }, { id, rev: 1, summary: t.summary }])
    const now = await s.get(id)
    assert.deepEqual([now.description, now.issue.title, now.issue.tags, now.issue.ownerName, now.issue.updatedBy], ['corpo', 'Mais um', ['x'], 'bia', 'user'])
  })

  test('an act on one item of a plan of 1,000 announces one item', async () => {
    const { s, events } = (await kit.home()).open()
    const { issue: { id } } = await create(s, 'Grande', { plan: Array.from({ length: 1000 }, (_, i) => `item ${i}`).join('\n') })
    events.length = 0
    await step(s, id, 'doing', 'p500')
    assert.equal(events.length, 1)
    assert.deepEqual(events[0]!.items!.map((i) => [i.id, 'prev' in i && i.prev]), [['p500', 'p499']])
    assert.ok(JSON.stringify(events[0]).length < 2000)
  })

  test('the plan as an outline, moved and taken out, reads back in the same order after a restart', async () => {
    const home = await kit.home()
    const a = home.open()
    const { issue: { id } } = await create(a.s, 'Plano', { plan: 'A\n  a1\n  a2\nB\n  b1\nC' })
    const shape = (doc: { plan: readonly { id: string; parent?: string | undefined }[] }) => doc.plan.map((p) => `${p.parent ?? ''}/${p.id}`)
    await a.s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids: ['p6'], move: { before: 'p1' } }, stamp))
    const added = await a.s.actOnItems(id, ANA, (doc, stamp) => applyOutline(doc, { outline: 'a3\na4', under: 'p1' }, stamp))
    const gone = await a.s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids: ['p2'], remove: true }, stamp))
    assert.ok(added.doc.plan.length === 8 && gone.doc.plan.length === 7)
    assert.deepEqual(gone.removed, ['p2'])
    await a.s.dispose()
    const b = home.open()
    const { doc } = await b.s.get(id)
    assert.deepEqual(shape(doc), shape(gone.doc))
    const next = await b.s.actOnItems(id, ANA, (d, stamp) => applyOutline(d, { outline: 'D' }, stamp))
    assert.equal(next.doc.plan.at(-1)!.id, 'p9', 'the number of one that went is not given again')
  })

  test('done even when the activity cannot be written: that is logged', async () => {
    const home = await kit.home()
    const { s, events, logs } = home.open()
    const { issue: { id } } = await create(s)
    events.length = 0
    home.down = 'activity'
    assert.equal((await askIn(s, id, 'e agora?')).doc.rev, 2)
    assert.equal(events.length, 1)
    assert.match(logs[0]!, /atividade|activity/)
    assert.match(logs[0]!, /disco cheio/)
  })

  test('the act that starts the issue dates the start, once; it does not go back by itself; a plan born under way starts at birth', async () => {
    const home = await kit.home()
    const { s, events } = home.open()
    const { issue: { id }, summary } = await create(s, 'um', { plan: 'a\nb' })
    assert.equal(summary.started, false)
    const doing = await step(s, id, 'doing')
    assert.deepEqual([doing.issue.started, doing.summary.started, events.at(-1)!.summary!.started], [doing.doc.updated, true, true])
    const back = await step(s, id, 'planned')
    assert.deepEqual([back.issue.started, back.summary.started], [doing.doc.updated, true])
    const born = await create(s, 'dois', { plan: 'x a' })
    assert.deepEqual([born.summary.started, born.issue.started], [true, born.issue.created])
    await s.dispose()
    assert.equal((await home.open().s.get(id)).issue.started, doing.doc.updated)
  })

  test('taken back to planning it stays so; closing, pausing and reopening leave it; the next work starts it again', async () => {
    const home = await kit.home()
    const a = home.open()
    const { issue: { id } } = await create(a.s, 'um', { plan: 'x a' })
    const acted = await a.s.actOnIssue(id, GUGA, ({ issue }, stamp) => ({ issue: { ...issue, started: false, updated: stamp.at }, entries: [{ at: stamp.at, by: stamp.by, byName: stamp.byName, act: 'set', text: 'voltou a issue a planejar' }] }))
    assert.equal(acted.summary.started, false)
    await a.s.actOnIssue(id, GUGA, ({ issue }, stamp) => pauseIssue(issue, 'suspended', {}, stamp))
    await a.s.actOnIssue(id, GUGA, ({ issue }, stamp) => closeIssue(issue, undefined, stamp))
    await a.s.actOnIssue(id, GUGA, ({ issue }, stamp) => reopenIssue(issue, undefined, stamp))
    await a.s.dispose()
    const b = home.open()
    const read = await b.s.get(id)
    assert.deepEqual([read.issue.started, read.summary.started, read.issue.pause], [false, false, undefined])
    await step(b.s, id, 'planned')
    const again = await step(b.s, id, 'doing')
    assert.deepEqual([again.issue.started, again.summary.started], [again.doc.updated, true])
  })

  test('an act on the items and the issue tells one event; stopped after the items, what they say stands, is told and recorded, and the act can be repeated', async () => {
    const home = await kit.home()
    const { s, events, logs } = home.open()
    const back = (id: string) => s.actOnIssue(id, GUGA, ({ issue, doc }, stamp) => ({ ...takeBackToPlanning(issue, doc, stamp), items: endHolds(doc, stamp) }))
    const held = async (title: string): Promise<string> => {
      const { issue: { id } } = await create(s, title, { plan: 'a' })
      await s.actOnItems(id, ANA, (doc, stamp) => askQuestion(doc, { question: 'qual?', holds: 'p1' }, stamp, id))
      events.length = 0
      return id
    }
    const r = await back(await held('um'))
    assert.deepEqual([r.issue.started, r.doc.plan[0]!.state, r.doc.rev, events.length, events[0]!.summary!.started, events[0]!.items!.map((i) => i.id)], [false, 'planned', 3, 1, false, ['p1']])
    assert.deepEqual(r.entries.map((e) => e.act), ['set', 'state'])

    const two = await held('dois')
    home.down = 'issue'
    await assert.rejects(back(two), /só parte foi feita.*caiu.*Repita/)
    home.down = undefined
    const half = await s.get(two)
    assert.deepEqual([half.doc.plan[0]!.state, typeof half.issue.started, half.summary.hold], ['planned', 'string', undefined], 'started, with nothing impeding it')
    assert.deepEqual([events.length, events[0]!.summary!.started], [1, true])
    assert.match((await s.activity(two))[0]!.text, /estava \S+: qual\?/, 'what held it is kept')
    assert.equal(logs.length, 1)
    const again = await back(two)
    assert.deepEqual([again.issue.started, again.entries.length], [false, 1])
  })

  test('pausing and resuming recompute the stage of the summary, the list and the event', async () => {
    const { s, events } = (await kit.home()).open()
    const asked = await create(s, 'pergunta')
    await askIn(s, asked.issue.id, 'quando?')
    assert.equal((await s.get(asked.issue.id)).summary.stage, 'planning', 'a question starts nothing')
    const one = await create(s, 'um', { plan: '> a' })
    assert.equal((await s.get(one.issue.id)).summary.stage, 'doing')
    const paused = await s.actOnIssue(one.issue.id, GUGA, ({ issue }, stamp) => pauseIssue(issue, 'suspended', { back: { issue: { id: asked.issue.id, number: 1 } } }, stamp))
    assert.deepEqual([paused.summary.stage, paused.summary.pause!.canReturn], ['impeded', false], 'paused after it started: nobody works on it')
    assert.deepEqual((await s.list({ closed: true })).issues.filter((x) => x.id === one.issue.id).map((x) => x.stage), ['impeded'], 'the list follows')
    await s.actOnIssue(asked.issue.id, GUGA, ({ issue }, stamp) => closeIssue(issue, undefined, stamp))
    assert.equal((await s.list({ canReturn: true })).issues[0]!.pause!.canReturn, true, 'what it waited for closed')
    const back = await s.actOnIssue(one.issue.id, GUGA, ({ issue }, stamp) => resumeIssue(issue, undefined, stamp))
    assert.deepEqual([back.summary.stage, events.at(-1)!.summary!.stage], ['doing', 'doing'])
  })

  test('what the clock follows is known from memory, never leaves with a summary, and is there after a restart, with the calls it made', async () => {
    const home = await kit.home()
    const a = home.open()
    const { issue: { id } } = await create(a.s, 'A', { plan: 'um' })
    await create(a.s, 'nada a seguir', { plan: 'um' })
    assert.deepEqual(a.s.watches(), [])
    const hold = { reason: 'falta', plan: 'espero', wait: { resource: 'internet' as const }, review: '2h' }
    const r = await a.s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids: ['p1'], state: 'blocked', hold }, stamp))
    const { wait, review, every, at } = r.doc.plan[0]!.hold!
    const kept = { id: 'p1', wait, review, every, at, since: at }
    const followed = (s: IssuesStore) => s.watches().map(({ summary, watch }) => [summary.id, watch.holds, 'watch' in summary])
    assert.deepEqual([followed(a.s), 'watch' in r.summary, 'watch' in a.events.at(-1)!.summary!], [[[id, [kept], false]], false, false])
    const call = await a.s.actOnItems(id, ANA, (doc, stamp) => writeCalls(doc, [{ id: 'p1', why: 'due' }], { owner: 'Ana', to: { to: 'user', toName: 'Guga' } }, stamp).result)
    const { woke } = call.doc.plan[0]!.hold!
    assert.deepEqual([woke!.why, woke!.n, call.doc.rev], ['due', 1, 3])
    assert.deepEqual(followed(a.s), [[id, [{ ...kept, woke }], false]])
    await a.s.dispose()
    const b = home.open({ hour: 9, seed: 50 })
    await b.s.ready
    assert.deepEqual([followed(b.s), (await b.s.get(id)).doc.rev], [[[id, [{ ...kept, woke }], false]], 3])
  })

  test('when the owner is asked is worked out as the summary leaves, in the list, the event and the answer, only for what stopped', async () => {
    const at = '2026-12-13T08:00:00.000Z'
    const asked: (string | undefined)[] = []
    const { s, events } = (await kit.home()).open({ ask: (issue) => { asked.push(issue.owner); return { at } } })
    const going = (await create(s, 'anda', { plan: '> um' })).issue.id
    const { issue: { id } } = await create(s, 'parou', { plan: '> um\ndois' })
    assert.deepEqual(asked, [], 'under way, nothing is asked about')
    const r = await step(s, id, 'done')
    assert.deepEqual([r.summary.stage, r.summary.ask, events.at(-1)!.summary!.ask, (await s.get(id)).summary.ask], ['impeded', { at }, { at }, { at }])
    assert.deepEqual((await s.list()).issues.map((x) => [x.id, x.ask]).sort(), [[going, undefined], [id, { at }]].sort())
    assert.ok(asked.every((x) => x === 'a1'))
    const closed = await s.actOnIssue(id, GUGA, ({ issue }, stamp) => closeIssue(issue, undefined, stamp))
    assert.equal(closed.summary.ask, undefined, 'closed, nothing is asked')
  })

  test('an act that only leaves a line dates the issue all the same, also after a restart', async () => {
    const home = await kit.home()
    const a = home.open()
    const { issue: { id } } = await create(a.s)
    const r = await a.s.actOnIssue(id, BIA, ({ issue }, stamp) => ({ issue: { ...issue, updated: stamp.at, updatedBy: stamp.by, updatedByName: stamp.byName }, entries: [{ at: stamp.at, by: stamp.by, byName: stamp.byName, act: 'channel', text: 'não criou o canal' }] }))
    assert.deepEqual([r.summary.updatedBy, r.summary.updated > r.issue.created], ['b1', true])
    await a.s.dispose()
    assert.deepEqual((await home.open({ hour: 9 }).s.list()).issues, [r.summary])
  })
})
