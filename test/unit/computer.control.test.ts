// The control of the computer use (M7-D1) over a FAKE executor: nothing touches the screen, the mouse or the keyboard.
// The person's switch and the refusals by kind of tool; the person's hands from the instant the fake executor reports; the
// turn of the cursor between two slots (wait, then refusal) and the batch that holds it; the journal (log with cap and
// rotation, thumbnails with caps); the events and the requests the app uses.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ComputerControl, GATED_TOOLS, REFUSAL_PAUSED, REFUSAL_PERSON, refusalTurn, TURN_HOLD_MS, TURN_WAIT_MS, type ComputerLastAction, type ComputerState,
} from '../../extensions/computer/control.ts'
import { EVENT_ACTION, EVENT_STATE, REQUEST_EXPORT, REQUEST_LOG, REQUEST_PAUSE, REQUEST_RESUME, REQUEST_SET_SERVE, REQUEST_SHOT, REQUEST_STATUS, REQUEST_STOP_TURN, wireControl } from '../../extensions/computer/daemon.ts'
import type { DisplaysResult, ScreenshotArgs, ScreenshotResult } from '../../extensions/computer/executor-protocol.ts'
import { ShotRegistry } from '../../extensions/computer/geometry.ts'
import { briefArgs, ComputerJournal, EXPORT_KEEP, exportDirOf, logFileOf, rotatedLogOf, shotDirOf, THUMB_SIDE, type LogPage } from '../../extensions/computer/journal.ts'
import { ComputerMcp, type ComputerExecutor, type ToolResult } from '../../extensions/computer/server.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

const DISPLAYS: DisplaysResult = {
  monitors: [{ index: 0, primary: true, x: 0, y: 0, w: 1920, h: 1080, workArea: { x: 0, y: 0, w: 1920, h: 1040 }, dpi: 96, scale: 1, logicalW: 1920, logicalH: 1080 }],
  virtual: { x: 0, y: 0, w: 1920, h: 1080 },
  dpiAwareness: 'PerMonitorV2',
}

/** A tiny JPEG-ish payload: the journal stores the bytes as given. */
const THUMB = Buffer.from('thumbnail-bytes').toString('base64')

class FakeExecutor implements ComputerExecutor {
  readonly calls: string[] = []
  readonly shots: ScreenshotArgs[] = []
  private readonly reg = new ShotRegistry()
  /** What `input` answers: the person's last physical input, as the executor's hooks report it. */
  idleMs: number | null = null
  /** When set, `click` waits for it (to look at the control while an action is in flight). */
  gate: Promise<void> | undefined

  call = (async (op: string, args: Record<string, unknown>) => {
    this.calls.push(op)
    if (op === 'input') return { hook: 'on', idleMs: this.idleMs }
    if (op === 'displays') return DISPLAYS
    if (op === 'cursor') return { x: 1, y: 2 }
    if (op === 'click') { if (this.gate) await this.gate; return { x: args.x, y: args.y, cursor: { x: args.x, y: args.y } } }
    if (op === 'type') return { chars: String(args.text).length }
    if (op === 'act') return { action: 'invoke', state: null }
    if (op === 'windows') return { windows: [], count: 0 }
    if (op === 'elements') return { root: { id: 'e1', name: 'w', role: 'Window', enabled: true, offscreen: false, patterns: [] }, window: 7, count: 1, truncated: false }
    if (op === 'find') return { found: true, window: 7, checked: 1, element: { id: 'e2', name: 'OK', role: 'Button', enabled: true, offscreen: false, patterns: ['Invoke'] } }
    if (op === 'open') return { started: true, pid: 9, process: 'notepad', exited: false, exitCode: null, windows: [] }
    if (op === 'clipboard') return args.mode === 'read' ? { text: 'hi', formats: ['Text'] } : { written: 2 }
    if (op === 'focus') return { foreground: true, returned: true, attached: false }
    return {}
  }) as ComputerExecutor['call']

  screenshot = async (args: ScreenshotArgs = {}): Promise<ScreenshotResult & { shotId: string }> => {
    this.shots.push(args)
    const g = { origin: { x: 0, y: 0 }, srcWidth: 1920, srcHeight: 1080, width: 1920, height: 1080 }
    const shotId = this.reg.add(g)
    return {
      format: 'jpeg', mime: 'image/jpeg', width: 1920, height: 1080, srcWidth: 1920, srcHeight: 1080, scale: 1, origin: g.origin, source: 'screen', pwOk: true,
      ref: 1, bytes: 3, captureMs: 1, totalMs: 1, base64: 'QUJD', shotId, ...(args.thumb ? { thumb: THUMB } : {}),
    }
  }

