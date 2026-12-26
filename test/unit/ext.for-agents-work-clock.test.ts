// The clock of the steps (extensions/for-agents/daemon/work-clock.ts): what it reads, when, and what the windows are told. The
// timer and the disk are fakes; the disk answers late, as the real queue does, and counts what is asked of it.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { beforeEach, describe, test } from 'node:test'
import type { ExtRequestContext, ExtRequestHandler, VerbCaller, VerbContribution, VerbResult } from '../../src/daemon/ext-api.ts'
import type { SlotWorkItem } from '../../src/daemon/protocol.ts'
import { DIRECT_EVENT } from '../../src/remote/direct.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import { BEAT_BYTES, BEAT_COMMANDS, BEAT_MS, LANES, MISSES_MAX, registerWorkClock, TRACKS_MAX } from '../../extensions/for-agents/daemon/work-clock.ts'
import type { VerbDeps } from '../../extensions/for-agents/daemon/verbs/common.ts'
import { createWorkVerb } from '../../extensions/for-agents/daemon/verbs/work.ts'
import { changePlans, dropPlans, StepCounts } from '../../extensions/for-agents/daemon/verbs/work-steps.ts'
import { WORK_SIGNS_REQUEST, WORK_STEPS_EVENT, WORK_WATCH_REQUEST, type WorkSigns, type WorkSteps } from '../../extensions/for-agents/work-steps-names.ts'
import { ownersOnly } from './ext.for-agents-fake-store.ts'

const HOME = process.platform === 'win32' ? 'C:\\t' : '/t'
const PANE = 'pane-1', OWNER = 'owner-1'
const MiB = 1024 * 1024
const T0 = Date.parse('2026-01-01T00:00:00.000Z')
const iso = (n: number): string => new Date(T0 + n * 1000).toISOString()
const outputOf = (id: string): string => join(HOME, 'tasks', `${id}.output`)
const planOf = (slotId: string): string => join(HOME, 'slots', `${slotId}.workplan.json`)
const app = (conn = 1): ExtRequestContext => ({ client: 'app', conn })
const turn = (): Promise<void> => new Promise((r) => { setImmediate(r) })
const codeOf = (e: unknown): unknown => (e as { code?: string }).code

class Disk {
  files = new Map<string, { text: string; mtimeMs: number }>()
  calls: string[] = []
  bytes = 0
  flying = 0
  most = 0
  put(path: string, text: string, sign = 0): void { this.files.set(path, { text, mtimeMs: T0 + sign * 1000 }) }
  reset(): void { this.calls = []; this.bytes = 0; this.most = 0 }
  /** The outputs whose content was read. */
  get read(): string[] { return this.calls.filter((c) => c.startsWith('readRange:') && c.endsWith('.output')) }
  private async op<T>(name: string, path: string, answer: (f: { text: string; mtimeMs: number }) => T): Promise<T> {
    this.calls.push(`${name}:${path}`)
    this.most = Math.max(this.most, ++this.flying)
    await turn()
    this.flying--
    const f = this.files.get(path)
    if (!f) throw Object.assign(new Error(`ENOENT: no such file, open '${path}'`), { code: 'ENOENT' })
    return answer(f)
  }
  readonly io = {
    realpath: (p: string) => this.op('realpath', p, () => p),
    stat: (p: string) => this.op('stat', p, (f) => ({ size: f.text.length, mtimeMs: f.mtimeMs, isFile: true, isDirectory: false })),
    readRange: (p: string, from: number, max: number) => this.op('readRange', p, (f) => {
      const text = f.text.slice(from, from + max)
      if (p.endsWith('.output')) this.bytes += text.length
      return { text, next: from + text.length, size: f.text.length }
    }),
    writeTextAtomic: async (p: string, text: string) => { this.put(p, text) },
    rm: async (p: string) => { this.files.delete(p) },
  }
}

