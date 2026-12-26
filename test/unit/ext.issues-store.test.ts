// The issues' record (extensions/issues/daemon/store.ts) over the real asynchronous io in temporary homes: what an act writes
// and announces, what the index costs, and what is found again after a restart, a crash or a hand edit. `spy` counts the calls.
import { after, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { realAtomicFs, writeAtomicSync } from '../../src/exec/atomic-write.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import { openIssuesStore, type IssuesStore, type StoreOptions } from '../../extensions/issues/daemon/store.ts'
import { applyItem, askQuestion } from '../../extensions/issues/item-rules.ts'
import { endHolds } from '../../extensions/issues/hold-rules.ts'
import { closeIssue, IssueError, pauseIssue, reopenIssue, resumeIssue, setIssue, takeBackToPlanning } from '../../extensions/issues/rules.ts'
import { IssueEvent, type Stage, type Summary } from '../../extensions/issues/schema.ts'
import { removeAll } from './temp-homes.ts'

const homes: string[] = []
after(() => removeAll(homes))

const GUGA = { id: 'user', name: 'Guga' }
const ANA = { id: 'a1', name: 'Ana Júlia' }
const BIA = { id: 'b1', name: 'bia' }
const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))

async function newHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-store-'))
  homes.push(home)
  return home
}

interface Opened { s: IssuesStore; calls: string[]; events: IssueEvent[]; logs: string[] }
/** One minute per reading of the clock, from `hour`; ids in sequence from `seed`. */
function open(home: string, o: { hour?: number; seed?: number; io?: Partial<DaemonIo> } & Pick<StoreOptions, 'flushMs' | 'ask'> = {}): Opened {
  const calls: string[] = []
  const logs: string[] = []
  const base = { ...fsIo, ...o.io }
  const io = Object.fromEntries(Object.entries(base).map(([name, fn]) => [name, (...args: string[]) => {
    calls.push(`${name} ${basename(args[0]!)}`)
    return (fn as (...a: string[]) => unknown)(...args)
  }])) as unknown as DaemonIo
  let tick = 0
  let n = o.seed ?? 0
  const s = openIssuesStore({
    io, home, log: (m) => logs.push(m), flushMs: o.flushMs ?? 60_000, ...(o.ask ? { ask: o.ask } : {}),
    now: () => new Date(Date.UTC(2026, 11, 12, o.hour ?? 8, tick++)), random: () => (n++).toString(36).padStart(7, '0'),
  })
  const events: IssueEvent[] = []
  s.onChange((e) => events.push(IssueEvent.parse(e)))
  return { s, calls, events, logs }
}
const create = (s: IssuesStore, title = 'Deploy', extra: object = {}) => s.create({ title, person: GUGA, ...extra }, ANA)
const askIn = (s: IssuesStore, id: string, question: string, who = ANA) => s.actOnItems(id, who, (doc, stamp) => askQuestion(doc, { question }, stamp))
const pathIn = (home: string, id: string, file: string): string => join(home, 'issues', id, file)
const count = (calls: readonly string[], call: string): number => calls.filter((c) => c === call).length
const sorted = async (s: IssuesStore) => (await s.list({ closed: true, limit: 200 })).issues

describe('when the owner is asked', () => {
  test('worked out as the summary leaves, in the list, the event and the answer, only for what stopped; in neither file', async () => {
    const home = await newHome()
    const at = '2026-12-13T08:00:00.000Z'
    const asked: (string | undefined)[] = []
    const { s, events } = open(home, { ask: (issue) => { asked.push(issue.owner); return { at } } })
    const going = (await create(s, 'anda', { plan: '> um' })).issue.id
    const { issue: { id } } = await create(s, 'parou', { plan: '> um\ndois' })
    assert.deepEqual(asked, [], 'under way, nothing is asked about')
    const r = await s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids: ['p1'], state: 'done' }, stamp))
    assert.deepEqual([r.summary.stage, r.summary.ask, events.at(-1)!.summary!.ask, (await s.get(id)).summary.ask], ['impeded', { at }, { at }, { at }])
    assert.deepEqual((await s.list()).issues.map((x) => [x.id, x.ask]).sort(), [[going, undefined], [id, { at }]].sort())
    assert.ok(asked.every((x) => x === 'a1'))
    await s.flush()
    assert.ok(!(await fsIo.readText(join(home, 'issues', 'index.json'))).includes('"ask"'))
    const closed = await s.actOnIssue(id, GUGA, ({ issue }, stamp) => closeIssue(issue, undefined, stamp))
    assert.equal(closed.summary.ask, undefined, 'closed, nothing is asked')
    await s.dispose()
    assert.ok(!(await fsIo.readText(join(home, 'issues', 'closed.json'))).includes('"ask"'))
  })
})

describe('an issue is born', () => {
  test('whole, in one write of each file, with rev 1 and its items announced only by the summary', async () => {
    const home = await newHome()
    const { s, calls, events } = open(home)
    const r = await create(s, 'Deploy da loja', { description: '# Por quê\r\n\r\nporque sim  \n', plan: 'Marco\n  > um\n  dois', deliverables: [{ text: 'a tela', milestone: 'p1' }], tags: ['loja'] })
    assert.equal(r.doc.rev, 1)
    assert.deepEqual([r.issue.number, r.issue.owner, r.issue.to], [1, 'a1', 'user'])
    assert.deepEqual(r.doc.plan.map((i) => i.id), ['p1', 'p2', 'p3'])
    assert.deepEqual(calls.filter((c) => /^(write|append)/.test(c)), ['writeTextAtomic items.json', 'appendText activity.jsonl', 'writeTextAtomic ISSUE.md'])
    assert.deepEqual(events, [{ id: r.issue.id, rev: 1, summary: r.summary }])
    assert.deepEqual((await s.activity(r.issue.id)).map((e) => [e.n, e.act]), [[3, 'add'], [2, 'add'], [1, 'create']])
    assert.equal((await s.get(r.issue.id)).description, '# Por quê\r\n\r\nporque sim  \n')
  })

  test('refused, it leaves nothing and takes no number', async () => {
    const home = await newHome()
    const { s, calls } = open(home)
    await assert.rejects(s.create({ title: 'x', person: GUGA, plan: 'um' }, GUGA), code('agent-only'))
    await assert.rejects(create(s, 'x', { plan: '   fora' }), code('bad-line'))
    assert.equal(calls.some((c) => /^(write|append|mkdirp)/.test(c)), false)
    assert.equal((await create(s)).issue.number, 1)
  })

  test('two at once get their own numbers', async () => {
    const { s } = open(await newHome())
    const [a, b] = await Promise.all([create(s, 'a'), create(s, 'b')])
    assert.deepEqual([a.issue.number, b.issue.number], [1, 2])
    assert.equal(s.idOfNumber(2), b.issue.id)
  })
})

