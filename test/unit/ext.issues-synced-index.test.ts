// The index of the issues that travel (extensions/issues/daemon/synced/: index-file.ts, and the start, the index and the arrivals of
// store.ts): what a start reads and what it serves from the index, that nothing old is ever shown as current, what a crash costs, and
// what is told of the files another machine brings.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { applyItem } from '../../extensions/issues/item-rules.ts'
import { closeIssue, entryOf, reopenIssue, setDesk, setIssue } from '../../extensions/issues/rules.ts'
import type { SyncedIssuesStore } from '../../extensions/issues/daemon/synced/store.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import { ANA, askIn, BIA, create, GUGA, openOn, sorted } from './issues-store-kits.ts'
import { machine, type Machine } from './synced-machine.ts'
import { memoryMachine, type MemoryMachine } from './synced-memory.ts'

type S = SyncedIssuesStore
const title = (s: S, id: string, text: string, who = ANA) => s.actOnIssue(id, who, ({ issue }, stamp) => setIssue(issue, { title: text }, stamp))
const close = (s: S, id: string) => s.actOnIssue(id, GUGA, ({ issue }, stamp) => closeIssue(issue, 'feito', stamp))
const titles = async (s: S) => (await sorted(s)).map((x) => x.title).sort()

/** A machine whose stores are opened one after another; `reads` has the issues whose parts were read since it was emptied. */
function bench<M extends Machine | MemoryMachine>(m: M) {
  const numbers = { last: 0 }
  const reads: string[] = []
  let opened = 0
  return {
    m, numbers, reads,
    read: () => [...new Set(reads.splice(0))].sort(),
    index: (name: 'indice' | 'fechadas') => join(m.home, 'issues-local', `${name}.json`),
    /** A new store, as after a restart. The one before is left as a crash leaves it, unless the test disposed it. */
    open(o: { io?: DaemonIo; flushMs?: number } = {}) {
      const synced = m.restart()
      const n = opened++
      return openOn(m, numbers, {
        hour: 8 + n, seed: n * 100, flushMs: 600_000, ...o,
        synced: { ...synced, tryReadText: async (path) => { reads.push(path.split('/')[1]!); return synced.tryReadText(path) } },
      })
    },
  }
}
/** Three issues, the last one closed, with the index written. */
async function three<M extends Machine | MemoryMachine>(m: M, plan = 'A\n  a1\n  a2') {
  const b = bench(m)
  const { s } = b.open()
  const ids: string[] = []
  for (const t of ['um', 'dois', 'três']) ids.push((await create(s, t, plan === '' ? {} : { plan })).issue.id)
  await close(s, ids[2]!)
  await s.dispose()
  b.reads.length = 0
  return { b, s, ids: ids as [string, string, string] }
}

