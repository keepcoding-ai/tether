// The boards client: ONE listener per event for the whole client, the fan-out by board id, the cache of records (an old record that
// comes late is dropped), the errors in words.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { BoardsClient, type BoardView, type BoardsDaemon } from '../../extensions/boards/renderer/client.ts'

const rec = (id: string, rev: number, name = id): BoardView => ({ id, name, view: 'kanban', filter: {}, created: 'x', updated: `2026-12-12T10:00:0${rev}Z`, rev })

class Daemon implements BoardsDaemon {
  listeners = new Map<string, Set<(p: unknown) => void>>()
  calls: { name: string; args: unknown }[] = []
  answers = new Map<string, unknown>()
  fail: unknown
  async request<T>(name: string, args?: unknown): Promise<T> {
    this.calls.push({ name, args })
    if (this.fail) throw this.fail
    return this.answers.get(name) as T
  }
  onEvent<T>(name: string, listener: (p: T) => void): { dispose(): void } {
    const set = this.listeners.get(name) ?? new Set()
    this.listeners.set(name, set)
    set.add(listener as (p: unknown) => void)
    return { dispose: () => { set.delete(listener as (p: unknown) => void) } }
  }
  emit(name: string, p: unknown): void { for (const f of [...(this.listeners.get(name) ?? [])]) f(p) }
}

describe('events', () => {
  test('one listener per event however many panes listen; each pane hears its own board only', () => {
    const d = new Daemon()
    const c = new BoardsClient(d)
    c.start(); c.start()
    assert.equal(d.listeners.get('board')?.size, 1)
    assert.equal(d.listeners.get('board-issue')?.size, 1)
    const got: string[] = []
    const subs = [
      c.onIssue('b_a', (e) => got.push(`a1:${e.id}`)), c.onIssue('b_a', (e) => got.push(`a2:${e.id}`)), c.onIssue('b_b', (e) => got.push(`b:${e.id}`)),
    ]
    d.emit('board-issue', { board: 'b_a', id: 'i1' })
    d.emit('board-issue', { board: 'b_c', id: 'i9' })
    assert.deepEqual(got, ['a1:i1', 'a2:i1'])
    for (const s of subs) s.dispose()
    assert.deepEqual(c.listening, { boards: 0, issues: 0 })
    assert.equal(d.listeners.get('board')?.size, 1, 'still one')
  })

  test('two places of one board hear the same change of filter, view, sort, group and fold, with one listener on the pipe', () => {
    const d = new Daemon()
    const c = new BoardsClient(d)
    c.start()
    const one: BoardView[] = [], two: BoardView[] = [], other: BoardView[] = []
    c.onBoard('b_a', (b) => { if (b) one.push(b) })
    c.onBoard('b_a', (b) => { if (b) two.push(b) })
    c.onBoard('b_z', (b) => { if (b) other.push(b) })
    const base = rec('b_a', 1)
    const steps: BoardView[] = [
      { ...base, rev: 2, filter: { me: 'q' } },
      { ...base, rev: 3, filter: { me: 'q' }, view: 'list' },
      { ...base, rev: 4, filter: { me: 'q' }, view: 'list', sort: { sort: 'owner', desc: true } },
      { ...base, rev: 5, filter: { me: 'q' }, view: 'list', sort: { sort: 'owner', desc: true }, grp: 'agent', fold: ['agent.x'] },
    ]
    for (const b of steps) d.emit('board', { id: 'b_a', board: b })
    assert.equal(d.listeners.get('board')?.size, 1)
    assert.deepEqual(one.map((b) => b.rev), [2, 3, 4, 5])
    assert.deepEqual(two, one)
    assert.deepEqual(c.board('b_a')?.sort, { sort: 'owner', desc: true })
    assert.deepEqual(other, [], 'a place of another board hears nothing')
  })

  test('a record event replaces the cache, tells the listeners of that board, and an old record is dropped', () => {
    const d = new Daemon()
    const c = new BoardsClient(d)
    c.start()
    const seen: (string | undefined)[] = []
    c.onBoard('b_a', (b) => seen.push(b?.name))
    d.emit('board', { id: 'b_a', board: rec('b_a', 2, 'novo') })
    d.emit('board', { id: 'b_a', board: rec('b_a', 1, 'velho') })
    assert.equal(c.board('b_a')?.name, 'novo')
    d.emit('board', { id: 'b_b', board: rec('b_b', 1) })
    assert.deepEqual(seen, ['novo'], 'the old one is not told')
    d.emit('board', { id: 'b_a' })
    assert.equal(c.board('b_a'), undefined)
    assert.deepEqual(seen, ['novo', undefined])
  })

  test('dispose lets both listeners go', () => {
    const d = new Daemon()
    const c = new BoardsClient(d)
    c.start()
    c.dispose()
    assert.equal(d.listeners.get('board')?.size, 0)
    assert.equal(d.listeners.get('board-issue')?.size, 0)
  })
})