describe('an items.json from before the passlist', () => {
  const at = '2026-12-01T10:00:00.000Z'
  const item = { at, by: 'a1', byName: 'ana', updated: at }
  const long = `conferir ${'x'.repeat(900)}`
  const old: {
    version: number; rev: number; next: number; updated: string; updatedBy: string; updatedByName: string
    questions: unknown[]; plan: unknown[]; yours: unknown[]
    deliverables: { id: string; text: string; description?: string; why?: string; how?: string; state: string; round: number; note?: string; decidedBy?: string; deliveredAt?: string; decidedAt?: string; at: string; by: string; byName: string; updated: string }[]
  } = {
    version: 1, rev: 7, next: 5, updated: at, updatedBy: 'a1', updatedByName: 'ana', questions: [], plan: [], yours: [],
    deliverables: [
      { id: 'd1', text: 'Relatório: o PDF do mês: final', why: 'v1', how: `- abre\r\n\r\n* tem capa\n1. tem índice\n2) ${long}\n- `, state: 'approved', round: 2, deliveredAt: at, decidedAt: at, decidedBy: 'user', ...item },
      { id: 'd2', text: `${'n'.repeat(81)}: longo demais para nome`, how: '10 páginas ou mais', state: 'returned', round: 1, note: 'falta', ...item },
      { id: 'd3', text: 'Sem como: ', state: 'planned', round: 1, ...item },
      { id: 'd4', text: 'http://x sem separador', state: 'parked', round: 1, ...item },
    ],
  }

  test('is read with every check, split names and the same states; it is written only when another act writes it', async () => {
    const home = await newHome()
    const { s } = open(home)
    const { issue: { id } } = await create(s)
    const file = pathIn(home, id, 'items.json')
    await fsIo.writeTextAtomic(file, JSON.stringify(old))
    const { doc } = await s.get(id)
    const [a, b, c, d] = doc.deliverables
    assert.deepEqual([a!.text, a!.description, a!.why, 'how' in a!], ['Relatório', 'o PDF do mês: final', 'v1', false])
    assert.deepEqual(a!.passlist, [{ id: 'c5', text: 'abre' }, { id: 'c6', text: 'tem capa' }, { id: 'c7', text: 'tem índice' }, { id: 'c8', text: long }])
    assert.deepEqual([b!.text, b!.description, b!.passlist], [old.deliverables[1]!.text, undefined, [{ id: 'c9', text: '10 páginas ou mais' }]])
    assert.deepEqual([c!.text, c!.passlist, d!.text, d!.passlist, doc.next, doc.rev], ['Sem como: ', [], 'http://x sem separador', [], 10, 7])
    assert.deepEqual(doc.deliverables.map((x) => [x.state, x.round, x.note, x.decidedBy]), old.deliverables.map((x) => [x.state, x.round, x.note, x.decidedBy]))
    assert.deepEqual((await s.get(id)).doc, doc, 'deterministic')
    assert.equal(await fsIo.readText(file), JSON.stringify(old), 'reading writes nothing')

    await askIn(s, id, 'segue?')
    const written = JSON.parse(await fsIo.readText(file)) as { next: number; deliverables: object[] }
    assert.deepEqual([written.next, written.deliverables], [11, doc.deliverables])
    assert.deepEqual((await s.get(id)).doc.deliverables, doc.deliverables, 'idempotent')
  })
})

describe('an act', () => {
  test('is one write of items.json and nothing else of the issues, whatever their number', async () => {
    const { s, calls, events } = open(await newHome())
    const { issue: { id } } = await create(s)
    for (let i = 0; i < 5; i++) await create(s, `outra ${i}`)
    calls.length = events.length = 0
    const r = await askIn(s, id, 'qual porta?')
    assert.equal(r.doc.rev, 2)
    assert.deepEqual(calls.filter((c) => /^(write|append)/.test(c)), ['writeTextAtomic items.json', 'appendText activity.jsonl'])
    assert.deepEqual([count(calls, 'tryReadText items.json'), count(calls, 'tryReadText ISSUE.md'), calls.some((c) => c.startsWith('readdir'))], [1, 1, false])
    assert.deepEqual(events, [{ id, rev: 2, summary: r.summary, items: r.doc.questions }])
    assert.deepEqual((await s.list()).issues.find((x) => x.id === id), r.summary)
  })

  test('two at once on one issue both land', async () => {
    const { s } = open(await newHome())
    const { issue: { id } } = await create(s)
    const [a, b] = await Promise.all([askIn(s, id, 'uma?'), askIn(s, id, 'outra?', BIA)])
    assert.deepEqual([a.doc.rev, b.doc.rev], [2, 3])
    const { doc } = await s.get(id)
    assert.deepEqual([doc.rev, doc.questions.map((q) => [q.id, q.text])], [3, [['q1', 'uma?'], ['q2', 'outra?']]])
  })

  test('that changes nothing, or is refused, writes and announces nothing', async () => {
    const { s, calls, events } = open(await newHome())
    const { issue: { id } } = await create(s, 'Deploy', { plan: 'um' })
    calls.length = events.length = 0
    const same = await s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids: ['p1'], state: 'planned' }, stamp))
    assert.deepEqual([same.doc.rev, same.entries], [1, []])
    await s.actOnIssue(id, ANA, ({ issue }, stamp) => setIssue(issue, { title: 'Deploy' }, stamp))
    await assert.rejects(s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids: ['p9'], state: 'done' }, stamp)), code('no-item'))
    assert.deepEqual(calls.filter((c) => /^(write|append)/.test(c)), [])
    assert.deepEqual(events, [])
    await askIn(s, id, 'a fila segue?')
  })

  test('on the issue itself writes ISSUE.md only, says when the description changed and keeps unknown keys', async () => {
    const home = await newHome()
    const { s, calls, events } = open(home)
    const { issue: { id } } = await create(s)
    const file = pathIn(home, id, 'ISSUE.md')
    await fsIo.writeTextAtomic(file, (await fsIo.readText(file)).replace('title:', 'cor: "azul"\nvazio: ""\ntitle:'))
    await s.get(id)
    calls.length = events.length = 0
    const r = await s.actOnIssue(id, GUGA, ({ issue }, stamp) => ({ ...setIssue(issue, { title: 'Outro', description: true }, stamp), description: 'corpo' }))
    assert.deepEqual(calls.filter((c) => /^(write|append)/.test(c)), ['writeTextAtomic ISSUE.md', 'appendText activity.jsonl'])
    assert.deepEqual(events, [{ id, rev: 1, summary: r.summary, description: true }])
    const text = await fsIo.readText(file)
    assert.match(text, /cor: "azul"/)
    assert.match(text, /vazio: ""/)
    assert.match(text, /\n---\ncorpo$/)
  })

  test('on one item of a plan of 1,000 announces one item', async () => {
    const { s, events } = open(await newHome())
    const { issue: { id } } = await create(s, 'Grande', { plan: Array.from({ length: 1000 }, (_, i) => `item ${i}`).join('\n') })
    events.length = 0
    await s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids: ['p500'], state: 'doing' }, stamp))
    assert.equal(events.length, 1)
    assert.deepEqual(events[0]!.items!.map((i) => [i.id, 'prev' in i && i.prev]), [['p500', 'p499']])
    assert.ok(JSON.stringify(events[0]).length < 2000)
  })

  test('is done even when the activity cannot be written: that is logged', async () => {
    const home = await newHome()
    const first = open(home)
    const { issue: { id } } = await create(first.s)
    const { s, events, logs } = open(home, { io: { appendText: () => Promise.reject(new Error('disco cheio')) } })
    assert.equal((await askIn(s, id, 'e agora?')).doc.rev, 2)
    assert.equal(events.length, 1)
    assert.match(logs[0]!, /activity\.jsonl: disco cheio/)
  })
})

