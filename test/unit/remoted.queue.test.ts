// The order and the pace of a paired device's requests (src/remoted/queue.ts): a burst is ordered, never refused; an act
// never waits behind reads; what nobody waits for any more goes in silence; and every line of the table has its place.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { opByName, OPS } from '../../src/remote/scopes.ts'
import {
  ACT_EXPIRY_MS, CLASS, classOf, ITEM_OVERHEAD, laneOf, NET_WINDOW_BYTES, READ_EXPIRY_MS, READ_WINDOW, RequestQueue,
  type Enqueued, type Outcome, type QueueOptions, type QueueRequest,
} from '../../src/remoted/queue.ts'

const line = (name: string) => opByName(name) ?? assert.fail(`no line ${name}`)
const settle = (): Promise<void> => new Promise((r) => setImmediate(r))

interface Run { op: string; tag: string; device: string; end(): void }
interface Bench {
  now: number
  started: Run[]; live: Run[]
  out: Map<string, Outcome<string>[]>
  q: RequestQueue<string>
  ask(op: string, tag: string, more?: Partial<QueueRequest<string>>): Enqueued
  end(run?: Run): Promise<void>
  drain(ms?: number): Promise<void>
  tags(): string[]
  why(tag: string): string[] | undefined
  empty(): void
}
function bench(o: Partial<QueueOptions> = {}): Bench {
  const b: Bench = {
    now: 1_000,
    /** In the order they started; `live` are those not finished. */
    started: [], live: [],
    out: new Map(),
    q: undefined as unknown as RequestQueue<string>,
    ask(op, tag, more = {}) {
      return b.q.enqueue({
        line: line(op), owner: owner1, device: 'd1', bytes: 10, ...more,
        serve: () => new Promise<string>((resolve) => {
          const run: Run = { op, tag, device: more.device ?? 'd1', end: () => { b.live.splice(b.live.indexOf(run), 1); resolve(tag) } }
          b.started.push(run); b.live.push(run)
        }),
        done: more.done ?? ((x) => { b.out.set(tag, [...(b.out.get(tag) ?? []), x]) }),
      })
    },
    async end(run: Run = b.live[0]!): Promise<void> { run.end(); await settle() },
    /** Finishes what runs, `ms` each, until nothing does. */
    async drain(ms = 1): Promise<void> { while (b.live.length > 0) { b.now += ms; await b.end() } },
    tags: (): string[] => b.started.map((r) => r.tag),
    why: (tag: string): string[] | undefined => b.out.get(tag)?.map((x) => (x.t === 'dropped' ? x.why : x.t)),
    empty(): void {
      const s = b.q.stats()
      assert.deepEqual([s.bytes, s.devices, s.sessions, s.queued.read, s.running.read, s.running.now], [0, 0, 0, 0, 0, 0], 'nothing is kept')
    },
  }
  b.q = new RequestQueue<string>({ now: () => b.now, ...o })
  return b
}
const owner1 = { s: 1 }, owner2 = { s: 2 }, owner3 = { s: 3 }