describe('the start', () => {
  test('issues that did not change are served from the index, with no part read, and answer the same (on the real disk)', async () => {
    const { b, s, ids } = await three(machine('machine-a'), '')
    const was = await sorted(s)
    const again = b.open()
    b.reads.length = 0
    assert.deepEqual(await sorted(again.s), was)
    assert.deepEqual((await again.s.list()).counts, { planning: 2, impeded: 0, doing: 0, presenting: 0, closed: 1 })
    assert.deepEqual([again.s.numberOf(ids[2]), again.s.idOfNumber(3), again.s.closedAt(ids[2])], [3, ids[2], was.find((x) => x.id === ids[2])!.closedAt])
    assert.deepEqual([b.read(), again.logs], [[], []])
    assert.deepEqual((await again.s.get(ids[0])).doc, (await s.get(ids[0])).doc)
  })

  test('what another machine changed, brought and took away while it was stopped is there at the first answer, and only that is read', async () => {
    const { b, ids } = await three(memoryMachine('machine-a'))
    const mb = memoryMachine('machine-b')
    await mb.arrive(b.m)
    const there = openOn(mb, { last: 100 }, { hour: 12, seed: 5000 })
    await title(there.s, ids[1], 'dois, de lá', BIA)
    await there.s.actOnIssue(ids[2], BIA, ({ issue }, stamp) => reopenIssue(issue, undefined, stamp))
    const { issue: { id: fresh } } = await create(there.s, 'quatro')
    for (const f of await mb.synced.list(`registros/${ids[0]}`)) await mb.synced.rm(f.path)
    await b.m.arrive(mb)
    const again = b.open()
    const page = await again.s.list({ closed: true })
    assert.deepEqual(page.issues.map((x) => [x.title, x.stage]).sort(), [['dois, de lá', 'planning'], ['quatro', 'planning'], ['três', 'planning']])
    assert.deepEqual(b.read(), [ids[1], ids[2], fresh].sort())
    assert.equal(again.s.numberOf(ids[0]), undefined)
    await again.s.dispose()
    assert.deepEqual([await titles(b.open().s), b.read()], [['dois, de lá', 'quatro', 'três'], []])
  })

  test('an issue that changed while it was stopped has a higher rev: a window that stayed open reads it again', async () => {
    const { b, s, ids } = await three(memoryMachine('machine-a'))
    const { rev } = (await s.get(ids[0])).doc
    b.m.edit(`registros/${ids[0]}/partes/p1.json`, (t) => t.replace('"A"', '"B"'))
    const again = b.open()
    const now = await again.s.get(ids[0])
    assert.deepEqual([now.doc.plan[0]!.text, now.doc.rev], ['B', rev + 1])
    await again.s.dispose()
    assert.equal((await b.open().s.get(ids[0])).doc.rev, rev + 1)
  })

  test('the same content with another date is read once, and is no change', async () => {
    const { b, s, ids } = await three(memoryMachine('machine-a'))
    const { rev } = (await s.get(ids[0])).doc
    b.m.edit(`registros/${ids[0]}/partes/p1.json`, (t) => t)
    const again = b.open()
    assert.equal((await again.s.get(ids[0])).doc.rev, rev)
    await again.s.dispose()
    b.reads.length = 0
    await b.open().s.ready
    assert.deepEqual(b.read(), [])
  })

  for (const [name, spoil] of Object.entries({
    'gone': (p: string) => rm(p),
    'cut short': async (p: string) => writeFile(p, (await readFile(p, 'utf8')).slice(0, 200)),
    'of another version': async (p: string) => writeFile(p, (await readFile(p, 'utf8')).replace('"v":2', '"v":1')),
    'with summaries of another shape': async (p: string) => writeFile(p, (await readFile(p, 'utf8')).replace(/"shape":\d+/, '"shape":1')),
    'of another machine': async (p: string) => writeFile(p, (await readFile(p, 'utf8')).replace('machine-a', 'machine-z')),
  })) {
    test(`an index ${name} is made again from the folder`, async () => {
      const { b, s, ids } = await three(memoryMachine('machine-a'))
      const was = await sorted(s)
      await spoil(b.index('indice'))
      await spoil(b.index('fechadas'))
      const again = b.open()
      assert.deepEqual(await sorted(again.s), was)
      assert.deepEqual(b.read(), [...ids].sort())
      await again.s.dispose()
      const third = b.open()
      assert.deepEqual([await sorted(third.s), b.read(), third.logs], [was, [], []])
    })
  }

  test('an issue with a part that could not be taken whole is read at every start: a newer tether may understand it', async () => {
    const { b, ids } = await three(memoryMachine('machine-a'))
    b.m.edit(`registros/${ids[0]}/partes/p2.json`, (t) => t.replace(/"v": *1/, '"v": 99'))
    const again = b.open()
    await again.s.ready
    assert.deepEqual(again.s.problems().map((p) => [p.id, p.path]), [[ids[0], 'partes/p2.json']])
    await again.s.dispose()
    b.reads.length = 0
    const third = b.open()
    await third.s.ready
    assert.deepEqual([b.read(), third.s.problems().length, (await sorted(third.s)).length], [[ids[0]], 1, 3])
  })
})