/** One timer at a time is all the clock may have; `beat` fires it and waits for the beat to end. */
class Timers {
  pending: { fn: () => void; ms: number }[] = []
  most = 0
  set = (fn: () => void, ms: number): unknown => { const h = { fn, ms }; this.pending.push(h); this.most = Math.max(this.most, this.pending.length); return h }
  clear = (h: unknown): void => { this.pending = this.pending.filter((p) => p !== h) }
  fire(): void { this.pending.shift()!.fn() }
}

describe('for-agents: the clock of the steps', () => {
  let disk: Disk
  let timers: Timers
  let slots: Map<string, { slotId: string; name: string; work?: SlotWorkItem[] }>
  let events: { name: string; payload: WorkSteps; opts: unknown }[]
  let logs: string[]
  let handlers: Map<string, ExtRequestHandler>
  let counts: StepCounts
  let tellState: (slotId: string) => void
  let removeSlot: (slotId: string) => void
  let closeConn: (conn: number) => void
  let api: Record<string, unknown>

  const settled = async (): Promise<void> => { for (let quiet = 0; quiet < 4;) { await turn(); quiet = disk.flying === 0 ? quiet + 1 : 0 } }
  const beat = async (): Promise<void> => { assert.equal(timers.pending.length, 1, 'armed'); timers.fire(); await settled() }
  const ask = async <T>(name: string, args: unknown, ctx: ExtRequestContext): Promise<T> => await handlers.get(name)!(args, ctx) as T
  const watch = async (conn = 1): Promise<WorkSteps> => { const r = await ask<WorkSteps>(WORK_WATCH_REQUEST, undefined, app(conn)); await settled(); return r }
  const signs = (slot = PANE): Promise<WorkSigns> => ask(WORK_SIGNS_REQUEST, { slot }, app())
  const item = (id: string, o: Partial<SlotWorkItem> = {}): SlotWorkItem => ({ id, kind: 'command', title: `secret title ${id}`, since: iso(0), output: outputOf(id), ...o })
  const setWork = (slotId: string, ...work: SlotWorkItem[]): void => { slots.set(slotId, { slotId, name: slotId, ...(work.length ? { work } : {}) }); tellState(slotId) }
  const declareIn = (slotId: string, ids: string[], total = 21, marks = ['ok ']): void =>
    disk.put(planOf(slotId), JSON.stringify({ v: 1, plans: Object.fromEntries(ids.map((id) => [id, { total, marks, at: iso(0) }])) }))
  const told = (): WorkSteps['items'][] => events.map((e) => e.payload.items)
  /** One pane with the declared command `b1`, whose output holds `text`. */
  const one = (text: string, sign = 1): void => { declareIn(PANE, ['b1']); disk.put(outputOf('b1'), text, sign); setWork(PANE, item('b1')) }

  beforeEach(() => {
    disk = new Disk(); timers = new Timers(); slots = new Map(); events = []; logs = []; handlers = new Map(); counts = new StepCounts()
    const states: ((s: unknown) => void)[] = [], onSlot: ((e: unknown) => void)[] = [], closed: ((c: number) => void)[] = []
    tellState = (id) => { for (const l of states) l(slots.get(id)) }
    removeSlot = (id) => { const slot = slots.get(id); slots.delete(id); for (const l of onSlot) l({ kind: 'removed', slot }) }
    closeConn = (c) => { for (const l of closed) l(c) }
    const hear = <T>(list: T[]) => (l: T) => { list.push(l); return { dispose: () => {} } }
    api = {
      io: disk.io, home: HOME, log: (m: string) => { logs.push(m) },
      slots: { list: () => [...slots.values()], get: (id: string) => slots.get(id), onState: hear(states), paintedAt: () => 0 },
      events: { emit: (name: string, payload: WorkSteps, opts: unknown) => { events.push({ name, payload: structuredClone(payload), opts }) } },
      requests: { handle: (name: string, h: ExtRequestHandler) => { handlers.set(name, h); return { dispose: () => {} } }, onConnClosed: hear(closed) },
      onSlot: hear(onSlot),
    }
  })
  const start = (): { dispose(): void }[] => registerWorkClock(api as never, counts, { timers })

  test('with no window, or only a cli or a device from afar, nothing is read and no timer lives', async () => {
    start()
    one('ok 1\n')
    await settled()
    for (const client of ['cli', 'remote', 'test', undefined]) {
      for (const name of [WORK_WATCH_REQUEST, WORK_SIGNS_REQUEST]) {
        await assert.rejects(ask(name, { slot: PANE }, { client, conn: 5 }), (e) => codeOf(e) === 'app-only', `${name} ${client}`)
      }
    }
    await settled()
    assert.deepEqual([disk.calls, timers.most, events], [[], 0, []])
  })

  test('500 commands: one timer, the ceilings of a beat hold, beats do not overlap, and all are counted at the end of the turns', async () => {
    start()
    const ids: string[] = []
    for (let s = 0; s < 50; s++) {
      const mine = Array.from({ length: 10 }, (_, i) => `c${s}x${i}`)
      ids.push(...mine)
      declareIn(`s${s}`, mine)
      // Some outputs do not fit in a beat along with the others.
      mine.forEach((id, i) => disk.put(outputOf(id), i === 0 && s < 5 ? `ok 1\n${'x'.repeat(3 * MiB)}\nok 2\n` : 'ok 1\nnot\nok 2\n', 1))
      setWork(`s${s}`, ...mine.map((id) => item(id)))
    }
    await watch()
    assert.equal(disk.read.length, 0, 'the declarations only')
    assert.equal(timers.pending[0]!.ms, BEAT_MS)
    const counted = new Set<string>()
    const cost: string[] = []
    let beats = 0
    while (counted.size < 500) {
      assert.ok(++beats < 40, `only ${counted.size} counted`)
      disk.reset()
      const before = events.length
      timers.fire()
      await turn()
      assert.equal(timers.pending.length, 0, 'no timer while a beat runs')
      await settled()
      assert.equal(timers.pending.length, 1)
      const looked = new Set(disk.calls.filter((c) => c.startsWith('stat:'))).size
      assert.ok(looked <= BEAT_COMMANDS && disk.most <= LANES && disk.bytes <= BEAT_BYTES, `${looked} commands, ${disk.most} at once, ${disk.bytes} bytes`)
      assert.ok(!disk.calls.some((c) => c.includes('workplan')), 'a beat does not read the declarations again')
      assert.ok(events.length - before <= 1)
      for (const e of events.slice(before)) for (const i of e.payload.items) { assert.deepEqual([i.done, i.total], [2, 21]); counted.add(i.id) }
      cost.push(`${looked}c/${disk.calls.length}op/${(disk.bytes / MiB).toFixed(1)}MiB`)
    }
    console.log(`500 commands in ${beats} beats: ${cost.join(' ')}`)
    assert.equal(timers.most, 1)
    disk.reset()
    await beat()
    assert.equal(disk.read.length, 0, 'nothing grew: no content')
    console.log(`a quiet beat: ${disk.calls.length} operations`)
  })

  test('nobody loses its turn to outputs that never stop growing', async () => {
    start()
    const big = Array.from({ length: 20 }, (_, i) => `big${i}`)
    declareIn(PANE, [...big, 'small'])
    for (const id of big) disk.put(outputOf(id), 'x'.repeat(4 * MiB))
    disk.put(outputOf('small'), 'ok 1\n')
    setWork(PANE, ...big.map((id) => item(id)), item('small'))
    await watch()
    for (let i = 0; i < 4 && events.length === 0; i++) {
      await beat()
      for (const id of big) disk.put(outputOf(id), disk.files.get(outputOf(id))!.text + 'x'.repeat(MiB))
    }
    assert.deepEqual(told()[0]!.map((i) => i.id), ['small'], 'and a count that did not reach the end is not told')
  })

  test('growth with no new step tells nothing, and work-signs brings the new time; no growth reads no content', async () => {
    start()
    one('ok 1\n', 1)
    assert.deepEqual(await watch(), { items: [] })
    await beat()
    const first = { slotId: PANE, id: 'b1', done: 1, total: 21, signAt: iso(1) }
    assert.deepEqual(events, [{ name: WORK_STEPS_EVENT, payload: { items: [first] }, opts: { to: 'person' } }])
    disk.put(outputOf('b1'), 'ok 1\nnoise\n', 7)
    await beat()
    assert.equal(events.length, 1)
    assert.deepEqual(await signs(), { items: [{ id: 'b1', signAt: iso(7) }] })
    disk.reset()
    await beat()
    assert.equal(disk.read.length, 0)
    disk.put(outputOf('b1'), 'ok 1\nnoise\nok 2\n', 9)
    await beat()
    assert.deepEqual(told()[1], [{ ...first, done: 2, signAt: iso(9) }])
    assert.deepEqual(await watch(2), { items: [{ ...first, done: 2, signAt: iso(9) }] }, 'another window starts from what is known')
  })

  test('work-signs: only the running commands of that pane, declared or not, and what cannot be read is left out', async () => {
    start()
    for (const id of ['b1', 'b2', 'b3', 'o1']) disk.put(outputOf(id), 'x', 3)
    setWork(PANE, item('b1'), item('b2', { end: { at: iso(4), how: 'completed' } }), item('gone'), item('none', { output: undefined }), item('b3'))
    setWork('other', item('o1'))
    const [a, b] = await Promise.all([signs(), signs()])
    assert.deepEqual(a, { items: [{ id: 'b1', signAt: iso(3) }, { id: 'b3', signAt: iso(3) }] })
    assert.deepEqual(b, a)
    assert.equal(disk.calls.filter((c) => c.startsWith('stat:')).length, 2, 'two that ask together share the reading')
    assert.deepEqual(await signs('nobody'), { items: [] })
    await assert.rejects(ask(WORK_SIGNS_REQUEST, undefined, app()), (e) => codeOf(e) === 'bad-request')
    assert.equal(timers.most, 0)
  })

  test('a command that ended has one last count, keeps its portrait while it is in the state, and the clock stops', async () => {
    start()
    one('ok 1\n')
    await watch()
    await beat()
    disk.put(outputOf('b1'), 'ok 1\nok 2\n', 5)
    setWork(PANE, item('b1', { end: { at: iso(5), how: 'completed' } }))
    await beat()
    assert.equal(told()[1]![0]!.done, 2)
    assert.equal(timers.pending.length, 0)
    assert.equal((await watch(2)).items[0]!.done, 2)
    setWork(PANE)
    assert.deepEqual(await watch(3), { items: [] })
  })

  test('an end that comes while the command is being counted still has its last count, and the count made is told', async () => {
    start()
    one('ok 1\n')
    await watch()
    timers.fire()
    await turn()
    disk.put(outputOf('b1'), 'ok 1\nok 2\n', 5)
    setWork(PANE, item('b1', { end: { at: iso(5), how: 'completed' } }))
    await settled()
    if (timers.pending.length > 0) await beat()
    assert.equal(told().at(-1)![0]!.done, 2)
    assert.equal(timers.pending.length, 0)
  })

  test('the pane removed, or the last window gone, in the middle of a beat too: the clock is off and nothing more is told', async () => {
    start()
    one('ok 1\n')
    await watch(1)
    await watch(2)
    closeConn(1)
    assert.equal(timers.pending.length, 1, 'one window is left')
    timers.fire()
    await turn()
    closeConn(2)
    await settled()
    assert.deepEqual([events, timers.pending], [[], []])
    await watch(3)
    assert.equal(timers.pending.length, 1, 'a window that comes back turns it on')
    timers.fire()
    await turn()
    removeSlot(PANE)
    await settled()
    assert.deepEqual([events, timers.pending], [[], []])
  })

  test('a declaration made or changed with the command running joins the count; one taken away leaves it', async () => {
    start()
    disk.put(outputOf('b1'), 'ok 1\nstep 1\nstep 2\n')
    setWork(PANE, item('b1'))
    await watch()
    assert.equal(timers.most, 0, 'nothing declared')
    const declare = (total: number, mark: string): Promise<unknown> => changePlans(api as never, PANE, (p) => p.set('b1', { total, marks: [mark], at: iso(total) }))
    await declare(5, 'ok ')
    await settled()
    await beat()
    await declare(9, 'step ')
    await settled()
    await beat()
    assert.deepEqual(told().map(([i]) => [i!.done, i!.total]), [[1, 5], [2, 9]])
    await dropPlans(api as never, PANE)
    await settled()
    assert.equal(timers.pending.length, 0)
  })

  test('an output that cannot be read is tried less and less, then left alone; it is never told as zero nor by its path', async () => {
    start()
    declareIn(PANE, ['b1'])
    setWork(PANE, item('b1'))
    await watch()
    let beats = 0
    disk.reset()
    while (timers.pending.length > 0) { assert.ok(++beats < 1000); await beat() }
    assert.equal(disk.calls.filter((c) => c.startsWith('realpath:')).length, MISSES_MAX)
    assert.deepEqual(events, [])
    assert.equal(logs.length, 1)
    assert.ok(!/tasks|b1|ENOENT|secret/.test(logs[0]!), logs[0])
  })

  test('a declaration file that is not valid is logged once, with nothing of it', async () => {
    start()
    disk.put(planOf(PANE), '{"secret')
    setWork(PANE, item('b1'))
    await watch()
    setWork(PANE, item('b1'), item('b2'))
    await settled()
    assert.equal(timers.most, 0)
    assert.equal(logs.length, 1)
    assert.ok(!/secret|workplan/.test(logs[0]!), logs[0])
  })

  test('a path of the network, or without the shape of an output, touches no disk', async () => {
    start()
    const bad = ['\\\\srv\\share\\tasks\\b1.output', '//srv/share/tasks/b1.output', join(HOME, 'tasks', 'other.output'), join(HOME, 'b1.output'), 'tasks/b1.output']
    for (const output of bad) {
      declareIn(PANE, ['b1'])
      setWork(PANE, item('b1', { output }))
      await watch()
      disk.reset()
      if (timers.pending.length > 0) await beat()
      assert.deepEqual(await signs(), { items: [] })
      assert.deepEqual([disk.calls, events, timers.pending], [[], [], []], output)
      setWork(PANE)
    }
  })

  test('the event and the answers carry only the agreed fields, and the portal does not relay the name', async () => {
    start()
    one('ok SECRET LINE\n')
    await watch()
    await beat()
    const keys = (v: { items: object[] }): string[][] => { assert.deepEqual(Object.keys(v), ['items']); return v.items.map((i) => Object.keys(i).sort()) }
    const step = ['done', 'id', 'signAt', 'slotId', 'total']
    assert.deepEqual(keys(events[0]!.payload), [step])
    assert.deepEqual(keys(await watch(2)), [step])
    assert.deepEqual(keys(await signs()), [['id', 'signAt']])
    assert.doesNotMatch(JSON.stringify(events), /secret|tasks|ok /i)
    assert.ok(!WORK_STEPS_EVENT.startsWith('direct.') && !Object.values<string>(DIRECT_EVENT).includes(WORK_STEPS_EVENT))
  })

  test('past the ceiling only the newest are followed, said once, and the others come in when there is room', async () => {
    start()
    const n = TRACKS_MAX + 10
    const old = Array.from({ length: n - 10 }, (_, i) => item(`a${i}`, { since: iso(i) }))
    const young = Array.from({ length: 10 }, (_, i) => item(`z${i}`, { since: iso(n + i) }))
    for (const w of [...old, ...young]) disk.put(outputOf(w.id), 'ok 1\n')
    declareIn('old', old.map((w) => w.id))
    declareIn('young', young.map((w) => w.id))
    setWork('old', ...old)
    setWork('young', ...young)
    await watch()
    const all = async (): Promise<Set<string>> => {
      for (let i = 0; i < n / BEAT_COMMANDS + 1; i++) await beat()
      return new Set((await watch(9)).items.map((i) => i.id))
    }
    const seen = await all()
    assert.equal(seen.size, TRACKS_MAX)
    assert.ok(young.every((w) => seen.has(w.id)) && !seen.has('a0') && !seen.has('a9') && seen.has('a10'))
    setWork('old', ...old)
    assert.equal(logs.length, 1)
    removeSlot('young')
    assert.ok((await all()).has('a0'))
    assert.equal(logs.length, 1)
  })

  describe('with the verb', () => {
    const LINES = 'ok 1\n'
    const text = LINES + 'x'.repeat(3 * MiB) + '\nok 2\n'
    const runWork = (verb: ReturnType<typeof createWorkVerb>): Promise<VerbResult> => {
      const deps = {
        api: { ...api, desks: { map: () => ({ desks: [{ id: 'd1', name: 'D', kind: 'queue', panes: [{ id: PANE, type: 'terminal' }] }], drawer: [] }) } },
        store: ownersOnly({ panesOf: () => new Set([PANE]), effectiveOf: () => ({ commander: OWNER, via: 'pane', hand: 'owner' }) }),
      } as unknown as VerbDeps
      return verb.run(deps, { slotId: OWNER, proven: true } as VerbCaller, { guia: PANE })
    }
    const stepOf = (r: VerbResult): unknown => (r.data as { work: { step?: { done: number } }[] }).work[0]!.step?.done

    test('a verb that joins a short count of the clock goes on to the end: no "pelo menos"', async () => {
      start()
      // Eight commands share the beat, so each has 1 MiB of it.
      const ids = Array.from({ length: 8 }, (_, i) => `b${i}`)
      declareIn(PANE, ids)
      for (const id of ids) disk.put(outputOf(id), text)
      setWork(PANE, ...ids.map((id) => item(id)))
      await watch()
      disk.reset()
      timers.fire()
      while (disk.read.length === 0) await turn()
      const r = await runWork(createWorkVerb({ counts }))
      assert.equal(stepOf(r), 2, r.text)
      assert.doesNotMatch(r.text, /pelo menos/)
      await settled()
      assert.equal(disk.bytes, text.length * 8, 'and no byte is read twice')
    })

    test('the verb and the clock that `wire` makes share the count: the bytes are read once', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
      const standIn = (): never => new Proxy<() => void>(function () {}, {
        get: (_t, k) => (k === Symbol.toPrimitive ? () => 'x' : k === 'then' || k === Symbol.iterator ? undefined : standIn()),
        apply: () => standIn(),
      }) as never
      const over = (o: Record<string, unknown>): never => new Proxy(o, { get: (_t, k) => (k in o ? o[k as string] : standIn()) }) as never
      const verbs = new Map<string, VerbContribution>()
      const owner = { owner: OWNER, since: iso(0), givenBy: 'user' }
      const { disposables } = wire(over({
        ...api, reach: undefined,
        slots: over(api.slots as Record<string, unknown>), requests: over(api.requests as Record<string, unknown>), events: over(api.events as Record<string, unknown>),
        desks: over({ ready: Promise.resolve(), deskOf: () => undefined, map: () => ({ desks: [{ id: 'd1', name: 'D', kind: 'queue', panes: [{ id: PANE, type: 'terminal' }, { id: OWNER, type: 'terminal' }] }], drawer: [] }) }),
        objects: over({
          ready: Promise.resolve(), get: (kind: string, id: string, key: string) => (kind === 'pane' && id === PANE && key === 'owner' ? owner : undefined),
          entries: (kind: string, key: string) => (kind === 'pane' && key === 'owner' ? [[PANE, owner]] : []),
        }),
        verbs: over({ register: (v: VerbContribution) => { verbs.set(`${v.ns} ${v.name}`, v); return { dispose: () => {} } } }),
      }))
      try {
        slots.set(OWNER, { slotId: OWNER, name: OWNER })
        one(text)
        await watch()
        t.mock.timers.tick(BEAT_MS)
        await settled()
        assert.equal(events.filter((e) => e.name === WORK_STEPS_EVENT)[0]?.payload.items[0]?.done, 2)
        assert.equal(disk.bytes, text.length)
        const r = await verbs.get('agents work')!.run({ slotId: OWNER, proven: true } as VerbCaller, { guia: PANE })
        assert.equal(r.isError, undefined, r.text)
        assert.equal(stepOf(r), 2, r.text)
        assert.equal(disk.bytes, text.length)
      } finally { for (const d of disposables) d.dispose() }
    })
  })
})
