// With a decision only the person can take on her screen (the door's `person.deciding`), no agent acts on the machine by any
// way: each tool alone, the steps of a batch under way, an action that was waiting, a slot she let in. Reads go on. Over a
// FAKE executor: nothing touches the screen, the mouse or the keyboard.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { AskAnswer } from '../../app/shared/ask-rules.ts'
import { ASK_GRANT, ComputerControl, GATED_TOOLS, READING_TOOLS, REFUSAL_DECIDING } from '../../extensions/computer/control.ts'
import { entryView } from '../../extensions/computer/pad-rules.ts'
import { resultWords } from '../../extensions/computer/session-rules.ts'
import { BATCH_ACTIONS, ComputerMcp, TOOLS, type ComputerExecutor, type ToolResult } from '../../extensions/computer/server.ts'

const G = { origin: { x: 0, y: 0 }, srcWidth: 1920, srcHeight: 1080, width: 1920, height: 1080 }
/** The executor's operations that change nothing. */
const READ_OPS = new Set(['displays', 'cursor', 'elements', 'find', 'windows', 'input'])

function setup(o: { answer?: () => Promise<AskAnswer> } = {}) {
  let now = 1_000_000
  const state = { deciding: false, idleMs: null as number | null, gate: undefined as Promise<void> | undefined, ops: [] as string[] }
  const call = (async (op: string, args: Record<string, unknown>) => {
    if (!READ_OPS.has(op) && !(op === 'clipboard' && args.mode === 'read')) { state.ops.push(op); await state.gate }
    switch (op) {
      case 'input': return { hook: 'on', idleMs: state.idleMs }
      case 'displays': return { monitors: [{ index: 0, primary: true, x: 0, y: 0, w: 1920, h: 1080, dpi: 96, scale: 1 }], virtual: { x: 0, y: 0, w: 1920, h: 1080 } }
      case 'cursor': return { x: 1, y: 2 }
      case 'windows': return { windows: [], count: 0 }
      case 'open': return { windows: [] }
      case 'elements': return { root: { id: 'e1', name: 'w', role: 'Window', enabled: true, offscreen: false, patterns: [] }, window: 7, count: 1, truncated: false }
      default: return { x: args.x, y: args.y }
    }
  }) as ComputerExecutor['call']
  const ex: ComputerExecutor = {
    call,
    screenshot: async () => ({ format: 'jpeg', mime: 'image/jpeg', width: 1920, height: 1080, srcWidth: 1920, srcHeight: 1080, scale: 1, origin: G.origin, source: 'screen', pwOk: true, ref: 1, bytes: 3, captureMs: 1, totalMs: 1, base64: 'QUJD', shotId: 's1' }),
    toScreen: (_s, x, y) => ({ x, y }),
    geometryOf: () => G,
  }
  const control = new ComputerControl({
    now: () => now, sleep: () => new Promise(() => {}), // only a change of the control wakes who waits
    deciding: () => state.deciding, ...(o.answer ? { ask: o.answer } : {}),
  })
  const mcp = new ComputerMcp({ executor: () => ex, now: () => now, sleep: async () => undefined, control })
  return { state, control, mcp, pass: (ms: number) => { now += ms } }
}

const textOf = (r: ToolResult): string => String(r.content.find(c => c.type === 'text')?.text ?? '')
const tick = (): Promise<void> => new Promise(r => setImmediate(r))
const refused = (r: ToolResult, what: string): void => { assert.deepEqual([r.isError, textOf(r)], [true, REFUSAL_DECIDING], what) }

/** Valid arguments of every way to act, by tool; a tool of the server with no line here nor in READING_TOOLS fails the test. */
const ACTS: Record<string, Record<string, unknown>> = {
  ComputerClick: { x: 5, y: 5 }, ComputerMove: { x: 5, y: 5 }, ComputerDrag: { path: [{ x: 1, y: 1 }, { x: 2, y: 2 }] }, ComputerMouseDown: {}, ComputerMouseUp: {},
  ComputerScroll: { dy: 1 }, ComputerType: { text: 'oi' }, ComputerKey: { keys: 'enter' }, ComputerAct: { id: 'e2', do: 'invoke' }, ComputerFocus: { window: 7 },
  ComputerOpen: { target: 'notepad', waitSeconds: 0 }, ComputerClipboard: { mode: 'write', text: 'oi' }, ComputerBatch: { actions: [{ action: 'act', id: 'e2', do: 'invoke' }] },
}
const READS: Record<string, Record<string, unknown>> = {
  ComputerScreenshot: {}, ComputerZoom: { region: { x: 0, y: 0, w: 10, h: 10 } }, ComputerDisplays: {}, ComputerCursor: {}, ComputerWait: { seconds: 0 }, ComputerElements: {}, ComputerWindows: {},
  ComputerControl: { action: 'status' },
}
/** They answer from a record this server was not given here. */
const NO_RECORD = ['ComputerLog', 'ComputerSession']