  toScreen = (shotId: string, x: number, y: number) => this.reg.toScreen(shotId, x, y)
  geometryOf = (shotId: string) => this.reg.get(shotId)
}

/** A clock the test moves; the sleeps move it too (a wait never blocks the test). */
function clock(start = 1_000_000) {
  const c = { t: start, slept: [] as number[] }
  return { c, now: () => c.t, sleep: async (ms: number) => { c.slept.push(ms); c.t += ms } }
}

function setup(o: { journal?: ComputerJournal } = {}) {
  const k = clock()
  const ex = new FakeExecutor()
  const names: Record<string, string> = { A: 'agente A', B: 'agente B' }
  const control = new ComputerControl({ now: k.now, sleep: k.sleep, nameOf: id => names[id] })
  const mcp = new ComputerMcp({ executor: () => ex, now: k.now, sleep: k.sleep, control, ...(o.journal ? { journal: o.journal } : {}) })
  return { k, ex, control, mcp }
}

const textOf = (r: ToolResult): string => String(r.content.find(c => c.type === 'text')?.text ?? '')

/** One call of every tool with valid arguments. */
const CALLS: Array<[string, Record<string, unknown>]> = [
  ['ComputerScreenshot', {}], ['ComputerZoom', { region: { x: 0, y: 0, w: 10, h: 10 } }], ['ComputerDisplays', {}], ['ComputerCursor', {}],
  ['ComputerClick', { x: 5, y: 5 }], ['ComputerMove', { x: 5, y: 5 }], ['ComputerDrag', { path: [{ x: 1, y: 1 }, { x: 2, y: 2 }] }],
  ['ComputerMouseDown', {}], ['ComputerMouseUp', {}], ['ComputerScroll', { dy: 1 }], ['ComputerType', { text: 'oi' }], ['ComputerKey', { keys: 'enter' }],
  ['ComputerWait', { seconds: 0 }], ['ComputerWait', { name: 'OK' }], ['ComputerElements', {}], ['ComputerAct', { id: 'e2', do: 'invoke' }],
  ['ComputerWindows', {}], ['ComputerFocus', { window: 7 }], ['ComputerOpen', { target: 'notepad', waitSeconds: 0 }],
  ['ComputerClipboard', { mode: 'read' }], ['ComputerClipboard', { mode: 'write', text: 'oi' }],
]

describe('computer control: the switch', () => {
  test('agent by default; paused refuses the mouse, keyboard, focus and open tools only; resume lets them through again', async () => {
    const t = setup()
    assert.equal(t.control.state().control, 'agent')
    assert.deepEqual([...GATED_TOOLS].sort(), ['ComputerClick', 'ComputerDrag', 'ComputerFocus', 'ComputerKey', 'ComputerMouseDown', 'ComputerMouseUp', 'ComputerMove', 'ComputerOpen', 'ComputerScroll', 'ComputerType'])
    for (const [name, args] of CALLS) assert.ok(!(await t.mcp.call('A', name, args)).isError, `${name} before the pause`)
    assert.equal(t.control.pause(), true)
    assert.equal(t.control.pause(), false)
    assert.equal(t.control.state().control, 'paused')
    for (const [name, args] of CALLS) {
      const r = await t.mcp.call('A', name, args)
      if (GATED_TOOLS.has(name)) {
        assert.equal(r.isError, true, `${name} refused while paused`)
        assert.equal(textOf(r), REFUSAL_PAUSED)
      } else assert.ok(!r.isError, `${name} goes on while paused: ${textOf(r)}`)
    }
    assert.equal(t.control.lastOf('A')?.refused, undefined, 'the last call (a clipboard write) was not refused')
    await t.mcp.call('A', 'ComputerType', { text: 'x' })
    assert.equal(t.control.lastOf('A')?.refused, 'paused')
    t.control.resume()
    t.k.c.t += TURN_HOLD_MS
    assert.ok(!(await t.mcp.call('A', 'ComputerClick', { x: 1, y: 1 })).isError)
  })

  test('a paused executor is never asked: the refusal comes before any executor call', async () => {
    const t = setup()
    t.control.pause()
    await t.mcp.call('A', 'ComputerClick', { x: 1, y: 1 })
    assert.deepEqual(t.ex.calls, [])
  })

  test('a batch with mouse actions is refused as a whole while paused; a batch of reads goes on', async () => {
    const t = setup()
    t.control.pause()
    const r = await t.mcp.call('A', 'ComputerBatch', { actions: [{ action: 'cursor' }, { action: 'click', x: 1, y: 1 }] })
    assert.equal(r.isError, true)
    assert.equal(textOf(r), REFUSAL_PAUSED)
    const reads = await t.mcp.call('A', 'ComputerBatch', { actions: [{ action: 'cursor' }, { action: 'act', id: 'e2', do: 'invoke' }] })
    assert.ok(!reads.isError, textOf(reads))
  })
})

