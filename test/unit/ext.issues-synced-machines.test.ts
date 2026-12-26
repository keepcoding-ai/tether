// One issue on two machines (extensions/issues/daemon/synced/store.ts over synced-machine.ts): what each did shows on both when they
// meet, the ids and the places in the plan made apart never clash, and the same step changed on both keeps both versions.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { applyItem } from '../../extensions/issues/item-rules.ts'
import { applyOutline } from '../../extensions/issues/outline-rules.ts'
import { setDesk, setIssue } from '../../extensions/issues/rules.ts'
import { applyUsed } from '../../extensions/issues/used-rules.ts'
import type { SyncedIssuesStore } from '../../extensions/issues/daemon/synced/store.ts'
import { ANA, askIn, awayOnEach, BIA, create, GUGA, openOn } from './issues-store-kits.ts'
import { machine, type Machine } from './synced-machine.ts'
import { memoryMachine, type MemoryMachine } from './synced-memory.ts'

type S = SyncedIssuesStore
/** Two machines with one issue, born on the first: over the real disk where `make` is `machine`, in memory where what is tried has many writes. */
async function two<M extends Machine | MemoryMachine>(make: (id: string) => M) {
  const [ma, mb] = [make('machine-a'), make('machine-b')]
  const [toA, toB] = [ma.arrive as (from: M) => Promise<string[]>, mb.arrive as (from: M) => Promise<string[]>]
  const a = openOn(ma, { last: 0 })
  const { issue: { id } } = await create(a.s, 'comum', { plan: 'A\n  a1\n  a2\nB' })
  await toB(ma)
  const b = openOn(mb, { last: 100 }, { hour: 11, seed: 300 })
  await b.s.ready
  /** They meet, both ways, and each store is told what came. */
  const meet = async (): Promise<void> => {
    await a.s.arrived(await toA(mb))
    await b.s.arrived(await toB(ma))
  }
  return { ma, mb, a, b, id, meet }
}
const item = (s: S, id: string, who: typeof ANA, args: Parameters<typeof applyItem>[1]) => s.actOnItems(id, who, (doc, stamp) => applyItem(doc, args, stamp))
const outline = (s: S, id: string, text: string, under?: string) => s.actOnItems(id, ANA, (doc, stamp) => applyOutline(doc, { outline: text, ...(under ? { under } : {}) }, stamp))
/** What travels of an issue: `away` is each machine's own reading of it. */
const seen = async (s: S, id: string) => {
  const { issue: { desk: _, away: _away, ...issue }, description, doc: { rev: _r, ...doc } } = await s.get(id)
  return { issue, description, doc, attachments: await s.attachments(id), activity: (await s.activity(id)).map(({ n: _n, away: _far, ...e }) => e) }
}

