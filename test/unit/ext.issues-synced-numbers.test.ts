// The short numbers of the issues that travel (extensions/issues/daemon/synced/numbers.ts, and what the store does with them): blocks
// that one machine alone holds, a number given once whatever happens in between, an issue that gets its number later, a number that
// two issues have, and an issue with none, which nobody ever reads as "#0".
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chosenNumbers, handOver, orderList, type BoardsCtx } from '../../extensions/boards/daemon/ops.ts'
import { noticeOf, orderNoticeOf } from '../../extensions/boards/hand-rules.ts'
import type { BoardRecord } from '../../extensions/boards/schema.ts'
import { toldOrders } from '../../extensions/boards/daemon/order-notice.ts'
import { tellArrived } from '../../extensions/issues/daemon/arrived.ts'
import { cleanMachine } from '../../extensions/issues/daemon/clean.ts'
import { backIssueNumber, linkChannel, linkTo, resolveIssue, type IssuesCtx } from '../../extensions/issues/daemon/ops.ts'
import { fullRead, itemText } from '../../extensions/issues/daemon/read-view.ts'
import { openBlockNumbers } from '../../extensions/issues/daemon/synced/numbers.ts'
import type { SyncedIssuesStore } from '../../extensions/issues/daemon/synced/store.ts'
import { digestNote, settleNote, tellAgent, withQuestionNotes } from '../../extensions/issues/daemon/talk.ts'
import { ISSUE_VERBS } from '../../extensions/issues/daemon/verbs.ts'
import { ownerLine, toLine, writeCalls } from '../../extensions/issues/hold-watch.ts'
import { applyItem, askQuestion } from '../../extensions/issues/item-rules.ts'
import { channelNameFor, issueQuote } from '../../extensions/issues/renderer/channel-rules.ts'
import { issueRow } from '../../extensions/issues/renderer/chooser.ts'
import { hit, numberAsked, numberFirst, parseTerms } from '../../extensions/issues/renderer/pad-rules.ts'
import { paneTitle } from '../../extensions/issues/renderer/pane-rules.ts'
import { closeIssue, noticesOf, resumeIssue, setIssue } from '../../extensions/issues/rules.ts'
import { applyUsed } from '../../extensions/issues/used-rules.ts'
import { issueNamed, issueNo, issueRef, issueSpoken, issueThe, issueTitled } from '../../extensions/issues/words.ts'
import type { DaemonIo, DaemonSynced } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { ANA, BIA, code, create, GUGA, openOn, sorted } from './issues-store-kits.ts'
import { machine, type Machine } from './synced-machine.ts'
import { memoryMachine } from './synced-memory.ts'

/** The numbers of a machine, and the ones its issues have. */
function numbersOf(m: Machine, io: DaemonIo = fsIo) {
  const used = new Set<number>()
  const logs: string[] = []
  const inUse = (n: number): boolean => used.has(n)
  const open = () => openBlockNumbers({ io, synced: m.synced, home: m.home, log: (l) => logs.push(l) })
  let numbers = open()
  return {
    used, logs, file: join(m.home, 'issues-local', 'numeros.json'),
    /** An issue is born: it keeps the number it takes. */
    async born(): Promise<number | undefined> { const n = await numbers.next(inUse); if (n !== undefined) used.add(n); return n },
    take: () => numbers.next(inUse),
    check: () => numbers.check(inUse),
    adopt: (list: Iterable<number>, last?: number) => numbers.adopt(list, last),
    /** As after a crash: nothing in memory. */
    again() { numbers = open() },
    owner: async (block: string) => (JSON.parse(await m.synced.tryReadText(`numeros/${block}.json`) ?? 'null') as { machine: string } | null)?.machine,
  }
}
const times = async <T>(n: number, run: () => Promise<T>): Promise<T[]> => { const out: T[] = []; for (let i = 0; i < n; i++) out.push(await run()); return out }
const upTo = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i)