describe('the class and the lane of every line', () => {
  test('the whole table has both, and a gesture is always an act', () => {
    for (const l of OPS) {
      const cls = classOf(l), lane = laneOf(l)
      assert.ok(Object.values(CLASS).includes(cls), l.name)
      assert.ok(['now', 'write', 'act', 'app', 'read'].includes(lane), l.name)
      if (l.gesture || l.presence === 'per-act' || l.scope === 'session') assert.equal(cls, CLASS.act, l.name)
      if (!l.mutates && l.scope !== 'session') assert.equal(lane, 'read', l.name)
      if (!l.mutates) assert.equal(classOf(l, { hidden: true }), l.scope === 'session' ? CLASS.act : CLASS.rest, l.name)
      // A line that changes state and reaches tetherd goes by a lane that has its path's slots.
      if (l.mutates && l.scope !== 'session' && l.pipe.some((t) => !/attach|detach|input/.test(t))) assert.ok(['write', 'act', 'app'].includes(lane), l.name)
    }
  })

  test('the ones the design names', () => {
    const of = (n: string) => [classOf(line(n)), laneOf(line(n))]
    assert.deepEqual(of('channels.say'), [CLASS.act, 'write'])
    assert.deepEqual(of('agents.stop'), [CLASS.act, 'act'])
    assert.deepEqual(of('procs.new'), [CLASS.act, 'act'])
    assert.deepEqual(of('house.pause-start'), [CLASS.act, 'act'])
    assert.deepEqual(of('desks.close'), [CLASS.act, 'app'])
    assert.deepEqual(of('create.agent'), [CLASS.act, 'app'])
    assert.deepEqual(of('uv.assert'), [CLASS.act, 'now'])
    assert.deepEqual(of('peek.terminal.input'), [CLASS.act, 'now'])
    assert.deepEqual(of('attention.list'), [CLASS.attention, 'read'])
    assert.deepEqual(of('channels.upload'), [CLASS.attention, 'read'])
    assert.deepEqual(of('channels.page'), [CLASS.screen, 'read'])
    assert.deepEqual(of('items.labels'), [CLASS.rest, 'read'])
    assert.deepEqual(of('channels.seen'), [CLASS.rest, 'write'])
    assert.deepEqual(of('house.seen'), [CLASS.rest, 'act'])
    assert.equal(classOf({ ...line('house.asks'), name: 'digest.read' }), CLASS.attention)
    assert.equal(classOf({ ...line('house.asks'), name: 'some.new-read' }), CLASS.screen)
  })
})

describe('the open and the close of a Direto keep the order they were asked in', () => {
  test('waiting with every slot taken, a close never passes the open before it, nor the next open that close', async () => {
    const b = bench()
    // Opens already running, so `direct.open` is the busier op and another one would go first.
    for (let i = 0; i < READ_WINDOW.start - 1; i++) b.ask('direct.open', `held${i}`)
    b.ask('direct.read', 'read')
    for (const [op, tag] of [['direct.open', 'open1'], ['direct.close', 'close1'], ['direct.open', 'open2'], ['direct.close', 'close2']] as const) assert.equal(b.ask(op, tag), 'queued')
    await b.drain()
    assert.deepEqual(b.tags().slice(READ_WINDOW.start), ['open1', 'close1', 'open2', 'close2'])
    b.empty()
  })
})