describe('computer control: the person at the computer', () => {
  test('a physical input less than 2 s old refuses mouse and keyboard; older, none seen or no hook lets them through', async () => {
    const t = setup()
    t.ex.idleMs = 500
    const r = await t.mcp.call('A', 'ComputerClick', { x: 1, y: 1 })
    assert.equal(r.isError, true)
    assert.equal(textOf(r), REFUSAL_PERSON)
    assert.ok(!t.ex.calls.includes('click'), 'the click never reached the executor')
    assert.equal(t.control.state().person.active, true)
    assert.equal(t.control.state().person.hook, 'on')
    assert.equal(t.control.lastOf('A')?.refused, 'person')
    // ComputerAct (by element, no cursor) and reads go on while the person is active.
    assert.ok(!(await t.mcp.call('A', 'ComputerAct', { id: 'e2', do: 'invoke' })).isError)
    assert.ok(!(await t.mcp.call('A', 'ComputerScreenshot', {})).isError)
    t.ex.idleMs = 2500
    assert.ok(!(await t.mcp.call('A', 'ComputerType', { text: 'oi' })).isError)
    t.ex.idleMs = null
    t.k.c.t += 10_000
    assert.ok(!(await t.mcp.call('A', 'ComputerKey', { keys: 'enter' })).isError)
  })

  test('the person active inside a batch stops it at that action', async () => {
    const t = setup()
    t.ex.idleMs = 100
    const r = await t.mcp.call('A', 'ComputerBatch', { actions: [{ action: 'cursor' }, { action: 'click', x: 1, y: 1 }, { action: 'type', text: 'x' }] })
    assert.equal(r.isError, true)
    const s = JSON.parse(textOf(r)) as { done: unknown[]; failed: { index: number; error: string }; notRun: unknown[] }
    assert.equal(s.done.length, 1)
    assert.deepEqual([s.failed.index, s.failed.error], [1, REFUSAL_PERSON])
    assert.equal(s.notRun.length, 1)
    assert.equal(t.control.lastOf('A')?.refused, 'person')
  })
})

describe('computer control: the turn of the cursor', () => {
  test('a slot holds the turn 3 s after its action; another slot waits for it and then acts', async () => {
    const t = setup()
    assert.ok(!(await t.mcp.call('A', 'ComputerClick', { x: 1, y: 1 })).isError)
    assert.deepEqual(t.control.state().turn, { slotId: 'A', name: 'agente A', since: t.k.c.t, until: t.k.c.t + TURN_HOLD_MS })
    t.k.c.t += 1000
    const before = t.k.c.t
    const r = await t.mcp.call('B', 'ComputerClick', { x: 2, y: 2 })
    assert.ok(!r.isError, textOf(r))
    assert.equal(t.k.c.t, before + 2000, 'B waited for the 2 s left of A\'s turn')
    assert.equal(t.control.state().turn?.slotId, 'B')
    // Reads of A never wait for B's turn.
    const sleptBefore = t.k.c.slept.length
    assert.ok(!(await t.mcp.call('A', 'ComputerScreenshot', {})).isError)
    assert.equal(t.k.c.slept.length, sleptBefore)
  })

  test('a slot whose turn is held beyond the wait is refused with the holder\'s name after 10 s', async () => {
    const t = setup()
    await t.control.beginBatch('A')
    const start = t.k.c.t
    const r = await t.mcp.call('B', 'ComputerType', { text: 'x' })
    assert.equal(r.isError, true)
    assert.equal(textOf(r), refusalTurn('agente A'))
    assert.equal(t.k.c.t - start, TURN_WAIT_MS)
    assert.equal(t.control.lastOf('B')?.refused, 'turn')
    t.control.endBatch('A')
    t.k.c.t += TURN_HOLD_MS
    assert.ok(!(await t.mcp.call('B', 'ComputerType', { text: 'x' })).isError)
  })

  test('the batch holds the turn from its start to its end (until null meanwhile); a waiter wakes when it ends', async () => {
    // A sleep only the test releases: the waiter wakes either on it or on a change of the control.
    let now = 5_000_000
    const sleeps: Array<{ ms: number; wake: () => void }> = []
    const sleep = (ms: number) => new Promise<void>(r => { sleeps.push({ ms, wake: r }) })
    const tick = () => new Promise(r => setImmediate(r))
    const ex = new FakeExecutor()
    const control = new ComputerControl({ now: () => now, sleep, nameOf: id => `agente ${id}` })
    const mcp = new ComputerMcp({ executor: () => ex, now: () => now, sleep: async () => undefined, control })
    let open!: () => void
    ex.gate = new Promise<void>(r => { open = r })
    const batch = mcp.call('A', 'ComputerBatch', { actions: [{ action: 'click', x: 1, y: 1 }, { action: 'wait', seconds: 0 }, { action: 'click', x: 2, y: 2 }] })
    await tick()
    assert.deepEqual(control.state().turn, { slotId: 'A', name: 'agente A', since: now, until: null })
    const b = mcp.call('B', 'ComputerClick', { x: 3, y: 3 })
    await tick()
    assert.equal(sleeps.length, 1)
    assert.equal(sleeps[0]!.ms, TURN_WAIT_MS, 'while a batch holds, the waiter sleeps to its deadline')
    now += 4000
    ex.gate = undefined
    open()
    const r = await batch
    assert.ok(!r.isError, textOf(r))
    assert.deepEqual(control.state().turn?.until, now + TURN_HOLD_MS, 'the batch ended: the hold runs 3 s from its end')
    await tick()
    // B woke on the batch's end, found A's 3 s hold and sleeps on it (within its own deadline).
    assert.equal(sleeps.length, 2)
    assert.equal(sleeps[1]!.ms, TURN_HOLD_MS)
    now += TURN_HOLD_MS
    sleeps[1]!.wake()
    const rb = await b
    assert.ok(!rb.isError, textOf(rb))
    assert.equal(control.state().turn?.slotId, 'B')
  })

  test('forgetting a slot frees its turn and its last action', async () => {
    const t = setup()
    await t.mcp.call('A', 'ComputerClick', { x: 1, y: 1 })
    t.control.forget('A')
    assert.equal(t.control.state().turn, null)
    assert.equal(t.control.lastOf('A'), undefined)
  })
})