describe('the blocks', () => {
  for (const first of ['a', 'b'] as const) test(`two machines claim the same one, ${first} arrives first: it keeps it, and the other goes to the next with nothing asked`, async () => {
    const [ma, mb] = [machine('machine-a'), machine('machine-b')]
    const [win, lose] = first === 'a' ? [ma, mb] : [mb, ma]
    const [w, l] = [numbersOf(win), numbersOf(lose)]
    await w.check()
    await l.check()
    assert.deepEqual([await w.born(), await l.born()], [undefined, undefined], 'claimed is not yet ours')
    await lose.arrive(win)
    assert.equal(await l.owner('0001'), win.id)
    assert.equal((await lose.synced.conflicts()).length, 1)
    await l.check()
    assert.deepEqual([await lose.synced.conflicts(), await l.owner('0002')], [[], lose.id])
    assert.deepEqual([await w.born(), await l.born()], [1, undefined])
    await lose.sent()
    assert.deepEqual([await l.born(), await w.born(), await l.born()], [101, 2, 102])
  })

  test('with the sync off there is nobody to wait for: number after number, each block claimed when 20 are left', async () => {
    const m = machine('machine-a', { connected: false })
    const n = numbersOf(m)
    assert.deepEqual(await times(79, n.born), upTo(1, 79))
    assert.equal(await n.owner('0002'), undefined)
    await n.born()
    assert.equal(await n.owner('0002'), 'machine-a')
    assert.deepEqual(await times(170, n.born), upTo(81, 250))
    assert.deepEqual(n.logs, [])
  })

  test('connected with no network: it goes on to the end of its block, then there is none until the next one is confirmed', async () => {
    const m = machine('machine-a')
    const n = numbersOf(m)
    await n.check()
    await m.sent()
    assert.deepEqual(await times(100, n.born), upTo(1, 100))
    assert.deepEqual(await times(3, n.born), [undefined, undefined, undefined])
    assert.deepEqual((await m.synced.list('numeros')).map((f) => f.path), ['numeros/0001.json', 'numeros/0002.json'], 'one claim waits, not one for each try')
    await m.sent()
    assert.equal(await n.born(), 101)
  })

  test('numbers given with the sync off stay; once it is on, a new one waits for the block to be confirmed', async () => {
    const m = machine('machine-a', { connected: false })
    const n = numbersOf(m)
    assert.deepEqual(await times(2, n.born), [1, 2])
    m.connected = true
    assert.equal(await n.born(), undefined)
    await m.sent()
    assert.equal(await n.born(), 3)
  })

  test('a confirmed block that another repository gives to someone else: no new number comes out of it', async () => {
    const [m, other] = [machine('machine-a'), machine('machine-c')]
    const n = numbersOf(m)
    await n.check()
    await m.sent()
    assert.deepEqual(await times(5, n.born), upTo(1, 5))
    await numbersOf(other).check()
    await m.arrive(other)
    assert.equal(await n.born(), undefined)
    await n.check()
    await m.sent()
    assert.deepEqual([await n.born(), await n.owner('0001'), await m.synced.conflicts()], [101, 'machine-c', []])
  })

  test('asked together, each gets its own', async () => {
    const n = numbersOf(machine('machine-a', { connected: false }))
    assert.deepEqual((await Promise.all(Array.from({ length: 30 }, n.take))).sort((a, b) => a! - b!), upTo(1, 30))
  })
})

describe('the last number given', () => {
  test('a crash after taking it and before the issue is written leaves a gap', async () => {
    const n = numbersOf(machine('machine-a', { connected: false }))
    assert.deepEqual([await n.born(), await n.take()], [1, 2])
    n.again()
    assert.equal(await n.born(), 3)
  })

  test('it cannot be written down: no number is given, and the next try gives it', async () => {
    let down = true
    const n = numbersOf(machine('machine-a', { connected: false }), { ...fsIo, writeTextAtomic: async (p, t) => { if (down) throw new Error('disco cheio'); await fsIo.writeTextAtomic(p, t) } })
    assert.equal(await n.born(), undefined)
    assert.match(n.logs.join(), /disco cheio/)
    down = false
    assert.equal(await n.born(), 1)
  })

  test('lost or broken, it is the highest number of our blocks that an issue has', async () => {
    const m = machine('machine-a', { connected: false })
    const n = numbersOf(m)
    await times(7, n.born)
    n.used.add(150) // of another machine's block
    await rm(n.file)
    n.again()
    assert.equal(await n.born(), 8)
    await writeFile(n.file, '{ quebrado')
    n.again()
    assert.equal(await n.born(), 9)
    assert.match(n.logs.join(), /numeros\.json não pôde ser lido/)
    await writeFile(n.file, '{"v":1,"last":3}\n')
    n.again()
    assert.equal(await n.born(), 10, 'an old copy of the file gives nothing twice')
  })
})

