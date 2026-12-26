// The one clock of the impediments (extensions/issues/daemon/hold-clock.ts): who is called, when, once, and across restarts. The
// record and the notices are real, in a temporary home; the time, the panes, the delivery and the machine are fakes. The acts go
// through the operations (ops.ts), as an agent's or the person's would.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { CHECK_MS, createHoldClock, diskOf, RAISE_MS, type HoldClock } from '../../extensions/issues/daemon/hold-clock.ts'
import { createNotifier } from '../../extensions/issues/daemon/notify.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { openIssuesStore, TRAVELS } from './issues-record.ts'
import type { HoldArgs, IssueEvent, PlanItem, Summary } from '../../extensions/issues/schema.ts'
import { removeAll } from './temp-homes.ts'

const homes: string[] = []
after(() => removeAll(homes))

const T0 = Date.parse('2026-12-12T10:00:00.000Z')
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const MAX_DELAY = 2 ** 31 - 1
const GUGA = { id: 'user', name: 'Guga' }

/** A clock moved by hand: `set` keeps the timer, `advance` (bench) fires each one at its moment. */
function fakeTime() {
  const timers = new Map<number, { at: number; ms: number; fn: () => void }>()
  let n = 0
  const t = {
    now: T0, timers, fired: 0,
    clock: {
      now: () => t.now,
      set: (fn: () => void, ms: number) => { timers.set(++n, { at: t.now + ms, ms, fn }); return n },
      clear: (h: unknown) => { timers.delete(h as number) },
    },
  }
  return t
}

type Pane = { status: string; want?: string; typing?: boolean; cwd?: string }
interface World {
  home: string; time: ReturnType<typeof fakeTime>; panes: Record<string, Pane>
  /** `disks`: the GB free of each disk by its path; one that is not there has `disk`. */
  machine: { memory: number; disk: number; disks: Record<string, number>; internet: boolean; looks: string[]; paths: string[] }
  sent: { slot: string; body: string }[]; started: [string, string | undefined, number][]
  /** Runs before each delivery; one that throws is a delivery that never happened. */
  onSend?: () => Promise<void>
}

/** A disk in memory, for the many issues of the cost. */
function memoryIo(): DaemonIo {
  const files = new Map<string, { text: string; at: number }>()
  let writes = 0
  const missing = (path: string): Error => Object.assign(new Error(`ENOENT ${path}`), { code: 'ENOENT' })
  const put = (path: string, text: string): void => { files.set(path, { text, at: ++writes }) }
  const io: Partial<DaemonIo> = {
    tryReadText: async (path) => files.get(path)?.text,
    writeTextAtomic: async (path, text) => put(path, text),
    appendText: async (path, text) => put(path, (files.get(path)?.text ?? '') + text),
    exists: async (path) => files.has(path),
    readdir: async (path) => { throw missing(path) },
    stat: async (path) => { const f = files.get(path); if (!f) throw missing(path); return { size: Buffer.byteLength(f.text), mtimeMs: f.at, isFile: true, isDirectory: false } },
  }
  return io as DaemonIo
}

async function world(): Promise<World> {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-clock-'))
  homes.push(home)
  return { home, time: fakeTime(), panes: { a1: { status: 'running' }, b1: { status: 'running' } }, machine: { memory: 1, disk: 1, disks: {}, internet: false, looks: [], paths: [] }, sent: [], started: [] }
}

let seed = 0
interface Bench extends World { ctx: ops.IssuesCtx; hold: HoldClock; logs: string[]; calls: string[]; advance(ms: number): Promise<void>; quiet(): Promise<void>; stop(): Promise<void> }

