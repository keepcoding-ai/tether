// The issues' record (extensions/issues/daemon/store.ts) over the real asynchronous io in temporary homes: what an act writes
// and announces, what the index costs, and what is found again after a restart, a crash or a hand edit. `spy` counts the calls.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import { openIssuesStore, type IssuesStore, type StoreOptions } from '../../extensions/issues/daemon/store.ts'
import { applyItem, askQuestion } from '../../extensions/issues/item-rules.ts'
import { closeIssue, IssueError, setIssue } from '../../extensions/issues/rules.ts'
import { IssueEvent } from '../../extensions/issues/schema.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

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
function open(home: string, o: { hour?: number; seed?: number; io?: Partial<DaemonIo> } & Pick<StoreOptions, 'flushMs'> = {}): Opened {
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
    io, home, log: (m) => logs.push(m), flushMs: o.flushMs ?? 60_000,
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
    const { s, calls } = open(await newHome(), { flushMs: 400 })
    const { issue: { id } } = await create(s)
    for (let i = 0; i < 5; i++) await askIn(s, id, `${i}?`)
    assert.equal(count(calls, 'writeTextAtomic index.json'), 0)
    for (let i = 0; i < 100 && count(calls, 'writeTextAtomic index.json') === 0; i++) await new Promise((r) => setTimeout(r, 50))
    await s.dispose()
    assert.equal(count(calls, 'writeTextAtomic index.json'), 1)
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
      assert.deepEqual([page.total, page.counts], [450, { planning: 350, doing: 100, presenting: 0, closed: 50 }])
      seen.push(...page.issues.map((x) => x.id))
      cursor = page.next
      pages++
    } while (cursor)
    assert.deepEqual([pages, seen.length, new Set(seen).size], [3, 450, 450])

    const totals = async (q: Parameters<typeof s.list>[0]): Promise<number> => (await s.list(q)).total
    assert.equal(await totals({ closed: true }), 500)
    assert.equal(await totals({ stage: ['closed'] }), 50)
    const doing = await s.list({ stage: ['doing'], tag: 'acao', limit: 1 })
    assert.deepEqual([doing.total, doing.issues.length, doing.counts], [100, 1, { planning: 0, doing: 100, presenting: 0, closed: 0 }])
    assert.deepEqual([await totals({ to: 'b1', closed: true }), await totals({ owner: 'b1' }), await totals({ with_you: true })], [250, 0, 0])
    assert.deepEqual([await totals({ text: 'ACAO' }), await totals({ text: 'issue#250' }), await totals({ text: 'ana julia 499' })], [100, 1, 1])
    await assert.rejects(s.list({ cursor: 'x' }), code('bad-arg', /next/))
    assert.deepEqual(calls, [])
  })
})

describe('a file another process is reading', () => {
  const failing = (times: number, code: string) => {
    let left = times
    let tries = 0
    const io: Partial<DaemonIo> = { writeTextAtomic: (path, text) => {
      if (path.endsWith('items.json')) { tries++; if (left-- > 0) return Promise.reject(Object.assign(new Error(code), { code })) }
      return fsIo.writeTextAtomic(path, text)
    } }
    return { io, tries: () => tries }
  }

  test('EPERM twice and then the write goes through: the act is accepted', async () => {
    const home = await newHome()
    const { s } = open(home)
    const { issue: { id } } = await create(s)
    const f = failing(2, 'EPERM')
    const b = open(home, { io: f.io, seed: 90 })
    const r = await askIn(b.s, id, 'e agora?')
    assert.equal(r.changed.length, 1)
    assert.equal(f.tries(), 3)
  })

  test('it keeps failing: the original error, and the document in memory is as it was', async () => {
    const home = await newHome()
    const { s } = open(home)
    const { issue: { id }, doc } = await create(s)
    const f = failing(99, 'EBUSY')
    const b = open(home, { io: f.io, seed: 90 })
    await assert.rejects(askIn(b.s, id, 'e agora?'), { code: 'EBUSY' })
    assert.equal(f.tries(), 5)
    assert.equal((await b.s.get(id)).doc.rev, doc.rev)
  })

  test('ENOSPC is not tried again', async () => {
    const home = await newHome()
    const { s } = open(home)
    const { issue: { id } } = await create(s)
    const f = failing(99, 'ENOSPC')
    const b = open(home, { io: f.io, seed: 90 })
    await assert.rejects(askIn(b.s, id, 'e agora?'), { code: 'ENOSPC' })
    assert.equal(f.tries(), 1)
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