describe('the numbers that come from before', () => {
  test('every block in use is claimed and it goes on after the last; again, nothing changes', async () => {
    const m = machine('machine-a', { connected: false })
    const n = numbersOf(m)
    const old = [...upTo(1, 84), 205]
    for (const x of old) n.used.add(x)
    assert.deepEqual(await n.adopt(upTo(1, 84)), { taken: [] })
    assert.equal(await n.born(), 85)
    assert.deepEqual(await n.adopt(old), { taken: [] })
    const files = await m.synced.list('numeros')
    assert.deepEqual(files.map((f) => f.path), ['numeros/0001.json', 'numeros/0002.json', 'numeros/0003.json'])
    assert.deepEqual([await n.adopt(old), await m.synced.list('numeros')], [{ taken: [] }, files])
    assert.equal(await n.born(), 206)
  })

  test('the last one given may be above every issue there is, and a block of another machine is told', async () => {
    const [m, other] = [machine('machine-a'), machine('machine-b')]
    await numbersOf(other).check()
    await m.arrive(other)
    const n = numbersOf(m)
    assert.deepEqual(await n.adopt(upTo(1, 84), 130), { taken: [1] })
    await n.check()
    await m.sent()
    assert.equal(await n.born(), 131)
  })
})

describe('an issue born without a number', () => {
  /** A store with its own numbers; opened again it is after a restart. */
  const openWith = (m: Machine, o: { hour?: number; seed?: number; io?: DaemonIo; over?: (s: DaemonSynced) => DaemonSynced } = {}) => {
    const { io = fsIo, over = (s: DaemonSynced) => s, ...rest } = o
    const synced = over(m.restart())
    return openOn({ home: m.home, restart: () => m.restart(), io }, { last: 0 }, { ...rest, synced, numbers: openBlockNumbers({ io, synced, home: m.home }) })
  }

  /** The disk of a tether that dies as it goes to write in the folder that travels: neither that nor anything it asks after is done or answered. */
  function mortal() {
    let dead = false
    let died!: (path: string) => void
    const cut = new Promise<string>((r) => { died = r })
    const never = new Promise<never>(() => {})
    const going = new Set<Promise<unknown>>()
    const over = <T extends object>(on: T, writes: readonly string[] = []): T => Object.fromEntries(Object.entries(on).map(([key, f]) => [key, typeof f !== 'function' ? f : (...a: unknown[]) => {
      if (!dead && writes.includes(key)) { dead = true; died(String(key === 'writeNew' ? [...a[0] as Iterable<[string]>][0]![0] : a[0])) }
      if (dead) return never
      const r: unknown = f(...a)
      if (r instanceof Promise) { const p = r.catch(() => undefined).finally(() => going.delete(p)); going.add(p) }
      return r
    }])) as T
    return {
      io: over(fsIo), over: (s: DaemonSynced) => over(s, ['write', 'writeNew', 'appendLine']),
      /** The path it was going to write, once what was on its way to the disk is there. */
      dead: async (): Promise<string> => { const path = await cut; await Promise.all(going); return path },
    }
  }

  test('gets it when everything was sent, once and with one event, and only where it was born; it then arrives on the other machine', async () => {
    const [ma, mb] = [machine('machine-a'), machine('machine-b')]
    const a = openWith(ma)
    const { issue } = await create(a.s, 'antes da rede', { plan: 'um' })
    const { issue: second } = await create(a.s, 'logo depois')
    assert.deepEqual([issue.number, second.number], [0, 0])
    await mb.arrive(ma, (await ma.synced.list('registros')).map((f) => f.path))
    const b = openWith(mb, { hour: 11, seed: 300 })
    await b.s.sent()
    await mb.sent()
    await b.s.sent()
    assert.deepEqual((await sorted(b.s)).map((s) => s.number), [0, 0], 'not its to give')
    const was = await a.s.get(issue.id)
    a.events.length = 0
    await ma.sent()
    await a.s.sent()
    await a.s.sent()
    assert.deepEqual([a.s.numberOf(issue.id), a.s.numberOf(second.id)], [1, 2])
    assert.deepEqual(a.events.map((e) => [e.id, e.summary?.number]), [[issue.id, 1], [second.id, 2]])
    const now = await a.s.get(issue.id)
    assert.deepEqual([now.issue, now.doc.plan], [{ ...was.issue, number: 1 }, was.doc.plan], 'nobody acted on it')
    b.events.length = 0
    await b.s.arrived(await mb.arrive(ma))
    assert.deepEqual([b.s.numberOf(issue.id), b.s.idOfNumber(2), b.events.length], [1, second.id, 2])
    assert.deepEqual(await mb.synced.conflicts(), [])
  })

  test('also at start, when what was sent was told to nobody; a cut while giving it never gives two', async () => {
    const m = machine('machine-a')
    const a = openWith(m)
    const { issue: { id } } = await create(a.s, 'espera')
    await a.s.sent()
    await a.s.dispose()
    m.restart()
    await m.sent()
    const { io, over, dead } = mortal()
    openWith(m, { hour: 9, seed: 50, io, over })
    assert.match(await dead(), /numero\.json$/, 'the first write of the start is the number of the one that waits')
    const c = openWith(m, { hour: 10, seed: 90 })
    await c.s.sent()
    const number = c.s.numberOf(id)!
    assert.equal(number, 2, 'the one that was taken and not written is a gap')
    const text = await readFile(join(m.folder, 'registros', id, 'partes', 'numero.json'), 'utf8')
    await c.s.sent()
    assert.equal(await readFile(join(m.folder, 'registros', id, 'partes', 'numero.json'), 'utf8'), text)
    assert.ok((await create(c.s, 'a seguinte')).issue.number > number)
  })

  test('closed while it gives one, it is closed only when that one is given: who opens after, in the same tether, never gives it again', async () => {
    const m = machine('machine-a')
    const first = openWith(m)
    const { issue: { id } } = await create(first.s, 'espera')
    await first.s.sent()
    await first.s.dispose()
    m.restart()
    await m.sent()
    let go!: () => void
    let asked!: () => void
    const [held, reached] = [new Promise<void>((r) => { go = r }), new Promise<void>((r) => { asked = r })]
    const a = openWith(m, { hour: 9, seed: 50, io: { ...fsIo, writeTextAtomic: async (path, text) => { if (path.endsWith('numeros.json')) { asked(); await held } await fsIo.writeTextAtomic(path, text) } } })
    await reached
    let closed = false
    const closing = a.s.dispose().then(() => { closed = true })
    await new Promise((r) => setTimeout(r, 100))
    const early = closed
    // The one that opens is slow to give the waiting issue a number itself.
    let slow!: () => void
    const wait = new Promise<void>((r) => { slow = r })
    const over = (s: DaemonSynced): DaemonSynced => ({ ...s, write: async (path, ...more) => { if (path.endsWith('/numero.json')) await wait; return s.write(path, ...more) } })
    const opened = async () => { const c = openWith(m, { hour: 10, seed: 90, over }); return (await create(c.s, 'a seguinte')).issue.number }
    const next = early ? await opened() : undefined
    go()
    await closing
    const number = next ?? await opened()
    await a.s.sent()
    const given = JSON.parse(await readFile(join(m.folder, 'registros', id, 'partes', 'numero.json'), 'utf8')) as { number: number }
    slow()
    assert.notEqual(number, given.number, 'one number for two issues')
    assert.deepEqual([early, given.number, number], [false, 1, 2])
  })

  test('a step that waits for it says its number as soon as it has one', async () => {
    const m = machine('machine-a')
    const { s } = openWith(m)
    const [{ issue: awaited }, { issue: { id } }] = [await create(s, 'a outra'), await create(s, 'espera', { plan: 'um' })]
    await s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids: ['p1'], state: 'blocked', hold: { reason: 'depende', plan: 'sigo', wait: { issue: awaited.id }, review: '1d' } }, stamp))
    assert.deepEqual([(await s.get(id)).summary.hold?.number, (await s.get(id)).summary.hold?.issue], [0, awaited.id])
    await m.sent()
    await s.sent()
    const { summary, doc } = await s.get(id)
    assert.deepEqual([summary.hold?.number, doc.plan[0]!.hold?.wait.number, (await sorted(s)).find((x) => x.id === id)!.hold?.number], [1, 1, 1])
  })
})