describe('requests', () => {
  test('list fills the cache and marks it complete; a record newer than the list stays', async () => {
    const d = new Daemon()
    const c = new BoardsClient(d)
    c.start()
    d.emit('board', { id: 'b_a', board: rec('b_a', 3, 'mais novo') })
    d.answers.set('list', { boards: [rec('b_a', 2), rec('b_b', 1)] })
    const out = await c.list()
    assert.equal(c.complete, true)
    assert.deepEqual(out.map((b) => b.id).sort(), ['b_a', 'b_b'])
    assert.equal(c.board('b_a')?.name, 'mais novo')
  })

  test('a refusal says what was being done and the cause; no connection says so and keeps the raw error for the retrier', async () => {
    const d = new Daemon()
    const c = new BoardsClient(d)
    d.fail = Object.assign(new Error('não há quadro b_x'), { code: 'no-board' })
    await assert.rejects(c.issues('b_x'), (e: Error & { code?: string; offline?: boolean }) => e.code === 'no-board' && /ler as issues do quadro: não há quadro b_x/.test(e.message) && e.offline === false)
    d.fail = new Error('Sem conexão com o tetherd')
    await assert.rejects(c.watch('b_x'), (e: Error & { offline?: boolean; raw?: unknown }) => typeof e.offline === 'boolean' && e.raw === d.fail)
  })
})

describe('connection', () => {
  test('one listener on the daemon however many panes; each connection reaches every pane; a throwing one does not stop the others', () => {
    const calls: (() => void)[] = []
    let disposed = 0
    const d = new Daemon() as Daemon & { onConnected(fn: () => void): { dispose(): void } }
    d.onConnected = (fn) => { calls.push(fn); return { dispose: () => { disposed++ } } }
    const c = new BoardsClient(d)
    c.start(); c.start()
    assert.equal(calls.length, 1)
    const seen: string[] = []
    const a = c.onConnected(() => { throw new Error('x') })
    c.onConnected(() => seen.push('b'))
    const mute = console.error; console.error = () => {}
    try { calls[0]!(); a.dispose(); calls[0]!() } finally { console.error = mute }
    assert.deepEqual(seen, ['b', 'b'])
    c.dispose()
    assert.equal(disposed, 1)
  })

  test('two panes of one board are one watch; the last to let go is one unwatch', async () => {
    const d = new Daemon()
    const c = new BoardsClient(d)
    const p1 = {}, p2 = {}
    await c.watch('b_a', p1); await c.watch('b_a', p2); await c.watch('b_a', p1)
    await c.unwatch('b_a', p1)
    assert.deepEqual(d.calls.map((x) => x.name), ['watch'])
    await c.unwatch('b_a', p2)
    await c.unwatch('b_a', p2)
    assert.deepEqual(d.calls.map((x) => x.name), ['watch', 'unwatch'])
  })

  test('a connection sends one watch for each board held, however many panes; a board let go is not sent', async () => {
    const calls: (() => void)[] = []
    const d = new Daemon() as Daemon & { onConnected(fn: () => void): { dispose(): void } }
    d.onConnected = (fn) => { calls.push(fn); return { dispose() {} } }
    const c = new BoardsClient(d)
    c.start()
    const p1 = {}, p2 = {}, p3 = {}
    await c.watch('b_a', p1); await c.watch('b_a', p2); await c.watch('b_b', p3); await c.watch('b_c', p3); await c.unwatch('b_c', p3)
    d.calls.length = 0
    calls[0]!()
    assert.deepEqual(d.calls.map((x) => `${x.name}:${(x.args as { id: string }).id}`).sort(), ['watch:b_a', 'watch:b_b'])
  })

  test('a watch that failed is sent again by the next holder call', async () => {
    const d = new Daemon()
    const c = new BoardsClient(d)
    const p = {}
    d.fail = { message: 'sem conexão com o tetherd' }
    await assert.rejects(c.watch('b_a', p))
    d.fail = undefined
    await c.watch('b_a', p)
    assert.deepEqual(d.calls.map((x) => x.name), ['watch', 'watch'])
  })
})
