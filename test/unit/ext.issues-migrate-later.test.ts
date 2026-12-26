// The migration of the issues on a second machine, and an older tether that writes in the original after it (#84).
import assert from 'node:assert/strict'
import { cp, mkdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { withOriginal } from '../../extensions/issues/daemon/synced/migrate-lost.ts'
import { applyItem, askQuestion } from '../../extensions/issues/item-rules.ts'
import { assertSame, folderOf, migrate, newStore, oldStore, printOf, reading } from './issues-migrate-rig.ts'
import type { IssueRule } from '../../extensions/issues/daemon/store.ts'
import { ANA, BIA, GUGA } from './issues-store-kits.ts'
import { machine, type Machine } from './synced-machine.ts'

/** Two issues, `#1` and `#2`, with an attachment in the first. */
async function home(m: Machine, seed: number, name: string): Promise<string[]> {
  const s = await oldStore(m.home, { seed })
  const ids: string[] = []
  for (const n of [1, 2]) ids.push((await s.create({ title: `${name} ${n}`, person: GUGA, description: '# Um\ntexto\n', plan: '- A\n- B' }, ANA)).issue.id)
  await s.attach(ids[0]!, ANA, { name: 'a.txt', bytes: Buffer.from(name) })
  await s.actOnItems(ids[0]!, ANA, (doc, stamp) => askQuestion(doc, { question: 'Pode?' }, stamp))
  await s.dispose()
  return ids
}
const meet = async (a: Machine, b: Machine): Promise<void> => { await a.arrive(b); await b.arrive(a) }

for (const first of ['a', 'b'] as const) {
  test(`two machines with issues of their own, ${first} first: both are carried, and two may have one number`, async () => {
    const [a, b] = [machine('machine-a'), machine('machine-b')]
    const [mine, theirs] = [await home(a, 0, 'casa'), await home(b, 100, 'obra')]
    const [one, two] = first === 'a' ? [a, b] : [b, a]
    assert.equal((await migrate(one)).use, 'new')
    await meet(two, one)
    const r = await migrate(two)
    assert.deepEqual([r.use, r.taken, r.late], ['new', [1], undefined])
    await meet(one, two)
    assert.deepEqual(await folderOf(a), await folderOf(b))
    assert.deepEqual([await a.synced.conflicts(), await b.synced.conflicts()], [[], []])
    for (const [m, ids] of [[a, mine], [b, theirs]] as const) {
      const now = await newStore(m)
      await assertSame(await reading(m.home), now, ids)
      assert.equal((await now.list({ limit: 9 })).total, 4)
      await now.dispose()
    }
  })
}

test('two machines that migrate before they meet', async () => {
  const [a, b] = [machine('machine-a'), machine('machine-b')]
  await home(a, 0, 'casa')
  await home(b, 100, 'obra')
  await migrate(a)
  await migrate(b)
  await meet(a, b)
  assert.deepEqual(await folderOf(a), await folderOf(b))
  for (const m of [a, b]) { const r = await migrate(m); assert.deepEqual([r.use, r.late], ['new', undefined]); const s = await newStore(m); assert.equal((await s.list({ limit: 9 })).total, 4); await s.dispose() }
})

test('the same home copied to the other machine: one issue, not two; what differs waits for her', async () => {
  const [a, b] = [machine('machine-a'), machine('machine-b')]
  const [id] = await home(a, 0, 'casa')
  const had = await oldStore(a.home, { seed: 50, hour: 10 })
  for (const t of ['um', '', 'dois', '']) await had.setBlock(id!, ANA, 'p1', t)
  await had.dispose()
  await cp(join(a.home, 'issues'), join(b.home, 'issues'), { recursive: true, preserveTimestamps: true })
  // The copy gave the attachment another date: it is still the same one.
  await utimes(join(b.home, 'issues', id!, 'attachments', 'a.txt'), 1_760_000_000, 1_760_000_000)
  const s = await oldStore(b.home, { hour: 12 })
  for (const t of ['três', '']) await s.setBlock(id!, BIA, 'p1', t)
  await s.actOnItems(id!, BIA, (doc, stamp) => askQuestion(doc, { question: 'Outra?' }, stamp))
  await s.dispose()
  await migrate(a)
  await meet(b, a)
  const before = await folderOf(b)
  const r = await migrate(b)
  assert.deepEqual([r.stopped, r.use, r.late?.choices ?? 0], [undefined, 'new', 0])
  const now = await newStore(b)
  const { doc } = await now.get(id!)
  assert.deepEqual(doc.questions.map((q) => q.text), ['Pode?', 'Outra?'])
  assert.equal((await now.attachments(id!)).length, 1)
  await now.dispose()
  // Each block that was taken out, once.
  const blocks = (await b.synced.list(`registros/${id!}/blocos`)).map((f) => f.path)
  assert.deepEqual((await Promise.all(blocks.map(async (p) => JSON.parse(await b.synced.readText(p)).text as string))).sort(), ['dois', 'três', 'um'])
  // Nothing that was there was written over; what is new is a file of its own.
  for (const [path, text] of await folderOf(b)) if (before.has(path)) assert.equal(text, before.get(path), path)
})

const titled = (title: string): IssueRule => (cur, stamp) => ({ issue: { ...cur.issue, title, updated: stamp.at, updatedBy: stamp.by, updatedByName: stamp.byName }, entries: [{ at: stamp.at, by: stamp.by, byName: stamp.byName, act: 'edit', text: title }] }) as never

/** What an older tether does in the original after the migration. */
async function olderWrites(m: Machine, id: string): Promise<string> {
  const s = await oldStore(m.home, { seed: 700, hour: 20 })
  await s.actOnItems(id, ANA, (doc, stamp) => ({ ...askQuestion(doc, { question: 'Nova?' }, stamp) }))
  await s.actOnIssue(id, GUGA, (cur, stamp) => ({ issue: { ...cur.issue, title: 'Do antigo', updated: stamp.at, updatedBy: 'user', updatedByName: 'Guga' }, description: '# Um\noutro texto\n', entries: [{ at: stamp.at, by: 'user', byName: 'Guga', act: 'edit', text: 'mudou' }] }) as never)
  await s.attach(id, ANA, { name: 'b.txt', bytes: Buffer.from('b') })
  const { issue } = await s.create({ title: 'Nascida no antigo', person: GUGA }, ANA)
  await s.dispose()
  return issue.id
}

test('an older tether wrote in the original: the new enters, what differs is a choice, and settled it does not come back', async () => {
  const m = machine('machine-a')
  const [id, quiet] = await home(m, 0, 'casa')
  await migrate(m)
  // Here the title changed too.
  const s = await newStore(m)
  await s.actOnIssue(id!, GUGA, titled('Daqui'))
  await s.dispose()
  const born = await olderWrites(m, id!)
  const before = await printOf(join(m.home, 'issues'))
  const reads: string[] = []
  const io: DaemonIo = { ...fsIo, readText: async (p) => { reads.push(p); return fsIo.readText(p) }, tryReadText: async (p) => { reads.push(p); return fsIo.tryReadText(p) } }
  const r = await migrate({ ...m, home: m.home, synced: m.synced, io })
  assert.deepEqual([r.stopped, r.use, r.late?.entered, r.late?.changed], [undefined, 'new', [born], [id]])
  // The title changed on both sides; the text only there.
  assert.equal(r.late!.choices, 1)
  assert.ok(!reads.some((p) => p.includes(join('issues', quiet!, ''))), 'the quiet one is not read')
  assert.equal(await printOf(join(m.home, 'issues')), before)

  const now = await newStore(m)
  const got = await now.get(id!)
  assert.equal(got.issue.title, 'Daqui')
  assert.equal(got.description, '# Um\noutro texto\n')
  assert.deepEqual(got.doc.questions.map((q) => q.text), ['Pode?', 'Nova?'])
  assert.deepEqual((await now.attachments(id!)).map((f) => f.name), ['a.txt', 'b.txt'])
  assert.equal((await now.get(born)).issue.title, 'Nascida no antigo')
  assert.ok((await now.activity(id!, { limit: 50 })).some((e) => e.text === 'mudou'))
  const waits = await now.conflicts!(id!)
  assert.equal(waits.length, r.late!.choices)
  await now.dispose()

  const there = await folderOf(m)
  assert.equal((await migrate(m)).late, undefined)
  assert.deepEqual(await folderOf(m), there)
  const wrapped = withOriginal(m.synced, { io: fsIo, home: m.home })
  for (const c of await wrapped.conflicts()) await wrapped.settle(c.id)
  assert.deepEqual(await wrapped.conflicts(), [])
  assert.deepEqual([(await migrate(m)).late, await wrapped.conflicts()], [undefined, []])
})

test('changed only by the older tether: it is written, removals too, by who did it there, with nothing to choose', async () => {
  const m = machine('machine-a')
  const [id] = await home(m, 0, 'casa')
  const flow = join(m.home, 'issues', 'workflows', 'w_ab12cd3.json')
  const say = async (line: string, by: string): Promise<void> => writeFile(flow, JSON.stringify({ id: 'w_ab12cd3', name: 'Obra', line, rules: ['provar'], by, at: '2026-12-12T20:00:00.000Z' }))
  await mkdir(join(flow, '..'), { recursive: true })
  await say('l', 'ana')
  await migrate(m)
  const s = await oldStore(m.home, { seed: 700, hour: 20 })
  const { doc } = await s.get(id!)
  await s.actOnIssue(id!, BIA, titled('Do antigo'))
  await s.actOnItems(id!, BIA, (d, stamp) => applyItem(d, { ids: [doc.plan[1]!.id], remove: true }, stamp, id!))
  await s.detach(id!, BIA, 'a.txt')
  await s.dispose()
  await say('outra linha', 'Bia')
  const r = await migrate(m)
  assert.deepEqual([r.stopped, r.late], [undefined, { entered: [], changed: [id], choices: 0 }])
  assert.deepEqual(await withOriginal(m.synced, { io: fsIo, home: m.home }).conflicts(), [])
  const now = await newStore(m)
  const got = await now.get(id!)
  assert.deepEqual([got.issue.title, got.doc.plan.map((p) => p.text), await now.attachments(id!)], ['Do antigo', ['A'], []])
  // `rev` is of this machine's record: it counts what the open screens saw.
  const { rev: _, ...want } = (await (await reading(m.home)).get(id!)).doc
  const { rev: _rev, ...has } = got.doc
  assert.deepEqual(has, want)
  await now.dispose()
  const step = JSON.parse(await m.synced.readText(`registros/${id!}/partes/${doc.plan[1]!.id}.json`))
  assert.deepEqual([step.removed.byName, step.text], [BIA.name, 'B'])
  assert.equal(JSON.parse(await m.synced.readText('workflows/w_ab12cd3.json')).line, 'outra linha')
})

test('an older tether wrote, and the look at it is cut at each write: the next one ends the same', async () => {
  let want: Map<string, string> | undefined
  let choices = 0
  let cuts = 0
  for (let at = 0; ; at++) {
    const m = machine('machine-a')
    const [id] = await home(m, 0, 'casa')
    await migrate(m)
    const s = await newStore(m)
    await s.actOnIssue(id!, GUGA, titled('Daqui'))
    await s.dispose()
    await olderWrites(m, id!)
    let n = 0
    const hit = (): void => { if (++n >= at) throw new Error('cut') }
    if (at > 0) for (let i = 1; i <= 500; i++) m.beforeWrite(hit, i)
    const io: DaemonIo = at === 0 ? fsIo : { ...fsIo, writeTextAtomic: async (...a) => { hit(); return fsIo.writeTextAtomic(...a) }, rm: async (...a) => { hit(); return fsIo.rm(...a) } }
    const r = await migrate({ ...m, home: m.home, synced: m.synced, io })
    if (at > 0 && !r.stopped) break
    if (at > 0) { cuts++; assert.equal(r.use, 'new'); m.restart(); assert.equal((await migrate(m)).stopped, undefined, String(at)) }
    const waiting = (await withOriginal(m.synced, { io: fsIo, home: m.home }).conflicts()).length
    // The dates of the attachments are of the run, and so is the id of the line of the act made here.
    const now = new Map([...await folderOf(m)].map(([p, t]) => [p, p.includes('/partes/f-') ? '' : p.endsWith('.jsonl') ? Buffer.from(t, 'base64').toString().replace(/"id":"[^"]*"/g, '') : t]))
    if (want === undefined) { want = now; choices = waiting } else assert.deepEqual([now, waiting], [want, choices], String(at))
  }
  assert.deepEqual([cuts > 10, choices], [true, 1], String(cuts))
})