describe('when the issue started', () => {
  const stored = async (home: string, id: string): Promise<string | undefined> => /^started: "?([^"\r\n]+)"?/m.exec((await fsIo.tryReadText(pathIn(home, id, 'ISSUE.md')))!)?.[1]
  const step = (s: IssuesStore, id: string, state: 'planned' | 'doing' | 'done') => s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids: ['p1'], state }, stamp))

  test('the act that starts it writes the mark with the items, once; a plan born under way starts at birth', async () => {
    const home = await newHome()
    const { s, calls, events } = open(home)
    const { issue: { id }, summary } = await create(s, 'um', { plan: 'a\nb' })
    assert.deepEqual([summary.started, await stored(home, id)], [false, undefined])
    calls.length = 0
    const doing = await step(s, id, 'doing')
    assert.deepEqual([doing.issue.started, doing.summary.started, await stored(home, id)], [doing.doc.updated, true, doing.doc.updated])
    assert.deepEqual(calls.filter((c) => c.startsWith('write')), ['writeTextAtomic items.json', 'writeTextAtomic ISSUE.md'])
    assert.equal(events.at(-1)!.summary!.started, true)
    calls.length = 0
    const back = await step(s, id, 'planned')
    assert.deepEqual([back.issue.started, back.summary.started], [doing.doc.updated, true], 'it does not go back by itself')
    assert.deepEqual(calls.filter((c) => c.startsWith('write')), ['writeTextAtomic items.json'])
    const born = await create(s, 'dois', { plan: 'x a' })
    assert.deepEqual([born.summary.started, await stored(home, born.issue.id)], [true, born.issue.created])
    await s.dispose()
    const again = open(home)
    assert.equal((await again.s.get(id)).issue.started, doing.doc.updated)
    await again.s.dispose()
  })

  test('an old record is inferred, and stored by the act that would take the evidence away', async () => {
    const home = await newHome()
    const a = open(home)
    const { issue: { id } } = await create(a.s, 'um', { plan: 'x a' })
    await a.s.flush()
    await a.s.dispose()
    const path = pathIn(home, id, 'ISSUE.md')
    await fsIo.writeTextAtomic(path, (await fsIo.tryReadText(path))!.replace(/^started:.*\r?\n/m, ''))
    const b = open(home)
    const old = await b.s.get(id)
    assert.deepEqual([old.issue.started, old.summary.started], [undefined, true])
    const back = await step(b.s, id, 'planned')
    assert.deepEqual([back.issue.started, back.summary.started, await stored(home, id)], [old.doc.plan[0]!.updated, true, old.doc.plan[0]!.updated])
    await b.s.dispose()
  })

  test('taken back, false is kept on disk and in the summary; closing, pausing and reopening leave it; the next work starts it again', async () => {
    const home = await newHome()
    const a = open(home)
    const { issue: { id } } = await create(a.s, 'um', { plan: 'x a' })
    const acted = await a.s.actOnIssue(id, GUGA, ({ issue }, stamp) => ({ issue: { ...issue, started: false, updated: stamp.at }, entries: [{ at: stamp.at, by: stamp.by, byName: stamp.byName, act: 'set', text: 'voltou a issue a planejar' }] }))
    assert.deepEqual([acted.summary.started, await stored(home, id)], [false, 'false'])
    await a.s.actOnIssue(id, GUGA, ({ issue }, stamp) => pauseIssue(issue, 'suspended', {}, stamp))
    await a.s.actOnIssue(id, GUGA, ({ issue }, stamp) => closeIssue(issue, undefined, stamp))
    await a.s.actOnIssue(id, GUGA, ({ issue }, stamp) => reopenIssue(issue, undefined, stamp))
    await a.s.dispose()
    const b = open(home)
    const read = await b.s.get(id)
    assert.deepEqual([read.issue.started, read.summary.started], [false, false])
    await step(b.s, id, 'planned')
    const again = await step(b.s, id, 'doing')
    assert.deepEqual([again.issue.started, again.summary.started], [again.doc.updated, true])
    await b.s.dispose()
  })

  test('an act on both files writes the items first and tells one event; with ISSUE.md failing, what the items say stands and the act can be repeated', async () => {
    const home = await newHome()
    let down = false
    const { s, calls, events, logs } = open(home, { io: { writeTextAtomic: (path, text) => (down && path.endsWith('ISSUE.md') ? Promise.reject(new Error('caiu')) : fsIo.writeTextAtomic(path, text)) } })
    const back = (id: string) => s.actOnIssue(id, GUGA, ({ issue, doc }, stamp) => ({ ...takeBackToPlanning(issue, doc, stamp), items: endHolds(doc, stamp) }))
    const held = async (title: string): Promise<string> => {
      const { issue: { id } } = await create(s, title, { plan: 'a' })
      await s.actOnItems(id, ANA, (doc, stamp) => askQuestion(doc, { question: 'qual?', holds: 'p1' }, stamp, id))
      calls.length = 0; events.length = 0
      return id
    }
    const one = await held('um')
    const r = await back(one)
    assert.deepEqual(calls.filter((c) => /^(write|append)/.test(c)), ['writeTextAtomic items.json', 'writeTextAtomic ISSUE.md', 'appendText activity.jsonl'])
    assert.deepEqual([r.issue.started, r.doc.plan[0]!.state, r.doc.rev, events.length, events[0]!.summary!.started, events[0]!.items!.map((i) => i.id)], [false, 'planned', 3, 1, false, ['p1']])
    assert.deepEqual(r.entries.map((e) => e.act), ['set', 'state'])

    const two = await held('dois')
    down = true
    await assert.rejects(back(two), /só parte foi feita.*caiu.*Repita/)
    down = false
    const half = await s.get(two)
    assert.deepEqual([half.doc.plan[0]!.state, typeof half.issue.started, half.summary.hold], ['planned', 'string', undefined], 'started, with nothing impeding it')
    assert.deepEqual([events.length, events[0]!.summary!.started], [1, true])
    assert.match((await s.activity(two))[0]!.text, /estava \S+: qual\?/, 'what held it is kept')
    assert.equal(logs.length, 1)
    const again = await back(two)
    assert.deepEqual([again.issue.started, again.entries.length], [false, 1])
    await s.dispose()
  })

  test('an index of shape 5 reads its issues again once and carries whether each started', async () => {
    const home = await newHome()
    const a = open(home)
    await create(a.s, 'um', { plan: 'x a' })
    await a.s.dispose()
    const index = join(home, 'issues', 'index.json')
    const file = JSON.parse((await fsIo.tryReadText(index))!) as { issues: Array<Record<string, unknown>> }
    for (const e of file.issues) { delete e.started; e.shape = 5 }
    await fsIo.writeTextAtomic(index, JSON.stringify(file))
    const b = open(home)
    assert.deepEqual((await sorted(b.s)).map((x) => x.started), [true])
    assert.equal(count(b.calls, 'tryReadText items.json'), 1)
    await b.s.dispose()
  })
})