describe('the person at a decision only she can take', () => {
  test('every tool that acts is refused and reaches no executor; released, it goes through', async () => {
    const t = setup()
    for (const name of TOOLS.map(x => String(x.name)).filter(n => !READING_TOOLS.has(n))) {
      assert.ok(ACTS[name], `${name}: say here how it acts, or in READING_TOOLS that it only reads`)
      t.state.deciding = true
      refused(await t.mcp.call('A', name, ACTS[name]!), name)
      assert.deepEqual(t.state.ops, [], `${name} reached the executor`)
      assert.equal(t.control.lastOf('A')?.refused, 'deciding')
      t.state.deciding = false
      const r = await t.mcp.call('A', name, ACTS[name]!)
      assert.ok(!r.isError, `${name} after the release: ${textOf(r)}`)
      assert.ok(t.state.ops.splice(0).length > 0, `${name} acted`)
    }
    for (const gated of GATED_TOOLS) assert.ok(!READING_TOOLS.has(gated), gated)
  })

  test('reads go on, alone and in a batch; every reading tool is one that asks nothing of the executor but to look', async () => {
    const t = setup()
    t.state.deciding = true
    for (const name of READING_TOOLS) {
      if (NO_RECORD.includes(name)) continue
      assert.ok(READS[name], `${name} has no call here`)
      const r = await t.mcp.call('A', name, READS[name]!)
      assert.ok(!r.isError, `${name}: ${textOf(r)}`)
    }
    assert.ok(!(await t.mcp.call('A', 'ComputerClipboard', { mode: 'read' })).isError)
    assert.ok(!(await t.mcp.call('A', 'ComputerBatch', { actions: [{ action: 'cursor' }, { action: 'wait', seconds: 0 }, { action: 'clipboard', mode: 'read' }], screenshot: true })).isError)
    assert.deepEqual(t.state.ops, [])
  })

  test('a batch under way stops at its next act, whichever it is', async () => {
    const toolOf = (a: string): string => `Computer${a.split('_').map(w => w[0]!.toUpperCase() + w.slice(1)).join('')}`
    for (const action of BATCH_ACTIONS.filter(a => !READING_TOOLS.has(toolOf(a)))) {
      const t = setup()
      let open!: () => void
      t.state.gate = new Promise(r => { open = r })
      const batch = t.mcp.call('A', 'ComputerBatch', { actions: [{ action: 'click', x: 1, y: 1 }, { action: 'cursor' }, { action, ...ACTS[toolOf(action)] }, { action: 'cursor' }] })
      await tick()
      assert.deepEqual(t.state.ops, ['click'])
      t.state.deciding = true
      open()
      const r = JSON.parse(textOf(await batch)) as { done: unknown[]; failed: { index: number; error: string }; notRun: unknown[] }
      assert.deepEqual([r.done.length, r.failed.index, r.failed.error, r.notRun.length], [2, 2, REFUSAL_DECIDING, 1], action)
      assert.deepEqual(t.state.ops, ['click'], action)
      assert.equal(t.control.lastOf('A')?.refused, 'deciding')
    }
  })

  test('an action waiting for the turn, a batch too, is refused as the decision opens', async () => {
    const t = setup()
    await t.mcp.call('A', 'ComputerMove', { x: 1, y: 1 })
    const waiting = [t.mcp.call('B', 'ComputerClick', { x: 2, y: 2 }), t.mcp.call('C', 'ComputerBatch', { actions: [{ action: 'click', x: 1, y: 1 }] })]
    await tick()
    t.state.deciding = true
    await t.control.settled()
    for (const r of await Promise.all(waiting)) refused(r, 'waited for the turn')
    assert.deepEqual(t.state.ops, ['move'])
  })

  test('an action waiting for the person\'s answer is refused when it comes; her "Liberar", and a window open before, let nothing in', async () => {
    let answer!: (a: AskAnswer) => void
    const t = setup({ answer: () => new Promise(r => { answer = r }) })
    t.state.idleMs = 100
    const waiting = t.mcp.call('A', 'ComputerClick', { x: 1, y: 1 })
    await tick()
    t.state.deciding = true
    await t.control.settled()
    answer({ id: 'q', outcome: 'answered', actionId: ASK_GRANT })
    refused(await waiting, 'answered meanwhile')
    assert.equal(t.control.hasWindow('A'), true)
    refused(await t.mcp.call('A', 'ComputerClick', { x: 1, y: 1 }), 'with the window open')
    t.state.deciding = false
    assert.ok(!(await t.mcp.call('A', 'ComputerClick', { x: 1, y: 1 })).isError, 'the window serves after the decision')
  })

  test('one that opens during the check of her hands is seen', async () => {
    const t = setup()
    const r = t.mcp.call('A', 'ComputerClick', { x: 1, y: 1 })
    t.state.deciding = true
    refused(await r, 'opened after the action came')
  })

  test('settled only after the last act under way ended, whether it went well or not', async () => {
    for (const name of ['ComputerClick', 'ComputerAct']) {
      const t = setup()
      let end!: (ok: boolean) => void
      t.state.gate = new Promise((res, rej) => { end = ok => { if (ok) res(); else rej(new Error('falhou')) } })
      const act = t.mcp.call('A', name, ACTS[name]!)
      await tick()
      t.state.deciding = true
      let settled = false
      const all = t.control.settled().then(() => { settled = true })
      await tick()
      assert.equal(settled, false, name)
      end(name === 'ComputerClick')
      await act
      await all
      assert.equal(settled, true)
    }
  })

  test('the person reads why in the record', () => {
    const e = { at: 1, tool: 'ComputerClick', args: {}, ok: false, result: '', ms: 1, control: 'agent' as const, refused: 'deciding' as const }
    assert.match(entryView(e as never, 2).text, /decidindo se instala/)
    assert.match(resultWords(e), /decidindo se instala/)
  })
})
