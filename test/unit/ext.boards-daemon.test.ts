// The boards extension in tetherd over a FAKE issues door and a temporary home: the person-only requests, the issues of a board by
// stage with "more", the events of the records, and the watching (enter, move, leave; nothing for a board nobody watches; one pass
// and no disk for many watched boards; a connection that goes takes its watches).
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { wire } from '../../extensions/boards/daemon.ts'
import { Focus } from '../../extensions/boards/daemon/focus.ts'
import { registerBoardRequests } from '../../extensions/boards/daemon/requests.ts'
import { Watches } from '../../extensions/boards/daemon/watching.ts'
import type { Filter } from '../../extensions/boards/filter-rules.ts'
import type { IssuesDoor } from '../../extensions/issues/daemon.ts'
import type { ListPage, ListQuery } from '../../extensions/issues/daemon/store.ts'
import type { IssueEvent, Summary } from '../../extensions/issues/schema.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const NOW = new Date(2026, 11, 12, 15).getTime()
const ID = (n: number): string => `i_${n.toString(36).padStart(7, '0')}`
function sum(n: number, o: Partial<Summary> = {}): Summary {
  return {
    id: ID(n), number: n, title: `Issue ${n}`, stage: 'doing', owner: 's_a', ownerName: 'Ana', to: 'user', toName: 'Você', openedBy: 's_a', openedByName: 'Ana',
    tags: [], created: '2026-12-01T10:00:00.000Z', updated: new Date(Date.UTC(2026, 11, 10, 10, 0, n)).toISOString(), withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
    counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, ...o,
  }
}

/** The issues' door as the real store answers it: newest first, the cursor `updated|id`, the filters the store has. */
class FakeDoor implements Pick<IssuesDoor, 'list' | 'onChange'> {
  items = new Map<string, Summary>()
  listeners = new Set<(e: IssueEvent) => void>()
  calls = 0
  put(s: Summary): void { this.items.set(s.id, s) }
  emit(e: IssueEvent): void { for (const l of [...this.listeners]) l(e) }
  change(s: Summary): void { this.items.set(s.id, s); this.emit({ id: s.id, rev: 1, summary: s }) }
  drop(id: string): void { this.items.delete(id); this.emit({ id, rev: 1 }) }
  onChange(l: (e: IssueEvent) => void): () => void { this.listeners.add(l); return () => { this.listeners.delete(l) } }
  async list(q: ListQuery = {}): Promise<ListPage> {
    this.calls++
    const wanted = (s: Summary): boolean => (q.stage?.length ? q.stage.includes(s.stage) : q.closed === true || s.stage !== 'closed')
    const hits = [...this.items.values()]
      .filter((s) => (q.owner === undefined || s.owner === q.owner) && (q.to === undefined || s.to === q.to) && (!q.with_you || s.withYou > 0) && (q.tag === undefined || s.tags.includes(q.tag)))
      .filter(wanted)
      .sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : a.id < b.id ? -1 : 1))
    const key = (s: Summary): string => `${s.updated}|${s.id}`
    const after = q.cursor === undefined ? hits : hits.filter((s) => key(s) < q.cursor!)
    const issues = after.slice(0, q.limit ?? 50)
    const last = issues.at(-1)
    return { issues, total: hits.length, counts: { planning: 0, impeded: 0, doing: 0, presenting: 0, closed: 0 }, ...(last && after.length > issues.length ? { next: key(last) } : {}), broken: 0 }
  }
}

type Handler = (args: unknown, ctx: { client?: string; conn?: number }) => Promise<unknown>
async function setup(opts: { reads?: { n: number } } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'tether-boards-daemon-'))
  homes.push(home)
  const door = new FakeDoor()
  const handlers = new Map<string, Handler>()
  const events: Array<{ name: string; payload: unknown; to?: string }> = []
  const none = { dispose: () => {} }
  const closers = new Set<(conn: number) => void>()
  let started: (() => void) | undefined
  const reads = opts.reads ?? { n: 0 }
  const slots = new Map<string, { folder?: string; cwd: string }>()
  const io = { ...fsIo, readText: (p: string) => { reads.n++; return fsIo.readText(p) }, tryReadText: (p: string) => { reads.n++; return fsIo.tryReadText(p) }, readdir: (p: string) => { reads.n++; return fsIo.readdir(p) } }
  const api = {
    io, home, log: () => {},
    events: { emit: (name: string, payload: unknown, o?: { to?: string }) => { events.push({ name, payload, ...(o?.to ? { to: o.to } : {}) }) } },
    requests: { handle: (name: string, fn: Handler) => { handlers.set(name, fn); return none }, onConnClosed: (l: (conn: number) => void) => { closers.add(l); return none } },
    onStarted: (l: () => void) => { started = l; return none },
    slots: { get: (id: string) => slots.get(id) },
    verbs: { register: () => none, instructions: () => none },
  } as unknown as TetherDaemon
  const disposables = wire(api, () => Promise.resolve(door), () => NOW)
  started!()
  const ask = (name: string, args: unknown = {}, ctx: { client?: string; conn?: number } = { client: 'app', conn: 1 }): Promise<any> => handlers.get(name)!(args, ctx) as Promise<any>
  const create = async (name: string, filter?: Filter): Promise<string> => (await ask('create', { name, ...(filter ? { filter } : {}) })).board.id
  const named = (n: string): any[] => events.filter((e) => e.name === n)
  const closeConn = (conn: number): void => { for (const l of closers) l(conn) }
  return { door, slots, closeConn, ask, create, events, named, reads, disposables, handlers }
}