describe('a number that two issues have', () => {
  test('is refused by name, whatever is asked, and each one answers by its id', async () => {
    const [ma, mb] = [memoryMachine('machine-a'), memoryMachine('machine-b')]
    const a = openOn(ma, { last: 15 })
    const b = openOn(mb, { last: 15 }, { hour: 11, seed: 300 })
    const { issue: { id: here } } = await create(a.s, 'de cá')
    const { issue: { id: there } } = await create(b.s, 'de lá')
    await b.s.actOnIssue(there, GUGA, ({ issue }, stamp) => closeIssue(issue, undefined, stamp))
    await a.s.arrived(await ma.arrive(mb))
    const ctx = { store: a.s } as unknown as IssuesCtx
    const both = new RegExp(`#16 .*${here} "de cá" \\(planejando, criada em 2026-12-12\\); ${there} "de lá" \\(encerrada, criada em 2026-12-12, encerrada em 2026-12-12\\).*id`)
    for (const ref of [16, '16', '#16', 'issue#16']) await assert.rejects(resolveIssue(ctx, ref), code('ambiguous', both))
    assert.deepEqual([(await resolveIssue(ctx, here)).id, (await resolveIssue(ctx, there)).id], [here, there])
    assert.deepEqual([a.s.numberOf(here), a.s.numberOf(there)], [16, 16], 'nothing is renumbered')
    assert.deepEqual((await a.s.list({ text: '#16', closed: true })).issues.map((s) => s.id).sort(), [here, there].sort())
    await create(a.s, 'fala da #16')
    assert.deepEqual((await a.s.list({ number: 16, closed: true })).issues.map((s) => s.id).sort(), [here, there].sort(), 'asked by the number, only them')
    await a.s.actOnIssue(here, ANA, ({ issue }, stamp) => setIssue(issue, { title: 'segue' }, stamp))
    const again = openOn(ma, { last: 16 }, { hour: 14, seed: 600 })
    await again.s.ready
    assert.throws(() => again.s.idOfNumber(16), code('ambiguous', /"segue".*"de lá"/), 'also from the index')
  })
})