describe('after a restart', () => {
  test('the folder gives the same state, without reading an issue that did not change', async () => {
    const home = await newHome()
    const a = open(home)
    const one = await create(a.s, 'Um', { plan: '> fazer', description: 'corpo' })
    await create(a.s, 'Dois')
    await askIn(a.s, one.issue.id, 'qual?')
    await a.s.actOnIssue(one.issue.id, GUGA, ({ issue }, stamp) => closeIssue(issue, 'chega', stamp))
    const before = { list: await sorted(a.s), one: await a.s.get(one.issue.id), activity: await a.s.activity(one.issue.id) }
    await a.s.dispose()
    const b = open(home)
    assert.deepEqual(await sorted(b.s), before.list)
    assert.equal(b.calls.some((c) => /Text (ISSUE\.md|items\.json)/.test(c)), false)
    assert.deepEqual([await b.s.get(one.issue.id), await b.s.activity(one.issue.id)], [before.one, before.activity])
    assert.deepEqual(b.events, [])
    await b.s.flush()
    assert.equal(count(b.calls, 'writeTextAtomic index.json'), 0)
  })

  test('without an index, or with a broken one, the list and the next number are the same', async () => {
    const home = await newHome()
    const a = open(home)
    for (const t of ['a', 'b', 'c']) await create(a.s, t)
    const list = await sorted(a.s)
    await a.s.dispose()
    const index = join(home, 'issues', 'index.json')
    for (const [n, spoil] of [() => fsIo.rm(index), () => fsIo.writeTextAtomic(index, '{"version":1,"issu')].entries()) {
      await spoil()
      const b = open(home, { seed: 100 + n, hour: 9 + n })
      assert.deepEqual((await sorted(b.s)).slice(n), list)
      assert.equal((await create(b.s, 'nova')).issue.number, 4 + n)
      await b.s.dispose()
    }
  })

  test('an index entry of an older shape of summary (no `shape`) is read again at boot; one of the current shape is trusted', async () => {
    const home = await newHome()
    const a = open(home)
    const one = await create(a.s, 'um')
    await askIn(a.s, one.issue.id, 'quando?')
    await a.s.dispose()
    const trusted = open(home)
    await sorted(trusted.s)
    assert.equal(count(trusted.calls, 'tryReadText items.json'), 0, 'a current entry reads no folder')
    await trusted.s.dispose()
    const index = join(home, 'issues', 'index.json')
    const file = JSON.parse((await fsIo.tryReadText(index))!) as { issues: Record<string, unknown>[] }
    for (const e of file.issues) delete e.shape
    await fsIo.writeTextAtomic(index, JSON.stringify(file))
    const b = open(home)
    const [read] = await sorted(b.s)
    assert.equal(count(b.calls, 'tryReadText items.json'), 1, 'the old shape is read again once')
    assert.ok(read!.askSince, 'and now carries what the pad needs')
    await b.s.dispose()
  })

  test('pausing and resuming recompute the stage of the summary, the index and the event', async () => {
    const home = await newHome()
    const a = open(home)
    const asked = await create(a.s, 'pergunta')
    await askIn(a.s, asked.issue.id, 'quando?')
    assert.equal((await a.s.get(asked.issue.id)).summary.stage, 'planning', 'a question starts nothing')
    const one = await create(a.s, 'um', { plan: '> a' })
    assert.equal((await a.s.get(one.issue.id)).summary.stage, 'doing')
    const paused = await a.s.actOnIssue(one.issue.id, GUGA, ({ issue }, stamp) => pauseIssue(issue, 'suspended', {}, stamp))
    assert.equal(paused.summary.stage, 'impeded', 'paused after it started: nobody works on it')
    assert.deepEqual((await sorted(a.s)).filter((x) => x.id === one.issue.id).map((x) => x.stage), ['impeded'], 'the index follows')
    const back = await a.s.actOnIssue(one.issue.id, GUGA, ({ issue }, stamp) => resumeIssue(issue, undefined, stamp))
    assert.equal(back.summary.stage, 'doing', 'resumed')
    await a.s.dispose()
  })
  test('an index of shape 4 reads open and closed issues again once, for the milestones, and stores them as shape 6', async () => {
    const home = await newHome()
    const a = open(home)
    const one = await create(a.s, 'um', { plan: 'M\n  x a\n  b' })
    const two = await create(a.s, 'dois', { plan: 'M\n  x a' })
    await a.s.actOnIssue(two.issue.id, GUGA, ({ issue }, stamp) => closeIssue(issue, undefined, stamp))
    await a.s.flush()
    await a.s.dispose()
    const files = ['index.json', 'closed.json'].map((f) => join(home, 'issues', f))
    const entries = async (path: string): Promise<Array<Record<string, unknown>>> => (JSON.parse((await fsIo.tryReadText(path))!) as { issues: Array<Record<string, unknown>> }).issues
    for (const path of files) {
      const file = JSON.parse((await fsIo.tryReadText(path))!) as { issues: Array<Record<string, unknown>> }
      for (const e of file.issues) { delete e.milestones; e.shape = 4 }
      await fsIo.writeTextAtomic(path, JSON.stringify(file))
    }
    const expected = [[one.issue.id, { done: 0, doing: 1, blocked: 0, all: 1 }], [two.issue.id, { done: 1, doing: 0, blocked: 0, all: 1 }]].sort()
    const found = async (s: IssuesStore): Promise<unknown[]> => (await sorted(s)).map((x) => [x.id, x.milestones]).sort()
    const b = open(home)
    assert.deepEqual(await found(b.s), expected)
    assert.equal(count(b.calls, 'tryReadText items.json'), 2, 'both are read again')
    await b.s.flush()
    await b.s.dispose()
    for (const path of files) assert.deepEqual((await entries(path)).map((e) => e.shape), [6])
    const c = open(home)
    assert.deepEqual(await found(c.s), expected)
    assert.deepEqual(await found(c.s), expected)
    assert.equal(count(c.calls, 'tryReadText items.json'), 0, 'once only')
    await c.s.dispose()
  })

  test('an index of shape 2 reads its issues again once, open and closed, with the right stage, and keeps nextNumber', async () => {
    const home = await newHome()
    const a = open(home)
    const one = await create(a.s, 'um')
    const two = await create(a.s, 'dois')
    await askIn(a.s, one.issue.id, 'quando?')
    await a.s.actOnIssue(two.issue.id, GUGA, ({ issue }, stamp) => closeIssue(issue, undefined, stamp))
    await a.s.flush()
    await a.s.dispose()
    const index = join(home, 'issues', 'index.json')
    const closedFile = join(home, 'issues', 'closed.json')
    const old = JSON.parse((await fsIo.tryReadText(index))!) as { nextNumber: number; issues: Array<Record<string, unknown>> }
    assert.ok(old.issues.every((e) => e.shape === 6), 'written as shape 6')
    for (const e of old.issues) { e.shape = 2; e.stage = 'presenting' } // the old rule said so
    await fsIo.writeTextAtomic(index, JSON.stringify(old))
    const closed = JSON.parse((await fsIo.tryReadText(closedFile))!) as { issues: Array<Record<string, unknown>> }
    for (const e of closed.issues) e.shape = 2
    await fsIo.writeTextAtomic(closedFile, JSON.stringify(closed))
    const b = open(home)
    const listed = await sorted(b.s)
    assert.deepEqual(listed.filter((x) => x.id === one.issue.id).map((x) => x.stage), ['planning'], 'the open issue has the stage of the new rule')
    assert.equal(count(b.calls, 'tryReadText items.json'), 2, 'both are read again')
    await b.s.flush()
    await b.s.dispose()
    const rewritten = JSON.parse((await fsIo.tryReadText(index))!) as { nextNumber: number; issues: Array<{ shape?: number; stage: string }> }
    assert.deepEqual([rewritten.nextNumber, rewritten.issues.map((e) => [e.shape, e.stage])], [old.nextNumber, [[6, 'planning']]])
    const c = open(home)
    await sorted(c.s)
    assert.equal(count(c.calls, 'tryReadText items.json'), 0, 'the second boot reads no folder')
    assert.equal(((await c.s.list({ stage: ['closed'] })).issues).length, 1, 'the closed one is still listed')
    assert.equal(count(c.calls, 'tryReadText items.json'), 0, 'nor does listing the closed one')
    await c.s.dispose()
  })

  test('only what changed after the last write of the index is read again; what is new comes in, what is gone goes out', async () => {
    const home = await newHome()
    const a = open(home)
    const [one, two, gone] = [await create(a.s, 'um'), await create(a.s, 'dois'), await create(a.s, 'três')]
    await a.s.flush()
    // The process dies here: these never reach the index.
    await askIn(a.s, two.issue.id, 'mudou?')
    const late = await create(a.s, 'quatro')
    await fsIo.rm(join(home, 'issues', gone.issue.id))
    const b = open(home)
    const list = await sorted(b.s)
    assert.deepEqual(new Set(list.map((x) => x.id)), new Set([one, two, late].map((r) => r.issue.id)))
    assert.equal(list.find((x) => x.id === two.issue.id)!.question, 'mudou?')
    assert.equal(count(b.calls, 'tryReadText items.json'), 2)
    assert.equal((await create(b.s, 'cinco', {})).issue.number, 5)
  })

  test('a broken folder stays out and as it was, its number is kept for it, and the others load', async () => {
    const home = await newHome()
    const a = open(home)
    const good = await create(a.s, 'boa')
    const bad = await create(a.s, 'ruim')
    const half = await create(a.s, 'metade')
    const file = pathIn(home, bad.issue.id, 'items.json')
    const spoiled = (await fsIo.readText(file)).replace('"rev": 1', '"rev": "um"')
    await fsIo.writeTextAtomic(file, spoiled)
    await fsIo.rm(pathIn(home, half.issue.id, 'ISSUE.md'))
    const { s, logs } = open(home, { seed: 50 })
    const page = await s.list()
    assert.deepEqual([page.issues.map((x) => x.id), page.broken], [[good.issue.id], 2])
    assert.ok(logs.some((l) => l.includes(file) && /rev/.test(l)))
    assert.ok(logs.some((l) => l.includes(pathIn(home, half.issue.id, 'ISSUE.md'))))
    await assert.rejects(askIn(s, bad.issue.id, 'grava?'), code('broken-file', /rev/))
    assert.equal(await fsIo.readText(file), spoiled)
    assert.equal((await create(s, 'nova')).issue.number, 3)
    // Repaired: it is back as soon as somebody opens it.
    await fsIo.writeTextAtomic(file, spoiled.replace('"um"', '1'))
    await s.get(bad.issue.id)
    assert.deepEqual([s.broken().map((b) => b.id), s.idOfNumber(2)], [[half.issue.id], bad.issue.id])
  })

  test('a creation cut before ISSUE.md was never an issue', async () => {
    const home = await newHome()
    const a = open(home, { io: { writeTextAtomic: (path, text) => (path.endsWith('ISSUE.md') ? Promise.reject(new Error('caiu')) : fsIo.writeTextAtomic(path, text)) } })
    await assert.rejects(create(a.s), /caiu/)
    assert.deepEqual([(await a.s.list()).total, a.events], [0, []])
    const b = open(home, { seed: 50 })
    assert.deepEqual([(await b.s.list()).total, b.s.broken().length], [0, 1])
    assert.equal((await create(b.s)).issue.number, 1)
  })
})

