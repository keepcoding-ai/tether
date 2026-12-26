// Why a background command is quiet (extensions/for-agents/daemon/work-silence.ts and its rules): when the clock lives, what it
// looks at, each verdict and the one word per silence. The disk, the processes, the timer and the hour are fakes; the disk
// answers late, as the real queue does.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { beforeEach, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { FileHolders, HolderProcess } from '../../src/daemon/ext-api.ts'
import type { SlotWorkItem } from '../../src/daemon/protocol.ts'
import {
  SETTLED_BEATS, SILENCE_BEAT_MS, SILENCE_COMMANDS, SILENCE_LANES, SILENCE_LOOKS, SILENCE_TRACKS_MAX, SilenceClock,
  type SilenceEdge, type SilencePorts, type SilenceState,
} from '../../extensions/for-agents/daemon/work-silence.ts'
import { FRESH, looked, looksLikePrompt, measured, STILL_LOOKS } from '../../extensions/for-agents/daemon/work-silence-rules.ts'

const HOME = process.platform === 'win32' ? 'C:\\t' : '/t'
const PANE = 'pane-1'
const T0 = Date.parse('2026-01-01T00:00:00.000Z')
const SECRET = 'zebra-crossing'
const outputOf = (id: string): string => join(HOME, 'tasks', `${id}.output`)
const turn = (): Promise<void> => new Promise((r) => { setImmediate(r) })
const proc = (pid: number, o: Partial<HolderProcess> = {}): HolderProcess =>
  ({ pid, name: 'node.exe', bornAt: new Date(T0 - 1000).toISOString(), cpuMs: 1000, writes: 100, ...o })