describe('the order', () => {
  test('a burst of 2000 reads with an act in the middle: the act starts at once, nothing is refused, all are answered', async () => {
    const b = bench()
    const ops = ['channels.page', 'talk.page', 'issues.read', 'house.slots', 'items.labels']
    let most = 0
    const t0 = performance.now()
    for (let i = 0; i < 2000; i++) {
      if (i === 1000) assert.equal(b.ask('channels.say', 'act', { act: 'a' }), 'running')
      assert.ok(['running', 'queued'].includes(b.ask(ops[i % 5]!, `r${i}`)))
    }
    assert.equal(b.q.stats().running.read, READ_WINDOW.start)
    while (b.live.length > 0) { most = Math.max(most, b.q.stats().running.read); b.now += 1; await b.end() }
    assert.ok(performance.now() - t0 < 5_000, 'a start does not walk what waits')
    assert.ok(most <= READ_WINDOW.max, `${most}`)
    assert.equal(b.out.size, 2001)
    for (const [tag, o] of b.out) assert.deepEqual(o.map((x) => x.t), ['served'], tag)
    b.empty()
  })

  test('the class goes first, and one op of a session keeps its order', async () => {
    const b = bench({ slots: { write: 1 } })
    for (let i = 0; i < 7; i++) b.ask('talk.page', `run${i}`)
    b.ask('channels.page', 'run7')
    b.ask('items.labels', 'rest'); b.ask('channels.page', 'screen'); b.ask('attention.list', 'attention')
    for (let i = 0; i < 3; i++) b.ask('channels.say', `say${i}`)
    assert.deepEqual(b.tags().slice(8), ['say0'])
    const say = (): Run => b.live.find((r) => r.op === 'channels.say')!
    await b.end(say()); await b.end(say())
    assert.deepEqual(b.tags().slice(8), ['say0', 'say1', 'say2'])
    // One read slot is the lower classes', in turn; the next goes to the first class.
    await b.end(); await b.end()
    assert.deepEqual(b.tags().slice(11).sort(), ['attention', 'screen'])
    await b.drain()
    b.empty()
  })

  test('an op that loops leaves a slot free and shares the rest', async () => {
    const b = bench()
    for (let i = 0; i < 500; i++) b.ask('channels.page', `loop${i}`)
    assert.equal(b.live.length, READ_WINDOW.start - 1)
    assert.equal(b.ask('issues.read', 'other0'), 'running', 'it finds the free slot')
    for (let i = 1; i < 20; i++) b.ask('issues.read', `other${i}`)
    const before = b.started.length
    for (let i = 0; i < 20; i++) await b.end()
    const next = b.started.slice(before).filter((r) => r.op === 'issues.read').length
    assert.ok(next >= 9, `half of what started is the other op's: ${next}`)
  })

  test('the lower classes move under a higher one that never ends, each of them and each op of them', async () => {
    const b = bench()
    let n = 0
    const loop = (): void => { while (b.q.stats().queued.read < 100) b.ask(n % 2 ? 'attention.list' : 'house.asks', `loop${n++}`) }
    loop()
    for (let i = 0; i < 50; i++) b.ask('talk.list', `flood${i}`)
    b.ask('channels.page', 'screen'); b.ask('items.labels', 'rest')
    for (let i = 0; i < 60; i++) { await b.end(); loop() }
    assert.ok(b.tags().includes('screen') && b.tags().includes('rest'), 'both started')
  })

  test('devices share: one with little does not wait for one with a lot', async () => {
    const b = bench()
    for (let i = 0; i < 300; i++) b.ask(['channels.page', 'talk.page', 'issues.read'][i % 3]!, `a${i}`)
    for (let i = 0; i < 30; i++) b.ask('channels.page', `b${i}`, { device: 'd2', owner: owner2 })
    for (let i = 0; i < 40; i++) await b.end()
    const live = b.live.filter((r) => r.device === 'd2').length
    assert.ok(live >= 3 && live <= b.live.length - 3, `${live} of ${b.live.length}`)
  })

  test('a slow act of a lane holds no other lane, and a mark leaves the last slot to an act', async () => {
    const b = bench()
    for (let i = 0; i < 6; i++) b.ask('agents.stop', `stop${i}`)
    assert.equal(b.q.stats().running.act, 4)
    assert.equal(b.ask('desks.rename', 'app'), 'running')
    for (let i = 0; i < 9; i++) b.ask('channels.seen', `seen${i}`)
    assert.equal(b.q.stats().running.write, 3)
    assert.equal(b.ask('channels.say', 'say'), 'running')
    assert.equal(b.ask('session.lock', 'lock'), 'running')
    await b.drain()
    b.empty()
  })

  test('an act starts only when its path has room', async () => {
    let room = false
    const b = bench({ room: (lane) => lane !== 'write' || room })
    assert.equal(b.ask('channels.say', 'say'), 'queued')
    assert.equal(b.ask('channels.page', 'page'), 'running')
    room = true
    b.q.tick(b.now)
    assert.deepEqual(b.tags(), ['page', 'say'])
    await b.drain()
  })

  test('a serve that throws or fails is told and frees its slot', async () => {
    const b = bench()
    const out: string[] = []
    const ask = (serve: () => Promise<string>): Enqueued => b.q.enqueue({ line: line('channels.page'), owner: owner1, device: 'd1', bytes: 0, serve, done: (o) => { out.push(o.t); throw new Error('of the caller') } })
    ask(() => { throw new Error('now') })
    ask(() => Promise.reject(new Error('later')))
    await settle()
    assert.deepEqual(out, ['failed', 'failed'])
    b.empty()
  })

  test('the slot is held until the answer left', async () => {
    const b = bench({ slots: { write: 1 } })
    let left: (v?: undefined) => void = () => {}
    b.q.enqueue({ line: line('channels.say'), owner: owner1, device: 'd1', bytes: 0, serve: () => 'x', done: () => new Promise<void>((r) => { left = r }) })
    await settle()
    assert.equal(b.ask('channels.say', 'next'), 'queued')
    left()
    await settle()
    assert.deepEqual(b.tags(), ['next'])
  })
})