describe('the index in memory', () => {
  test('many acts are one write of it, after the delay', async () => {
    // The delay runs by the test's hand: however slow the disk is, it ends only when the test says so.
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
      const home = await newHome()
      let wrote = (): void => {}
      const written = new Promise<void>((done) => { wrote = done })
      const { s, calls } = open(home, { flushMs: 400, io: { writeTextAtomic: async (path, text) => { await fsIo.writeTextAtomic(path, text); if (path.endsWith('index.json')) wrote() } } })
      const { issue: { id } } = await create(s)
      for (let i = 0; i < 5; i++) await askIn(s, id, `${i}?`)
      mock.timers.tick(399)
      await new Promise((r) => setImmediate(r))
      assert.equal(count(calls, 'writeTextAtomic index.json'), 0)
      mock.timers.tick(1)
      await written
      const file = JSON.parse(await fsIo.readText(join(home, 'issues', 'index.json'))) as { issues: Summary[] }
      assert.equal(file.issues[0]!.questions, 5, 'the one write has every act')
      mock.timers.tick(4000)
      await s.dispose()
      assert.equal(count(calls, 'writeTextAtomic index.json'), 1)
    } finally { mock.timers.reset() }
  })

  test('a hand edit is followed by whoever reads, and the screen is told to read again', async () => {
    const home = await newHome()
    const { s, events } = open(home)
    const { issue: { id } } = await create(s, 'Antes')
    const file = pathIn(home, id, 'ISSUE.md')
    await fsIo.writeTextAtomic(file, (await fsIo.readText(file)).replace('"Antes"', '"Depois"'))
    events.length = 0
    assert.equal((await s.get(id)).issue.title, 'Depois')
    await s.get(id)
    assert.deepEqual(events.map((e) => [e.summary!.title, e.description]), [['Depois', true]])
    await fsIo.rm(join(home, 'issues', id))
    await assert.rejects(askIn(s, id, 'cadê?'), code('no-issue'))
    assert.deepEqual([events.at(-1), (await s.list()).total], [{ id, rev: 0 }, 0])
  })

  test('issues of a channel', async () => {
    const home = await newHome()
    const { s } = open(home)
    const { issue: { id } } = await create(s)
    await s.actOnIssue(id, ANA, ({ issue }, stamp) => ({ ...setIssue(issue, { title: 'Com canal' }, stamp), issue: { ...issue, channel: 'c_1' } }))
    assert.deepEqual([s.issuesOfChannel('c_1'), s.issuesOfChannel('c_2')], [[id], []])
    await s.dispose()
    const again = open(home)
    await again.s.ready
    assert.deepEqual(again.s.issuesOfChannel('c_1'), [id])
  })

  test('500 issues in pages, with total and counts, and no issue read', async () => {
    const home = await newHome()
    const a = open(home)
    for (let i = 1; i <= 500; i++) {
      const { issue: { id } } = await create(a.s, `Issue ${i}`, { ...(i % 5 === 0 ? { plan: '> andando', tags: ['Ação'] } : {}), ...(i % 2 ? { to: BIA } : {}) })
      if (i % 10 === 1) await a.s.actOnIssue(id, GUGA, ({ issue }, stamp) => closeIssue(issue, undefined, stamp))
    }
    await a.s.dispose()
    const { s, calls } = open(home)
    await s.ready
    calls.length = 0
    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    do {
      const page = await s.list({ limit: 200, ...(cursor ? { cursor } : {}) })
      assert.deepEqual([page.total, page.counts], [450, { planning: 350, impeded: 0, doing: 100, presenting: 0, closed: 50 }])
      seen.push(...page.issues.map((x) => x.id))
      cursor = page.next
      pages++
    } while (cursor)
    assert.deepEqual([pages, seen.length, new Set(seen).size], [3, 450, 450])
    // The screen's usual call costs no disk: the closed ones are a count in memory.
    assert.deepEqual(calls, [])

    const totals = async (q: Parameters<typeof s.list>[0]): Promise<number> => (await s.list(q)).total
    assert.equal(await totals({ closed: true }), 500)
    assert.equal(await totals({ stage: ['closed'] }), 50)
    const doing = await s.list({ stage: ['doing'], tag: 'acao', limit: 1 })
    assert.deepEqual([doing.total, doing.issues.length, doing.counts], [100, 1, { planning: 0, impeded: 0, doing: 100, presenting: 0, closed: 0 }])
    assert.deepEqual([await totals({ to: 'b1', closed: true }), await totals({ owner: 'b1' }), await totals({ with_you: true })], [250, 0, 0])
    assert.deepEqual([await totals({ text: 'ACAO' }), await totals({ text: '#250' }), await totals({ text: 'ana julia 499' })], [100, 1, 1])
    await assert.rejects(s.list({ cursor: 'x' }), code('bad-arg', /next/))
    // No issue is read: the 9 calls that list closed issues, or filter them to count them, read closed.json once each.
    assert.deepEqual(calls, Array(9).fill('tryReadText closed.json'))
  })
})