describe('for-agents: the clock of the silences', () => {
  let now: number
  let files: Map<string, { text: string; mtimeMs: number }>
  let held: Map<string, FileHolders>
  let queries: string[][]
  let tails: number[]
  let stats: string[]
  let flying: number, most: number
  let pending: { fn: () => void; ms: number }[]
  let slots: Map<string, { slotId: string; work?: SlotWorkItem[] }>
  let owned: Set<string>
  let edges: SilenceEdge[]
  let logs: string[]
  let states: (SilenceState | undefined)[]
  let clock: SilenceClock
  /** Runs while a query is in the air. */
  let during: (() => void) | undefined
  let queryFails: boolean

  const op = async <T>(answer: () => T): Promise<T> => {
    most = Math.max(most, ++flying)
    await turn()
    flying--
    return answer()
  }
  const fileOf = (p: string): { text: string; mtimeMs: number } => {
    const f = files.get(p)
    if (!f) throw Object.assign(new Error(`ENOENT: '${p}'`), { code: 'ENOENT' })
    return f
  }
  const item = (id: string, o: Partial<SlotWorkItem> = {}): SlotWorkItem =>
    ({ id, kind: 'command', title: id, since: new Date(T0).toISOString(), output: outputOf(id), ...o })
  const setWork = (slotId: string, ...work: SlotWorkItem[]): void => { const s = { slotId, work }; slots.set(slotId, s); clock.stateChanged(s) }
  const write = (id: string, text: string): void => { files.set(outputOf(id), { text, mtimeMs: now }) }
  const hold = (id: string, ...processes: HolderProcess[]): void => { held.set(outputOf(id), { processes }) }
  const state = (id = 'b1', slotId = PANE): SilenceState | undefined => { const s = clock.state(slotId, id); states.push(s); return s }
  const beat = async (times = 1): Promise<void> => {
    for (let i = 0; i < times; i++) {
      assert.equal(pending.length, 1, 'one timer, armed')
      assert.equal(pending[0]!.ms, SILENCE_BEAT_MS)
      now += SILENCE_BEAT_MS
      pending.shift()!.fn()
      for (let quiet = 0; quiet < 4;) { await turn(); quiet = flying === 0 ? quiet + 1 : 0 }
    }
  }
  /** One owned pane whose command `b1` wrote `text` now, held by one process. */
  const one = (text = `${SECRET}\n`): void => { write('b1', text); hold('b1', proc(1)); setWork(PANE, item('b1')) }

  beforeEach(() => {
    now = T0; files = new Map(); held = new Map(); queries = []; tails = []; stats = []; flying = 0; most = 0; pending = []
    slots = new Map(); owned = new Set([PANE]); edges = []; logs = []; states = []; during = undefined; queryFails = false
    // Only these functions exist: a call to anything else of the api would fail the test.
    const ports: SilencePorts = {
      io: {
        realpath: (p) => op(() => p),
        stat: (p) => { stats.push(p); return op(() => { const f = fileOf(p); return { size: f.text.length, mtimeMs: f.mtimeMs, isFile: true, isDirectory: false } }) },
        readTail: (p, max) => { tails.push(max); return op(() => { const { text } = fileOf(p); return { text: text.slice(-max), size: text.length, truncated: text.length > max } }) },
        holders: (paths) => {
          queries.push([...paths])
          during?.()
          return op(() => {
            if (queryFails) throw new Error(`${SECRET} of the query`)
            return paths.map((p) => held.get(p) ?? { processes: [] })
          })
        },
      },
      slots: { list: () => [...slots.values()] },
      hasOwner: (id) => owned.has(id),
      log: (m) => { logs.push(m) },
    }
    clock = new SilenceClock(ports, (e) => { edges.push(structuredClone(e)) }, {
      now: () => now,
      timers: { set: (fn, ms) => { const h = { fn, ms }; pending.push(h); return h }, clear: (h) => { pending = pending.filter((p) => p !== h) } },
    })
  })

  test('it is armed only while an owned pane has a command running', async () => {
    write('b1', 'x')
    owned.clear()
    setWork(PANE, item('b1'))
    assert.deepEqual([clock.armed, state()], [false, undefined], 'no owner')
    owned.add(PANE); clock.ownersChanged()
    assert.equal(clock.armed, true)
    setWork(PANE, item('b1', { end: { how: 'completed', at: new Date(now).toISOString() } }))
    assert.deepEqual([clock.armed, state()], [false, undefined], 'it ended')
    setWork(PANE, item('b2'))
    assert.equal(clock.armed, true)
    owned.clear(); clock.ownersChanged()
    assert.deepEqual([clock.armed, state('b2')], [false, undefined], 'the owner left')
    owned.add(PANE); clock.ownersChanged()
    clock.slotRemoved(PANE)
    assert.deepEqual([clock.armed, stats], [false, []])
    setWork(PANE, item('b3')); clock.dispose()
    assert.equal(clock.armed, false)
  })

  test('the next beat is armed only when the one before ended', async () => {
    one()
    now += SILENCE_BEAT_MS
    pending.shift()!.fn()
    setWork('pane-2'); setWork(PANE, item('b1'), item('b2'))
    assert.equal(clock.armed, false, 'still beating')
    for (let i = 0; i < 20; i++) await turn()
    assert.equal(pending.length, 1)
  })

  test('a command that grows is moving, and its processes are never looked at', async () => {
    one()
    for (let i = 0; i < 12; i++) { now += SILENCE_BEAT_MS - 1000; write('b1', 'x'.repeat(i + 2)); now -= SILENCE_BEAT_MS - 1000; await beat(); assert.equal(state()!.verdict, 'moving') }
    assert.deepEqual([queries, tails, edges], [[], [], []])
  })

  test('45 s are not enough: it must also pass twice the longest gap it has shown', async () => {
    one()
    // Two signs 170 s apart: nothing is looked at before 340 s of silence.
    now = T0 + 5000; write('b1', 'xx'); await beat() // seen at 65 s, quiet for 60 s: past 45 s, looked at
    assert.equal(queries.length, 1)
    await beat()
    now = T0 + 175_000; write('b1', 'xxx'); await beat() // at 235 s
    assert.equal(state()!.longestGapMs, 170_000)
    const before = queries.length
    await beat(4) // up to 475 s: 300 s of silence
    assert.deepEqual([queries.length, state()!.verdict], [before, 'gathering'])
    await beat()
    assert.equal(queries.length, before + 1)
  })

  test('exactly 45 s, and exactly twice the gap, are not yet past them', async () => {
    write('b1', 'x'); hold('b1', proc(1)); setWork(PANE, item('b1'))
    files.get(outputOf('b1'))!.mtimeMs = T0 + 15_000
    await beat()
    assert.deepEqual([state()!.verdict, queries.length], ['moving', 0])
    files.set(outputOf('b1'), { text: 'xx', mtimeMs: T0 + 75_000 }) // a gap of 60 s
    await beat() // 120 s
    await beat() // 180 s
    now = T0 + 135_000; await beat() // 195 s: 120 s of silence
    assert.equal(queries.length, 0)
    await beat()
    assert.equal(queries.length, 1)
  })

  test('all the quiet ones of a beat go in one query, of at most the files it takes, and who was left out goes first', async () => {
    const ids = Array.from({ length: SILENCE_LOOKS + 20 }, (_, i) => `c${i}`)
    for (const id of ids) { write(id, 'x'); hold(id, proc(1)) }
    setWork(PANE, ...ids.map((id) => item(id)))
    await beat()
    assert.deepEqual(queries.map((q) => q.length), [SILENCE_LOOKS])
    await beat()
    assert.deepEqual(queries.map((q) => q.length), [SILENCE_LOOKS, SILENCE_LOOKS])
    assert.equal(new Set(queries.flat()).size, ids.length)
    assert.deepEqual(queries[1]!.slice(0, 20), ids.slice(-20).map(outputOf))
    assert.ok(most <= SILENCE_LANES, `${most} at once`)
  })

  test('the ceilings: commands of a beat take turns, and those past the room enter when one leaves', async () => {
    const ids = Array.from({ length: SILENCE_TRACKS_MAX + 1 }, (_, i) => `c${i}`)
    const first = ids.slice(0, SILENCE_TRACKS_MAX)
    setWork(PANE, ...first.map((id) => item(id)))
    owned.add('pane-2'); setWork('pane-2', item(ids.at(-1)!))
    assert.equal(state(ids.at(-1), 'pane-2'), undefined)
    for (const id of ids) write(id, 'x')
    await beat()
    assert.equal(stats.length, SILENCE_COMMANDS)
    await beat(2)
    assert.equal(new Set(stats).size, SILENCE_TRACKS_MAX)
    assert.equal(logs.length, 1)
    setWork(PANE, ...first.slice(1).map((id) => item(id)))
    assert.ok(state(ids.at(-1), 'pane-2'))
  })

  test('quiet-working: silent, but its processes spent, wrote or changed', async () => {
    one()
    await beat()
    assert.equal(state()!.verdict, 'gathering', 'the first look is only the base')
    const steps: [string, HolderProcess[], boolean][] = [
      ['100 ms is not past the floor', [proc(1, { cpuMs: 1100 })], false],
      ['101 ms is', [proc(1, { cpuMs: 1201 })], true],
      ['5 writes are not', [proc(1, { cpuMs: 1201, writes: 105 })], false],
      ['6 are', [proc(1, { cpuMs: 1201, writes: 111 })], true],
      ['one came', [proc(1, { cpuMs: 1201, writes: 111 }), proc(2)], true],
      ['one left, and took its spending along', [proc(1, { cpuMs: 1201, writes: 111 })], true],
      ['the same pid, born again', [proc(1, { bornAt: new Date(T0 + 1).toISOString(), cpuMs: 0, writes: 0 })], true],
      ['a console host is nobody', [proc(1, { bornAt: new Date(T0 + 1).toISOString(), cpuMs: 0, writes: 0 }), proc(9, { name: 'conhost.exe', cpuMs: 9000 })], false],
    ]
    for (const [what, processes, advanced] of steps) {
      hold('b1', ...processes)
      await beat()
      const s = state()!
      assert.deepEqual([s.verdict, s.still, s.processes], [advanced ? 'quiet-working' : 'gathering', advanced ? 0 : 1, processes.filter((p) => p.name !== 'conhost.exe').length], what)
    }
    assert.deepEqual([state()!.cpuMs, state()!.writes, edges], [201, 11, []])
  })

  test('stopped at the sixth comparison and not at the fifth; told once, then looked at every fifth beat', async () => {
    one()
    await beat(1 + STILL_LOOKS - 1)
    assert.deepEqual([state()!.verdict, state()!.still, edges.length], ['gathering', 5, 0])
    await beat()
    const s = state()!
    assert.deepEqual([s.verdict, s.still, s.quietSince, s.lookedAt], ['stopped', 6, new Date(T0).toISOString(), new Date(now).toISOString()])
    assert.deepEqual(edges, [{ slotId: PANE, id: 'b1', state: s }])
    const [looks, sizes] = [queries.length, stats.length]
    await beat(SETTLED_BEATS - 1)
    assert.deepEqual([queries.length, stats.length], [looks, sizes + SETTLED_BEATS - 1])
    await beat()
    assert.deepEqual([queries.length, state()!.still], [looks + 1, 7])
    await beat(20)
    assert.equal(edges.length, 1)
  })

  test('the floor is per minute: what an idle process spends between looks far apart is no advance', async () => {
    one()
    await beat(1 + STILL_LOOKS)
    assert.equal(state()!.verdict, 'stopped')
    hold('b1', proc(1, { cpuMs: 1300, writes: 115 }))
    await beat(SETTLED_BEATS)
    assert.deepEqual([state()!.verdict, state()!.still, state()!.cpuMs, state()!.writes], ['stopped', 7, 300, 15])
    hold('b1', proc(1, { cpuMs: 1900, writes: 115 }))
    await beat(SETTLED_BEATS)
    assert.deepEqual([state()!.verdict, state()!.still, edges.length], ['quiet-working', 0, 1])
  })

  test('waiting-input: the last line asks and nothing advanced; while it advances it is working', async () => {
    one(`${SECRET}\nOverwrite the file? (y/N) `)
    await beat()
    assert.equal(state()!.verdict, 'gathering')
    hold('b1', proc(1, { cpuMs: 5000 }))
    await beat()
    assert.deepEqual([state()!.verdict, tails], ['quiet-working', []])
    await beat()
    assert.deepEqual([state()!.verdict, tails, edges.length], ['waiting-input', [1024], 1])
    await beat(12)
    assert.deepEqual([state()!.verdict, edges.length], ['waiting-input', 1])
  })

  test('one word per silence: not again after working quietly, again after moving and going quiet', async () => {
    one('Continue? ')
    await beat(2)
    assert.equal(edges.length, 1)
    hold('b1', proc(1, { cpuMs: 9000 }))
    await beat()
    assert.equal(state()!.verdict, 'quiet-working')
    await beat(12)
    assert.equal(edges.length, 1, 'the same silence')
    write('b1', 'going on\n')
    await beat()
    // The gap it has just shown is long, so the next silence takes longer to be looked at.
    assert.deepEqual([state()!.still, state()!.processes, state()!.cpuMs], [0, undefined, 0], 'the proofs of the old silence are gone')
    await beat(60)
    assert.deepEqual(edges.map((e) => e.state.verdict), ['waiting-input', 'stopped'])
  })

  test('from one kind to the other in the same silence nothing is told again', async () => {
    one()
    await beat(7)
    assert.equal(edges.length, 1)
    // The end of the output now reads as a request, with the same size and hour.
    files.get(outputOf('b1'))!.text = 'Continue?'.padEnd(SECRET.length + 1)
    await beat(5)
    assert.deepEqual([state()!.verdict, edges.length], ['waiting-input', 1])
  })

  test('unknown says why, and a look that failed neither counts nor erases', async () => {
    one()
    await beat(4)
    assert.equal(state()!.still, 3)
    const answers: [FileHolders, string][] = [
      [{ unread: 'failed' }, 'failed'], [{ unread: 'missing' }, 'missing'], [{ unread: 'unsupported' }, 'unsupported'],
      [{ processes: [] }, 'nobody'], [{ processes: [proc(9, { name: 'conhost.exe' })] }, 'nobody'],
    ]
    for (const [answer, why] of answers) {
      held.set(outputOf('b1'), answer)
      await beat()
      assert.deepEqual([state()!.verdict, state()!.why, state()!.still], ['unknown', why, 3])
    }
    hold('b1', proc(1))
    await beat()
    assert.deepEqual([state()!.verdict, state()!.why, state()!.still], ['gathering', undefined, 4])
    queryFails = true
    await beat()
    assert.deepEqual([state()!.why, state()!.still], ['failed', 4])
    queryFails = false
    const kept = files.get(outputOf('b1'))!
    files.delete(outputOf('b1'))
    await beat()
    assert.deepEqual([state()!.why, state()!.still], ['output', 4])
    files.set(outputOf('b1'), kept)
    await beat()
    assert.deepEqual([state()!.verdict, state()!.still, edges.length], ['gathering', 5, 0])
    await beat()
    assert.deepEqual([state()!.verdict, edges.length], ['stopped', 1])
  })

  test('an output that is not one of the agent is not touched', async () => {
    setWork(PANE, item('b1', { output: join(HOME, 'other.txt') }), item('b2', { output: undefined }))
    await beat(2)
    assert.deepEqual([state('b1')!.why, state('b2')!.why, stats, queries], ['output', 'output', [], []])
  })

  test('looking that keeps failing becomes seldom', async () => {
    one(); held.set(outputOf('b1'), { unread: 'failed' })
    await beat(STILL_LOOKS)
    assert.equal(queries.length, STILL_LOOKS)
    await beat(SETTLED_BEATS)
    assert.equal(queries.length, STILL_LOOKS + 1)
  })

  test('what ends, loses its owner, is replaced or grows during a query has its answer thrown away', async () => {
    const ends: [string, () => void, boolean][] = [
      ['ended', () => { setWork(PANE, item('b1', { end: { how: 'killed', at: new Date(now).toISOString() } })) }, false],
      ['pane gone', () => { slots.delete(PANE); clock.slotRemoved(PANE) }, false],
      ['owner gone', () => { owned.clear(); clock.ownersChanged() }, false],
      ['another command of the same id', () => { setWork(PANE, item('b1', { since: new Date(now).toISOString() })) }, true],
    ]
    for (const [what, act, stays] of ends) {
      owned.add(PANE); one()
      await beat(STILL_LOOKS)
      during = act
      await beat()
      during = undefined
      assert.deepEqual([state()?.still, edges.length, clock.armed], [stays ? 0 : undefined, 0, stays], what)
      setWork(PANE)
    }
    one()
    await beat(STILL_LOOKS)
    during = () => { write('b1', 'it moved once again\n') }
    await beat()
    during = undefined
    assert.deepEqual([state()!.still, edges.length], [5, 0], 'grew')
    await beat()
    assert.deepEqual([state()!.still, edges.length], [0, 0])
  })

  test('nothing the output says leaves the module', async () => {
    one(`${SECRET}\n${SECRET} overwrite? (y/n)`)
    queryFails = true; await beat(); queryFails = false
    await beat(9)
    write('b1', `${SECRET}\n`)
    await beat(60)
    states.push(state())
    assert.equal(edges.length, 2)
    const said = JSON.stringify([states, edges, logs])
    assert.ok(!said.includes(SECRET) && !said.includes('overwrite') && !said.includes('tasks'), said)
  })

  test('a listener that fails does not stop the clock', async () => {
    const broken = new SilenceClock((clock as unknown as { ports: SilencePorts }).ports, () => { throw new Error(SECRET) }, {
      now: () => now, timers: { set: (fn, ms) => { const h = { fn, ms }; pending.push(h); return h }, clear: () => {} },
    })
    write('b1', 'Continue?'); hold('b1', proc(1))
    broken.stateChanged({ slotId: PANE, work: [item('b1')] })
    await beat(3)
    assert.deepEqual([broken.state(PANE, 'b1')!.verdict, logs], ['waiting-input', ['silêncio: quem ouve falhou (Error)']])
  })
})