describe('one execution for equal requests', () => {
  test('2000 equal reads waiting run once, each with its answer; one asked after it began runs again', async () => {
    const b = bench()
    for (let i = 0; i < 8; i++) b.ask(i % 2 ? 'talk.page' : 'issues.read', `busy${i}`)
    for (let i = 0; i < 2000; i++) b.ask('channels.page', `r${i}`, { share: 'same' })
    b.ask('channels.page', 'else', { share: 'another body' })
    b.ask('channels.page', 'theirs', { share: 'same', owner: owner2 })
    await b.end()
    const run = b.live.find((r) => r.tag === 'r0')!
    assert.equal(b.ask('channels.page', 'fresh', { share: 'same' }), 'queued', 'what runs may be older than a write made since')
    await b.end(run)
    for (let i = 0; i < 2000; i++) assert.deepEqual(b.out.get(`r${i}`), [{ t: 'served', value: 'r0', joined: i > 0 }])
    await b.drain()
    assert.deepEqual(b.started.filter((r) => r.op === 'channels.page').map((r) => r.tag).sort(), ['else', 'fresh', 'r0', 'theirs'])
    b.empty()
  })

  test('a read asked again by a session now on the screen waits as one of the screen', async () => {
    const b = bench()
    for (let i = 0; i < 8; i++) b.ask(i % 2 ? 'talk.page' : 'issues.read', `busy${i}`)
    b.ask('items.labels', 'low1'); b.ask('house.slots', 'low2')
    b.ask('direct.read', 'hidden', { share: 'k', hidden: true })
    b.ask('direct.read', 'shown', { share: 'k' })
    for (let i = 0; i < 2; i++) await b.end()
    assert.ok(b.tags().includes('hidden'))
    assert.ok(!(b.tags().includes('low1') && b.tags().includes('low2')))
  })

  test('the same actId joins, waiting or running, across the device\'s sessions; on another op it clashes', async () => {
    const b = bench({ slots: { write: 1 } })
    b.ask('channels.say', 'first', { act: 'A' })
    assert.equal(b.ask('channels.say', 'again', { act: 'A', owner: owner2 }), 'joined')
    b.ask('channels.say', 'wait', { act: 'B' })
    assert.equal(b.ask('channels.say', 'wait2', { act: 'B', owner: owner2 }), 'joined')
    assert.equal(b.ask('channels.react', 'x', { act: 'B' }), 'clash')
    assert.equal(b.ask('channels.say', 'other device', { act: 'A', device: 'd2', owner: owner3 }), 'queued')
    // The session that asked first ends: the act waiting is the other session's now, the one running finishes.
    b.q.endSession(owner1)
    assert.deepEqual(b.why('wait'), ['ended'])
    await b.drain()
    assert.deepEqual(b.tags(), ['first', 'other device', 'wait2'], 'the device just served goes after the other')
    assert.deepEqual(b.out.get('again'), [{ t: 'served', value: 'first', joined: true }])
    assert.deepEqual(b.out.get('wait2'), [{ t: 'served', value: 'wait2', joined: false }])
    b.empty()
  })
})