describe('requests of the person only', () => {
  test('a cli, a test or an agent client is not a moderator; the app and the remote are', async () => {
    const t = await setup()
    for (const client of ['cli', 'test', undefined]) {
      await assert.rejects(t.ask('list', {}, { client }), (e: { code?: string }) => e.code === 'not-moderator', String(client))
    }
    assert.deepEqual((await t.ask('list', {}, { client: 'remote', conn: 2 })).boards, [])
  })

  test('create, read, list, set, remove, with the event `board` to the person at each change', async () => {
    const t = await setup()
    const id = await t.create('Minhas')
    const read = await t.ask('read', { id })
    assert.equal(read.board.name, 'Minhas')
    assert.deepEqual(read.board.filter.mom, ['planning', 'impeded', 'doing', 'presenting'])
    await t.ask('set', { id, name: 'Outras', view: 'list' })
    assert.equal((await t.ask('list')).boards[0].name, 'Outras')
    await t.ask('remove', { id })
    assert.deepEqual((await t.ask('list')).boards, [])
    const seen = t.named('board')
    assert.equal(seen.length, 3)
    assert.ok(seen.every((e) => e.to === 'person'))
    assert.equal(seen[0].payload.board.name, 'Minhas')
    assert.equal(seen[1].payload.board.rev, 2)
    assert.deepEqual(seen[2].payload, { id }, 'gone: no board')
  })

  test('refusals are in words, with the code', async () => {
    const t = await setup()
    await assert.rejects(t.ask('create', { name: '' }), (e: { code?: string; message: string }) => e.code === 'bad-arg' && e.message.includes('name'))
    await assert.rejects(t.ask('create', { name: 'x'.repeat(121) }), (e: { code?: string }) => e.code === 'bad-arg')
    await assert.rejects(t.ask('read', { id: 'b_zzzzzzz' }), (e: { code?: string }) => e.code === 'no-board')
    await assert.rejects(t.ask('issues', { id: 'b_zzzzzzz', per: 500 }), (e: { code?: string }) => e.code === 'bad-arg')
    await assert.rejects(t.ask('create', { name: 'x', filter: { me: 'nope' } }), (e: { code?: string }) => e.code === 'bad-arg')
  })
})