/** A tether over the world: a second one over the same home is the restart. */
async function boot(w: World, o: { io?: Partial<DaemonIo> } = {}): Promise<Bench> {
  const logs: string[] = []
  const calls: string[] = []
  const io = Object.fromEntries(Object.entries({ ...fsIo, ...o.io }).map(([name, fn]) => [name, (...a: string[]) => {
    calls.push(`${name} ${basename(a[0]!)}`)
    return (fn as (...a: string[]) => unknown)(...a)
  }])) as unknown as DaemonIo
  const slotOf = (id: string): SlotState | undefined => (w.panes[id] ? ({ slotId: id, name: id === 'a1' ? 'ana' : id === 'b1' ? 'bia' : id, kind: 'claude', cwd: 'C:/x', ...w.panes[id] }) as unknown as SlotState : undefined)
  const slots = {
    get: slotOf, list: () => Object.keys(w.panes).map((id) => slotOf(id)!),
    userFree: (id: string) => w.panes[id]?.typing !== true,
    start: async (id: string, choice?: 'resume' | 'new') => { w.started.push([id, choice, w.time.now]); w.panes[id] = { status: 'running' }; return slotOf(id)! },
  }
  const store = openIssuesStore({ io, home: w.home, now: () => new Date(w.time.now), random: () => (seed++).toString(36).padStart(7, '0'), log: (m) => logs.push(m), flushMs: 60_000, ask: (issue, stopped) => hold.ask(issue, stopped) })
  const notifier = createNotifier({
    deliver: async (slot, msg) => {
      await w.onSend?.()
      w.sent.push({ slot, body: msg.body })
      // The delivery itself resumes a suspended pane (src/daemon/door/delivery.ts).
      if (w.panes[slot]?.want === 'suspended') w.panes[slot] = { status: 'running' }
      return { id: `r${w.sent.length}`, slotId: slot, state: 'inside', at: '' } as never
    },
    pending: () => [], cancel: () => false,
  }, (m) => logs.push(m))
  const look = <T>(what: string, v: () => T) => async (): Promise<T> => { w.machine.looks.push(what); return v() }
  const hold: HoldClock = createHoldClock({
    store, slots, notifier, io, home: w.home, log: (m) => logs.push(m), author: ops.TETHER_AUTHOR, clock: w.time.clock,
    machine: { memory: look('memory', () => w.machine.memory), disk: async (path) => { w.machine.looks.push('disk'); w.machine.paths.push(path); return w.machine.disks[path] ?? w.machine.disk },internet: look('internet', () => w.machine.internet) },
  })
  const ctx: ops.IssuesCtx = { store, slots, channels: () => undefined, notifier, clock: hold }
  await Promise.all([store.ready, hold.ready])
  const quiet = async (): Promise<void> => { await new Promise((r) => setImmediate(r)); await hold.settled(); await notifier.settled(); await hold.settled() }
  const advance = async (ms: number): Promise<void> => {
    const until = w.time.now + ms
    for (;;) {
      const next = [...w.time.timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0]
      if (!next) break
      w.time.timers.delete(next[0])
      w.time.now = Math.max(w.time.now, next[1].at)
      w.time.fired++
      next[1].fn()
      await quiet()
    }
    w.time.now = until
  }
  await quiet()
  return { ...w, ctx, hold, logs, calls, advance, quiet, stop: async () => { await hold.dispose(); await notifier.settled(); await store.dispose() } }
}

const ANA = { id: 'a1', name: 'ana' }
const DISK: HoldArgs = { reason: 'falta espaço', plan: 'apago', wait: { resource: 'disk', free: 20 }, review: '5h' }
const MEM = (free: number): HoldArgs => ({ reason: 'falta memória', plan: 'espero', wait: { resource: 'memory', free }, review: '1d' })
const DATE = (review: string): HoldArgs => ({ reason: 'só depois', plan: 'espero', wait: { date: true }, review })

/** An issue of `owner` with the first step blocked by each of `holds`, in order. */
async function impeded(b: Bench, title: string, holds: HoldArgs[], owner = 'a1', to?: string): Promise<string> {
  const { summary: { id } } = await ops.createIssue(b.ctx, ANA, { title, owner, ...(to ? { to } : {}), plan: holds.map((_, i) => `passo ${i + 1}`).join('\n') })
  for (const [i, hold] of holds.entries()) await ops.changeItems(b.ctx, { id: owner, name: owner }, { issue: id, ids: [`p${i + 1}`], state: 'blocked', hold })
  await b.quiet()
  b.sent.length = 0
  return id
}
const planOf = async (b: Bench, id: string): Promise<PlanItem[]> => (await b.ctx.store.get(id)).doc.plan
const wokeOf = async (b: Bench, id: string, step = 0) => (await planOf(b, id))[step]!.hold?.woke
const callsIn = async (b: Bench, id: string) => (await b.ctx.store.activity(id, { limit: 200 })).filter((e) => e.act === 'call')
const timersOf = (b: Bench): number[] => [...b.time.timers.values()].map((t) => t.at - T0)

