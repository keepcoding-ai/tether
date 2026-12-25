// What the memory of the issues answers, on both records (issues-store-kits.ts): the filters, pages and counts of `list`, the closed
// ones, the channels, the numbers and the workflows, before and after the store is opened again.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeIssue, pauseIssue, reopenIssue, setChannel, setDesk, setIssue } from '../../extensions/issues/rules.ts'
import type { IssuesStore } from '../../extensions/issues/daemon/store.ts'
import type { Stage, Summary } from '../../extensions/issues/schema.ts'
import { ANA, askIn, BIA, code, create, GUGA, KITS, sorted } from './issues-store-kits.ts'

const closeIt = (s: IssuesStore, id: string) => s.actOnIssue(id, GUGA, ({ issue }, stamp) => closeIssue(issue, undefined, stamp))
const reopenIt = (s: IssuesStore, id: string) => s.actOnIssue(id, GUGA, ({ issue }, stamp) => reopenIssue(issue, undefined, stamp))
const tie = (s: IssuesStore, id: string, channel: string | undefined) => s.actOnIssue(id, ANA, ({ issue }, stamp) => setChannel(issue, channel, (c) => c, stamp))
const fold = (x: string): string => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
const newest = (a: Summary, b: Summary): number => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
type Q = NonNullable<Parameters<IssuesStore['list']>[0]>

/** `list` written the plain way, over the summaries the issues give when read one by one. */
function plainList(all: readonly Summary[], q: Q) {
  const words = fold(q.text ?? '').split(/\s+/).filter((w) => w !== '')
  const tag = q.tag === undefined ? undefined : fold(q.tag)
  const wanted = (st: Stage): boolean => (q.stage?.length ? q.stage.includes(st) : q.closed === true || st !== 'closed')
  const counts: Record<Stage, number> = { planning: 0, impeded: 0, doing: 0, presenting: 0, closed: 0 }
  const hits: Summary[] = []
  for (const x of all) {
    const hay = fold([`issue#${x.number}`, x.title, ...x.tags, x.ownerName ?? ''].join('\n'))
    if (q.owner !== undefined && x.owner !== q.owner) continue
    if (q.to !== undefined && x.to !== q.to) continue
    if (q.with_you && x.withYou === 0) continue
    if (tag !== undefined && !x.tags.some((t) => fold(t) === tag)) continue
    if (!words.every((w) => hay.includes(w))) continue
    counts[x.stage]++
    if (wanted(x.stage)) hits.push(x)
  }
  return { ids: hits.sort(newest).map((x) => x.id), total: hits.length, counts }
}
/** Every page of a query, walked by its cursor. */
async function walk(s: IssuesStore, q: Q) {
  const ids: string[] = []
  let cursor: string | undefined
  let first: { total: number; counts: Record<Stage, number> } | undefined
  do {
    const page = await s.list({ ...q, limit: 3, ...(cursor ? { cursor } : {}) })
    first ??= { total: page.total, counts: page.counts }
    ids.push(...page.issues.map((x) => x.id))
    cursor = page.next
  } while (cursor)
  return { ids, ...first! }
}
/** 24 issues: tags, two people, an owner, questions waiting, a channel; a third of them closed, one closed and reopened. */
async function mixed(s: IssuesStore): Promise<string[]> {
  const ids: string[] = []
  for (let i = 1; i <= 24; i++) {
    const { issue: { id } } = await create(s, `Tarefa ${i}${i % 4 === 0 ? ' Ação' : ''}`, { ...(i % 3 === 0 ? { tags: ['Loja'] } : {}), ...(i % 2 ? { to: BIA } : {}), ...(i % 5 === 0 ? { plan: '> andando' } : {}) })
    ids.push(id)
    if (i % 7 === 0) await askIn(s, id, `pergunta ${i}?`)
    if (i % 6 === 0) await tie(s, id, `c_${i}`)
    if (i % 3 === 1) await closeIt(s, id)
  }
  await reopenIt(s, ids[0]!)
  return ids
}
const QUERIES: Q[] = [
  {}, { closed: true }, { stage: ['closed'] }, { stage: ['doing', 'closed'] }, { stage: ['planning'] },
  { tag: 'loja' }, { tag: 'LOJA', closed: true }, { text: 'acao' }, { text: 'tarefa 1', closed: true }, { text: 'issue#7' }, { text: 'ana julia 9', closed: true },
  { to: 'b1' }, { to: 'b1', closed: true }, { owner: 'a1', stage: ['closed'] }, { with_you: true }, { with_you: true, closed: true },
]

