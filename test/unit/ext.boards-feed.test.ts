// The feed of a board pane: out of sight it sends `unwatch` and is old; in sight it sends `watch` and reads ONCE and draws ONCE;
// events during a reading wait and are laid over it; a record that changes while hidden only marks it old; the retry while
// tetherd is away.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { BoardRequestError, type BoardIssueEvent, type BoardView, type IssuesAnswer, type MoreAnswer } from '../../extensions/boards/renderer/client.ts'
import { BoardFeed, type FeedChange, type FeedClient } from '../../extensions/boards/renderer/feed.ts'
import { seenWide } from '../../extensions/boards/renderer/pane-rules.ts'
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
    onConnected(fn: () => void) { this.conn.add(fn); return { dispose: () => { this.conn.delete(fn) } } }
    connect(): void { for (const f of [...this.conn]) f() }
  }
  const makeLinked = () => {
    const client = new Linked()
    const feed = new BoardFeed({ id: 'b_a', client, record: () => rec(), change: () => {} })
    return { client, feed }
  }

  test('in sight: a new connection reads again (the client watches again, once); hidden: nothing; disposed: the listener is let go', async () => {
    const { client, feed } = makeLinked()
    client.connect()
    assert.deepEqual(client.calls, [], 'hidden: nothing')
    feed.setVisible(true)
    client.gates[0]!.resolve(answer())
    await flush()
    client.connect()
    assert.deepEqual(client.calls, ['watch', 'issues', 'issues'], 'the feed asks no second watch: the client holds it')
    feed.dispose()
    assert.equal(client.conn.size, 0)
  })
})

describe('wide: the list and the panel need the whole cut', () => {
  class Wide extends Client {
    pers: Array<number | undefined> = []
    pages = [[sum(2), sum(3)], [sum(4)]]
    issues(_id?: string, per?: number): Promise<IssuesAnswer> { this.pers.push(per); return super.issues() }
    async more(_id: string, stage: never, after: string, per?: number): Promise<MoreAnswer> {
      this.calls.push(`more:${per}`)
      const issues = this.pages.shift() ?? []
      return { id: 'b_a', stage, issues, ...(this.pages.length > 0 ? { next: after } : {}) }
    }
  }
  const build = (wide: () => boolean) => {
    const client = new Wide(), drawn: FeedChange[] = []
    const feed = new BoardFeed({ id: 'b_a', client, record: () => rec(), wide, change: (c) => drawn.push(c) })
    return { client, drawn, feed }
  }

  test('seen as a kanban: the first page, no more asked; wide: a big page and the rest, page after page, then it stops', async () => {
    const k = build(() => false)
    k.feed.setVisible(true)
    k.client.gates[0]!.resolve({ id: 'b_a', rev: 1, stages: [{ stage: 'doing', issues: [sum(1)], total: 4, next: 'x' }] })
    await flush()
    assert.deepEqual(k.client.pers, [undefined])
    assert.equal(k.client.calls.filter((c) => c.startsWith('more')).length, 0)

    const w = build(() => true)
    w.feed.setVisible(true)
    w.client.gates[0]!.resolve({ id: 'b_a', rev: 1, stages: [{ stage: 'doing', issues: [sum(1)], total: 4, next: 'x' }] })
    await flush(); await flush(); await flush()
    assert.deepEqual(w.client.pers, [200])
    assert.deepEqual(w.client.calls.filter((c) => c.startsWith('more')), ['more:200', 'more:200'])
    assert.equal(w.feed.data.left('doing'), 0)
    assert.equal(w.feed.data.all().length, 4)
    assert.equal(w.feed.draws, 1, 'one drawing of everything; the pages are drawn as stages')
  })

  test('a kanban with a desk cut reads wide and a card of the later page shows; without the desk cut it asks one small page', async () => {
    const mine = (s: Summary): boolean => s.id === sum(4).id
    const deskCut = build(() => seenWide('kanban', { desk: ['here'] }))
    deskCut.feed.setVisible(true)
    deskCut.client.gates[0]!.resolve({ id: 'b_a', rev: 1, stages: [{ stage: 'doing', issues: [sum(1)], total: 4, next: 'x' }] })
    for (let i = 0; i < 4; i++) await flush()
    assert.deepEqual(deskCut.client.pers, [200])
    deskCut.feed.data.deskPass = mine
    assert.deepEqual(deskCut.feed.data.shown('doing', '', 0).map((s) => s.id), [sum(4).id], 'the card of the last page is in the kanban of the desk')
    assert.equal(deskCut.feed.data.isEmpty(0, 2000), false)

    const plain = build(() => seenWide('kanban', {}))
    plain.feed.setVisible(true)
    plain.client.gates[0]!.resolve({ id: 'b_a', rev: 1, stages: [{ stage: 'doing', issues: [sum(1)], total: 4, next: 'x' }] })
    for (let i = 0; i < 4; i++) await flush()
    assert.deepEqual(plain.client.pers, [undefined])
    assert.equal(plain.client.calls.filter((c) => c.startsWith('more')).length, 0)
  })

  test('hidden: widen asks nothing', async () => {
    const w = build(() => true)
    w.feed.widen()
    assert.deepEqual(w.client.calls, [])
  })
})