describe('the deadline', () => {
  test('with nothing to wait for there is no timer; one is pointed at the deadline, and the call goes once', async () => {
    const b = await boot(await world())
    assert.deepEqual(timersOf(b), [])
    const id = await impeded(b, 'Deploy', [DATE('3h')])
    assert.deepEqual(timersOf(b), [3 * HOUR])
    await b.advance(3 * HOUR - 1)
    assert.equal(b.sent.length, 0)
    await b.advance(1)
    assert.deepEqual(b.sent.map((s) => s.slot), ['a1'])
    assert.match(b.sent[0]!.body, /^#1 "Deploy" p1: o prazo para rever venceu/)
    assert.deepEqual([(await planOf(b, id))[0]!.state, await wokeOf(b, id)], ['blocked', { why: 'due', at: new Date(T0 + 3 * HOUR).toISOString(), n: 1 }])
    await b.advance(3 * HOUR - 1)
    assert.equal(b.sent.length, 1)
    await b.stop()
  })

  test('a changed deadline points the timer again, nearer or farther', async () => {
    const b = await boot(await world())
    const id = await impeded(b, 'A', [DATE('3h')])
    await ops.changeItems(b.ctx, ANA, { issue: id, ids: ['p1'], hold: { review: '1h' } }); await b.quiet()
    assert.deepEqual(timersOf(b), [HOUR])
    await ops.changeItems(b.ctx, GUGA, { issue: id, ids: ['p1'], hold: { review: '9h' } }); await b.quiet()
    assert.deepEqual(timersOf(b), [9 * HOUR])
    b.sent.length = 0
    await b.advance(8 * HOUR)
    assert.equal(b.sent.length, 0)
    await b.stop()
  })

  test('a wait beyond the longest timer is kept whole, in more than one timer', async () => {
    const b = await boot(await world())
    await impeded(b, 'A', [DATE('30d')])
    assert.deepEqual([...b.time.timers.values()].map((t) => t.ms), [MAX_DELAY])
    await b.advance(30 * DAY - 1)
    assert.equal(b.sent.length, 0)
    await b.advance(1)
    assert.equal(b.sent.length, 1)
    await b.stop()
  })

  test('a timer that fires with the clock set back calls nobody and waits for the deadline', async () => {
    const b = await boot(await world())
    await impeded(b, 'A', [DATE('3h')])
    const [h, timer] = [...b.time.timers][0]!
    b.time.timers.delete(h)
    b.time.now = T0 - HOUR
    timer.fn(); await b.quiet()
    assert.deepEqual([b.sent.length, timersOf(b)], [0, [3 * HOUR]])
    await b.advance(4 * HOUR)
    assert.equal(b.sent.length, 1)
    await b.stop()
  })

  test('more than one impediment in an issue: each at its time, and together in one notice when they fall together', async () => {
    const b = await boot(await world())
    const id = await impeded(b, 'A', [DATE('1h'), DATE('2h'), DATE('2h')])
    await b.advance(HOUR)
    assert.deepEqual([b.sent.length, await wokeOf(b, id, 1)], [1, undefined])
    await b.advance(HOUR)
    assert.equal(b.sent.length, 2)
    assert.deepEqual(b.sent[1]!.body.split('\n').map((l) => / (p\d): /.exec(l)![1]), ['p1', 'p2', 'p3'])
    await b.stop()
  })
})

describe('a restart', () => {
  test('what fell due while the tether was off is called at boot; what was called is not called again', async () => {
    const w = await world()
    const a = await boot(w)
    const id = await impeded(a, 'A', [DATE('3h')])
    await a.stop()
    w.time.now = T0 + 5 * HOUR
    const b = await boot(w)
    assert.equal(b.sent.length, 1)
    await b.stop()
    const c = await boot(w)
    assert.equal(c.sent.length, 1, 'once')
    assert.deepEqual([(await wokeOf(c, id))!.n, timersOf(c)], [1, [8 * HOUR]])
    await c.stop()
  })

  test('the call is on the record before it goes out: a crash in between loses it and does not repeat it', async () => {
    const w = await world()
    const a = await boot(w)
    const id = await impeded(a, 'A', [DATE('3h')])
    const onDisk: (number | undefined)[] = []
    w.onSend = async () => {
      onDisk.push(TRAVELS ? (JSON.parse(await fsIo.readText(join(w.home, 'issues-local', 'issues', `${id}.json`))) as { woke: Record<string, { woke: { n: number } }> }).woke.p1?.woke.n
        : (JSON.parse(await fsIo.readText(join(w.home, 'issues', id, 'items.json'))) as { plan: PlanItem[] }).plan[0]!.hold!.woke?.n)
      throw new Error('o tether caiu')
    }
    await a.advance(3 * HOUR)
    assert.deepEqual([onDisk, w.sent.length], [[1], 0])
    // No flush of the index and no farewell: the next tether finds the files as they are.
    delete w.onSend
    w.time.timers.clear()
    const b = await boot(w)
    assert.deepEqual([b.sent.length, timersOf(b)], [0, [6 * HOUR]])
    await b.stop()
  })

  test('disposal leaves no timer, and nothing fires after it', async () => {
    const b = await boot(await world())
    await impeded(b, 'A', [DATE('3h'), DISK])
    assert.equal(b.time.timers.size, 1)
    await b.stop()
    assert.equal(b.time.timers.size, 0)
    await b.advance(9 * HOUR)
    assert.equal(b.sent.length, 0)
  })
})

describe('the awaited issue', () => {
  const ISSUE = (ref: string): HoldArgs => ({ reason: 'depende', plan: 'sigo', wait: { issue: ref }, review: '1d' })
  test('closes: the owner is called at the act, with no timer; reopened later, nothing more until the interval', async () => {
    const b = await boot(await world())
    const other = (await ops.createIssue(b.ctx, ANA, { title: 'Outra' })).summary.id
    const id = await impeded(b, 'A', [ISSUE('#1')])
    await ops.close(b.ctx, GUGA, { issue: other }); await b.quiet()
    assert.equal(b.time.fired, 0)
    assert.match(b.sent.find((s) => s.body.startsWith('#2'))!.body, /a #1, que este passo esperava, fechou/)
    assert.equal((await wokeOf(b, id))!.why, 'issue')
    await ops.reopen(b.ctx, GUGA, { issue: other }); await b.quiet()
    await ops.close(b.ctx, GUGA, { issue: other }); await b.quiet()
    assert.equal(b.sent.filter((s) => s.body.startsWith('#2')).length, 1)
    await b.stop()
  })

  test('closed with nobody listening is caught up at boot; closed and reopened, it is not', async () => {
    const w = await world()
    const a = await boot(w)
    const other = (await ops.createIssue(a.ctx, ANA, { title: 'Outra' })).summary.id
    const again = (await ops.createIssue(a.ctx, ANA, { title: 'Volta' })).summary.id
    await impeded(a, 'A', [ISSUE('#1')])
    await impeded(a, 'B', [ISSUE('#2')])
    // The clock is gone; the record still takes acts.
    await a.hold.dispose()
    w.time.now += HOUR
    await ops.close(a.ctx, GUGA, { issue: other })
    await ops.close(a.ctx, GUGA, { issue: again })
    await ops.reopen(a.ctx, GUGA, { issue: again })
    await a.stop()
    w.sent.length = 0
    const b = await boot(w)
    assert.deepEqual(b.sent.map((s) => /^#\d+/.exec(s.body)![0]), ['#3'])
    await b.stop()
  })
})

describe('a resource', () => {
  test('is looked at every 2 minutes only while an awake issue waits for it, waking nobody; found, it calls once, even if it lacks again', async () => {
    const b = await boot(await world())
    await b.advance(HOUR)
    assert.deepEqual(b.machine.looks, [])
    const id = await impeded(b, 'A', [DISK])
    await b.advance(3 * CHECK_MS)
    assert.deepEqual([b.machine.looks, b.sent.length], [['disk', 'disk', 'disk'], 0])
    const last = b.hold.lastCheck({ owner: 'a1' }, 'disk')
    assert.deepEqual(last, { resource: 'disk', at: new Date(b.time.now).toISOString(), free: 1 })
    assert.deepEqual((await ops.readDocument(b.ctx, id)).checks, [last])
    b.machine.disk = 25
    await b.advance(CHECK_MS)
    assert.match(b.sent[0]!.body, /o espaço livre no disco chegou a 25 GB, e este passo esperava 20/)
    b.machine.disk = 1
    await b.advance(CHECK_MS)
    b.machine.disk = 25
    await b.advance(HOUR)
    assert.deepEqual([b.sent.length, b.machine.looks.length], [1, 4])
    await b.stop()
  })

  test('the disk is the one of the owner\'s folder: two disks are two checks, each issue with its own reading; one disk is one', async () => {
    const w = await world()
    w.panes = { a1: { status: 'running', cwd: 'C:/casa' }, b1: { status: 'running', cwd: 'D:/obra' }, c1: { status: 'running', cwd: 'C:/casa' } }
    const [c, d] = [diskOf('C:/casa'), diskOf('D:/obra')]
    w.machine.disks = { [c]: 3, [d]: 40 }
    const b = await boot(w)
    const short = await impeded(b, 'A', [DISK])
    const fits = await impeded(b, 'B', [DISK], 'b1')
    await impeded(b, 'C', [DISK], 'c1')
    await b.advance(CHECK_MS)
    assert.deepEqual(b.machine.paths, [c, d])
    assert.deepEqual(b.sent.map((s) => s.slot), ['b1'])
    assert.deepEqual([(await ops.readDocument(b.ctx, short)).checks!.map((x) => x.free), (await ops.readDocument(b.ctx, fits)).checks!.map((x) => x.free)], [[3], [40]])
    await b.stop()
  })

  test('with no owner to look at, the disk is the one of the tether\'s home', async () => {
    const w = await world()
    w.panes.a1 = { status: 'running', cwd: 'Q:/obra' }
    const b = await boot(w)
    await impeded(b, 'A', [DISK])
    delete b.panes.a1
    await b.advance(CHECK_MS)
    assert.deepEqual(b.machine.paths, [diskOf(w.home)])
    await b.stop()
  })

  test('two waiting for memory: one owner per check, the oldest that fits first', async () => {
    const b = await boot(await world())
    const big = await impeded(b, 'Grande', [MEM(30)])
    await b.advance(1)
    const first = await impeded(b, 'Primeira', [MEM(4)])
    await b.advance(1)
    const second = await impeded(b, 'Segunda', [MEM(4)], 'b1')
    b.machine.memory = 8
    await b.advance(CHECK_MS)
    assert.deepEqual([!!await wokeOf(b, big), !!await wokeOf(b, first), !!await wokeOf(b, second)], [false, true, false])
    await b.advance(CHECK_MS)
    assert.deepEqual([!!await wokeOf(b, big), !!await wokeOf(b, second), b.sent.map((s) => s.slot)], [false, true, ['a1', 'b1']])
    await b.stop()
  })

  test('the internet back; a check that fails is logged and tried again', async () => {
    const b = await boot(await world())
    await impeded(b, 'A', [{ ...DISK, wait: { resource: 'internet' } }, DISK])
    Object.defineProperty(b.machine, 'disk', { get: () => { throw new Error('sem disco') } })
    await b.advance(CHECK_MS)
    assert.ok(b.logs.some((l) => /a checagem de disk \S+ falhou: sem disco/.test(l)), b.logs.join('\n'))
    b.machine.internet = true
    await b.advance(CHECK_MS)
    assert.match(b.sent[0]!.body, /p1: a internet voltou/)
    await b.stop()
  })
})

describe('a paused issue', () => {
  test('calls nobody and looks at nothing; back, what is overdue fires', async () => {
    const b = await boot(await world())
    const id = await impeded(b, 'A', [DATE('1h'), DISK])
    await ops.pauseIssues(b.ctx, GUGA, 'suspended', { issue: id }); await b.quiet()
    b.sent.length = 0
    assert.equal(b.time.timers.size, 0)
    await b.advance(2 * HOUR)
    assert.deepEqual([b.sent.length, b.machine.looks], [0, []])
    await ops.resumeIssues(b.ctx, GUGA, { issue: id }); await b.quiet()
    assert.equal(b.sent.filter((s) => /o prazo para rever venceu/.test(s.body)).length, 1)
    await b.stop()
  })
})

describe('waking the owner', () => {
  test('a suspended pane is resumed by the delivery and never started; a hibernated one is started, resuming', async () => {
    const b = await boot(await world())
    await impeded(b, 'A', [DATE('1h')])
    await impeded(b, 'B', [DATE('2h')], 'b1')
    b.panes.a1 = { status: 'exited', want: 'suspended' }
    b.panes.b1 = { status: 'exited', want: 'asleep' }
    await b.advance(HOUR)
    assert.deepEqual([b.sent.map((s) => s.slot), b.started], [['a1'], []])
    await b.advance(HOUR)
    assert.deepEqual(b.started, [['b1', 'resume', T0 + 2 * HOUR]])
    await b.stop()
  })

  test('hibernated with the person typing in it: nothing is written nor sent until she leaves', async () => {
    const b = await boot(await world())
    const id = await impeded(b, 'A', [DATE('1h')])
    b.panes.a1 = { status: 'exited', want: 'asleep', typing: true }
    await b.advance(HOUR + 5 * MIN)
    assert.deepEqual([b.sent.length, b.started.length, await wokeOf(b, id)], [0, 0, undefined])
    b.panes.a1!.typing = false
    await b.advance(MIN)
    assert.deepEqual([b.sent.length, b.started.length], [1, 1])
    await b.stop()
  })

  test('many overdue at boot raise one pane a minute; those of one owner go together', async () => {
    const w = await world()
    const a = await boot(w)
    for (const id of ['c1', 'c2', 'c3']) w.panes[id] = { status: 'running' }
    for (const id of ['c1', 'c2', 'c3', 'c1']) await impeded(a, id, [DATE('1h')], id)
    await a.stop()
    for (const [i, id] of ['c1', 'c2', 'c3'].entries()) w.panes[id] = { status: 'exited', want: i === 1 ? 'suspended' : 'asleep' }
    w.time.now = T0 + DAY
    const b = await boot(w)
    assert.deepEqual(b.sent.map((s) => s.slot), ['c1', 'c1'])
    await b.advance(RAISE_MS)
    assert.deepEqual(b.sent.map((s) => s.slot), ['c1', 'c1', 'c2'])
    await b.advance(RAISE_MS)
    assert.deepEqual(b.sent.map((s) => s.slot), ['c1', 'c1', 'c2', 'c3'])
    assert.deepEqual(b.started.map(([id, , at]) => [id, at - T0 - DAY]), [['c1', 0], ['c3', 2 * RAISE_MS]])
    await b.stop()
  })

  test('the answer to a question that holds a step wakes a hibernated owner too', async () => {
    const b = await boot(await world())
    const id = await impeded(b, 'A', [DATE('1d')])
    await ops.ask(b.ctx, ANA, { issue: id, question: 'qual?', holds: 'p1' })
    b.panes.a1 = { status: 'exited', want: 'asleep' }
    await ops.resolve(b.ctx, GUGA, { issue: id, item: 'q2', answer: 'azul' }); await b.quiet()
    assert.deepEqual(b.started.map(([s, c]) => [s, c]), [['a1', 'resume']])
    assert.equal(b.sent.length, 1, 'the answer itself is the only line')
    await b.stop()
  })
})

describe('no owner, or one that does not answer', () => {
  test('a pane that ended by itself is started by nothing: the notice is sent and waits there', async () => {
    const b = await boot(await world())
    await impeded(b, 'A', [DATE('1h')])
    b.panes.a1 = { status: 'exited' }
    await b.advance(HOUR)
    assert.deepEqual([b.sent.map((s) => s.slot), b.started], [['a1'], []])
    await b.stop()
  })

  test('a deadline of minutes: called at it exactly, and again only half an hour later', async () => {
    const b = await boot(await world())
    const id = await impeded(b, 'A', [DATE('10m')])
    const start = Date.parse((await planOf(b, id))[0]!.hold!.at)
    await b.advance(75 * MIN)
    assert.deepEqual((await callsIn(b, id)).map((e) => Date.parse(e.at) - start).sort((x, y) => x - y), [10 * MIN, 40 * MIN, 70 * MIN])
    await b.stop()
  })

  test('the pane is gone: the agent it is for is told at once, the record says it, and there is no second time', async () => {
    const b = await boot(await world())
    const id = await impeded(b, 'A', [DATE('1h')], 'a1', 'b1')
    delete b.panes.a1
    await b.advance(3 * DAY)
    assert.deepEqual(b.sent.map((s) => s.slot), ['b1'])
    assert.match(b.sent[0]!.body, /a issue não tem dono que o tether possa chamar/)
    assert.equal((await wokeOf(b, id))!.nobody, true)
    assert.equal((await ops.readDocument(b.ctx, id)).summary.hold!.calls ?? 0, 0, 'nobody was called, so nobody is silent')
    assert.match((await callsIn(b, id))[0]!.text, /^não achou dono a chamar para rever o impedimento de "passo 1"/)
    assert.deepEqual([(await callsIn(b, id)).length, b.time.timers.size], [1, 0])
    await b.stop()
  })

  test('the second miss tells the agent it is for; the third, only the owner', async () => {
    const b = await boot(await world())
    await impeded(b, 'A', [DATE('1h')], 'a1', 'b1')
    await b.advance(3 * HOUR)
    assert.deepEqual(b.sent.map((s) => s.slot), ['a1', 'a1', 'b1', 'a1'])
    assert.match(b.sent[2]!.body, /ana, o dono, não respondeu/)
    await b.stop()
  })

  test('the second miss with the person: the entry is marked for her, and no pane is told', async () => {
    const b = await boot(await world())
    const id = await impeded(b, 'A', [DATE('1h')])
    await b.advance(3 * HOUR)
    assert.deepEqual(b.sent.map((s) => s.slot), ['a1', 'a1', 'a1'])
    assert.deepEqual((await callsIn(b, id)).map((e) => e.forPerson), [undefined, true, undefined])
    await b.stop()
  })

  test('a record that refuses the call calls nobody and is not tried in a loop', async () => {
    const fail = { on: false }
    const b = await boot(await world(), { io: { writeTextAtomic: async (path, text) => { if (fail.on && /items\.json$|issues-local.issues.[^\\/]+\.json$/.test(path)) throw new Error('disco cheio'); await fsIo.writeTextAtomic(path, text) } } })
    await impeded(b, 'A', [DATE('1h')])
    fail.on = true
    await b.advance(HOUR + 9 * MIN)
    assert.deepEqual([b.sent.length, b.logs.filter((l) => /não foi gravada/.test(l)).length], [0, 1])
    fail.on = false
    await b.advance(2 * MIN)
    assert.equal(b.sent.length, 1)
    await b.stop()
  })
})

describe('stopped with nothing on the record', () => {
  test('an update calls nobody at once: the day counts from the first time this clock ran here, kept across restarts', async () => {
    const w = await world()
    const a = await boot(w)
    const { summary: { id } } = await ops.createIssue(a.ctx, ANA, { title: 'Velha', owner: 'a1', plan: '> um\ndois' })
    await ops.changeItems(a.ctx, ANA, { issue: id, ids: ['p1'], state: 'done' })
    await a.stop()
    await fsIo.rm(join(w.home, 'issues', 'clock.json'))
    w.sent.length = 0
    w.time.now = T0 + 60 * DAY
    const b = await boot(w)
    assert.deepEqual([b.sent.length, timersOf(b)], [0, [61 * DAY]])
    await b.stop()
    w.time.now += 20 * HOUR
    const c = await boot(w)
    await c.advance(4 * HOUR)
    assert.match(c.sent[0]!.body, /a issue está parada .* O próximo passo é p2 "dois"/)
    await c.advance(DAY)
    assert.equal(c.sent.length, 2, 'daily')
    await c.stop()
  })

  test('the end of the clock waits for the write of clock.json under way', async () => {
    let started!: () => void
    let release!: () => void
    const writing = new Promise<void>((r) => { started = r })
    const held = new Promise<void>((r) => { release = r })
    let written = false
    const b = await boot(await world(), { io: { writeTextAtomic: async (path, text) => {
      if (basename(path) !== 'clock.json') return fsIo.writeTextAtomic(path, text)
      started()
      await held
      await fsIo.writeTextAtomic(path, text)
      written = true
    } } })
    const { summary: { id } } = await ops.createIssue(b.ctx, ANA, { title: 'A', owner: 'a1', plan: '> um\ndois' })
    await ops.changeItems(b.ctx, ANA, { issue: id, ids: ['p1'], state: 'done' })
    await writing
    let ended = false
    const end = b.hold.dispose().then(() => { ended = true })
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
    assert.equal(ended, false, 'the clock ended with clock.json still being written')
    const stopped = b.stop().then(() => written)
    release()
    assert.equal(await stopped, true)
    await end
  })
})

describe('what the document says of the asking', () => {
  test('when the owner will be asked, the same moment the timer is pointed at; then that it was, and how many times; nothing with nobody to ask', async () => {
    const b = await boot(await world())
    const { summary: { id } } = await ops.createIssue(b.ctx, ANA, { title: 'A', owner: 'a1', plan: '> um\ndois' })
    const ask = async () => (await ops.readDocument(b.ctx, id)).ask
    assert.equal(await ask(), undefined, 'under way')
    await ops.changeItems(b.ctx, ANA, { issue: id, ids: ['p1'], state: 'done' }); await b.quiet()
    const first = (await ask())!
    assert.deepEqual([first.calls, first.rev, timersOf(b)], [0, (await ops.readDocument(b.ctx, id)).rev, [Date.parse(first.at) - T0]])
    await b.advance(Date.parse(first.at) - b.time.now)
    const once = (await ask())!
    assert.deepEqual([once.calls, once.at, b.sent.at(-1)!.slot], [1, first.at, 'a1'])
    await b.advance(DAY)
    assert.equal((await ask())!.calls, 2)
    delete b.panes.a1
    assert.equal(await ask(), undefined)
    await b.stop()
  })

  test('the list and the events say the same hour as the document: the call and a new owner change it at once; nobody to ask, or a pause, takes it away', async () => {
    const b = await boot(await world())
    const { summary: { id } } = await ops.createIssue(b.ctx, ANA, { title: 'A', owner: 'a1', plan: '> um\ndois' })
    const events: IssueEvent[] = []
    b.ctx.store.onChange((e) => { events.push(e) })
    /** The hour in the last event, which must be the one of the list and of the document. */
    const said = async (): Promise<Summary['ask']> => {
      await b.quiet()
      const last = events.at(-1)!.summary!.ask
      const { summary, ask } = await ops.readDocument(b.ctx, id)
      assert.deepEqual([(await b.ctx.store.list()).issues[0]!.ask, summary.ask, ask && { at: ask.at, ...(ask.calls ? { calls: ask.calls } : {}) }], [last, last, last])
      return last
    }
    await ops.changeItems(b.ctx, ANA, { issue: id, ids: ['p1'], state: 'done' })
    assert.deepEqual(await said(), { at: new Date(T0 + DAY).toISOString() })
    await b.advance(DAY)
    assert.deepEqual(await said(), { at: new Date(T0 + DAY).toISOString(), calls: 1 })
    await ops.setProperties(b.ctx, GUGA, { issue: id, owner: '' })
    assert.equal(await said(), undefined, 'nobody to ask')
    await ops.setProperties(b.ctx, GUGA, { issue: id, owner: 'b1' })
    assert.notEqual(await said(), undefined)
    await ops.pauseIssues(b.ctx, GUGA, 'suspended', { issue: id })
    assert.equal(await said(), undefined, 'paused')
    await b.stop()
  })

  test('after a restart the first list already says the hour, with no issue\'s file open and the date of the first run kept', async () => {
    const w = await world()
    const a = await boot(w)
    const { summary: { id } } = await ops.createIssue(a.ctx, ANA, { title: 'A', owner: 'a1', plan: '> um\ndois' })
    await ops.changeItems(a.ctx, ANA, { issue: id, ids: ['p1'], state: 'done' }); await a.quiet()
    const before = (await a.ctx.store.list()).issues[0]!.ask
    await a.stop()
    assert.ok(!/"ask"/.test(await fsIo.readText(join(w.home, ...(TRAVELS ? ['issues-local', 'indice.json'] : ['issues', 'index.json'])))), 'never stored')
    w.time.now += HOUR
    const b = await boot(w)
    b.calls.length = 0
    assert.deepEqual((await b.ctx.store.list()).issues[0]!.ask, before)
    assert.deepEqual(b.calls, [])
    await b.stop()
  })
})

describe('the cost', () => {
  test('500 issues: a tick reads only the issue it calls for', async () => {
    const b = await boot(await world(), { io: memoryIo() })
    for (let i = 0; i < 500; i++) {
      const { summary: { id } } = await ops.createIssue(b.ctx, ANA, { title: `I${i}`, owner: 'a1', plan: 'um' })
      await ops.changeItems(b.ctx, ANA, { issue: id, ids: ['p1'], state: 'blocked', hold: i === 0 ? DATE('1h') : { ...DISK, review: '9d' } })
    }
    await b.quiet()
    b.calls.length = 0
    const reads = (): string[] => b.calls.filter((c) => /ead|stat/.test(c))
    await b.advance(HOUR - 1)
    assert.ok(b.machine.looks.length >= 28, `${b.machine.looks.length} checks`)
    assert.deepEqual(b.calls, [], 'the checks touch no file')
    await b.advance(1)
    assert.equal(b.sent.length, 1)
    assert.ok(reads().length <= 8, reads().join(', '))
    assert.equal(b.time.timers.size, 1)
    await b.stop()
  })
})