describe('what does not wait for ever', () => {
  test('a read expires in silence', () => {
    const b = bench({ slots: { write: 1 } })
    for (let i = 0; i < 8; i++) b.ask(i % 2 ? 'talk.page' : 'issues.read', `busy${i}`)
    b.ask('channels.page', 'old', { share: 'k' })
    b.now += READ_EXPIRY_MS - 1
    b.q.tick(b.now)
    b.ask('channels.page', 'late', { share: 'k' })
    assert.equal(b.out.size, 0)
    b.now += 1
    b.q.tick(b.now)
    assert.deepEqual([...b.out.keys()], ['old'], 'the one that joined later still waits')
    assert.deepEqual(b.why('old'), ['expired'])
    b.now += READ_EXPIRY_MS * 10
    b.q.tick(b.now)
    assert.deepEqual([...b.out.keys()], ['old', 'late'])
  })

  test('an act that waited its time goes at the tick with an answer for each who asked, and what runs is not touched', async () => {
    const b = bench({ slots: { write: 1 } })
    b.ask('channels.say', 'runs')
    b.ask('channels.say', 'old', { act: 'A' })
    b.now += ACT_EXPIRY_MS - 1
    b.ask('channels.say', 'again', { act: 'A', owner: owner2 })
    b.ask('channels.say', 'young')
    b.q.tick(b.now)
    assert.equal(b.out.size, 0)
    b.now += 1
    b.q.tick(b.now)
    assert.deepEqual([b.out.get('old'), b.out.get('again')], [[{ t: 'late', joined: false }], [{ t: 'late', joined: true }]], 'counted from the first who asked')
    await b.drain()
    assert.deepEqual(b.tags(), ['runs', 'young'])
    b.empty()
  })

  test('with no tick between, an act past its time does not start when its slot frees', async () => {
    const b = bench({ slots: { write: 1 } })
    b.ask('channels.say', 'runs'); b.ask('channels.say', 'old')
    b.now += ACT_EXPIRY_MS
    b.ask('channels.say', 'new')
    await b.drain()
    assert.deepEqual([b.tags(), b.why('old')], [['runs', 'new'], ['late']])
    b.empty()
  })

  test('an act left to another session by the one that asked first keeps its age', async () => {
    const b = bench({ slots: { write: 1 } })
    b.ask('channels.say', 'runs', { owner: owner3 })
    b.ask('channels.say', 'one', { act: 'A' })
    b.now += 40_000
    b.ask('channels.say', 'two', { act: 'A', owner: owner2 })
    b.ask('channels.say', 'three', { owner: owner2 })
    b.q.endSession(owner1)
    assert.deepEqual(b.why('one'), ['ended'])
    b.now += 5_000
    b.q.tick(b.now)
    assert.deepEqual(b.why('two'), ['late'])
    await b.drain()
    assert.deepEqual(b.tags(), ['runs', 'three'])
    b.empty()
  })

  test('a mark of two sessions, left by the first, is the second\'s', async () => {
    const b = bench({ slots: { write: 1 } })
    b.ask('channels.say', 'say')
    b.ask('channels.seen', 'one', { act: 'M' })
    b.now += 10_000
    b.ask('channels.seen', 'two', { act: 'M', owner: owner2 })
    b.now += 5_000
    b.q.tick(b.now)
    assert.deepEqual(b.why('one'), ['expired'])
    b.q.endSession(owner1)
    await b.drain()
    assert.deepEqual(b.tags(), ['say', 'two'])
    b.empty()
  })

  test('over the memory the lowest class\'s oldest reads go, never an act; only acts left, a new one is refused', async () => {
    const kib = 1024 - ITEM_OVERHEAD
    const b = bench({ maxBytes: 40 * 1024, slots: { write: 1 }, congested: () => true })
    b.ask('channels.say', 'run', { bytes: kib })
    for (const [op, tag] of [['items.labels', 'rest0'], ['house.slots', 'rest1'], ['channels.page', 'screen0'], ['channels.page', 'screen1']] as const) b.ask(op, tag, { bytes: kib })
    for (let i = 0; i < 6; i++) b.ask('channels.say', `say${i}`, { bytes: kib })
    assert.equal(b.out.size, 0, 'ten fit a quarter of forty')
    b.ask('channels.say', 'say6', { bytes: kib })
    assert.deepEqual([...b.out.keys()], ['rest0'])
    b.ask('channels.say', 'say7', { bytes: kib }); b.ask('channels.say', 'say8', { bytes: kib })
    assert.deepEqual([...b.out.keys()], ['rest0', 'rest1', 'screen0'])
    b.ask('channels.say', 'say9', { bytes: kib })
    assert.equal(b.ask('channels.say', 'say10', { bytes: kib }), 'full')
    assert.equal(b.ask('channels.page', 'read', { bytes: kib }), 'dropped')
    assert.deepEqual(b.why('read'), ['memory'])
    assert.equal(b.ask('channels.say', 'theirs', { bytes: kib, device: 'd2', owner: owner2 }), 'queued', 'a device fills only its quarter')
    await b.drain()
    assert.equal(b.tags().filter((t) => t.startsWith('say')).length, 10)
    b.empty()
  })

  test('the house\'s ceiling, every device together', () => {
    const b = bench({ maxBytes: 8 * 1024, congested: () => true })
    const own = Array.from({ length: 6 }, (_, i) => ({ i }))
    for (let i = 0; i < 6; i++) for (const n of [0, 1]) b.ask('channels.page', `d${i}.${n}`, { device: `d${i}`, owner: own[i]!, bytes: 1024 - ITEM_OVERHEAD })
    assert.deepEqual([...b.out.keys()], ['d0.0', 'd0.1', 'd1.0', 'd1.1'], 'the oldest of all')
    assert.ok(b.q.stats().bytes <= 8 * 1024)
  })

  test('the end of a session drops what waits of it, acts too', async () => {
    const b = bench({ slots: { write: 1 } })
    b.ask('channels.say', 'run'); b.ask('channels.say', 'wait')
    b.ask('channels.say', 'theirs', { owner: owner2 })
    b.q.sent(owner1, 100)
    b.q.endSession(owner1)
    b.q.sent(owner1, 100)
    assert.deepEqual(b.why('wait'), ['ended'])
    assert.equal(b.ask('channels.page', 'after'), 'dropped')
    await b.drain()
    assert.deepEqual(b.tags(), ['run', 'theirs'])
    b.empty()
  })
})

