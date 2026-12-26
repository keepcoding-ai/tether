// `agents declare` and the step `agents work` shows from it: the pane that launched a command says once how many steps it has and
// how the line of a step begins, and any reader sees the step with nothing done to the pane. The slot, the desk map and the store
// are fakes; the outputs and the declarations are real files in a temp folder, through `fsIo` with every call recorded.
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, beforeEach, describe, test } from 'node:test'
import { cmdVerb } from '../../src/cli/verb.ts'
import { clockOf } from '../../src/daemon/pause.ts'
import type { DaemonIo, VerbCaller, VerbResult } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { SlotWorkItem } from '../../src/daemon/protocol.ts'
import { registerVerbs } from '../../extensions/for-agents/daemon/verbs.ts'
import { failOf, type VerbDef, type VerbDeps } from '../../extensions/for-agents/daemon/verbs/common.ts'
import { declareVerb } from '../../extensions/for-agents/daemon/verbs/declare.ts'
import { createWorkVerb } from '../../extensions/for-agents/daemon/verbs/work.ts'
import { openOutput } from '../../extensions/for-agents/daemon/verbs/work-output.ts'
import { dropPlans, onPlansChanged, readPlans, StepCounts, type StepCount } from '../../extensions/for-agents/daemon/verbs/work-steps.ts'
import { ownersOnly } from './ext.for-agents-fake-store.ts'
import { doorFor } from './not-proven-rig.ts'
import { tempDirs } from './tmp.helpers.ts'

const OWNER = 'owner-1', OTHER = 'owner-2', PANE = 'pane-1'
const MIB = 1024 * 1024

interface Data { work: { id: string; step?: { done: number; total: number; marks: string[] } }[]; unread: { fact: string; why: string }[] }