describe('a number that two issues of a board have', () => {
  test('puts none of them first: it is refused with both', async () => {
    const { s } = openOn(memoryMachine('machine-a'), { last: 0 }, { numbers: { next: () => 16 } })
    const ids = [(await create(s, 'uma')).issue.id, (await create(s, 'outra')).issue.id]
    const c = { door: { list: (q: object) => s.list(q) }, now: () => Date.now() } as unknown as BoardsCtx
    const board = { id: 'b_0000001', name: 'Q', filter: { mom: ['planning'] }, rev: 1 } as unknown as BoardRecord
    await assert.rejects(orderList(c, board, ['#16']), (e: Error & { code?: string }) => e.code === 'ambiguous' && ids.every((id) => e.message.includes(id)))
  })
})

describe('what is made to be called or clicked, of an issue whose number another one has', () => {
  /** Two issues of number 16, and one alone with 17. */
  async function twins() {
    const given = [16, 16, 17]
    const { s } = openOn(memoryMachine('machine-a'), { last: 0 }, { numbers: { next: () => given.shift() } })
    const born = async (title: string) => (await create(s, title, { owner: ANA, to: BIA, plan: 'um\ndois' })).issue.id
    const [id, other, alone] = [await born('Uma'), await born('Outra'), await born('Só')]
    const said: string[] = []
    const sent: string[] = []
    const slots = ['a1', 'b1'].map((slotId) => ({ slotId, name: slotId, kind: 'claude', status: 'running' }))
    const ctx = {
      store: s, slots: { get: (x: string) => slots.find((t) => t.slotId === x), list: () => slots }, notifier: { tell: () => undefined },
      delivery: { deliver: async (slotId: string, m: { body: string }) => { sent.push(m.body); return { id: 'r1', slotId, state: 'inside', at: '' } }, hasTools: () => true, pending: () => [], cancel: () => false },
      channels: async () => ({
        nameOf: (x: string) => x, join: async () => ({ ok: true }), store: { get: (x: string) => (x === 'c1' ? { id: 'c1', name: 'obra' } : undefined), findOpen: () => undefined },
        system: { say: async (_c: string, m: { body: string }) => { said.push(m.body); return { ok: true } } },
      }),
    } as unknown as IssuesCtx
    /** Every call in the text names the issue so that it is found, and is the one meant. */
    const calls = async (text: string, want: string): Promise<void> => {
      const refs = [...text.matchAll(/"issue":"([^"]+)"/g)].map((m) => m[1]!).filter((ref) => ref !== '#64') // the number of the examples
      assert.ok(refs.length > 0, text)
      for (const ref of refs) assert.equal((await resolveIssue(ctx, ref)).id, want, text)
    }
    return { s, id, other, alone, ctx, said, sent, calls }
  }
  const at = '2026-12-12T12:00:00.000Z'

  test('the notices of an act, here or on another machine: the calls by the id, the words with the number and the title', async () => {
    const { s, id, alone, calls } = await twins()
    for (const [x, no] of [[id, `#16 (${id}) "Uma"`], [alone, '#17 "Só"']] as const) {
      const r = await s.actOnItems(x, BIA, (doc, stamp) => askQuestion(doc, { question: 'Pode?' }, stamp))
      const q = r.doc.questions[0]!.id
      const held = await s.actOnItems(x, ANA, (doc, stamp) => applyItem(doc, { ids: [doc.plan[0]!.id], state: 'blocked', hold: { reason: 'depende', plan: 'sigo', wait: { question: q }, review: '1d' } }, stamp))
      const done = await s.actOnIssue(x, GUGA, ({ issue }, stamp) => closeIssue(issue, undefined, stamp))
      const far: string[] = []
      await tellArrived({ notifier: { say: async (_slot, lines) => { far.push(...lines) }, owes: () => false } })([{ issue: done.issue, doc: done.doc, entries: done.entries }])
      const lines = [...noticesOf(held.issue, held.entries, { allApproved: false, planLeft: 1, doc: held.doc }), ...noticesOf(done.issue, done.entries)].map((n) => n.line)
      assert.ok(lines.length > 1 && far.length > 0)
      for (const line of [...lines, ...far]) { assert.ok(line.startsWith(no), line); await calls(line, x) }
      assert.equal(lines[0]!.includes(`{"issue":"${x === alone ? '#17' : id}"`), true, lines[0])
    }
  })

  test('the calls of the clock of the impediments, and the example of a refusal', async () => {
    const { s, id, other, calls } = await twins()
    const { doc, issue } = await s.actOnItems(id, ANA, (d, stamp) => applyItem(d, { ids: ['p1'], state: 'blocked', hold: { reason: 'depende', plan: 'sigo', wait: { date: true }, review: '1d' } }, stamp))
    const call = writeCalls(doc, [{ id: 'p1', why: 'due' }], { owner: 'bia', to: issue }, { by: 'user', byName: 'tether', at }).made[0]!
    for (const line of [ownerLine(issue, call), toLine(issue, call, 'bia')]) { assert.ok(line.startsWith(`#16 (${id}) "Uma"`), line); await calls(line, id) }
    const waits = await s.actOnItems(id, ANA, (d, stamp) => applyItem(d, { ids: ['p2'], state: 'blocked', hold: { reason: 'depende', plan: 'sigo', wait: { issue: other }, review: '1d' } }, stamp, id))
    await s.actOnIssue(other, GUGA, ({ issue: i }, stamp) => closeIssue(i, undefined, stamp))
    let fact = ''
    await s.actOnItems(id, GUGA, (d, stamp) => {
      const { result, made } = writeCalls(d, [{ id: 'p2', why: 'issue' }], { owner: 'bia', to: issue }, stamp)
      fact = ownerLine(waits.issue, made[0]!)
      return result
    })
    assert.ok(fact.includes(`a #16 (${other}), que este passo esperava, fechou`), fact)
    await s.actOnItems(id, ANA, (d, stamp) => applyItem(d, { ids: ['p2'], state: 'doing' }, stamp))
    const refused = await s.actOnItems(id, ANA, (d, stamp) => applyItem(d, { ids: ['p2'], state: 'blocked' }, stamp, id)).then(() => '', (e: Error) => e.message)
    await calls(refused, id)
  })

  test('the notes on a question cited in a channel, the link and the person\'s word to an agent', async () => {
    const { s, id, alone, ctx, sent } = await twins()
    for (const [x, call, named] of [[id, id, `#16 (${id})`], [alone, '17', '#17']] as const) {
      const q = (await s.actOnItems(x, ANA, (doc, stamp) => askQuestion(doc, { question: 'Pode?' }, stamp))).doc.questions[0]!.id
      const { url } = await linkTo(ctx, { issue: x, item: q })
      assert.ok(url.startsWith(`tether://issue/${x}?`))
      const note = await withQuestionNotes(ctx, 'a1', url, false)
      assert.ok(note.includes(`da sua issue ${named}.`) && note.includes(`issues_resolve (issue ${call}, `) && note.includes(`issues resolve ${call} ${q} `), note)
      assert.match((await digestNote(ctx, 'a1', [url], true))!, new RegExp(`da sua issue: ${named.replace(/[()]/g, '\\$&')} ${q}\\.`))
      await tellAgent(ctx, GUGA, { issue: x, agent: 'b1' })
      assert.ok(sent.at(-1)!.includes(`tether://issue/${x}`))
    }
  })

  test('the line of a tie in the channel, and the answers of the verbs', async () => {
    const { s, id, other, alone, ctx, said, calls } = await twins()
    await linkChannel(ctx, GUGA, { issue: id, channel: 'c1' })
    assert.ok(said.some((l) => l.startsWith(`#16 (${id}) ligada`)), said.join('\n'))
    await s.actOnItems(id, ANA, (doc, stamp, issue) => applyUsed(doc, { add: { what: 'a porta', kind: 'port', where: '7070', undo: 'fechar', until: 'p1' } }, stamp, issue))
    await calls((await cleanMachine(ctx, ANA, { issue: id, all: true })).text, id)
    const verb = (name: string, args: object) => ISSUE_VERBS.find((v) => v.name === name)!.run(ctx, ANA, args as never)
    assert.equal(backIssueNumber(ctx, other), `#16 (${other})`)
    assert.equal(backIssueNumber(ctx, alone), '17')
    const taken = await verb('suspend', { filter: { text: '#16' }, reason: 'espera' })
    for (const x of [id, other]) assert.ok(taken.text.includes(`#16 (${x})`), taken.text)
    assert.match((await verb('read', { issue: id, item: 'p99' })).text, new RegExp(`na issue #16 \\(${id}\\)`))
  })

  test('the lists of a board: handed over, in another order, chosen and put first', async () => {
    const { s, id, other, alone, sent } = await twins()
    const door = { list: (q: object) => s.list(q), read: (x: string) => s.get(x) }
    const board = { id: 'b_0000001', name: 'Q', filter: { mom: ['planning'] }, rev: 1, hands: [{ agent: 'a1', ids: [id, other, alone], had: [], moved: [] }] } as unknown as BoardRecord
    const c = {
      door, now: () => Date.now(), store: { get: () => board, setHands: async () => board, setOrder: async () => board, set: async () => board },
      delivery: { deliver: async (_slot: string, m: { body: string }) => { sent.push(m.body); return { id: 'r1', state: 'inside' } }, pending: () => [], cancel: () => false },
    } as unknown as BoardsCtx
    // The screen read its list before the other one came: it does not say that they are two.
    await handOver(c, { id: board.id, agent: 'a1', name: 'ana', items: [{ id, number: 16, title: 'Uma' }, { id: alone, number: 17, title: 'Só' }], had: [], moved: [] })
    assert.deepEqual(sent.at(-1)!.split('\n').slice(1), [`1. #16 (${id}) Uma`, '2. #17 Só'])
    const order = orderNoticeOf('Q', (await toldOrders(c, board)).get('a1')!)
    for (const line of [`#16 (${id}) Uma`, `#16 (${other}) Outra`, '#17 Só']) assert.ok(order.includes(line), order)
    assert.equal(await chosenNumbers(c, [id, alone]), `#16 (${id}), #17`)
    assert.deepEqual((await orderList(c, board, [id, '#17'])).placed.map(issueNamed), [`#16 (${id})`, '#17'])
  })
})