describe('a stop before the index is written', () => {
  test('costs one reading of the issues that changed, and shows them as they are', async () => {
    const { b, ids } = await three(memoryMachine('machine-a'))
    const a = b.open()
    await title(a.s, ids[0], 'um, mudado')
    await close(a.s, ids[1])
    const { issue: { id: born } } = await create(a.s, 'nova')
    const was = await sorted(a.s)
    b.reads.length = 0
    const again = b.open()
    assert.deepEqual(await sorted(again.s), was)
    assert.deepEqual(b.read(), [ids[0], ids[1], born].sort())
  })

  test('also when the act wrote nothing that travels', async () => {
    const { b, ids } = await three(memoryMachine('machine-a'))
    const a = b.open()
    await a.s.actOnItems(ids[0], ANA, (doc, stamp) => ({ doc: { ...doc, stopped: { why: 'due', at: stamp.at, n: 1 }, updated: stamp.at }, changed: [], removed: [], entries: [entryOf(stamp, 'call', 'chamou')] }))
    const { doc } = await a.s.get(ids[0])
    b.reads.length = 0
    const again = b.open()
    await again.s.ready
    assert.deepEqual(b.read(), [ids[0]])
    assert.deepEqual((await again.s.get(ids[0])).doc.stopped, doc.stopped)
  })

  test('between its two files: an issue that closed is in both, and the one that is true is taken', async () => {
    const { b, ids } = await three(memoryMachine('machine-a'))
    let down = true
    const io: DaemonIo = { ...b.m.io, writeTextAtomic: async (path, text) => { if (down && path.endsWith('indice.json')) throw new Error('disco cheio'); await b.m.io.writeTextAtomic(path, text) } }
    const a = b.open({ io })
    await close(a.s, ids[0])
    const was = await sorted(a.s)
    await assert.rejects(a.s.flush(), /disco cheio/)
    b.reads.length = 0
    const again = b.open()
    assert.deepEqual([await sorted(again.s), b.read()], [was, []])
    down = false
    await a.s.flush()
    assert.ok(!(await readFile(b.index('indice'), 'utf8')).includes(ids[0]), 'a write that failed is tried again')
  })

  test('what another machine wrote between an act and the index is found then, never recorded as known', async () => {
    const { b, ids } = await three(memoryMachine('machine-a'))
    const a = b.open()
    await title(a.s, ids[0], 'cá')
    b.m.edit(`registros/${ids[0]}/registro.json`, (t) => t.replace('"cá"', '"lá"'))
    a.events.length = 0
    await a.s.flush()
    assert.deepEqual(a.events.map((e) => [e.id, e.summary?.title, e.items]), [[ids[0], 'lá', undefined]])
    b.reads.length = 0
    assert.deepEqual([await titles(b.open().s), b.read()], [['dois', 'lá', 'três'], []])
  })

  test('the index is written by itself a moment after the changes, once for all of them', async () => {
    const { b, ids } = await three(memoryMachine('machine-a'))
    let wrote = 0
    const io: DaemonIo = { ...b.m.io, writeTextAtomic: async (path, text) => { if (path.endsWith('indice.json')) wrote++; await b.m.io.writeTextAtomic(path, text) } }
    const a = b.open({ io, flushMs: 300 })
    await a.s.ready
    for (let i = 0; i < 5; i++) await title(a.s, ids[0], `vez ${i}`)
    assert.equal(wrote, 0)
    for (let i = 0; i < 100 && wrote === 0; i++) await new Promise((r) => setTimeout(r, 50))
    await new Promise((r) => setTimeout(r, 700))
    assert.equal(wrote, 1)
  })
})

describe('a start that takes long', () => {
  /** The disk of `m`, slow to say how the file this machine keeps of `id` is: the start reaches that issue last. */
  const lateFor = (m: MemoryMachine, id: string, wait: Promise<unknown>): DaemonIo => ({ ...m.io, stat: async (path) => { if (path.includes(id)) await wait; return m.io.stat(path) } })
  const moment = (ms: number) => new Promise((r) => setTimeout(r, ms))

  test('does not write the index before it went through all of it', async () => {
    const { b, ids } = await three(memoryMachine('machine-a'))
    b.m.edit(`registros/${ids[0]}/registro.json`, (t) => t.replace('"um"', '"outro"'))
    const a = b.open({ io: lateFor(b.m, ids[2], moment(400)), flushMs: 1 })
    await a.s.ready
    b.reads.length = 0
    await moment(200)
    assert.deepEqual([await titles(a.s), b.read(), a.logs], [['dois', 'outro', 'três'], [], []])
  })

  test('cut with no index, it goes on from what it had read; closed, it ends at once and answers nobody with half a list', async () => {
    const { b, ids } = await three(memoryMachine('machine-a'))
    await rm(b.index('indice'))
    await rm(b.index('fechadas'))
    let go = (): void => {}
    b.open({ io: lateFor(b.m, ids[1], new Promise<void>((r) => { go = r })), flushMs: 1 })
    for (let i = 0; i < 100 && !await readFile(b.index('indice'), 'utf8').catch(() => ''); i++) await moment(20)
    b.reads.length = 0
    const again = b.open()
    assert.deepEqual([await titles(again.s), b.read()], [['dois', 'três', 'um'], [ids[1]]])
    go()
    await again.s.dispose()
    const shut = b.open()
    const asked = assert.rejects(shut.s.list(), /foi fechado antes/)
    await shut.s.dispose()
    await asked
    b.reads.length = 0
    assert.deepEqual([await titles(b.open().s), b.read()], [['dois', 'três', 'um'], []])
  })
})