describe('a hand edit in the same instant as another write', () => {
  /** Every file says it was last written at the same time: the clock cannot tell edits apart. */
  const FIXED = 1_000_000
  const frozen = (hook?: (path: string) => Promise<void>): Partial<DaemonIo> => ({
    stat: async (path) => { await hook?.(path); return { ...(await fsIo.stat(path)), mtimeMs: FIXED } },
  })
  const edit = async (path: string, from: string, to: string): Promise<void> => fsIo.writeTextAtomic(path, (await fsIo.readText(path)).replace(from, to))

  test('of another size is followed, and the screen is told', async () => {
    const home = await newHome()
    const { s, events } = open(home, { io: frozen() })
    const { issue: { id } } = await create(s, 'Antes')
    await edit(pathIn(home, id, 'ISSUE.md'), '"Antes"', '"Bem depois"')
    events.length = 0
    assert.equal((await s.get(id)).issue.title, 'Bem depois')
    assert.deepEqual(events.map((e) => [e.summary!.title, e.description]), [['Bem depois', true]])
    assert.equal((await s.list()).issues[0]!.title, 'Bem depois')
  })

  test('of the SAME size is followed too', async () => {
    const home = await newHome()
    const { s, events } = open(home, { io: frozen() })
    const { issue: { id } } = await create(s, 'Antes')
    await edit(pathIn(home, id, 'ISSUE.md'), '"Antes"', '"Antis"')
    events.length = 0
    assert.equal((await s.get(id)).issue.title, 'Antis')
    assert.deepEqual(events.map((e) => [e.summary!.title, e.description]), [['Antis', true]])
  })

  test('landing between our write and the stat is not recorded as ours', async () => {
    const home = await newHome()
    let id = ''
    let issueStats = 0
    let armed = false
    const { s, events } = open(home, { io: frozen(async (path) => {
      if (!armed || !path.endsWith('ISSUE.md')) return
      // The act's own load is the first stat of ISSUE.md; the one after our write is the second.
      if (++issueStats === 2) await edit(pathIn(home, id, 'ISSUE.md'), '"Meio"', '"Mexo"')
    }) })
    id = (await create(s, 'Antes')).issue.id
    armed = true
    await s.actOnIssue(id, ANA, ({ issue }, stamp) => setIssue(issue, { title: 'Meio' }, stamp))
    events.length = 0
    assert.equal((await s.get(id)).issue.title, 'Mexo')
    assert.deepEqual(events.map((e) => [e.summary!.title, e.description]), [['Mexo', true]])
  })

  test('is found at boot when the size differs, reading only that issue', async () => {
    const home = await newHome()
    const a = open(home, { io: frozen() })
    const one = await create(a.s, 'Antes')
    const two = await create(a.s, 'Outra')
    await a.s.dispose()
    await edit(pathIn(home, one.issue.id, 'ISSUE.md'), '"Antes"', '"Bem depois"')
    const b = open(home, { io: frozen() })
    const list = await sorted(b.s)
    assert.deepEqual(list.map((x) => x.title).sort(), ['Bem depois', 'Outra'])
    assert.equal(count(b.calls, 'tryReadText ISSUE.md'), 1)
    assert.equal(two.issue.id !== one.issue.id, true)
  })

  test('an index of the old format (no sizes, no hashes) is read again, whole, without failing', async () => {
    const home = await newHome()
    const a = open(home, { io: frozen() })
    const one = await create(a.s, 'Um')
    await create(a.s, 'Dois')
    const before = await sorted(a.s)
    await a.s.dispose()
    const index = join(home, 'issues', 'index.json')
    const old = JSON.parse(await fsIo.readText(index)) as { issues: Array<Record<string, unknown>> }
    for (const e of old.issues) { delete e.sizes; delete e.hashes }
    await fsIo.writeTextAtomic(index, JSON.stringify(old))
    const b = open(home, { io: frozen(), seed: 100 })
    assert.deepEqual(await sorted(b.s), before)
    assert.equal(count(b.calls, 'tryReadText ISSUE.md'), 2)
    assert.deepEqual(b.logs, [])
    await b.s.flush()
    assert.equal(count(b.calls, 'writeTextAtomic index.json'), 1)
    assert.equal((await create(b.s, 'Tres')).issue.number, 3)
    assert.equal((await b.s.get(one.issue.id)).issue.title, 'Um')
  })

  test('an act on one file keeps the record of the other right', async () => {
    const home = await newHome()
    const { s, events } = open(home, { io: frozen() })
    const { issue: { id } } = await create(s, 'Antes')
    await askIn(s, id, 'qual?')
    await s.actOnIssue(id, ANA, ({ issue }, stamp) => setIssue(issue, { title: 'Novo' }, stamp))
    events.length = 0
    await s.get(id)
    await askIn(s, id, 'e agora?')
    assert.deepEqual(events.filter((e) => e.description), [])
  })
})