describe('no number is never "#0"', () => {
  const ZERO = /#0|issue 0\b|issue-0/
  const born = async (s: SyncedIssuesStore) => create(s, 'Sem nada', { owner: BIA, to: BIA, plan: 'um\ndois' })

  test('the words', () => {
    const s = { id: 'i_ab12cd3', number: 0, title: 'Título' }
    assert.deepEqual([issueNo(0), issueThe(s), issueThe({ number: 0 }), issueRef(s), issueTitled(s), issueSpoken(s), paneTitle(s.title, 0)], [
      'sem número ainda', 'issue i_ab12cd3 (sem número ainda)', 'issue sem número ainda', 'i_ab12cd3', 'Título (sem número ainda)', 'issue sem número ainda: Título', 'Título (sem número ainda)',
    ])
    const n = { ...s, number: 16 }
    assert.deepEqual([issueNo(16), issueThe(n), issueRef(n), issueTitled(n), issueSpoken(n)], ['#16', '#16', '#16', '#16 Título', 'issue 16: Título'])
    const twin = { ...n, twin: true as const }
    assert.deepEqual([issueThe(twin), issueRef(twin), issueNamed(twin), issueNamed(n), issueNamed(s), issueTitled(twin)], ['#16 (i_ab12cd3)', 'i_ab12cd3', '#16 (i_ab12cd3)', '#16', 'i_ab12cd3', '#16 Título'])
  })

  test('what an agent and the person read of one, and the calls it is told to make go by the id', async () => {
    const { s } = openOn(memoryMachine('machine-a'), { last: 0 }, { numbers: { next: () => undefined } })
    const { issue: { id: other } } = await create(s, 'outra')
    const { issue: { id } } = await born(s)
    const r = await s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids: ['p1'], state: 'blocked', hold: { reason: 'depende', plan: 'sigo', wait: { issue: other }, review: '1d' } }, stamp))
    const { issue, doc, summary, description } = await s.get(id)
    const document = { summary, description, ...doc } as Parameters<typeof fullRead>[0]
    const call = writeCalls(doc, [{ id: 'p1', why: 'issue' }], { owner: 'bia', to: issue }, { by: 'user', byName: 'tether', at: new Date().toISOString() }).made[0]!
    const closed = await s.actOnIssue(id, GUGA, ({ issue: i }, stamp) => closeIssue(i, undefined, stamp))
    const refusals = [() => closeIssue(closed.issue, undefined, { by: 'user', byName: 'Guga', at: summary.updated }), () => resumeIssue(issue, undefined, { by: 'user', byName: 'Guga', at: summary.updated })]
      .map((run) => { try { run(); return '' } catch (e) { return (e as Error).message } })
    const agents = [
      ...noticesOf(closed.issue, closed.entries).map((n) => n.line), ownerLine(issue, call), toLine(issue, call, 'bia'), settleNote(id, 'q1', false), fullRead(document, undefined, { numberOf: (x) => s.numberOf(x) }),
      itemText(document, 'p99'), noticeOf('Quadro', [{ id, number: 0, title: 'Sem nada' }]), orderNoticeOf('Quadro', [{ id, number: 0, title: 'Sem nada' }]), ...refusals,
    ]
    for (const text of [...agents, ...r.entries.map((e) => e.text)]) assert.doesNotMatch(text, ZERO)
    for (const text of agents) assert.ok(text.includes(id), text)
    const row = issueRow(summary, '')
    const quote = issueQuote(summary)
    for (const text of [row.name, ...row.keywords ?? [], ...row.exact ?? [], quote.label, channelNameFor(summary)]) assert.doesNotMatch(text, ZERO)
    assert.equal(channelNameFor(summary), 'issue-sem-nada')
    const names = { desk: () => '' }
    assert.deepEqual([hit(summary, parseTerms('#0')[0]!, names), hit(summary, parseTerms('0')[0]!, names), numberAsked(parseTerms('#0'))], [false, false, undefined])
    const groups = [{ items: [] }, { items: [summary] }] as unknown as Parameters<typeof numberFirst>[0]
    assert.equal(numberFirst(groups, parseTerms('0'))[0]!.items.length, 0)
  })
})

describe('a birth', () => {
  test('of a thousand steps is a handful of calls, one of them the writing', async () => {
    const m = memoryMachine('machine-a')
    const calls: string[] = []
    const counted = new Proxy(m.restart(), { get: (on, key: string) => { const f = on[key as keyof typeof on] as (...a: unknown[]) => unknown; return (...a: unknown[]) => { calls.push(key); return f(...a) } } })
    // Spread by the kit: each call has to be there to be copied.
    const synced = Object.fromEntries(Object.keys(m.synced).map((k) => [k, counted[k as keyof typeof counted]])) as unknown as typeof counted
    const { s, writes } = openOn(m, { last: 0 }, { synced })
    await s.sent()
    calls.length = 0
    const { doc, issue } = await create(s, 'mil', { plan: upTo(1, 1000).map((i) => `passo ${i}`).join('\n') })
    assert.deepEqual([doc.plan.length, issue.number], [1000, 1])
    assert.deepEqual(calls, ['exists', 'writeNew'])
    assert.equal(writes.at(-1), 'registro.json')
    assert.equal((await s.activity(issue.id)).length, 2)
  })
})