describe('what arrives', () => {
  /** Two machines that have the same three issues, the first with its store open. */
  async function met() {
    const { b, ids } = await three(memoryMachine('machine-a'))
    const mb = memoryMachine('machine-b')
    await mb.arrive(b.m)
    const there = openOn(mb, { last: 100 }, { hour: 12, seed: 5000 })
    await there.s.ready
    const a = b.open()
    await a.s.ready
    b.reads.length = 0
    return { b, mb, there, a, ids }
  }
  const until = async (ok: () => boolean): Promise<void> => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 25)) }

  test('is told by the synced folder itself, with its paths or without, one event for each issue that changed', async () => {
    for (const readAll of [false, true]) {
      const { b, mb, there, a, ids } = await met()
      await title(there.s, ids[0], 'um, de lá', BIA)
      await there.s.actOnItems(ids[0], BIA, (doc, stamp) => applyItem(doc, { ids: ['p2'], text: 'a1, de lá' }, stamp))
      await title(there.s, ids[1], 'dois, de lá', BIA)
      await b.m.arrive(mb, undefined, readAll ? 'all' : 'paths')
      await until(() => a.events.length >= 2)
      await a.s.arrived()
      assert.deepEqual(a.events.map((e) => [e.id, e.summary?.title, e.items]).sort(), [[ids[0], 'um, de lá', undefined], [ids[1], 'dois, de lá', undefined]].sort(), `readAll: ${readAll}`)
      assert.deepEqual(b.read(), [ids[0], ids[1]].sort(), 'the other one is not read')
    }
  })

  test('told many times at once, it is one look and one event for each issue', async () => {
    const { b, mb, there, a, ids } = await met()
    for (const id of ids.slice(0, 2)) await title(there.s, id, 'de lá', BIA)
    const paths = await b.m.arrive(mb)
    await Promise.all(Array.from({ length: 20 }, (_, i) => a.s.arrived(i % 5 === 4 ? undefined : paths)))
    assert.deepEqual(a.events.map((e) => e.id).sort(), ids.slice(0, 2).sort())
    assert.ok(b.reads.length <= 60, `${b.reads.length} readings`)
  })

  test('our own writes told back are news to nobody, also while an issue is being created', async () => {
    const { b, a, ids } = await met()
    await title(a.s, ids[0], 'nosso')
    const birth = create(a.s, 'nascendo', { plan: 'B\nC' })
    let born = false
    void birth.finally(() => { born = true })
    while (!born) { await new Promise((r) => setImmediate(r)); await a.s.arrived((await b.m.synced.list()).map((f) => f.path)); await a.s.arrived() }
    const { issue: { id } } = await birth
    await a.s.arrived((await b.m.synced.list()).map((f) => f.path))
    await a.s.arrived()
    assert.deepEqual(a.events.map((e) => e.id), [ids[0], id])
  })

  test('in the middle of an act, it waits its turn: both are there, and each is told once', async () => {
    const { b, mb, there, a, ids } = await met()
    await there.s.actOnItems(ids[0], BIA, (doc, stamp) => applyItem(doc, { ids: ['p3'], text: 'a2, de lá' }, stamp))
    const { rev } = (await a.s.get(ids[0])).doc
    let seen: string[] | undefined
    b.m.beforeWrite(async () => { await b.m.arrive(mb, undefined, 'paths'); await new Promise((r) => setTimeout(r, 200)); seen = a.events.map((e) => e.id) })
    const r = await a.s.actOnItems(ids[0], ANA, (doc, stamp) => applyItem(doc, { ids: ['p2'], text: 'a1, de cá' }, stamp))
    assert.deepEqual(seen, [], 'nothing is told of an issue in the middle of an act on it')
    await a.s.arrived()
    assert.deepEqual(a.events.map((e) => [e.rev, e.items?.map((i) => i.id)]), [[rev + 1, ['p2']], [rev + 2, undefined]])
    assert.deepEqual((await a.s.get(ids[0])).doc.plan.map((p) => p.text), ['A', 'a1, de cá', 'a2, de lá'])
    assert.equal(r.doc.rev, rev + 1)
  })

  test('during the start, it is not lost', async () => {
    const { b, mb, there, ids } = await met()
    await title(there.s, ids[1], 'de lá', BIA)
    const again = b.open()
    await b.m.arrive(mb, undefined, 'paths')
    await again.s.arrived()
    assert.deepEqual(await titles(again.s), ['de lá', 'três', 'um'])
  })

  test('after the store is closed, nothing is told', async () => {
    const { b, mb, there, a, ids } = await met()
    await a.s.dispose()
    await title(there.s, ids[0], 'tarde', BIA)
    await b.m.arrive(mb, undefined, 'paths')
    await new Promise((r) => setTimeout(r, 100))
    assert.deepEqual([a.events, b.read()], [[], []])
  })
})