describe('a file busy under the rename', () => {
  test('an act survives it through the core writer, which tries the rename again', async () => {
    const home = await newHome()
    let refused = 0
    const busy = { ...realAtomicFs, rename: (from: string, to: string) => { if (refused++ < 2) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); realAtomicFs.rename(from, to) } }
    const writeTextAtomic: DaemonIo['writeTextAtomic'] = async (path, text) => {
      mkdirSync(dirname(path), { recursive: true })
      writeAtomicSync(`${path}.busy.tmp`, path, text, 0o600, busy)
    }
    const { s, logs } = open(home, { io: { writeTextAtomic } })
    const r = await create(s, 'Ocupada')
    assert.equal(r.doc.rev, 1)
    assert.ok(refused > 2, 'the core writer refused the rename and tried again')
    assert.deepEqual(logs, [])
  })
})

describe('what the clock of the impediments follows', () => {
  const hold = { reason: 'falta', plan: 'espero', wait: { resource: 'internet' as const }, review: '2h' }
  const files = (calls: readonly string[]): string[] => calls.filter((c) => /^\w*[rR]ead\w*Text (items\.json|ISSUE\.md)$/.test(c))

  test('is kept beside the summary, in the index and never in what leaves the store, and a restart reads no issue for it', async () => {
    const home = await newHome()
    const a = open(home)
    const { issue: { id } } = await create(a.s, 'A', { plan: 'um' })
    await create(a.s, 'nada a seguir', { plan: 'um' })
    assert.deepEqual(a.s.watches(), [])
    const r = await a.s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids: ['p1'], state: 'blocked', hold }, stamp))
    const { wait, review, every, at } = r.doc.plan[0]!.hold!
    const kept = [{ id, holds: [{ id: 'p1', wait, review, every, at, since: at }] }]
    const followed = (s: IssuesStore) => s.watches().map(({ summary, watch }) => ({ id: summary.id, ...watch }))
    assert.deepEqual(followed(a.s), kept)
    assert.ok(!('watch' in r.summary) && !('watch' in a.events.at(-1)!.summary!))
    await a.s.dispose()
    const b = open(home, { hour: 9, seed: 50 })
    await b.s.ready
    assert.deepEqual([followed(b.s), files(b.calls)], [kept, []])
    assert.ok((await b.s.list()).issues.every((s) => !('watch' in s)))
  })

  test('an open issue of an index without it is read again, once; a closed one is not', async () => {
    const home = await newHome()
    const a = open(home)
    const { issue: { id } } = await create(a.s, 'aberta', { plan: 'um' })
    const { issue: { id: over } } = await create(a.s, 'fechada')
    await a.s.actOnIssue(over, GUGA, ({ issue }, stamp) => closeIssue(issue, undefined, stamp))
    await a.s.dispose()
    const path = join(home, 'issues', 'index.json')
    const file = JSON.parse(await fsIo.readText(path)) as { issues: { watch?: unknown }[] }
    for (const e of file.issues) delete e.watch
    await fsIo.writeTextAtomic(path, JSON.stringify(file))
    const b = open(home, { hour: 9, seed: 50 })
    await b.s.dispose()
    assert.deepEqual(files(b.calls).length, 2, `${id}: its two files, and none of ${over}`)
    const c = open(home, { hour: 10, seed: 60 })
    await c.s.ready
    assert.deepEqual(files(c.calls), [])
  })

  test('when an issue closed is known from memory, also after a restart, and goes when it reopens', async () => {
    const home = await newHome()
    const a = open(home)
    const { issue: { id } } = await create(a.s)
    assert.equal(a.s.closedAt(id), undefined)
    const { issue } = await a.s.actOnIssue(id, GUGA, ({ issue }, stamp) => closeIssue(issue, undefined, stamp))
    assert.equal(a.s.closedAt(id), issue.closedAt)
    await a.s.dispose()
    const b = open(home, { hour: 9 })
    await b.s.ready
    assert.equal(b.s.closedAt(id), issue.closedAt)
    await b.s.actOnIssue(id, GUGA, ({ issue }, stamp) => reopenIssue(issue, undefined, stamp))
    assert.equal(b.s.closedAt(id), undefined)
  })
})