describe('the issues of a board, by stage', () => {
  test('per stage the first `per` newest first and the total; only the stages the filter allows; `more` goes on by the cursor', async () => {
    const t = await setup()
    for (let n = 1; n <= 25; n++) t.door.put(sum(n))
    for (let n = 30; n < 33; n++) t.door.put(sum(n, { stage: 'planning' }))
    t.door.put(sum(40, { stage: 'closed' }))
    const id = await t.create('Abertas')
    const r = await t.ask('issues', { id })
    assert.deepEqual(r.stages.map((s: any) => s.stage), ['planning', 'impeded', 'doing', 'presenting'])
    const doing = r.stages.find((s: any) => s.stage === 'doing')
    assert.equal(doing.issues.length, 20)
    assert.equal(doing.total, 25)
    assert.equal(doing.issues[0].id, ID(25), 'newest first')
    assert.ok(doing.next)
    assert.equal(r.stages.find((s: any) => s.stage === 'planning').total, 3)
    assert.equal(r.stages.find((s: any) => s.stage === 'presenting').total, 0)
    const more = await t.ask('more', { id, stage: 'doing', after: doing.next })
    assert.deepEqual(more.issues.map((s: Summary) => s.number), [5, 4, 3, 2, 1])
    assert.equal(more.next, undefined)
    const small = await t.ask('issues', { id, per: 2 })
    assert.equal(small.stages.find((s: any) => s.stage === 'doing').issues.length, 2)
    const m2 = await t.ask('more', { id, stage: 'doing', after: small.stages.find((s: any) => s.stage === 'doing').next, per: 3 })
    assert.deepEqual(m2.issues.map((s: Summary) => s.number), [23, 22, 21])
    assert.ok(m2.next)
    await assert.rejects(t.ask('more', { id, stage: 'closed', after: 'x|y' }), (e: { code?: string }) => e.code === 'bad-arg')
  })

  test('what the door cannot filter is tested with the rules, and the pages stay the same', async () => {
    const t = await setup()
    for (let n = 1; n <= 30; n++) t.door.put(sum(n, { tags: n % 2 ? ['a', 'b'] : ['a'] }))
    const id = await t.create('Com a e b', { mom: ['doing'], tags: { how: 'all', v: ['a', 'b'] } })
    const r = await t.ask('issues', { id, per: 10 })
    const doing = r.stages[0]
    assert.equal(r.stages.length, 1)
    assert.equal(doing.total, 15)
    assert.deepEqual(doing.issues.map((s: Summary) => s.number), [29, 27, 25, 23, 21, 19, 17, 15, 13, 11])
    const more = await t.ask('more', { id, stage: 'doing', after: doing.next, per: 10 })
    assert.deepEqual(more.issues.map((s: Summary) => s.number), [9, 7, 5, 3, 1])
    assert.equal(more.next, undefined)
  })

  test('a filter the door answers whole (stage, with you) asks the door once per stage and for the page only', async () => {
    const t = await setup()
    for (let n = 1; n <= 50; n++) t.door.put(sum(n, { withYou: 1 }))
    const id = await t.create('Comigo', { mom: ['doing'], me: 'any' })
    const before = t.door.calls
    const r = await t.ask('issues', { id, per: 5 })
    assert.equal(t.door.calls - before, 1)
    assert.equal(r.stages[0].total, 50)
    assert.equal(r.stages[0].issues.length, 5)
  })
})

describe('the project (dir): the folder of the owner\'s slot, derived by the board', () => {
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 20))

  test('the door cannot filter it, the board does: the total counts only the projects asked, and `folders` lists those that appear among the owners', async () => {
    const t = await setup()
    t.slots.set('s_a', { folder: 'C:/work/tether', cwd: 'C:/work/tether/app' })
    t.slots.set('s_b', { cwd: 'C:/work/atrium' }) // an old daemon: no `folder`, the cwd answers
    t.slots.set('s_z', { folder: 'C:/work/unused', cwd: 'C:/work/unused' }) // owns nothing
    for (let n = 1; n <= 6; n++) t.door.put(sum(n, { owner: n % 3 === 0 ? 's_b' : 's_a' }))
    t.door.put(sum(7, { owner: undefined }))
    t.door.put(sum(8, { owner: 's_ghost' })) // a slot that is gone
    const id = await t.create('Tether', { mom: ['doing'], dir: ['C:/work/tether'] })
    const r = await t.ask('issues', { id, per: 10 })
    assert.equal(r.stages[0].total, 4)
    assert.deepEqual(r.stages[0].issues.map((x: Summary) => x.number).sort(), [1, 2, 4, 5])
    assert.deepEqual((await t.ask('folders')).folders, ['C:/work/atrium', 'C:/work/tether'])
    const more = await t.ask('issues', { id: await t.create('Dois', { mom: ['doing'], dir: ['C:/work/tether', 'C:/work/atrium'] }), per: 2 })
    assert.equal(more.stages[0].total, 6)
    assert.equal(more.stages[0].issues.length, 2)
  })

  test('watching: an issue enters when its owner works in the folder, and leaves when the owner changes', async () => {
    const t = await setup()
    t.slots.set('s_a', { folder: '/w/a', cwd: '/w/a' })
    t.slots.set('s_b', { folder: '/w/b', cwd: '/w/b' })
    t.door.put(sum(1, { owner: 's_a' }))
    const id = await t.create('A', { mom: ['doing'], dir: ['/w/a'] })
    await t.ask('watch', { id })
    await settle()
    const told = (): any[] => t.named('board-issue').map((e) => e.payload)
    t.door.change(sum(2, { owner: 's_b' }))
    assert.deepEqual(told(), [], 'another project: silent')
    t.door.change(sum(2, { owner: 's_a' }))
    assert.equal(told().at(-1).summary.id, ID(2), 'entered')
    t.door.change(sum(1, { owner: 's_b' }))
    assert.deepEqual(told().at(-1), { board: id, id: ID(1), from: 'doing' }, 'the owner went to another project: left')
  })
})