describe('for-agents: declare', () => {
  const tmp = tempDirs('tether-declare-')
  after(() => tmp.cleanup())

  let home: string
  let tasks: string
  let out: string
  let plan: string
  let now: number
  let work: SlotWorkItem[]
  let known: boolean
  let reads: { from: number; bytes: number }[]
  let writes: string[]
  let logs: string[]
  let io: DaemonIo
  let deps: VerbDeps
  let reader: VerbDef

  const item = (id: string, o: Partial<SlotWorkItem> = {}): SlotWorkItem => ({ id, kind: 'command', title: `cmd ${id}`, since: new Date(now - 600_000).toISOString(), output: join(tasks, `${id}.output`), ...o })
  const declare = (args: Record<string, unknown>, d = deps): Promise<VerbResult> => declareVerb.run(d, { slotId: PANE, proven: true } as VerbCaller, args).catch(failOf)
  const read = (who = OWNER, args: Record<string, unknown> = {}): Promise<VerbResult> => reader.run(deps, { slotId: who, proven: true } as VerbCaller, { guia: PANE, ...args }).catch(failOf)
  const data = (r: VerbResult): Data => { assert.equal(r.isError, undefined, r.text); return r.data as Data }
  const done = async (who = OWNER): Promise<number | undefined> => data(await read(who)).work[0]!.step?.done
  const codeOf = (r: VerbResult): unknown => (r.data as { error?: string }).error
  const plans = (): Record<string, { total: number; marks: string[]; at: string }> => JSON.parse(readFileSync(plan, 'utf8')).plans
  const declared = async (total: number, ...mark: string[]): Promise<void> => { data(await declare({ total, mark })) }

  beforeEach(() => {
    now = Date.now()
    home = tmp.make()
    tasks = join(home, 'tasks')
    mkdirSync(tasks)
    mkdirSync(join(home, 'slots'))
    out = join(tasks, 'b1.output')
    plan = join(home, 'slots', `${PANE}.workplan.json`)
    writeFileSync(out, '')
    work = [item('b1')]; known = true; reads = []; writes = []; logs = []
    reader = createWorkVerb({ now: () => now })
    const writing = (name: 'writeTextAtomic' | 'appendText' | 'rename' | 'rm' | 'mkdirp') => (...a: unknown[]): Promise<void> => {
      writes.push(String(a[0]))
      return (fsIo[name] as (...x: unknown[]) => Promise<void>)(...a)
    }
    io = {
      ...fsIo,
      writeTextAtomic: writing('writeTextAtomic'), appendText: writing('appendText'), rename: writing('rename'), rm: writing('rm'), mkdirp: writing('mkdirp'),
      readRange: async (path, from, max) => {
        const r = await fsIo.readRange(path, from, max)
        if (path.endsWith('.output')) reads.push({ from, bytes: r.next - from })
        return r
      },
    }
    // Anything else a verb reached for (typing, waking, clearing the attention) is missing here and would throw.
    deps = {
      api: {
        io, home,
        log: (m: string) => logs.push(m),
        slots: { get: (id: string) => (id === PANE && known ? { slotId: PANE, kind: 'claude', name: 'p1', cwd: '/x', status: 'running', ...(work.length ? { work } : {}) } : undefined), paintedAt: () => now },
        desks: { map: () => ({ desks: [{ id: 'd1', name: 'D', kind: 'queue', panes: [{ id: PANE, type: 'terminal' }] }], drawer: [] }) },
      },
      // The pane that declares has no owner to look up: `declare` never asks the store.
      store: ownersOnly({ panesOf: () => new Set([PANE]), effectiveOf: () => ({ commander: OWNER, viewer: OTHER, via: 'pane', hand: 'owner' }) }),
    } as unknown as VerbDeps
  })

  test('26/12: one line per file, 21 files, one of them failing: every read gives the step, and nothing is written to the pane', async () => {
    const r = await declare({ total: 21, mark: ['ok '] })
    assert.deepEqual(r.data, { id: 'b1', title: 'cmd b1', total: 21, marks: ['ok '], at: plans().b1!.at })
    assert.match(r.text, /cmd b1 \[b1\].*21 passos.*"ok "/)
    const before = [...writes]
    let ok = 0
    for (let i = 1; i <= 21; i++) {
      if (i === 18) appendFileSync(out, `falhou arquivo-${i}.test.ts\n`)
      else { appendFileSync(out, `ok arquivo-${i}.test.ts\n`); ok++ }
      const at = await read()
      assert.deepEqual(data(at).work[0]!.step, { done: ok, total: 21, marks: ['ok '] })
      assert.ok(at.text.includes(`; passo ${ok} de 21 (contado pela marca)`), at.text)
    }
    const end = new Date(now).toISOString()
    work = [item('b1', { end: { at: end, how: 'failed', code: 1 } })]
    const last = await read()
    assert.ok(last.text.endsWith(`: acabou com falha (código 1) às ${clockOf(end)}; passo 20 de 21 (contado pela marca)`), last.text)
    assert.deepEqual(writes, before)
    assert.deepEqual(before, [plan])
    assert.deepEqual(logs, [])
  })

  test('with no declaration it says so, reads no output, and gives no step', async () => {
    writeFileSync(out, 'ok 1\n')
    const r = await read()
    assert.equal('step' in data(r).work[0]!, false)
    assert.deepEqual(data(r).unread, [])
    assert.ok(r.text.endsWith('; ninguém declarou quantos passos são'), r.text)
    assert.deepEqual(reads, [])
  })

  test('a line is counted once, by its beginning only, with any of the marks; more than the total shows as it is', async () => {
    await declared(2, 'ok ', 'ok 1', 'not ok ')
    writeFileSync(out, 'ok 1\n ok 2\nvem ok 3\nokay\nnot ok 4\nnot  ok\n\nok \n')
    const r = await read()
    assert.equal(data(r).work[0]!.step!.done, 3)
    assert.match(r.text, /passo 3 de 2 \(contado pela marca\)/)
  })

  test('the mark is plain text, never a pattern', async () => {
    await declared(3, '.*', '[a')
    writeFileSync(out, 'abc\n.* x\n[a]\n')
    assert.equal(await done(), 2)
  })

  test('\\r\\n breaks lines as \\n does, also cut between the two', async () => {
    await declared(3, 'ok ')
    writeFileSync(out, 'ok 1\r\nx\r\nok 2\r')
    assert.equal(await done(), 2)
    appendFileSync(out, '\nok 3\r\n')
    assert.equal(await done(), 3)
  })

  test('the last line with no break counts as soon as its beginning is the mark, and never again', async () => {
    await declared(3, 'ok ação ')
    writeFileSync(out, 'ok a')
    assert.equal(await done(), 0)
    // Cut inside the two bytes of `ç`.
    const rest = Buffer.from('ção ')
    appendFileSync(out, rest.subarray(0, 1))
    assert.equal(await done(), 0)
    appendFileSync(out, rest.subarray(1))
    assert.equal(await done(), 1)
    appendFileSync(out, 'ok ação resto')
    assert.equal(await done(), 1)
    appendFileSync(out, '\nok ação \n')
    assert.equal(await done(), 2)
  })

  test('a line whose beginning falls between two pieces is counted once', async () => {
    await declared(3, 'ok ')
    writeFileSync(out, `${'x'.repeat(MIB - 3)}\nok 1\nok 2\n`) // the first piece ends after the `o` and the `k`
    assert.equal(await done(), 2)
    assert.deepEqual(reads.map((r) => r.from), [0, MIB])
  })

  test('an output that shrank is counted again from its beginning', async () => {
    await declared(5, 'ok ')
    writeFileSync(out, 'ok 1\nok 2\nok 3\n')
    assert.equal(await done(), 3)
    writeFileSync(out, 'ok 1\n')
    assert.equal(await done(), 1)
  })

  test('two readers share one count: at the same time it is done once, and later each reads only what is new', async () => {
    await declared(5, 'ok ')
    writeFileSync(out, 'ok 1\nok 2\n')
    assert.deepEqual(await Promise.all([done(), done(OTHER), done()]), [2, 2, 2])
    assert.equal(reads.reduce((n, r) => n + r.bytes, 0), 10)
    appendFileSync(out, 'ok 3\n')
    assert.equal(await done(OTHER), 3)
    assert.equal(await done(), 3)
    assert.equal(reads.reduce((n, r) => n + r.bytes, 0), 15)
  })

  test('who asks while a count is being made waits for that one', async () => {
    writeFileSync(out, 'ok 1\nok 2\n')
    const counts = new StepCounts()
    const count = (): Promise<StepCount> => counts.count(io, PANE, 'b1', out, { total: 5, marks: ['ok '], at: 't' })
    assert.deepEqual((await Promise.all([count(), count()])).map((c) => c.done), [2, 2])
    assert.deepEqual(reads, [{ from: 0, bytes: 10 }])
  })

  test('another reader with the same counts: at the same time the bytes are read once, and later each reads only what is new', async () => {
    await declared(5, 'ok ')
    writeFileSync(out, 'ok 1\nok 2\n')
    const counts = new StepCounts()
    reader = createWorkVerb({ now: () => now, counts })
    // As the clock does it: the same declarations, the same door to the output, the same counts.
    const clock = async (): Promise<number> => {
      const p = (await readPlans(deps.api, PANE)).get('b1')!
      const { path } = await openOutput(io, out, 'b1')
      return (await counts.count(io, PANE, 'b1', path!, p)).done
    }
    // The first read is held until both have asked for the count.
    const real = { readRange: io.readRange, count: counts.count.bind(counts) }
    let asked = 0
    const both = Promise.withResolvers<void>()
    counts.count = (...a) => { if (++asked === 2) both.resolve(); return real.count(...a) }
    io.readRange = async (path, from, max) => { if (path.endsWith('.output')) await both.promise; return real.readRange(path, from, max) }
    assert.deepEqual(await Promise.all([done(), clock()]), [2, 2])
    assert.deepEqual(reads.splice(0), [{ from: 0, bytes: 10 }])
    appendFileSync(out, 'ok 3\n')
    assert.equal(await clock(), 3)
    assert.equal(await done(), 3)
    assert.deepEqual(reads, [{ from: 10, bytes: 5 }, { from: 15, bytes: 0 }])
  })

  test('who listens hears of each declaration written and of its removal, already on the disk, until disposed', async () => {
    const heard: [string, number | undefined][] = []
    const sub = onPlansChanged(deps.api, (slotId) => heard.push([slotId, existsSync(plan) ? plans().b1!.total : undefined]))
    const elsewhere = onPlansChanged({ home: join(home, 'outro') }, () => assert.fail('another home'))
    await declared(5, 'ok ')
    await declared(6, 'ok ')
    await dropPlans(deps.api, PANE)
    assert.deepEqual(heard.splice(0), [[PANE, 5], [PANE, 6], [PANE, undefined]])
    sub.dispose()
    await declared(7, 'ok ')
    await dropPlans(deps.api, PANE)
    assert.deepEqual(heard, [])
    elsewhere.dispose()
  })

  test('nobody hears of a write or a removal that failed, nor of a refused declaration', async () => {
    let heard = 0
    const sub = onPlansChanged(deps.api, () => heard++)
    assert.equal(codeOf(await declare({ total: 5, mark: ['ok '], id: 'b9' })), 'unknown-work')
    const broken = async (): Promise<never> => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }) }
    io.writeTextAtomic = broken
    io.rm = broken
    assert.equal(codeOf(await declare({ total: 5, mark: ['ok '] })), 'cannot')
    await assert.rejects(dropPlans(deps.api, PANE))
    assert.equal(heard, 0)
    sub.dispose()
  })

  test('a listener that throws stops neither the write nor the next listener', async () => {
    let heard = 0
    const subs = [onPlansChanged(deps.api, () => { throw new Error('quebrou') }), onPlansChanged(deps.api, () => heard++)]
    await declared(5, 'ok ')
    assert.equal(plans().b1!.total, 5)
    await dropPlans(deps.api, PANE)
    assert.equal(heard, 2)
    assert.equal(logs.length, 2)
    assert.match(logs[0]!, /pane-1.*quebrou/)
    for (const s of subs) s.dispose()
  })

  test('over 8 MiB: a read stops there and says `at least`; the next goes on from there and rereads nothing', async () => {
    await declared(20, 'ok ')
    const piece = `ok ${'x'.repeat(MIB - 4)}\n`
    writeFileSync(out, piece.repeat(10))
    const first = await read()
    const d = data(first)
    assert.equal('step' in d.work[0]!, false)
    assert.deepEqual(d.unread.map((u) => u.fact), ['step:b1'])
    assert.match(d.unread[0]!.why, /pelo menos 8 de 20.*8,0 MB de 10,0 MB/)
    assert.match(first.text, /pelo menos 8 de 20/)
    assert.doesNotMatch(first.text, /passo 8 de 20/)
    assert.deepEqual(reads, Array.from({ length: 8 }, (_, i) => ({ from: i * MIB, bytes: MIB })))
    reads.length = 0
    const second = await read()
    assert.deepEqual(data(second).work[0]!.step, { done: 10, total: 20, marks: ['ok '] })
    assert.deepEqual(reads, [{ from: 8 * MIB, bytes: MIB }, { from: 9 * MIB, bytes: MIB }])
    reads.length = 0
    assert.equal(await done(), 10)
    assert.equal(reads.reduce((n, r) => n + r.bytes, 0), 0)
  })

  test('declaring again replaces, and the count starts over with the new marks', async () => {
    await declared(5, 'ok ')
    writeFileSync(out, 'ok 1\nfeito 2\nok 3\n')
    assert.equal(await done(), 2)
    await declared(7, 'feito ')
    assert.deepEqual(data(await read()).work[0]!.step, { done: 1, total: 7, marks: ['feito '] })
  })

  test('the declaration outlives the memory: a verb built again counts from the beginning', async () => {
    await declared(5, 'ok ')
    writeFileSync(out, 'ok 1\nok 2\n')
    assert.equal(await done(), 2)
    reader = createWorkVerb({ now: () => now })
    assert.equal(await done(), 2)
    assert.deepEqual(reads.map((r) => r.from), [0, 0])
  })

  test('the oldest count leaves when there are too many, and is made again', async () => {
    writeFileSync(join(tasks, 'b2.output'), 'ok 1\n')
    writeFileSync(out, 'ok 1\nok 2\n')
    work = [item('b1'), item('b2')]
    for (const id of ['b1', 'b2']) data(await declare({ total: 5, mark: ['ok '], id }))
    reader = createWorkVerb({ now: () => now, max: 1 })
    for (let i = 0; i < 2; i++) for (const [id, n] of [['b1', 2], ['b2', 1]] as const) assert.equal(data(await read(OWNER, { id })).work[0]!.step!.done, n)
    assert.deepEqual(reads.map((r) => r.from), [0, 0, 0, 0])
  })

  test('a declaration file that is not valid is said to be unread, never `nobody declared`', async () => {
    const good = { total: 5, marks: ['ok '], at: new Date().toISOString() }
    const bad = [
      '', '{', '[]', 'null', '{"v":1}', JSON.stringify({ v: 2, plans: { b1: good } }), JSON.stringify({ v: 1, plans: [] }),
      ...[{ total: 0 }, { total: '5' }, { total: 1.5 }, { marks: [] }, { marks: 'ok ' }, { marks: ['a\nb'] }, { marks: ['  '] }, { marks: ['x'.repeat(41)] }, { at: 'ontem' }, { at: undefined }]
        .map((o) => JSON.stringify({ v: 1, plans: { b1: { ...good, ...o } } })),
      JSON.stringify({ v: 1, plans: { b1: good }, x: 'x'.repeat(MIB) }),
    ]
    for (const text of bad) {
      writeFileSync(plan, text)
      const r = await read()
      assert.deepEqual(data(r).unread.map((u) => u.fact), ['step:b1'], text.slice(0, 80))
      assert.equal('step' in data(r).work[0]!, false)
      assert.doesNotMatch(r.text, /ninguém declarou/)
    }
    assert.deepEqual(reads, [])
    // Declaring again mends the file, and says that what it held was lost.
    const mended = await declare({ total: 5, mark: ['ok '] })
    assert.match(mended.text, /não deu para ler/)
    assert.equal(await done(), 0)
  })

  test('a declaration the disk refuses is unread, and declaring over it is refused', async () => {
    mkdirSync(plan)
    assert.deepEqual(data(await read()).unread.map((u) => u.fact), ['step:b1'])
    assert.equal(codeOf(await declare({ total: 5, mark: ['ok '] })), 'cannot')
    assert.deepEqual(writes, [])
  })

  test('a declared command whose output is not read says that the step is not known', async () => {
    await declared(5, 'ok ')
    work = [item('b1', { output: join(tasks, 'b2.output') })]
    const r = await read()
    assert.deepEqual(data(r).unread.map((u) => u.fact), ['output:b1', 'step:b1'])
    assert.doesNotMatch(r.text, /ninguém declarou|passo \d/)
    assert.deepEqual(reads, [])
  })

  test('two declarations at the same time are both kept', async () => {
    const ids = ['b1', 'b2', 'b3', 'b4']
    work = ids.map((id) => item(id))
    await Promise.all(ids.map((id, i) => declare({ total: i + 1, mark: ['ok '], id })))
    assert.deepEqual(Object.entries(plans()).map(([id, p]) => [id, p.total]), [['b1', 1], ['b2', 2], ['b3', 3], ['b4', 4]])
  })

  test('with no id it is the newest command still running; the commands that are gone leave the file', async () => {
    const end = { at: new Date(now).toISOString(), how: 'completed' as const }
    work = [item('b1'), item('b2'), item('b3', { end })]
    await declared(5, 'ok ')
    assert.deepEqual(Object.keys(plans()), ['b2'])
    data(await declare({ total: 5, mark: ['ok '], id: 'b3' }))
    work = [item('b1'), item('b3', { end })]
    await declared(6, 'ok ')
    assert.deepEqual(Object.keys(plans()).sort(), ['b1', 'b3'])
  })

  test('nothing running, or an unknown id: refused, nothing written', async () => {
    assert.equal(codeOf(await declare({ total: 5, mark: ['ok '], id: 'b9' })), 'unknown-work')
    work = [item('b1', { end: { at: new Date(now).toISOString(), how: 'completed' } })]
    assert.equal(codeOf(await declare({ total: 5, mark: ['ok '] })), 'unknown-work')
    work = []
    assert.equal(codeOf(await declare({ total: 5, mark: ['ok '] })), 'unknown-work')
    assert.deepEqual(writes, [])
  })

  test('a total or a mark out of its bounds is refused', async () => {
    for (const total of [undefined, 0, -1, 1.5, 1_000_001, '21', NaN]) assert.equal(codeOf(await declare({ total, mark: ['ok '] })), 'bad-request', String(total))
    for (const mark of [undefined, 'ok ', [], Array(6).fill('ok '), [''], ['   '], ['a\nb'], ['a\tb'], ['a\u0085b'], ['a\u2028b'], ['x'.repeat(41)], [1], ['ok ', '']]) assert.equal(codeOf(await declare({ total: 5, mark })), 'bad-request', JSON.stringify(mark))
    assert.deepEqual(writes, [])
    await declared(1_000_000, 'x'.repeat(40), '🟢'.repeat(40), 'c', 'd', 'e')
    await declared(1, 'ok ')
  })

  test('the CLI takes --mark repeated, spaces and all', async () => {
    let args: unknown
    const client = {
      request: async (m: { t: string; args?: unknown }) => {
        if (m.t === 'verb-list') return { verbs: [{ ns: 'agents', name: 'declare', help: '', input: declareVerb.input }] }
        args = m.args
        return { verb: { text: 'ok' } }
      },
      close: () => {},
    }
    const argv = ['declare', '--total', '21', '--mark', 'ok ', '--mark', 'not ok ', '--mark', '-- ', '--id', 'b1']
    assert.equal(await cmdVerb('agents', argv, { out: () => {}, err: () => {}, env: { TETHER_SLOT_ID: PANE }, connect: async () => client as never }), 0)
    assert.deepEqual(args, { total: 21, mark: ['ok ', 'not ok ', '-- '], id: 'b1' })
  })

  describe('through the door', () => {
    let door: ReturnType<typeof doorFor>
    let slotGone: () => void
    const disposables: { dispose(): void }[] = []
    after(() => { for (const d of disposables) d.dispose() })

    beforeEach(() => {
      for (const d of disposables.splice(0)) d.dispose()
      const none = { dispose: () => {} }
      const heard: ((ev: unknown) => void)[] = []
      slotGone = () => { known = false; for (const l of heard) l({ kind: 'removed', slot: { slotId: PANE } }) }
      door = doorFor('agents', (id) => deps.api.slots.get(id))
      const api = { ...deps.api, slots: { ...deps.api.slots, onState: () => none }, onSlot: (l: (ev: unknown) => void) => { heard.push(l); return none }, requests: { handle: () => none }, verbs: door.verbs }
      disposables.push(...registerVerbs(api as never, { store: deps.store, gate: {} as never }))
    })

    test('without proof it is refused and nothing is written', async () => {
      for (const key of [undefined, 'wrong', `key-${OWNER}`]) assert.equal(codeOf(await door.run(PANE, 'declare', { total: 5, mark: ['ok '] }, key)), 'not-proven')
      assert.deepEqual(writes, [])
    })

    test('a forgotten pane takes its declaration away, also one still being written', async () => {
      const call = (): Promise<VerbResult> => door.run(PANE, 'declare', { total: 5, mark: ['ok '] }, `key-${PANE}`)
      data(await call())
      assert.ok(existsSync(plan))
      const late = call()
      slotGone()
      await late
      for (let i = 0; i < 100 && existsSync(plan); i++) await new Promise((r) => setTimeout(r, 10))
      assert.deepEqual(readdirSync(join(home, 'slots')), [])
    })
  })
})
