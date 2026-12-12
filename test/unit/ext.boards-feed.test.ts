// The feed of a board pane: out of sight it sends `unwatch` and is old; in sight it sends `watch` and reads ONCE and draws ONCE;
// events during a reading wait and are laid over it; a record that changes while hidden only marks it old; the retry while
// tetherd is away.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { BoardRequestError, type BoardIssueEvent, type BoardView, type IssuesAnswer, type MoreAnswer } from '../../extensions/boards/renderer/client.ts'
import { BoardFeed, type FeedChange, type FeedClient } from '../../extensions/boards/renderer/feed.ts'
import type { Summary } from '../../extensions/issues/schema.ts'

const sum = (n: number, o: Partial<Summary> = {}): Summary => ({
  id: `i_${String(n).padStart(7, '0')}`, number: n, title: `Issue ${n}`, stage: 'doing', to: 'user', toName: 'Você', openedBy: 's_a', openedByName: 'Ana', tags: [],
  created: '2026-12-01T10:00:00.000Z', updated: `2026-12-10T10:00:${String(n % 60).padStart(2, '0')}.000Z`, withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
  counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, ...o,
})
const rec = (filter = {}, rev = 1): BoardView => ({ id: 'b_a', name: 'A', view: 'kanban', filter, created: 'x', updated: 'y', rev })

class Client implements FeedClient {
  calls: string[] = []
  gates: { resolve(a: IssuesAnswer): void; reject(e: unknown): void }[] = []
  retries: (() => void)[] = []
  offline = false
  issues(): Promise<IssuesAnswer> {
    this.calls.push('issues')
    return new Promise((resolve, reject) => { this.gates.push({ resolve, reject }) })
  }
  async more(_id: string, stage: never, after: string): Promise<MoreAnswer> { this.calls.push(`more:${after}`); return { id: 'b_a', stage, issues: [sum(7)], next: undefined } }
  async watch(): Promise<void> { this.calls.push('watch') }
  async unwatch(): Promise<void> { this.calls.push('unwatch') }
  retrier(again: () => void) {
    this.retries.push(again)
    return { failed: () => this.offline, succeeded: () => {}, dispose: () => {} }
  }
}
const answer = (): IssuesAnswer => ({ id: 'b_a', rev: 1, stages: [{ stage: 'doing', issues: [sum(1)], total: 1 }] })
const flush = (): Promise<void> => new Promise((r) => setImmediate(r))

function make(record: () => BoardView | undefined = () => rec()) {
  const client = new Client()
  const drawn: FeedChange[] = []
  const feed = new BoardFeed({ id: 'b_a', client, record, change: (c) => drawn.push(c) })
  return { client, drawn, feed }
}

describe('sight', () => {
  test('born out of sight: nothing is asked; shown: watch and ONE reading, ONE drawing', async () => {
    const { client, drawn, feed } = make()
    assert.deepEqual(client.calls, [])
    feed.setVisible(true)
    feed.setVisible(true)
    assert.deepEqual(client.calls, ['watch', 'issues'])
    client.gates[0]!.resolve(answer())
    await flush()
    assert.deepEqual(drawn.map((d) => d.kind), ['all'])
    assert.equal(feed.draws, 1)
    assert.equal(feed.stale, false)
  })

  test('hidden: unwatch, old; events and a reading that was out are dropped; shown again: watch and one reading', async () => {
    const { client, drawn, feed } = make()
    feed.setVisible(true)
    client.gates[0]!.resolve(answer())
    await flush()
    feed.setVisible(false)
    assert.equal(client.calls.at(-1), 'unwatch')
    assert.equal(feed.stale, true)
    assert.equal(feed.watching, false)
    const before = drawn.length
    feed.heard({ board: 'b_a', id: 'i_0000001', summary: sum(1, { title: 'x' }) })
    feed.recordChanged(rec({ me: 'any' }, 2))
    assert.equal(drawn.length, before, 'nothing is drawn while hidden')
    assert.equal(client.calls.filter((c) => c === 'issues').length, 1, 'no reading while hidden')
    feed.setVisible(true)
    assert.deepEqual(client.calls.slice(-2), ['watch', 'issues'])
    client.gates[1]!.resolve(answer())
    await flush()
    assert.equal(drawn.length, before + 1)
    assert.equal(feed.draws, 2)
  })

  test('a reading that comes after the pane hid is for nobody', async () => {
    const { client, drawn, feed } = make()
    feed.setVisible(true)
    feed.setVisible(false)
    client.gates[0]!.resolve(answer())
    await flush()
    assert.deepEqual(drawn, [])
    assert.equal(feed.data.loaded, false)
  })

  test('dispose lets the watch go', () => {
    const { client, feed } = make()
    feed.setVisible(true)
    feed.dispose()
    assert.equal(client.calls.at(-1), 'unwatch')
    feed.setVisible(true)
    assert.equal(client.calls.filter((c) => c === 'watch').length, 1)
  })
})