test('the last line of an output that asks for something', () => {
  for (const yes of ['Go on? (y/n)', 'a\nProceed [Y/n] ', 'Are you sure you want this? \n', 'Press any key', 'press ENTER to go on', 'Do you agree?\u001b[0m ', '10%\rOverwrite?', 'Host (yes/no)',
    'Overwrite? [y/N]', 'Proceed? (y/n) [n]: ', 'Continue? (yes) > ', 'Go (y/n)?', 'Continue?:', 'Press any key to continue . . .']) assert.equal(looksLikePrompt(yes), true, yes)
  for (const no of ['', '\n', 'Continue? yes\nok 3', 'ok 12 - does it work?', 'Would you believe', '(y/n)\nrunning',
    'Continue? yes', '(y/n) y', 'Go on? [Y/n] n', 'Host (yes/no) yes', 'Overwrite? [y/N] y', 'Proceed? (y/n) [n]: n']) assert.equal(looksLikePrompt(no), false, no)
})

test('a file kept open that grew under the same hour gave its sign now, and an hour ahead is not in the future', () => {
  const a = measured(FRESH, 1, T0, T0 + 10)
  const b = measured(a, 2, T0, T0 + 5000)
  assert.deepEqual([b.quietMs, b.longestGapMs], [0, 5000])
  assert.equal(measured(FRESH, 1, T0 + 9000, T0).quietMs, 0)
})