describe('closed issues out of memory', () => {
  const closeIt = (s: IssuesStore, id: string) => s.actOnIssue(id, GUGA, ({ issue }, stamp) => closeIssue(issue, undefined, stamp))
  const reopenIt = (s: IssuesStore, id: string) => s.actOnIssue(id, GUGA, ({ issue }, stamp) => reopenIssue(issue, undefined, stamp))
  const fold = (x: string): string => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
  const newest = (a: Summary, b: Summary): number => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  type Q = NonNullable<Parameters<IssuesStore['list']>[0]>
  /** `list` as it was when every summary lived in memory, over the summaries the files give now. */
  function oldList(all: readonly Summary[], q: Q) {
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
      const r = await create(s, `Tarefa ${i}${i % 4 === 0 ? ' Ação' : ''}`, { ...(i % 3 === 0 ? { tags: ['Loja'] } : {}), ...(i % 2 ? { to: BIA } : {}), ...(i % 5 === 0 ? { plan: '> andando' } : {}) })
      const id = r.issue.id
      ids.push(id)
      if (i % 7 === 0) await askIn(s, id, `pergunta ${i}?`)
      if (i % 6 === 0) await s.actOnIssue(id, ANA, ({ issue }, stamp) => ({ ...setIssue(issue, { title: `Tarefa ${i} canal` }, stamp), issue: { ...issue, channel: `c_${i}` } }))
      if (i % 3 === 1) await closeIt(s, id)
    }
    await reopenIt(s, ids[0]!)
    return ids
  }
  const QUERIES: Q[] = [
    {}, { closed: true }, { stage: ['closed'] }, { stage: ['doing', 'closed'] }, { stage: ['planning'] },
    { tag: 'loja' }, { tag: 'LOJA', closed: true }, { text: 'acao' }, { text: 'tarefa 1', closed: true }, { text: 'issue#7' },
    { to: 'b1' }, { to: 'b1', closed: true }, { owner: 'a1', stage: ['closed'] }, { with_you: true }, { with_you: true, closed: true },
  ]

  test('list answers as when every summary lived in memory, page by page, for every filter', async () => {
    const home = await newHome()
    const a = open(home)
    const ids = await mixed(a.s)
    const check = async (s: IssuesStore, label: string): Promise<void> => {
      const all = await Promise.all(ids.map(async (id) => (await s.get(id)).summary))
      for (const q of QUERIES) assert.deepEqual(await walk(s, q), oldList(all, q), `${label} ${JSON.stringify(q)}`)
    }
    await check(a.s, 'before the flush')
    await a.s.flush()
    await check(a.s, 'after the flush')
    await a.s.dispose()
    const b = open(home)
    await check(b.s, 'after a restart')
    assert.deepEqual(b.events, [])
  })

  test('closing takes the summary out of memory; reopening brings it back', async () => {
    const home = await newHome()
    const { s, calls } = open(home)
    const [one, two] = [await create(s, 'um'), await create(s, 'dois')]
    assert.equal(s.memoryEntries(), 2)
    await closeIt(s, one.issue.id)
    await s.flush()
    assert.equal(s.memoryEntries(), 1)
    assert.equal(count(calls, 'writeTextAtomic closed.json'), 1)
    calls.length = 0
    const page = await s.list()
    assert.deepEqual([page.issues.map((x) => x.id), page.total, page.counts.closed, calls], [[two.issue.id], 1, 1, []])
    assert.deepEqual((await s.list({ stage: ['closed'] })).issues.map((x) => [x.id, x.stage]), [[one.issue.id, 'closed']])
    await reopenIt(s, one.issue.id)
    assert.equal(s.memoryEntries(), 2)
    assert.deepEqual((await s.list()).counts.closed, 0)
    await s.flush()
    const onDisk = JSON.parse(await fsIo.readText(join(home, 'issues', 'closed.json'))) as { issues: unknown[] }
    assert.deepEqual([s.memoryEntries(), onDisk.issues.length], [2, 0])
    // An act on an open issue does not touch closed.json.
    await closeIt(s, two.issue.id)
    await s.flush()
    calls.length = 0
    await askIn(s, one.issue.id, 'e então?')
    await s.flush()
    assert.deepEqual([count(calls, 'writeTextAtomic closed.json'), count(calls, 'writeTextAtomic index.json')], [0, 1])
  })

  test('issue#N, the channel and get still find a closed issue, after a restart too', async () => {
    const home = await newHome()
    const a = open(home)
    await create(a.s, 'antes')
    const { issue: { id } } = await create(a.s, 'fechada')
    await a.s.actOnIssue(id, ANA, ({ issue }, stamp) => ({ ...setIssue(issue, { title: 'Com canal' }, stamp), issue: { ...issue, channel: 'c_9' } }))
    await closeIt(a.s, id)
    assert.deepEqual([a.s.idOfNumber(2), a.s.issuesOfChannel('c_9')], [id, [id]])
    await a.s.dispose()
    const b = open(home, { seed: 50 })
    await b.s.ready
    assert.deepEqual([b.s.idOfNumber(2), b.s.issuesOfChannel('c_9'), b.s.memoryEntries()], [id, [id], 1])
    assert.equal((await b.s.get(id)).summary.stage, 'closed')
    await b.s.actOnIssue(id, GUGA, ({ issue }, stamp) => setIssue(issue, { title: 'Fechada, renomeada' }, stamp))
    assert.deepEqual(b.events.map((e) => [e.summary?.title, e.description]), [['Fechada, renomeada', undefined]])
    assert.deepEqual((await b.s.list({ closed: true, text: 'renomeada' })).issues.map((x) => x.id), [id])
    assert.equal((await create(b.s, 'nova')).issue.number, 3)
  })

  test('the channel filter counts and lists a closed issue of that channel', async () => {
    const home = await newHome()
    const { s } = open(home)
    await create(s, 'aberta')
    const { issue: { id } } = await create(s, 'fechada')
    await s.actOnIssue(id, ANA, ({ issue }, stamp) => ({ ...setIssue(issue, { title: 'Com canal' }, stamp), issue: { ...issue, channel: 'c_9' } }))
    await closeIt(s, id)
    const shown = await s.list({ channel: 'c_9' })
    assert.deepEqual([shown.issues.length, shown.counts.closed], [0, 1])
    const withClosed = await s.list({ channel: 'c_9', closed: true })
    assert.deepEqual([withClosed.issues.map((x) => x.id), withClosed.counts.closed], [[id], 1])
    assert.equal((await s.list({ channel: 'c_other', closed: true })).counts.closed, 0)
  })

  test('an index.json of the older version, closed issues inside it, is split at boot without reading a folder', async () => {
    const home = await newHome()
    const a = open(home)
    const ids = await mixed(a.s)
    const before = await walk(a.s, { closed: true })
    await a.s.dispose()
    const indexPath = join(home, 'issues', 'index.json')
    const closedPath = join(home, 'issues', 'closed.json')
    const index = JSON.parse(await fsIo.readText(indexPath)) as { issues: Array<{ id: string; stage: string }> }
    const closed = JSON.parse(await fsIo.readText(closedPath)) as { issues: Array<{ id: string; stage: string }> }
    const openCount = index.issues.length
    // As an older version wrote it: one file with every issue.
    await fsIo.writeTextAtomic(indexPath, JSON.stringify({ ...index, issues: [...index.issues, ...closed.issues] }))
    await fsIo.rm(closedPath)
    const b = open(home, { seed: 100 })
    await b.s.ready
    assert.equal(b.calls.some((c) => /Text (ISSUE\.md|items\.json)/.test(c)), false)
    assert.deepEqual(b.logs, [])
    assert.deepEqual(await walk(b.s, { closed: true }), before)
    await b.s.flush()
    assert.equal(b.s.memoryEntries(), openCount)
    const split = {
      index: JSON.parse(await fsIo.readText(indexPath)) as { issues: Array<{ stage: string }> },
      closed: JSON.parse(await fsIo.readText(closedPath)) as { issues: Array<{ stage: string }> },
    }
    assert.deepEqual([split.index.issues.length, split.index.issues.some((e) => e.stage === 'closed')], [openCount, false])
    assert.deepEqual([split.closed.issues.length, split.closed.issues.every((e) => e.stage === 'closed')], [closed.issues.length, true])
    assert.equal(ids.length, openCount + closed.issues.length)
    // Split, the next boot writes nothing.
    await b.s.dispose()
    const c = open(home, { seed: 200 })
    await c.s.flush()
    assert.deepEqual([count(c.calls, 'writeTextAtomic index.json'), count(c.calls, 'writeTextAtomic closed.json')], [0, 0])
  })

  test('a closed issue missing from a spoiled closed.json is read from its folder and listed all the same', async () => {
    const home = await newHome()
    const { s, logs } = open(home)
    const { issue: { id } } = await create(s, 'some')
    await closeIt(s, id)
    await s.flush()
    await fsIo.writeTextAtomic(join(home, 'issues', 'closed.json'), '{"version":1,"issu')
    assert.deepEqual((await s.list({ stage: ['closed'] })).issues.map((x) => x.id), [id])
    assert.ok(logs.some((l) => l.includes('closed.json') && l.includes(id)))
    await s.flush()
    assert.equal((JSON.parse(await fsIo.readText(join(home, 'issues', 'closed.json'))) as { issues: unknown[] }).issues.length, 1)
  })

  test('open_only answers a text query from memory, closed not listed nor counted; without it the closed are still counted', async () => {
    const home = await newHome()
    const { s, calls } = open(home)
    const { issue: { id: openId } } = await create(s, 'loja aberta')
    const { issue: { id: closedId } } = await create(s, 'loja fechada')
    await closeIt(s, closedId)
    await s.flush()
    calls.length = 0
    const only = await s.list({ text: 'loja', open_only: true, closed: true })
    assert.deepEqual([only.issues.map((x) => x.id), only.total, only.counts.closed], [[openId], 1, 0])
    assert.deepEqual(calls, [])
    const usual = await s.list({ text: 'loja' })
    assert.deepEqual([usual.total, usual.counts.closed], [1, 1])
    assert.deepEqual(calls, ['tryReadText closed.json'])
  })
})