for (const kit of KITS) describe(kit.name, () => {
  test('list answers every filter, page by page, as the issues read one by one say, and the same after a restart', async () => {
    const home = await kit.home()
    const a = home.open()
    const ids = await mixed(a.s)
    const check = async (s: IssuesStore, label: string): Promise<void> => {
      const all = await Promise.all(ids.map(async (id) => (await s.get(id)).summary))
      for (const q of QUERIES) assert.deepEqual(await walk(s, q), plainList(all, q), `${label} ${JSON.stringify(q)}`)
    }
    await check(a.s, 'as written')
    await a.s.flush()
    await check(a.s, 'after the flush')
    const list = await sorted(a.s)
    await a.s.dispose()
    const b = home.open()
    assert.deepEqual(await sorted(b.s), list)
    await check(b.s, 'after a restart')
    assert.deepEqual(b.events, [])
    await assert.rejects(b.s.list({ cursor: 'x' }), code('bad-arg', /next/))
  })

  test('#N, the channel, when it closed and get still find a closed issue, after a restart too; a new one gets the next number', async () => {
    const home = await kit.home()
    const a = home.open()
    await create(a.s, 'antes')
    const { issue: { id } } = await create(a.s, 'fechada')
    await tie(a.s, id, 'c_9')
    assert.deepEqual([a.s.closedAt(id), a.s.issuesOfChannel('c_9'), a.s.issuesOfChannel('c_2')], [undefined, [id], []])
    const { issue } = await closeIt(a.s, id)
    assert.deepEqual([a.s.idOfNumber(2), a.s.issuesOfChannel('c_9'), a.s.closedAt(id)], [id, [id], issue.closedAt])
    await a.s.dispose()
    const b = home.open({ seed: 50, hour: 9 })
    await b.s.ready
    assert.deepEqual([b.s.idOfNumber(2), b.s.numberOf(id), b.s.issuesOfChannel('c_9'), b.s.closedAt(id)], [id, 2, [id], issue.closedAt])
    assert.equal((await b.s.get(id)).summary.stage, 'closed')
    await b.s.actOnIssue(id, GUGA, ({ issue: i }, stamp) => setIssue(i, { title: 'Fechada, renomeada' }, stamp))
    assert.deepEqual(b.events.map((e) => [e.summary?.title, e.description]), [['Fechada, renomeada', undefined]])
    assert.deepEqual((await b.s.list({ closed: true, text: 'renomeada' })).issues.map((x) => x.id), [id])
    assert.equal((await create(b.s, 'nova')).issue.number, 3)
    await reopenIt(b.s, id)
    await tie(b.s, id, undefined)
    assert.deepEqual([b.s.closedAt(id), b.s.issuesOfChannel('c_9')], [undefined, []])
  })

  test('the channel and the desk filter count and list a closed issue of theirs; open_only neither lists nor counts it', async () => {
    const { s } = (await kit.home()).open()
    const { issue: { id: openId } } = await create(s, 'loja aberta')
    const { issue: { id } } = await create(s, 'loja fechada')
    await tie(s, id, 'c_9')
    await s.actOnIssue(id, ANA, ({ issue }, stamp) => setDesk(issue, 'desk-3', (d) => d, stamp))
    await closeIt(s, id)
    for (const q of [{ channel: 'c_9' }, { desk: 'desk-3' }] satisfies Q[]) {
      const shown = await s.list(q)
      assert.deepEqual([shown.issues.length, shown.counts.closed], [0, 1])
      const withClosed = await s.list({ ...q, closed: true })
      assert.deepEqual([withClosed.issues.map((x) => x.id), withClosed.counts.closed], [[id], 1])
    }
    assert.equal((await s.list({ channel: 'c_other', closed: true })).counts.closed, 0)
    const only = await s.list({ text: 'loja', open_only: true, closed: true })
    assert.deepEqual([only.issues.map((x) => x.id), only.total, only.counts.closed], [[openId], 1, 0])
    const usual = await s.list({ text: 'loja' })
    assert.deepEqual([usual.total, usual.counts.closed], [1, 1])
  })

  test('a hibernated issue is out of the list and the counts, told apart, unless it is asked for', async () => {
    const { s } = (await kit.home()).open()
    await create(s, 'à vista')
    const { issue: { id } } = await create(s, 'dorme')
    await s.actOnIssue(id, GUGA, ({ issue }, stamp) => pauseIssue(issue, 'hibernated', { batch: 'b7' }, stamp))
    const page = await s.list()
    assert.deepEqual([page.total, page.counts.planning, page.hibernated], [1, 1, 1])
    for (const q of [{ pause: 'any' }, { pause: 'hibernated' }, { batch: 'b7' }] satisfies Q[]) assert.deepEqual((await s.list(q)).issues.map((x) => x.id), [id])
    assert.equal((await s.list({ pause: 'suspended' })).total, 0)
  })

  test('who follows a workflow: the open ones named, the closed ones counted', async () => {
    const { s } = (await kit.home()).open()
    const workflow = { rules: ['medir'], wf: { from: 'w_0000001', fromName: 'Casa' } }
    const one = await create(s, 'um', { workflow })
    const two = await create(s, 'dois', { workflow })
    await create(s, 'sem')
    await closeIt(s, two.issue.id)
    const uses = await s.usesOf('w_0000001')
    assert.deepEqual([uses.open.map((x) => x.id), uses.closed, 'closed' in await s.usesOf('w_0000001', { closed: false }), [...await s.useCounts()]], [[one.issue.id], 1, false, [['w_0000001', 1]]])
    assert.deepEqual((await s.list({ workflow: 'w_0000001' })).issues.map((x) => x.id), [one.issue.id])
  })
})