describe('events and the record', () => {
  test('events during a reading wait and go over it; after it, one event redraws only its stage', async () => {
    const { client, drawn, feed } = make()
    feed.setVisible(true)
    const e: BoardIssueEvent = { board: 'b_a', id: 'i_0000009', summary: sum(9, { updated: '2026-12-12T00:00:00.000Z' }) }
    feed.heard(e)
    assert.deepEqual(drawn, [])
    client.gates[0]!.resolve(answer())
    await flush()
    assert.deepEqual(feed.data.stage('doing')!.issues.map((s) => s.number), [9, 1])
    drawn.length = 0
    feed.heard({ board: 'b_a', id: 'i_0000001', summary: sum(1, { updated: '2026-12-12T05:00:00.000Z' }) })
    assert.equal(drawn.length, 1)
    const first = (): FeedChange | undefined => drawn[0]
    const c = first()
    assert.ok(c?.kind === 'stages' && [...c.touched.ids].join() === 'i_0000001')
  })

  test('a new filter asks for a new reading when in sight; the same filter does not; a gone record says so', async () => {
    let r = rec()
    const { client, drawn, feed } = make(() => r)
    feed.setVisible(true)
    client.gates[0]!.resolve(answer())
    await flush()
    r = rec({}, 2)
    feed.recordChanged(r)
    assert.equal(client.calls.filter((c) => c === 'issues').length, 1)
    r = rec({ me: 'any' }, 3)
    feed.recordChanged(r)
    assert.equal(client.calls.filter((c) => c === 'issues').length, 2)
    feed.recordChanged(undefined)
    assert.equal(feed.state.status, 'gone')
    assert.equal(drawn.at(-1)?.kind, 'state')
  })

  test('more asks after the last one loaded, once at a time', async () => {
    const { client, feed } = make()
    feed.setVisible(true)
    client.gates[0]!.resolve({ id: 'b_a', rev: 1, stages: [{ stage: 'doing', issues: [sum(1)], total: 5 }] })
    await flush()
    feed.loadMore('doing')
    feed.loadMore('doing')
    assert.equal(client.calls.filter((c) => c.startsWith('more:')).length, 1)
    await flush()
    assert.equal(feed.data.stage('doing')!.issues.length, 2)
    assert.equal(feed.data.stage('doing')!.total, 2, 'a last page makes the total exact')
  })
})

describe('tetherd away', () => {
  test('an offline reading waits for the core\'s retry, and the retry watches and reads again', async () => {
    const { client, feed } = make()
    client.offline = true
    feed.setVisible(true)
    client.gates[0]!.reject(new BoardRequestError('issues', 'offline', 'sem conexão', true, new Error('x')))
    await flush()
    assert.equal(feed.state.offline, true)
    assert.equal(client.retries.length, 1)
    client.retries[0]!()
    assert.deepEqual(client.calls.slice(-2), ['watch', 'issues'])
  })

  test('a refusal that is not the connection is a failure in words, with no retry', async () => {
    const { client, feed } = make()
    feed.setVisible(true)
    client.gates[0]!.reject(new BoardRequestError('issues', 'broken-file', 'arquivo quebrado', false))
    await flush()
    assert.equal(feed.state.status, 'failed')
    assert.equal(feed.state.error, 'arquivo quebrado')
    assert.equal(client.retries.length, 0)
  })

  test('no-board is "gone"', async () => {
    const { client, feed } = make()
    feed.setVisible(true)
    client.gates[0]!.reject(new BoardRequestError('issues', 'no-board', 'não há quadro', false))
    await flush()
    assert.equal(feed.state.status, 'gone')
  })
})

describe('reconnection', () => {
  class Linked extends Client {
    conn = new Set<() => void>()
    private t = 0
    onConnected(fn: () => void) { this.conn.add(fn); return { dispose: () => { this.conn.delete(fn) } } }
    turn(): number { return this.t }
    nextTurn(): void { this.t++ }
    connect(): void { for (const f of [...this.conn]) f() }
  }
  const makeLinked = () => {
    const client = new Linked()
    const feed = new BoardFeed({ id: 'b_a', client, record: () => rec(), change: () => {} })
    return { client, feed }
  }

  test('in sight: a new connection watches and reads again; hidden: nothing; disposed: the listener is let go', async () => {
    const { client, feed } = makeLinked()
    client.connect()
    assert.deepEqual(client.calls, [], 'hidden: nothing')
    feed.setVisible(true)
    client.gates[0]!.resolve(answer())
    await flush()
    client.nextTurn()
    client.connect()
    assert.deepEqual(client.calls, ['watch', 'issues', 'watch', 'issues'])
    feed.dispose()
    assert.equal(client.conn.size, 0)
  })

  test('what the retry just sent in the same turn is not sent twice (no double watch on the connection)', () => {
    const { client, feed } = makeLinked()
    feed.setVisible(true)
    client.nextTurn()
    // the connection comes: the waiting retry runs first, the listener right after, in one turn
    ;(feed as unknown as { watching: boolean }).watching = false
    ;(feed as unknown as { startWatch(): void }).startWatch()
    feed.reload()
    client.calls.length = 0
    client.connect()
    assert.deepEqual(client.calls, [])
  })
})