describe('computer journal', () => {
  const homes: string[] = []
  after(async () => { for (const h of homes) await removeHome(h) })
  const home = (): string => { const h = tempHome(); homes.push(h); return h }

  test('briefArgs cuts long text and keeps its length', () => {
    const long = 'x'.repeat(500)
    const b = briefArgs({ text: long, keys: 'enter', path: [{ x: 1, y: 2 }] }) as Record<string, unknown>
    assert.match(String(b.text), /^x{80}… \(500 chars\)$/)
    assert.equal(b.keys, 'enter')
    assert.deepEqual(b.path, [{ x: 1, y: 2 }])
  })

  test('each call is a line of the slot\'s log; the captures leave a thumbnail; pages come most recent first', async () => {
    const h = home()
    const journal = new ComputerJournal({ home: h, io: fsIo })
    const t = setup({ journal })
    await t.mcp.call('A', 'ComputerScreenshot', {})
    assert.equal(t.ex.shots[0]!.thumb, THUMB_SIDE, 'the executor is asked for a thumbnail')
    await t.mcp.call('A', 'ComputerType', { text: 'y'.repeat(300) })
    t.control.pause()
    await t.mcp.call('A', 'ComputerClick', { x: 1, y: 1 })
    await journal.flush()
    const lines = readFileSync(logFileOf(h, 'A'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>)
    assert.deepEqual(lines.map(l => l.tool), ['ComputerScreenshot', 'ComputerType', 'ComputerClick'])
    assert.equal(lines[0]!.ok, true)
    assert.equal((lines[0]!.shots as string[]).length, 1)
    assert.match(String((lines[1]!.args as { text: string }).text), /\(300 chars\)$/)
    assert.deepEqual([lines[2]!.ok, lines[2]!.refused, lines[2]!.control], [false, 'paused', 'paused'])
    for (const l of lines) assert.equal(typeof l.ms, 'number')
    const shot = (lines[0]!.shots as string[])[0]!
    assert.equal(readFileSync(join(shotDirOf(h, 'A'), shot), 'utf8'), 'thumbnail-bytes')
    assert.equal(await journal.shot('A', shot), THUMB)
    assert.equal(await journal.shot('A', '../x.jpg'), undefined)
    const p1 = await journal.read('A', { limit: 2 })
    assert.deepEqual(p1.entries.map(e => e.tool), ['ComputerClick', 'ComputerType'])
    assert.deepEqual([p1.total, p1.next], [3, 2])
    const p2 = await journal.read('A', { offset: p1.next!, limit: 2 })
    assert.deepEqual(p2.entries.map(e => e.tool), ['ComputerScreenshot'])
    assert.equal(p2.next, undefined)
  })

  test('the log rotates past its cap: at most two files per slot, the newest lines kept', async () => {
    const h = home()
    const journal = new ComputerJournal({ home: h, io: fsIo, logMaxBytes: 600 })
    for (let i = 0; i < 30; i++) journal.record('A', { at: 1000 + i, tool: 'ComputerKey', args: { keys: `k${i}` }, ok: true, result: '{}', ms: 1, control: 'agent' })
    await journal.flush()
    assert.ok(existsSync(rotatedLogOf(h, 'A')))
    assert.ok(readFileSync(logFileOf(h, 'A')).length <= 600)
    assert.ok(readFileSync(rotatedLogOf(h, 'A')).length <= 600)
    const page = await journal.read('A', { limit: 200 })
    assert.equal((page.entries[0]!.args as { keys: string }).keys, 'k29')
    assert.ok(page.total < 30, 'the oldest lines went with the rotation')
    // A new journal (a daemon restart) learns the size from the disk and keeps rotating.
    const again = new ComputerJournal({ home: h, io: fsIo, logMaxBytes: 600 })
    for (let i = 30; i < 40; i++) again.record('A', { at: 1000 + i, tool: 'ComputerKey', args: { keys: `k${i}` }, ok: true, result: '{}', ms: 1, control: 'agent' })
    await again.flush()
    assert.ok(readFileSync(logFileOf(h, 'A')).length <= 600)
  })

  test('thumbnails have a cap per slot and in total: the oldest go first', async () => {
    const h = home()
    const big = Buffer.alloc(100, 1).toString('base64')
    const journal = new ComputerJournal({ home: h, io: fsIo, slotShotBytes: 350, totalShotBytes: 500 })
    for (let i = 0; i < 5; i++) journal.record('A', { at: 2000 + i, tool: 'ComputerScreenshot', args: {}, ok: true, result: '', ms: 1, control: 'agent' }, [big])
    await journal.flush()
    assert.equal(readdirSync(shotDirOf(h, 'A')).length, 3, 'slot cap 350 keeps 3 of 100 bytes')
    for (let i = 0; i < 3; i++) journal.record('B', { at: 3000 + i, tool: 'ComputerScreenshot', args: {}, ok: true, result: '', ms: 1, control: 'agent' }, [big])
    await journal.flush()
    const a = readdirSync(shotDirOf(h, 'A')), b = readdirSync(shotDirOf(h, 'B'))
    assert.equal(a.length + b.length, 5, 'total cap 500 keeps 5')
    assert.equal(b.length, 3, 'the oldest (A\'s) went first')
    // A restart counts what is on disk.
    const again = new ComputerJournal({ home: h, io: fsIo, slotShotBytes: 350, totalShotBytes: 500 })
    again.record('B', { at: 4000, tool: 'ComputerScreenshot', args: {}, ok: true, result: '', ms: 1, control: 'agent' }, [big])
    await again.flush()
    assert.equal(readdirSync(shotDirOf(h, 'A')).length + readdirSync(shotDirOf(h, 'B')).length, 5)
  })
})

describe('computer control: events and requests for the app', () => {
  test('state and action events; status, pause, resume, log and shot requests', async () => {
    const h = tempHome()
    try {
      const emitted: Array<[string, unknown]> = []
      const handlers = new Map<string, (args: unknown, ctx: { client: string | undefined }) => unknown>()
      const api = {
        events: { emit: (name: string, payload?: unknown) => { emitted.push([name, payload]) } },
        requests: { handle: (name: string, fn: (args: unknown, ctx: { client: string | undefined }) => unknown) => { handlers.set(name, fn); return { dispose: () => handlers.delete(name) } } },
      }
      const journal = new ComputerJournal({ home: h, io: fsIo })
      const t = setup({ journal })
      const subs = wireControl(api as never, t.control, journal)
      assert.deepEqual([...handlers.keys()].sort(), [REQUEST_EXPORT, REQUEST_LOG, REQUEST_PAUSE, REQUEST_RESUME, REQUEST_SET_SERVE, REQUEST_SHOT, REQUEST_STATUS, REQUEST_STOP_TURN].sort())
      const ask = (name: string, args?: unknown) => handlers.get(name)!(args, { client: 'app' })

      await t.mcp.call('A', 'ComputerClick', { x: 1, y: 1 })
      const states = emitted.filter(e => e[0] === EVENT_STATE).map(e => e[1] as ComputerState)
      assert.ok(states.some(s => s.turn?.slotId === 'A'), 'the turn taken is published')
      const action = emitted.find(e => e[0] === EVENT_ACTION)![1] as ComputerLastAction
      assert.deepEqual([action.slotId, action.name, action.tool, action.ok], ['A', 'agente A', 'ComputerClick', true])

      const paused = await ask(REQUEST_PAUSE) as ComputerState
      assert.equal(paused.control, 'paused')
      assert.equal(typeof paused.pausedAt, 'number')
      assert.equal((emitted.at(-1)![1] as ComputerState).control, 'paused')
      await t.mcp.call('B', 'ComputerKey', { keys: 'a' })
      const status = await ask(REQUEST_STATUS) as { control: string; last: ComputerLastAction[] }
      assert.equal(status.control, 'paused')
      assert.deepEqual(status.last.map(l => [l.slotId, l.refused ?? null]), [['B', 'paused'], ['A', null]])
      assert.equal(((await ask(REQUEST_RESUME)) as ComputerState).control, 'agent')

      await t.mcp.call('A', 'ComputerScreenshot', {})
      const page = await ask(REQUEST_LOG, { slotId: 'A', limit: 1 }) as LogPage
      assert.equal(page.entries[0]!.tool, 'ComputerScreenshot')
      assert.equal(page.next, 1)
      const shot = await ask(REQUEST_SHOT, { slotId: 'A', name: page.entries[0]!.shots![0] }) as { mime: string; base64: string }
      assert.deepEqual(shot, { mime: 'image/jpeg', base64: THUMB })
      assert.equal(await ask(REQUEST_SHOT, { slotId: 'A', name: 'nope.jpg' }), null)
      await assert.rejects(async () => ask(REQUEST_LOG, {}), /slotId/)
      for (const s of subs) s.dispose()
    } finally { await removeHome(h) }
  })
})

describe('computer control: stopTurn and the origin of the pause', () => {
  function wired() {
    const handlers = new Map<string, (args: unknown, ctx: { client: string | undefined }) => unknown>()
    const logs: string[] = []
    const api = {
      events: { emit: () => {} },
      requests: { handle: (name: string, fn: (args: unknown, ctx: { client: string | undefined }) => unknown) => { handlers.set(name, fn); return { dispose: () => handlers.delete(name) } } },
      log: (m: string) => { logs.push(m) },
    }
    const closed: Array<[string, string[]]> = []
    const sessions = {
      current: (slotId: string) => (slotId === 'A' ? 'sess-A' : undefined),
      closeByPerson: (slotId: string, ids: string[]) => { closed.push([slotId, ids]); return { closed: ids.length, live: ids.length > 0 } },
    }
    const t = setup()
    wireControl(api as never, t.control, {} as never, sessions as never)
    return { t, logs, closed, ask: (name: string, args?: unknown) => handlers.get(name)!(args, { client: 'app' }) }
  }

  test('stopTurn with A holding the turn: the session closed, the turn back, A marked, control still "agent", B passes', async () => {
    const w = wired()
    await w.t.mcp.call('A', 'ComputerClick', { x: 1, y: 1 })
    assert.equal(w.t.control.state().turn?.slotId, 'A')
    const s = await w.ask(REQUEST_STOP_TURN) as ComputerState
    assert.equal(s.control, 'agent')
    assert.equal(s.turn, null)
    assert.deepEqual(w.closed, [['A', ['sess-A']]])
    assert.equal(w.t.control.isRefused('A'), true)
    assert.equal(w.t.control.isRefused('B'), false)
    assert.ok(!(await w.t.mcp.call('B', 'ComputerClick', { x: 1, y: 1 })).isError)
  })

  test('stopTurn {slotId} after A\'s turn lapsed: A\'s session closed and A marked, control still "agent"', async () => {
    const w = wired()
    await w.t.mcp.call('A', 'ComputerClick', { x: 1, y: 1 })
    w.t.k.c.t += TURN_HOLD_MS + 1
    assert.equal(w.t.control.state().turn, null)
    const s = await w.ask(REQUEST_STOP_TURN, { slotId: 'A' }) as ComputerState
    assert.equal(s.control, 'agent')
    assert.deepEqual(w.closed, [['A', ['sess-A']]])
    assert.equal(w.t.control.isRefused('A'), true)
  })

  test('stopTurn {slotId: A} while B holds the turn: A stops, B keeps the turn and is untouched', async () => {
    const w = wired()
    await w.t.mcp.call('A', 'ComputerClick', { x: 1, y: 1 })
    w.t.k.c.t += TURN_HOLD_MS + 1
    await w.t.mcp.call('B', 'ComputerClick', { x: 1, y: 1 })
    assert.equal(w.t.control.state().turn?.slotId, 'B')
    const s = await w.ask(REQUEST_STOP_TURN, { slotId: 'A' }) as ComputerState
    assert.equal(s.turn?.slotId, 'B')
    assert.deepEqual(w.closed, [['A', ['sess-A']]])
    assert.equal(w.t.control.isRefused('A'), true)
    assert.equal(w.t.control.isRefused('B'), false)
  })

  test('stopTurn with an empty or invalid slotId falls back to the current holder', async () => {
    const w = wired()
    await w.t.mcp.call('A', 'ComputerClick', { x: 1, y: 1 })
    const s = await w.ask(REQUEST_STOP_TURN, { slotId: 7 }) as ComputerState
    assert.equal(s.turn, null)
    assert.deepEqual(w.closed, [['A', ['sess-A']]])
    assert.equal(w.t.control.isRefused('A'), true)
  })

  test('stopTurn with nobody holding the turn changes nothing', async () => {
    const w = wired()
    const s = await w.ask(REQUEST_STOP_TURN) as ComputerState
    assert.equal(s.turn, null)
    assert.deepEqual(w.closed, [])
    assert.equal(w.t.control.isRefused('A'), false)
  })

  test('pause by request still refuses A and B, and logs where it came from', async () => {
    const w = wired()
    await w.ask(REQUEST_PAUSE, { via: 'shortcut' })
    assert.equal(w.t.control.state().control, 'paused')
    for (const id of ['A', 'B']) {
      const r = await w.t.mcp.call(id, 'ComputerClick', { x: 1, y: 1 })
      assert.equal(r.isError, true)
      assert.match(textOf(r), /paused/)
    }
    assert.ok(w.logs.some(l => /atalho/.test(l)), w.logs.join('|'))
    const w2 = wired()
    await w2.ask(REQUEST_PAUSE, { via: 'bogus' })
    assert.ok(w2.logs.some(l => /origem desconhecida/.test(l)), w2.logs.join('|'))
  })
})

describe('computer control: ComputerControl, ComputerLog and the export', () => {
  const data = (r: ToolResult): Record<string, any> => JSON.parse(textOf(r))

  test('ComputerControl: status, pause and resume by an agent, with who did it, recorded in its log', async () => {
    const h = tempHome()
    try {
      const journal = new ComputerJournal({ home: h, io: fsIo })
      const t = setup({ journal })
      const s0 = data(await t.mcp.call('A', 'ComputerControl', { action: 'status' }))
      assert.deepEqual([s0.control, s0.personActive, s0.turn], ['agent', false, null])
      const p = data(await t.mcp.call('A', 'ComputerControl', { action: 'pause' }))
      assert.deepEqual([p.changed, p.control, p.pausedBy], [true, 'paused', { kind: 'agent', name: 'agente A', you: true }])
      assert.equal(t.control.state().pausedBy?.kind, 'agent')
      const seenByB = data(await t.mcp.call('B', 'ComputerControl', { action: 'status' }))
      assert.deepEqual(seenByB.pausedBy, { kind: 'agent', name: 'agente A', you: false })
      assert.equal((await t.mcp.call('B', 'ComputerKey', { keys: 'a' })).isError, true)
      assert.equal(data(await t.mcp.call('B', 'ComputerControl', { action: 'pause' })).changed, false)
      const r = data(await t.mcp.call('B', 'ComputerControl', { action: 'resume' }))
      assert.deepEqual([r.changed, r.control, r.resumedBy], [true, 'agent', { kind: 'agent', name: 'agente B', you: true }])
      assert.equal(t.control.state().pausedBy, null)
      assert.equal(t.control.pause(), true)
      assert.deepEqual(t.control.state().pausedBy, { kind: 'person' })
      assert.equal((await t.mcp.call('A', 'ComputerControl', { action: 'nope' })).isError, true)
      const log = await journal.read('A')
      assert.deepEqual(log.entries.filter(e => e.tool === 'ComputerControl').map(e => (e.args as { action: string }).action).reverse(), ['status', 'pause', 'nope'])
    } finally { await removeHome(h) }
  })

  test('ComputerLog: only the own record of the slot, paged; a thumbnail as an image; the export path', async () => {
    const h = tempHome()
    try {
      const journal = new ComputerJournal({ home: h, io: fsIo })
      const t = setup({ journal })
      await t.mcp.call('A', 'ComputerScreenshot', {})
      await t.mcp.call('A', 'ComputerClick', { x: 1, y: 1 })
      await t.mcp.call('B', 'ComputerClick', { x: 2, y: 2 })
      const page = data(await t.mcp.call('A', 'ComputerLog', { limit: 1 }))
      assert.deepEqual([page.total, page.entries.length, page.next, page.entries[0].tool], [2, 1, 1, 'ComputerClick'])
      assert.match(page.entries[0].time, /^\d{4}-\d\d-\d\dT/)
      const all = data(await t.mcp.call('A', 'ComputerLog', {}))
      assert.deepEqual(all.entries.map((e: { tool: string }) => e.tool), ['ComputerLog', 'ComputerClick', 'ComputerScreenshot'], 'the log call itself is recorded too')
      const name = all.entries[2].shots[0] as string
      const img = await t.mcp.call('A', 'ComputerLog', { shot: name })
      assert.deepEqual(img.content[0], { type: 'image', data: THUMB, mimeType: 'image/jpeg' })
      assert.equal((await t.mcp.call('B', 'ComputerLog', { shot: name })).isError, true, 'another slot cannot read it')
      const ex = data(await t.mcp.call('A', 'ComputerLog', { export: true }))
      assert.equal(ex.exported, true)
      // The screenshot's image and the small capture the tether takes by itself after the click (it changes the screen).
      assert.equal(ex.shots, 2)
      assert.ok(existsSync(ex.path))
      assert.ok(ex.path.startsWith(exportDirOf(h)))
      assert.equal((await t.mcp.call('A', 'ComputerLog', { limit: 0 })).isError, true)
    } finally { await removeHome(h) }
  })

  test('the export: one self-contained page, oldest first, escaped, thumbnails embedded; the folder keeps the newest few', async () => {
    const h = tempHome()
    try {
      const journal = new ComputerJournal({ home: h, io: fsIo })
      journal.record('A', { at: 1_700_000_000_000, tool: 'ComputerScreenshot', args: {}, ok: true, result: 'ok', ms: 5, control: 'agent' }, [THUMB])
      journal.record('A', { at: 1_700_000_001_000, tool: 'ComputerType', args: { text: '<b>oi</b>' }, ok: false, result: 'falhou <x>', ms: 1500, control: 'agent' })
      journal.record('A', { at: 1_700_000_002_000, tool: 'ComputerClick', args: { x: 1 }, ok: false, refused: 'paused', result: 'paused', ms: 1, control: 'paused' })
      const r = await journal.exportSession('A', 'Sonda <1>', 1_700_000_100_000)
      assert.deepEqual([r.entries, r.shots], [3, 1])
      const html = readFileSync(r.path, 'utf8')
      assert.match(html, /^<!doctype html>/)
      assert.ok(!/<script|src="http|href="http/.test(html), 'nothing loaded from outside')
      assert.ok(html.includes(`data:image/jpeg;base64,${THUMB}`))
      assert.ok(html.includes('Sessão de Sonda &lt;1&gt; no computador'))
      assert.ok(html.includes('&lt;b&gt;oi&lt;/b&gt;') && !html.includes('<b>'))
      assert.ok(html.includes('Falhou: falhou &lt;x&gt;') && html.includes('Recusada: estava pausado'))
      assert.ok(html.indexOf('Captura da tela') < html.indexOf('Digitar') && html.indexOf('Digitar') < html.indexOf('Clique'))
      await assert.rejects(journal.exportSession('../x'), /slot/)
      for (let i = 1; i <= EXPORT_KEEP + 2; i++) await journal.exportSession('A', 'Sonda', 1_700_000_100_000 + i * 1000)
      assert.equal(readdirSync(exportDirOf(h)).filter(f => f.startsWith('A-')).length, EXPORT_KEEP)
    } finally { await removeHome(h) }
  })

  test('request export writes the page', async () => {
    const h = tempHome()
    try {
      const handlers = new Map<string, (args: unknown, ctx: { client: string | undefined }) => unknown>()
      const api = { events: { emit: () => {} }, requests: { handle: (n: string, fn: (a: unknown, c: { client: string | undefined }) => unknown) => { handlers.set(n, fn); return { dispose: () => {} } } } }
      const journal = new ComputerJournal({ home: h, io: fsIo })
      const t = setup({ journal })
      wireControl(api as never, t.control, journal)
      await t.mcp.call('A', 'ComputerScreenshot', {})
      const r = await handlers.get(REQUEST_EXPORT)!({ slotId: 'A' }, { client: 'app' }) as { path: string; entries: number }
      assert.equal(r.entries, 1)
      assert.ok(readFileSync(r.path, 'utf8').includes('Sessão de agente A'))
    } finally { await removeHome(h) }
  })
})