describe('two machines', () => {
  test('different things of one issue changed on both: after they meet, all of it is on both, with one event and no conflict', async () => {
    const { ma, mb, a, b, id, meet } = await two(machine)
    await item(a.s, id, ANA, { ids: ['p2'], state: 'doing' })
    await a.s.actOnIssue(id, ANA, ({ issue }, stamp) => setIssue(issue, { title: 'Título de cá' }, stamp))
    await a.s.setBlock(id, ANA, 'p2', '# de cá')
    await item(b.s, id, BIA, { ids: ['p3'], text: 'a2, de lá' })
    await b.s.actOnIssue(id, BIA, ({ issue }, stamp) => ({ ...setIssue(issue, { tags: ['la'], description: true }, stamp), description: 'corpo de lá' }))
    await b.s.attach(id, BIA, { name: 'r.pdf', bytes: Buffer.from('abc') })
    a.events.length = b.events.length = 0
    const { rev } = (await a.s.get(id)).doc
    await meet()
    const [here, there] = [await seen(a.s, id), await seen(b.s, id)]
    assert.deepEqual(here, there)
    await awayOnEach(id, [ma, a.s], [mb, b.s])
    assert.deepEqual([here.issue.title, here.issue.tags, here.description], ['Título de cá', ['la'], 'corpo de lá'])
    assert.deepEqual(here.doc.plan.map((p) => [p.id, p.text, p.state, p.block]), [['p1', 'A', 'planned', undefined], ['p2', 'a1', 'doing', true], ['p3', 'a2, de lá', 'planned', undefined], ['p4', 'B', 'planned', undefined]])
    assert.equal(await b.s.readBlock(id, 'p2'), '# de cá')
    assert.deepEqual(here.activity.map((e) => e.byName).filter((n) => n === 'bia').length, 4)
    assert.deepEqual([await ma.synced.conflicts(), await mb.synced.conflicts()], [[], []])
    const { summary, doc } = await a.s.get(id)
    assert.deepEqual(a.events, [{ id, rev: rev + 1, summary, description: true, attachments: true }])
    assert.equal(doc.rev, rev + 1)
    await a.s.arrived()
    assert.equal(a.events.length, 1, 'the same news twice tells nobody twice')
  })

  test('the same step changed on both: one version shows, the other is kept whole', async () => {
    const { ma, a, b, id, meet } = await two(machine)
    await item(a.s, id, ANA, { ids: ['p2'], text: 'a1 de cá', why: 'porque sim' })
    await item(b.s, id, BIA, { ids: ['p2'], text: 'a1 de lá' })
    await meet()
    const [here, there] = [await seen(a.s, id), await seen(b.s, id)]
    assert.deepEqual(here, there)
    assert.equal(here.doc.plan[1]!.text, 'a1 de lá')
    const [lost, ...more] = await ma.synced.conflicts()
    assert.deepEqual([lost!.path, more], [`registros/${id}/partes/p2.json`, []])
    const kept = JSON.parse(Buffer.from(await ma.synced.readLost(lost!.id)).toString('utf8')) as { text: string; why: string }
    assert.deepEqual([kept.text, kept.why], ['a1 de cá', 'porque sim'])
  })

  test('ids and places made apart never clash: plain where the issue was born, marked elsewhere, and the plan has one order on both', async () => {
    const { ma, a, b, id, meet } = await two(memoryMachine)
    for (let i = 0; i < 6; i++) {
      await outline(a.s, id, `cá ${i}`, 'p1')
      await outline(b.s, id, `lá ${i}`, 'p1')
      await item(a.s, id, ANA, { ids: ['p4'], move: { before: 'p1' } })
      await item(b.s, id, BIA, { ids: ['p3'], move: { before: 'p2' } })
      await item(b.s, id, BIA, { ids: ['p3'], move: { after: 'p2' } })
    }
    await Promise.all([askIn(a.s, id, 'de cá?'), askIn(b.s, id, 'de lá?', BIA)])
    const born = (await b.s.get(id)).doc
    assert.ok(born.plan.filter((p) => p.text.startsWith('lá')).every((p) => /^p\d+-[0-9a-z]{3}$/.test(p.id)))
    assert.ok((await a.s.get(id)).doc.plan.every((p) => /^p\d+$/.test(p.id)))
    await meet()
    const [here, there] = [await seen(a.s, id), await seen(b.s, id)]
    assert.deepEqual(here, there)
    assert.equal(here.doc.plan.length, 16)
    assert.equal(new Set(here.doc.plan.map((p) => p.id)).size, 16)
    assert.deepEqual(here.doc.questions.map((q) => q.text).sort(), ['de cá?', 'de lá?'])
    const keys: string[] = []
    const parents = new Map(here.doc.plan.map((p) => [p.id, p.parent]))
    for (const f of await ma.synced.list(`registros/${id}/partes`)) {
      const part = JSON.parse((await ma.synced.tryReadText(f.path))!) as { order: string }
      const id = /\/(p\d[^/]*)\.json$/.exec(f.path)?.[1]
      // A key is a place among the steps of one parent.
      if (id !== undefined) keys.push(`${parents.get(id) ?? ''}/${part.order}`)
    }
    assert.equal(keys.length, 16)
    assert.equal(new Set(keys).size, 16, 'no two steps have one key')
    // The mark chosen there is kept: the next id has the same one.
    const mark = /-(\w{3})$/.exec(born.plan.find((p) => p.text === 'lá 0')!.id)![1]
    assert.match((await outline(b.s, id, 'mais uma')).doc.plan.at(-1)!.id, new RegExp(`-${mark}$`))
  })

  test('what stays on each machine: where a thing in use is, and which desk; the desk goes by its name', async () => {
    const [ma, mb] = [memoryMachine('machine-a'), memoryMachine('machine-b')]
    const a = openOn(ma, { last: 0 }, { names: { desk: (d) => (d === 'desk-2' ? 'Loja' : undefined) } })
    const { issue: { id } } = await create(a.s, 'comum', { plan: 'A' })
    await a.s.actOnIssue(id, ANA, ({ issue }, stamp) => setDesk(issue, 'desk-2', () => 'Loja', stamp))
    await a.s.actOnItems(id, ANA, (doc, stamp, issue) => applyUsed(doc, { add: { what: 'cópia do código', kind: 'worktree', where: 'C:/cópias/loja', undo: 'git worktree remove', until: 'p1' } }, stamp, issue))
    // A line of the activity is prose, and goes as it was written.
    const files = await Promise.all((await ma.synced.list()).filter((f) => !f.path.includes('/atividade/')).map(async (f) => (await ma.synced.tryReadText(f.path)) ?? ''))
    for (const word of ['desk-2', 'cópias/loja', 'worktree remove', ma.home]) assert.ok(files.every((t) => !t.includes(word)), `${word} never travels`)
    assert.ok(files.some((t) => t.includes('Loja')))
    await mb.arrive(ma)
    const b = openOn(mb, { last: 100 }, { hour: 11, seed: 300 })
    const [here, there] = [await a.s.get(id), await b.s.get(id)]
    assert.deepEqual([here.issue.desk, here.doc.used[0]!.where, there.issue.desk], ['desk-2', 'C:/cópias/loja', undefined])
    assert.deepEqual(there.doc.used, [], 'an address of another machine is never offered here to be cleaned')
    // An act there on something else leaves the desk as it is here.
    await b.s.actOnIssue(id, BIA, ({ issue }, stamp) => setIssue(issue, { title: 'Outro' }, stamp))
    await a.s.arrived(await ma.arrive(mb))
    assert.deepEqual([(await a.s.get(id)).issue.desk, (await a.s.get(id)).issue.title], ['desk-2', 'Outro'])
    assert.deepEqual((await openOn(ma, { last: 0 }, { hour: 14 }).s.get(id)).doc.used[0]!.where, 'C:/cópias/loja')
  })

  test('an issue taken away by the sync leaves the list; one that comes enters it; one still without its record waits', async () => {
    const { ma, mb, a, b, id } = await two(memoryMachine)
    const { issue: { id: other } } = await create(b.s, 'de lá', { plan: 'passo' })
    const paths = (await mb.synced.list(`registros/${other}`)).map((f) => f.path)
    a.events.length = 0
    await a.s.arrived(await ma.arrive(mb, paths.filter((p) => !p.endsWith('/registro.json'))))
    assert.deepEqual([(await a.s.list()).total, a.events.length], [1, 0])
    await a.s.arrived(await ma.arrive(mb, paths))
    assert.deepEqual([(await a.s.list()).total, a.events.map((e) => e.id), a.s.numberOf(other)], [2, [other], 101])
    for (const f of await mb.synced.list(`registros/${id}`)) await mb.synced.rm(f.path)
    await a.s.arrived(await ma.arrive(mb))
    assert.deepEqual([(await a.s.list()).issues.map((x) => x.id), a.events.at(-1)], [[other], { id, rev: 0 }])
    await assert.rejects(a.s.get(id), { code: 'no-issue' })
  })

  test('acts asked while the changes of the other machine arrive all land', async () => {
    const { ma, mb, a, b, id } = await two(memoryMachine)
    await item(b.s, id, BIA, { ids: ['p2'], text: 'a1 de lá' })
    ma.beforeWrite(async () => { await ma.arrive(mb) })
    const r = await item(a.s, id, ANA, { ids: ['p2'], state: 'doing' })
    assert.deepEqual([r.doc.plan[1]!.text, r.doc.plan[1]!.state], ['a1 de lá', 'doing'], 'the rule ran again over what came')
    assert.deepEqual(ma.clashes, [])
    await a.s.actOnIssue(id, GUGA, ({ issue }, stamp) => setIssue(issue, { title: 'segue' }, stamp))
  })

  test('a part that changes at every try is not fought over: nothing is written, and the act says so', async () => {
    const { ma, mb, a, b, id } = await two(memoryMachine)
    for (let i = 1; i <= 4; i++) ma.beforeWrite(async () => { await item(b.s, id, BIA, { ids: ['p2'], text: `de lá ${i}` }); await ma.arrive(mb) }, i)
    a.writes.length = 0
    await assert.rejects(item(a.s, id, ANA, { ids: ['p2'], state: 'doing' }), /^Error: nada foi gravado: p2 mudou.+repita o pedido$/)
    assert.deepEqual([a.writes, (await a.s.get(id)).doc.plan[1]!.text, (await a.s.get(id)).doc.plan[1]!.state], [Array(4).fill('partes/p2.json'), 'de lá 4', 'planned'])
  })
})