describe('the pace', () => {
  const feed = (b: Bench): void => { for (let i = 0; b.q.stats().queued.read < 60; i++) b.ask(['channels.page', 'talk.page', 'issues.read'][i % 3]!, `f${b.started.length}.${i}`) }
  const round = async (b: Bench, ms: number, n: number): Promise<void> => {
    for (let i = 0; i < n; i++) { feed(b); b.now += ms; const all = [...b.live]; for (const r of all) r.end(); await settle() }
  }

  test('the read window grows while the reads are fast, shrinks when they slow, and recovers', async () => {
    const b = bench()
    await round(b, 20, 30)
    assert.equal(b.q.stats().window, READ_WINDOW.max)
    await round(b, 2_000, 5)
    assert.ok(b.q.stats().window <= 4, `${b.q.stats().window}`)
    await round(b, 20, 60)
    assert.equal(b.q.stats().window, READ_WINDOW.max)
  })

  test('a late tick shrinks it, never below the least', () => {
    const b = bench()
    b.q.tick(b.now, 50)
    assert.equal(b.q.stats().window, 8)
    for (const w of [4, 2, 2]) { b.q.tick(b.now, 900); assert.equal(b.q.stats().window, w) }
  })

  test('congested, only the attention\'s reads and the acts start', async () => {
    let full = true
    const b = bench({ congested: () => full })
    assert.equal(b.ask('channels.page', 'screen'), 'queued')
    assert.equal(b.ask('items.labels', 'rest'), 'queued')
    assert.equal(b.ask('attention.list', 'a0'), 'running')
    assert.equal(b.ask('house.asks', 'a1'), 'running')
    assert.equal(b.ask('direct.card', 'a2'), 'queued', 'the least window')
    assert.equal(b.ask('channels.say', 'say'), 'running')
    full = false
    b.q.tick(b.now)
    assert.equal(b.live.length, 6)
    await b.drain()
    b.empty()
  })

  test('a session with too much unconfirmed waits, its acts and the other sessions do not', async () => {
    const b = bench()
    b.q.sent(owner1, NET_WINDOW_BYTES / 4)
    assert.deepEqual(b.q.wantsAck(), [])
    b.q.sent(owner1, NET_WINDOW_BYTES)
    assert.deepEqual(b.q.wantsAck(), [owner1])
    b.q.asked(owner1, 10)
    assert.deepEqual(b.q.wantsAck(), [], 'one at a time')
    b.q.sent(owner1, 1_000)
    assert.equal(b.ask('channels.page', 'mine'), 'queued')
    assert.equal(b.ask('channels.say', 'say'), 'running')
    assert.equal(b.ask('channels.page', 'theirs', { owner: owner2 }), 'running')
    // The answer to a heartbeat sent before the mark confirms nothing.
    b.q.acked(owner1, 9)
    assert.deepEqual(b.q.wantsAck(), [owner1])
    b.q.asked(owner1, 20)
    assert.ok(!b.tags().includes('mine'))
    b.q.acked(owner1, 12)
    assert.ok(b.tags().includes('mine'))
    b.q.asked(owner1, 30); b.q.acked(owner1)
    await b.drain()
    b.empty()
  })

  test('the answers of joined reads leave within the window too, one after the other, and what nobody waits for any more goes', async () => {
    const page = 64 * 1024
    const b = bench()
    let sent = 0
    const gone: string[] = []
    const ask = (): Enqueued => b.q.enqueue({
      line: line('channels.page'), owner: owner1, device: 'd1', bytes: 10, share: 'same', serve: () => 'page',
      done: async (o) => { if (o.t === 'dropped') { gone.push(o.why); return } await settle(); sent++; b.q.sent(owner1, page) },
    })
    b.q.sent(owner1, NET_WINDOW_BYTES)
    for (let i = 0; i < 200; i++) ask()
    b.q.asked(owner1, 1); b.q.acked(owner1)
    for (let i = 0; i < 60; i++) await settle()
    assert.ok(sent >= 2 && sent * page <= NET_WINDOW_BYTES + page, `${sent} pages on the way`)
    assert.equal(b.ask('issues.read', 'other'), 'queued', 'the window is the session\'s')
    const before = sent
    b.q.asked(owner1, 2); b.q.acked(owner1)
    for (let i = 0; i < 60; i++) await settle()
    assert.ok(sent > before, 'confirmed, more of them go')
    b.now += READ_EXPIRY_MS
    b.q.tick(b.now)
    assert.equal(sent + gone.length, 200)
    assert.ok(gone.every((w) => w === 'expired'))
    b.q.endSession(owner1)
    await b.drain()
    await settle()
    b.empty()
  })

  /** A session whose answers have a real size and are confirmed only by `confirm`. */
  const slow = (b: Bench, bytes: (tag: string) => number) => {
    const s = { left: [] as string[], unconfirmed: 0, most: 0, mark: 0, confirm: async (): Promise<void> => { s.unconfirmed = 0; b.q.asked(owner1, ++s.mark); b.q.acked(owner1, s.mark); for (let i = 0; i < 10; i++) await settle() } }
    const ask = (op: string, tag: string, more: Partial<QueueRequest<string>> = {}): Enqueued => b.ask(op, tag, {
      size: bytes,
      done: async (o) => {
        b.out.set(tag, [o])
        if (o.t === 'dropped') return
        await settle()
        s.left.push(tag)
        s.unconfirmed += bytes(tag); s.most = Math.max(s.most, s.unconfirmed)
        b.q.sent(owner1, bytes(tag))
      },
      ...more,
    })
    return Object.assign(s, { ask })
  }
  /** Ends every read running, those of `device` alone when given. */
  const endAll = async (b: Bench, device?: string): Promise<void> => { for (const r of b.live.filter((x) => !device || x.device === device)) r.end(); for (let i = 0; i < 10; i++) await settle() }

  test('16 answers of 224 KiB to a session that confirms nothing: within the window by their real size, and no slot of the lane held', async () => {
    const b = bench()
    await round(b, 20, 30)
    await b.drain()
    await b.drain()
    assert.equal(b.q.stats().window, READ_WINDOW.max)
    const big = 224 * 1024
    const s = slow(b, () => big)
    const ops = ['channels.page', 'issues.read']
    for (let i = 0; i < 16; i++) s.ask(ops[i % 2]!, `big${i}`)
    assert.equal(b.live.length, 16)
    await endAll(b)
    assert.deepEqual(s.left, ['big0', 'big1'])
    assert.equal(b.q.stats().running.read, 0, 'what waits for the phone holds no slot')
    assert.equal(s.ask('attention.list', 'more'), 'queued', 'and starts nothing more of its session')
    for (let i = 0; i < 40; i++) assert.equal(b.ask('channels.page', `theirs${i}`, { device: 'd2', owner: owner2 }), i < 15 ? 'running' : 'queued')
    while (b.live.length > 0) await endAll(b, 'd2')
    assert.equal(b.why('theirs39')?.[0], 'served')
    assert.equal(s.left.length, 2)
    for (let i = 0; i < 20 && s.left.length < 16; i++) await s.confirm()
    assert.deepEqual(s.left, Array.from({ length: 16 }, (_, i) => `big${i}`))
    assert.ok(s.most <= NET_WINDOW_BYTES, `${s.most} bytes on the way`)
    await s.confirm(); await endAll(b); await s.confirm()
    assert.equal(s.left.at(-1), 'more')
    b.empty()
  })

  test('the answers that wait leave by class, then by age; an act\'s and a refusal go at once; one alone always goes', async () => {
    const b = bench()
    const s = slow(b, (tag) => (tag === 'refused' ? 0 : tag === 'huge' ? 2 * NET_WINDOW_BYTES : 200 * 1024))
    s.ask('channels.page', 'huge')
    await endAll(b)
    assert.deepEqual(s.left, ['huge'])
    await s.confirm()
    for (const [op, tag] of [['channels.page', 'one'], ['issues.read', 'two'], ['items.labels', 'rest'], ['channels.page', 'old'], ['issues.read', 'young'], ['attention.list', 'attention'], ['talk.page', 'refused']] as const) { b.now++; s.ask(op, tag) }
    s.ask('channels.say', 'say')
    const by = (tag: string): Run => b.live.find((r) => r.tag === tag)!
    for (const tag of ['one', 'two', 'rest', 'young', 'old', 'attention', 'refused', 'say']) { by(tag).end(); for (let i = 0; i < 5; i++) await settle() }
    assert.deepEqual(s.left, ['huge', 'one', 'two', 'refused', 'say'])
    for (let i = 0; i < 6; i++) await s.confirm()
    assert.deepEqual(s.left.slice(5), ['attention', 'old', 'young', 'rest'])
    b.empty()
  })

  test('an answer that waits goes with its session, or once the page gave it up', async () => {
    const b = bench()
    const s = slow(b, () => 224 * 1024)
    for (const tag of ['a', 'b', 'c']) s.ask('channels.page', tag)
    b.now += 1_000
    s.ask('issues.read', 'd')
    await endAll(b)
    assert.deepEqual(s.left, ['a', 'b'])
    b.now += READ_EXPIRY_MS - 1_000
    b.q.tick(b.now)
    assert.deepEqual([b.why('c'), b.why('d')], [['expired'], undefined])
    b.q.endSession(owner1)
    assert.deepEqual(b.why('d'), ['ended'])
    assert.deepEqual(s.left, ['a', 'b'])
    b.empty()
  })

  test('the body of one that joins is charged too', () => {
    const b = bench({ congested: () => true })
    b.ask('channels.page', 'a', { share: 'k', bytes: 1_000 })
    const one = b.q.stats().bytes
    b.ask('channels.page', 'b', { share: 'k', bytes: 1_000 })
    assert.ok(b.q.stats().bytes >= one + 1_000)
    b.q.endSession(owner1)
    b.empty()
  })

  test('reads started together count before their answers are sent', () => {
    const b = bench()
    for (let i = 0; i < 6; i++) b.ask('channels.file', `chunk${i}`)
    assert.equal(b.live.length, 2, 'two chunks fill the network window')
    assert.equal(b.ask('channels.page', 'page'), 'running')
  })
})