describe('watching', () => {
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 20))

  test('watch -> board-issue on enter, move within, leave and gone; nothing for what was never in', async () => {
    const t = await setup()
    t.door.put(sum(1, { tags: ['x'] }))
    const id = await t.create('Os x', { mom: ['doing', 'planning'], tags: { how: 'any', v: ['x'] } })
    assert.equal(t.door.listeners.size, 0, 'nobody watches: no listener on the issues')
    await t.ask('watch', { id })
    await settle()
    assert.equal(t.door.listeners.size, 1)
    const told = (): any[] => t.named('board-issue').map((e) => e.payload)
    t.door.change(sum(2, { tags: ['y'] }))
    assert.deepEqual(told(), [], 'not in, still not in')
    t.door.change(sum(2, { tags: ['x'] }))
    assert.equal(told().length, 1)
    assert.equal(told()[0].board, id)
    assert.equal(told()[0].summary.id, ID(2), 'entered')
    assert.equal(told()[0].from, undefined, 'new to the board: no from')
    t.door.change(sum(2, { tags: ['x'], stage: 'planning', title: 'moved' }))
    assert.equal(told().at(-1).summary.stage, 'planning', 'moved within the board')
    assert.equal(told().at(-1).from, 'doing', 'and says where it came from')
    t.door.change(sum(2, { tags: ['x'], stage: 'presenting' }))
    assert.deepEqual(told().at(-1), { board: id, id: ID(2), from: 'planning' }, 'left: no summary, and where it was')
    t.door.change(sum(2, { tags: ['x'], stage: 'presenting', title: 'again' }))
    assert.equal(told().length, 3, 'out and still out: silent')
    t.door.change(sum(1, { tags: ['x'], title: 'edit' }))
    assert.equal(told().at(-1).summary.title, 'edit', 'one that was there at the start is a member')
    t.door.drop(ID(1))
    assert.deepEqual(told().at(-1), { board: id, id: ID(1), from: 'doing' }, 'gone from the issues: left')
    assert.ok(t.named('board-issue').every((e) => e.to === 'person'))
  })

  test('a board nobody watches gets nothing, and an unwatched one stops', async () => {
    const t = await setup()
    const watched = await t.create('A', { me: 'any' })
    const other = await t.create('B', { me: 'any' })
    await t.ask('watch', { id: watched })
    await settle()
    t.door.change(sum(1, { withYou: 1 }))
    const boards = t.named('board-issue').map((e) => e.payload.board)
    assert.deepEqual(boards, [watched])
    await t.ask('unwatch', { id: watched })
    assert.equal(t.door.listeners.size, 0, 'the last watch lets the listener go')
    t.door.change(sum(2, { withYou: 1 }))
    assert.equal(t.named('board-issue').length, 1)
    void other
  })

  test('ten watched boards over one change: ten tests, one pass, no disk and no read of the issues', async () => {
    const t = await setup()
    const ids: string[] = []
    for (let i = 0; i < 10; i++) ids.push(await t.create(`Q${i}`, { me: 'any' }))
    for (const id of ids) await t.ask('watch', { id })
    await settle()
    assert.equal(t.door.listeners.size, 1, 'one listener for the whole extension')
    const reads = t.reads.n, calls = t.door.calls
    t.door.change(sum(1, { withYou: 1 }))
    assert.equal(t.reads.n, reads, 'zero disk reads')
    assert.equal(t.door.calls, calls, 'the issues are not asked: the summary came with the change')
    assert.equal(t.named('board-issue').length, 10)
  })

  test('a watch is a (connection, board) pair: a repeated one is a no-op, one unwatch removes it; a connection that goes takes its watches', async () => {
    const home = await mkdtemp(join(tmpdir(), 'tether-boards-watches-'))
    homes.push(home)
    const door = new FakeDoor()
    const told: unknown[] = []
    const boards = new Map<string, any>([['b_aaaaaaa', { filter: { me: 'any' } }], ['b_bbbbbbb', { filter: { me: 'any' } }]])
    const w = new Watches({ door, board: (id) => boards.get(id), emit: (_n, p) => { told.push(p) }, now: () => NOW, log: () => {} })
    w.watch('b_aaaaaaa', 1); w.watch('b_aaaaaaa', 1); w.watch('b_aaaaaaa', 2); w.watch('b_bbbbbbb', 1)
    await settle()
    assert.equal(w.size, 2)
    const listeners = door.listeners.size
    w.watch('b_aaaaaaa', 1)
    assert.equal(w.size, 2, 'a repeated watch changes nothing')
    assert.equal(door.listeners.size, listeners)
    w.unwatch('b_aaaaaaa', 1)
    w.dropConn(2)
    assert.equal(w.size, 1, 'one unwatch took the pair: A had connections 1 and 2, both gone; B stays for connection 1')
    w.dropConn(1)
    assert.equal(w.size, 0)
    assert.equal(door.listeners.size, 0, 'nobody left: the listener is let go')
    door.change(sum(1, { withYou: 1 }))
    assert.deepEqual(told, [])
    w.watch('b_aaaaaaa', 3)
    w.dispose()
    assert.equal(door.listeners.size, 0)
  })

  test('the extension drops the watches of a connection the daemon says closed', async () => {
    const t = await setup()
    const a = await t.create('A'), b = await t.create('B')
    await t.ask('watch', { id: a }, { client: 'app', conn: 1 })
    await t.ask('watch', { id: b }, { client: 'app', conn: 2 })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(t.door.listeners.size, 1)
    t.closeConn(1)
    assert.equal(t.door.listeners.size, 1, 'connection 2 still watches')
    t.closeConn(2)
    assert.equal(t.door.listeners.size, 0, 'nobody left: the issues listener goes')
    t.closeConn(9) // an unknown connection is nothing
  })

  test('a change while the ids are being built is told after, in order; a new filter builds them again', async () => {
    const door = new FakeDoor()
    door.put(sum(1, { withYou: 1 }))
    const told: any[] = []
    let board: any = { filter: { me: 'any' } as Filter }
    const w = new Watches({ door, board: () => board, emit: (_n, p) => { told.push(p) }, now: () => NOW, log: () => {} })
    w.watch('b_aaaaaaa', 1)
    door.change(sum(2, { withYou: 1 })) // before the build ended
    assert.deepEqual(told, [])
    await settle()
    assert.deepEqual((told as Array<{ id: string }>).map((p) => p.id), [ID(2)])
    board = { filter: { me: 'q' } as Filter }
    w.boardChanged('b_aaaaaaa', board)
    await settle()
    door.change(sum(1, { withYou: 1 })) // with you but no question: not in the new cut, and it was not a member of it
    assert.equal(told.length, 1)
    door.change(sum(1, { withYou: 1, questions: 1 }))
    assert.equal(told.length, 2)
    w.boardChanged('b_aaaaaaa', undefined)
    assert.equal(w.size, 0)
    w.dispose()
  })

  test('watching from afar does not change the board the verbs mean; at the app it does', async () => {
    const handlers = new Map<string, Handler>()
    const focus = new Focus(), watched: string[] = []
    const ctx = { store: { get: (id: string) => ({ id }) }, watches: { watch: (id: string) => { watched.push(id) } }, focus }
    registerBoardRequests({ requests: { handle: (name: string, fn: Handler) => { handlers.set(name, fn); return { dispose: () => {} } } } } as never, Promise.resolve(ctx as never))
    await handlers.get('watch')!({ id: 'b_aaaaaaa' }, { client: 'app', conn: 1 })
    assert.equal(focus.last, 'b_aaaaaaa')
    await handlers.get('watch')!({ id: 'b_bbbbbbb' }, { client: 'remote', conn: 2 })
    assert.deepEqual([focus.last, watched], ['b_aaaaaaa', ['b_aaaaaaa', 'b_bbbbbbb']])
  })

  test('the watch request needs the board and a numbered connection, and removing the board lets its watch go', async () => {
    const t = await setup()
    await assert.rejects(t.ask('watch', { id: 'b_zzzzzzz' }), (e: { code?: string }) => e.code === 'no-board')
    const id = await t.create('A', { me: 'any' })
    await assert.rejects(t.ask('watch', { id }, { client: 'app' }), (e: { code?: string }) => e.code === 'bad-request')
    await t.ask('watch', { id })
    await settle()
    assert.equal(t.door.listeners.size, 1)
    await t.ask('remove', { id })
    assert.equal(t.door.listeners.size, 0)
  })

  test('disposing the extension lets the listener and the watches go', async () => {
    const t = await setup()
    const id = await t.create('A', { me: 'any' })
    await t.ask('watch', { id })
    await settle()
    for (const d of t.disposables) d.dispose()
    assert.equal(t.door.listeners.size, 0)
  })
})