test('one that is new to the output but was born before the last look does not add what it had spent', () => {
  let s = looked(measured(FRESH, 1, T0, T0), { processes: [proc(1)] }, T0 + 60_000)
  s = looked(s, { processes: [proc(1), proc(2, { cpuMs: 7000 }), proc(3, { cpuMs: 40, writes: 2, bornAt: new Date(T0 + 61_000).toISOString() })] }, T0 + 120_000)
  assert.deepEqual([s.advanced, s.cpuMs, s.writes], [true, 40, 2])
})

test('nothing in reach of the two files can stop, kill, interrupt or write', () => {
  const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
  const dir = 'extensions/for-agents/daemon'
  const seen = new Set<string>()
  const visit = (file: string): void => {
    if (seen.has(file)) return
    seen.add(file)
    const text = readFileSync(join(root, file), 'utf8')
    assert.doesNotMatch(text, /\bimport\(|\brequire\(/, file)
    for (const [, type, from] of text.matchAll(/^(?:import|export)\s+(type\s)?(?:[^'"\n;]|\n)*?from\s+['"]([^'"]+)['"]/gm)) {
      if (type) continue // erased
      assert.ok(from!.startsWith('.'), `${file} imports ${from}`)
      visit(relative(root, resolve(root, dirname(file), from!)).replaceAll('\\', '/'))
    }
    assert.doesNotMatch(text, /^import\s+['"]/m, file)
  }
  visit(`${dir}/work-silence.ts`)
  assert.deepEqual([...seen].sort(), [
    `${dir}/verbs/work-output.ts`, `${dir}/work-silence-rules.ts`, `${dir}/work-silence.ts`, 'src/core/faults-redact.ts', 'src/core/redact-args.ts',
  ])
  for (const file of [`${dir}/work-silence.ts`, `${dir}/work-silence-rules.ts`]) {
    const code = readFileSync(join(root, file), 'utf8').replace(/^\s*(?:\/\/|\/\*\*|\*).*$/gm, '')
    assert.doesNotMatch(code, /\bprocess\s*[.[]|globalThis|TetherDaemon|\.(?:kill|interrupt|suspend|close|write\w*|rm|rename|appendText)\s*\(/, file)
    // The ports are asked for nothing but these.
    for (const [, used] of code.matchAll(/this\.ports\.(\w+(?:\.\w+)?)/g)) {
      assert.ok(['io', 'io.realpath', 'io.stat', 'io.readTail', 'io.holders', 'slots.list', 'hasOwner', 'log'].includes(used!), `${file}: ${used}`)
    }
  }
})