describe('closed issues', () => {
  test('are not in memory once the index has them, and are listed, searched, reopened and counted all the same', async () => {
    const { b, ids } = await three(memoryMachine('machine-a'))
    const { s } = b.open()
    await s.ready
    assert.equal(s.memoryEntries(), 2)
    assert.deepEqual([(await s.list({ closed: true, text: 'tres' })).issues.map((x) => x.id), (await s.list({ text: 'tres' })).counts.closed, (await s.list()).counts.closed, (await s.list({ open_only: true })).counts.closed], [[ids[2]], 1, 1, 0])
    await close(s, ids[0])
    assert.equal(s.memoryEntries(), 2, 'one that just closed is, until it is written')
    assert.equal((await s.list({ closed: true, stage: ['closed'] })).total, 2)
    await s.flush()
    assert.equal(s.memoryEntries(), 1)
    assert.equal((await s.list({ closed: true, stage: ['closed'] })).total, 2)
    await s.actOnIssue(ids[2], GUGA, ({ issue }, stamp) => reopenIssue(issue, undefined, stamp))
    assert.deepEqual([s.memoryEntries(), (await s.list()).total, (await s.list({ stage: ['closed'] })).issues.map((x) => x.id)], [2, 2, [ids[0]]])
    await s.dispose()
    b.reads.length = 0
    assert.deepEqual([(await b.open().s.list({ stage: ['closed'] })).issues.map((x) => x.id), b.read()], [[ids[0]], []])
  })

  test('with their file gone under the store, they are read from the folder for the list that asks', async () => {
    const { b, ids } = await three(memoryMachine('machine-a'))
    const a = b.open()
    await a.s.ready
    await rm(b.index('fechadas'))
    assert.equal((await sorted(a.s)).length, 3)
    assert.deepEqual([b.read(), a.logs.length, a.events], [[ids[2]], 1, []])
    await a.s.dispose()
    assert.deepEqual([(await sorted(b.open().s)).length, b.read()], [3, []])
  })
})

describe('a desk of another machine', () => {
  test('is told by its name, stays through other acts, and can be taken out or changed here', async () => {
    const [ma, mb] = [memoryMachine('machine-a'), memoryMachine('machine-b')]
    const a = openOn(ma, { last: 0 }, { names: { desk: () => 'Loja' } })
    const { issue: { id } } = await create(a.s, 'com mesa', { plan: 'A' })
    const desk = (s: S, to: string | undefined, who = ANA) => s.actOnIssue(id, who, ({ issue }, stamp) => setDesk(issue, to, (d) => d, stamp))
    await desk(a.s, 'desk-2')
    await mb.arrive(ma)
    const b = openOn(mb, { last: 100 }, { hour: 11, seed: 300, names: { desk: () => 'Casa' } })
    const place = async () => { const { issue } = await b.s.get(id); return [issue.desk, issue.deskName] }
    assert.deepEqual(await place(), [undefined, 'Loja'])
    await title(b.s, id, 'Outro', BIA)
    assert.deepEqual(await place(), [undefined, 'Loja'])
    const out = await desk(b.s, undefined, BIA)
    assert.deepEqual([out.entries.map((e) => e.text), await place()], [['tirou a issue da mesa Loja'], [undefined, undefined]])
    assert.deepEqual((await desk(b.s, undefined, BIA)).entries, [], 'out already')
    await a.s.arrived(await ma.arrive(mb))
    const { issue } = await a.s.get(id)
    assert.deepEqual([issue.desk, issue.deskName], [undefined, undefined])
    await desk(a.s, 'desk-2')
    await b.s.arrived(await mb.arrive(ma))
    await desk(b.s, 'desk-7', BIA)
    assert.deepEqual(await place(), ['desk-7', undefined])
    await a.s.arrived(await ma.arrive(mb))
    assert.deepEqual([(await a.s.get(id)).issue.desk, (await a.s.get(id)).issue.deskName], [undefined, 'Casa'])
    await askIn(a.s, id, 'e agora?')
  })
})
