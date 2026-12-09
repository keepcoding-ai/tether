// The MCP server `tether-computer` (M5-B) over a FAKE executor: nothing touches the screen, the mouse or the keyboard. The
// tool list, the screenshot (MCP image + shotId), the click converted through the slot's latest capture and through the
// default full-screen space before any capture, a capture per slot, the batch that stops at the first error, and executor
// errors as MCP tool errors. The JSON-RPC handshake goes through the backend's transport.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { ExecutorError } from '../../extensions/computer/executor-host.ts'
import type { DisplaysResult, ScreenshotArgs, ScreenshotResult } from '../../extensions/computer/executor-protocol.ts'
import { ShotRegistry, type ShotGeometry } from '../../extensions/computer/geometry.ts'
import { BATCH_ACTIONS, ComputerMcp, MCP_SERVER_NAME, TOOLS, type ComputerExecutor } from '../../extensions/computer/server.ts'
import type { McpTransport } from '../../src/daemon/mcp-http.ts'

/** A 3840x2160 virtual screen: the default space is 1430x804 (maxPixels 1150000 binds before the 1568 side). */
const DISPLAYS: DisplaysResult = {
  monitors: [{ index: 0, primary: true, x: 0, y: 0, w: 3840, h: 2160, workArea: { x: 0, y: 0, w: 3840, h: 2100 }, dpi: 144, scale: 1.5, logicalW: 2560, logicalH: 1440 }],
  virtual: { x: 0, y: 0, w: 3840, h: 2160 },
  dpiAwareness: 'PerMonitorV2',
}

class FakeExecutor implements ComputerExecutor {
  readonly calls: Array<{ op: string; args: Record<string, unknown> }> = []
  readonly shots: ScreenshotArgs[] = []
  private readonly reg = new ShotRegistry()
  fail: Record<string, Error> = {}
  withRefs = false
  /** What the next `elements`, `find`, `windows`, `open`, `clipboard` answer (set by the test). */
  answer: Record<string, unknown> = {}
  /** `find` answers not-found this many times before it answers `answer.find`. */
  findMisses = 0
  onCall: (() => void) | undefined

  call = (async (op: string, args: Record<string, unknown>) => {
    this.calls.push({ op, args })
    this.onCall?.()
    if (this.fail[op]) throw this.fail[op]
    if (op === 'find' && this.findMisses > 0) { this.findMisses--; return { found: false, window: 7, checked: 3 } }
    if (op in this.answer) return this.answer[op]
    if (op === 'displays') return DISPLAYS
    if (op === 'cursor') return { x: 1920, y: 1080 }
    if (op === 'click') return { x: args.x, y: args.y, cursor: { x: args.x, y: args.y } }
    if (op === 'drag') return { points: (args.path as unknown[]).length, cursor: { x: 0, y: 0 } }
    if (op === 'type') return { chars: String(args.text).length }
    return {}
  }) as ComputerExecutor['call']

  screenshot = async (args: ScreenshotArgs = {}): Promise<ScreenshotResult & { shotId: string }> => {
    this.shots.push(args)
    if (this.fail.screenshot) throw this.fail.screenshot
    const src = args.region ?? (args.monitor !== undefined ? DISPLAYS.monitors[0]! : DISPLAYS.virtual)
    const k = Math.min(1, 1568 / Math.max(src.w, src.h), Math.sqrt(1_150_000 / (src.w * src.h)))
    const g: ShotGeometry = { origin: { x: src.x, y: src.y }, srcWidth: src.w, srcHeight: src.h, width: Math.round(src.w * k), height: Math.round(src.h * k) }
    const ref = 100 + this.reg.size
    // Like the real host, the capture's ref is kept in its geometry; the older tests leave it out so their args stay as they were.
    const shotId = this.reg.add(this.withRefs ? { ...g, ref } : g)
    return {
      format: 'jpeg', mime: 'image/jpeg', width: g.width, height: g.height, srcWidth: g.srcWidth, srcHeight: g.srcHeight, scale: k, origin: g.origin,
      source: args.window !== undefined ? 'window' : args.region ? 'region' : args.monitor !== undefined ? 'monitor' : 'screen', pwOk: true, ref, bytes: 4, captureMs: 1, totalMs: 1, base64: 'QUJD', shotId,
    }
  }

  toScreen = (shotId: string, x: number, y: number) => this.reg.toScreen(shotId, x, y)
  geometryOf = (shotId: string) => this.reg.get(shotId)

  of(op: string) { return this.calls.filter(c => c.op === op).map(c => c.args) }
}

function setup() {
  const ex = new FakeExecutor()
  const slept: number[] = []
  const mcp = new ComputerMcp({ executor: () => ex, sleep: async ms => { slept.push(ms) } })
  return { ex, mcp, slept }
}

const textOf = (r: { content: Array<Record<string, unknown>> }): Record<string, unknown> => JSON.parse(String(r.content.find(c => c.type === 'text')!.text))

describe('tether-computer: the tools', () => {
  test('the list: every M5 tool, each with a description and an object schema', () => {
    const names = TOOLS.map(t => t.name)
    assert.deepEqual(names, ['ComputerScreenshot', 'ComputerZoom', 'ComputerDisplays', 'ComputerCursor', 'ComputerClick', 'ComputerMove', 'ComputerDrag', 'ComputerMouseDown', 'ComputerMouseUp', 'ComputerScroll', 'ComputerType', 'ComputerKey', 'ComputerWait', 'ComputerElements', 'ComputerAct', 'ComputerWindows', 'ComputerFocus', 'ComputerOpen', 'ComputerClipboard', 'ComputerControl', 'ComputerLog', 'ComputerSession', 'ComputerBatch'])
    for (const t of TOOLS) {
      assert.ok(typeof t.description === 'string' && (t.description as string).length > 30, `${String(t.name)} has a description`)
      assert.equal((t.inputSchema as { type: string }).type, 'object')
    }
    assert.ok(BATCH_ACTIONS.length > 0)
  })

  test('screenshot: an MCP image in base64 and a text with shotId, width, height and what was captured', async () => {
    const t = setup()
    const r = await t.mcp.call('a1', 'ComputerScreenshot', {})
    assert.equal(r.isError, undefined)
    assert.deepEqual(r.content[0], { type: 'image', data: 'QUJD', mimeType: 'image/jpeg' })
    const info = textOf(r)
    assert.equal(info.shotId, 's1')
    assert.equal(info.width, 1430)
    assert.equal(info.height, 804)
    assert.equal(info.captured, 'screen')
    assert.equal(t.mcp.lastShotOf('a1'), 's1')
  })

  test('screenshot of a display or a window goes to the executor as monitor / window', async () => {
    const t = setup()
    await t.mcp.call('a1', 'ComputerScreenshot', { display: 0 })
    await t.mcp.call('a1', 'ComputerScreenshot', { window: 4242 })
    assert.deepEqual(t.ex.shots, [{ monitor: 0 }, { window: 4242 }])
    const both = await t.mcp.call('a1', 'ComputerScreenshot', { display: 0, window: 1 })
    assert.equal(both.isError, true)
  })

  test('click before any capture: x, y in the default full-screen space', async () => {
    const t = setup()
    const r = await t.mcp.call('a1', 'ComputerClick', { x: 715, y: 402 })
    assert.equal(r.isError, undefined, JSON.stringify(r))
    const [c] = t.ex.of('click')
    // 715 * 3840 / 1430 = 1920 (rounded); 402 * 2160 / 804 = 1080.
    assert.deepEqual([c!.x, c!.y], [1920, 1080])
  })

  test('click after a capture: converted through THAT slot\'s latest capture; another slot keeps its own space', async () => {
    const t = setup()
    await t.mcp.call('a1', 'ComputerScreenshot', { region: { x: 0, y: 0, w: 715, h: 402 } }) // the top-left quarter: 1920x1080 -> 1430x804
    assert.deepEqual(t.ex.shots[0]!.region, { x: 0, y: 0, w: 1920, h: 1080 })
    await t.mcp.call('a1', 'ComputerClick', { x: 1430, y: 804, button: 'right', times: 2, modifiers: ['ctrl'] })
    const [c] = t.ex.of('click')
    assert.deepEqual(c, { x: 1919, y: 1079, button: 'right', times: 2, modifiers: ['ctrl'] })
    // a2 never captured: the default space.
    await t.mcp.call('a2', 'ComputerClick', { x: 1430, y: 804 })
    assert.deepEqual([t.ex.of('click')[1]!.x, t.ex.of('click')[1]!.y], [3839, 2159])
    // `shot` picks an earlier capture.
    await t.mcp.call('a2', 'ComputerScreenshot', {})
    await t.mcp.call('a2', 'ComputerMove', { x: 1430, y: 804, shot: 's1' })
    assert.deepEqual(t.ex.of('move')[0], { x: 1919, y: 1079 })
  })

  test('a point outside the image or an unknown capture is a tool error that says what to do', async () => {
    const t = setup()
    await t.mcp.call('a1', 'ComputerScreenshot', {})
    const out = await t.mcp.call('a1', 'ComputerClick', { x: 5000, y: 10 })
    assert.equal(out.isError, true)
    assert.match(String(out.content[0]!.text), /outside/)
    const unknown = await t.mcp.call('a1', 'ComputerClick', { x: 1, y: 1, shot: 's99' })
    assert.equal(unknown.isError, true)
    assert.match(String(unknown.content[0]!.text), /ComputerScreenshot/)
    assert.equal(t.ex.of('click').length, 0)
  })

  test('zoom: a region of the latest capture at full resolution; the slot keeps its space', async () => {
    const t = setup()
    await t.mcp.call('a1', 'ComputerScreenshot', {})
    const r = await t.mcp.call('a1', 'ComputerZoom', { region: { x: 0, y: 0, w: 715, h: 402 } })
    assert.equal(r.content[0]!.type, 'image')
    assert.deepEqual(t.ex.shots[1], { region: { x: 0, y: 0, w: 1920, h: 1080 } })
    assert.equal(textOf(r).shotId, 's2')
    assert.equal(t.mcp.lastShotOf('a1'), 's1')
  })

  test('displays: names the system the executor runs on, in a field of its own', async () => {
    const t = setup()
    const info = textOf(await t.mcp.call('a1', 'ComputerDisplays', {})) as { platform: string }
    assert.equal(info.platform, process.platform)
  })

  test('legacy alias: a request with `hwnd` does the same as one with `window`', async () => {
    const t = setup()
    await t.mcp.call('a1', 'ComputerScreenshot', { window: 4242 })
    await t.mcp.call('a1', 'ComputerScreenshot', { hwnd: 4242 })
    assert.deepEqual(t.ex.shots, [{ window: 4242 }, { window: 4242 }])
    await t.mcp.call('a1', 'ComputerFocus', { window: 8 })
    await t.mcp.call('a1', 'ComputerFocus', { hwnd: 8 })
    assert.deepEqual(t.ex.of('focus'), [{ window: 8 }, { window: 8 }])
    // `window` wins when both come; the old name never reaches the executor.
    await t.mcp.call('a1', 'ComputerFocus', { window: 9, hwnd: 8 })
    assert.deepEqual(t.ex.of('focus').at(-1), { window: 9 })
    // The same through a batch.
    await t.mcp.call('a1', 'ComputerBatch', { actions: [{ action: 'focus', hwnd: 5 }] })
    assert.deepEqual(t.ex.of('focus').at(-1), { window: 5 })
  })

  test('displays: the monitors and the default space', async () => {
    const t = setup()
    const info = textOf(await t.mcp.call('a1', 'ComputerDisplays', {})) as { defaultSpace: { width: number; height: number; monitors: unknown[] } }
    assert.equal(info.defaultSpace.width, 1430)
    assert.equal(info.defaultSpace.height, 804)
    assert.deepEqual(info.defaultSpace.monitors, [{ index: 0, x: 0, y: 0, w: 1430, h: 804 }])
  })

  test('cursor: in screen pixels and in the latest capture', async () => {
    const t = setup()
    await t.mcp.call('a1', 'ComputerScreenshot', {})
    assert.deepEqual(textOf(await t.mcp.call('a1', 'ComputerCursor', {})), { screen: { x: 1920, y: 1080 }, inShot: { shot: 's1', x: 715, y: 402 } })
  })

  test('key with window focuses it first, asks the executor to expect it, and returns the foreground window', async () => {
    const t = setup()
    t.ex.answer.key = { keys: 2, repeat: 1, hold: 0, foreground: { window: 4242, title: 'Untitled - Notepad' } }
    const r = textOf(await t.mcp.call('a1', 'ComputerKey', { keys: 'alt+f4', window: 4242 }))
    assert.deepEqual(t.ex.calls.map(c => c.op), ['focus', 'key'])
    assert.deepEqual(t.ex.of('focus'), [{ window: 4242 }])
    assert.deepEqual(t.ex.of('key'), [{ keys: 'alt+f4', expect: 4242 }])
    assert.deepEqual(r, { pressed: 'alt+f4', foreground: { window: 4242, title: 'Untitled - Notepad' } })
  })

  test('key without window reports what was in front and does not focus or expect anything', async () => {
    const t = setup()
    t.ex.answer.key = { keys: 1, foreground: { window: 7, title: 'Other' } }
    const r = textOf(await t.mcp.call('a1', 'ComputerKey', { keys: 'enter' }))
    assert.deepEqual(t.ex.of('key'), [{ keys: 'enter' }])
    assert.deepEqual(r, { pressed: 'enter', foreground: { window: 7, title: 'Other' } })
  })

  test('key refused because another window is in front is a tool error that says which one', async () => {
    const t = setup()
    t.ex.fail.key = new ExecutorError('failed', 'refused: foreground window is not the expected one (in front: window 9 "Chat")')
    const res = await t.mcp.call('a1', 'ComputerKey', { keys: 'alt+f4', window: 4242 })
    assert.equal(res.isError, true)
    assert.match(JSON.stringify(res), /in front: window 9/)
    assert.equal((await t.mcp.call('a1', 'ComputerKey', { keys: 'a', window: -1 })).isError, true)
  })

  test('scroll, type, key, drag and wait reach the executor (wait without it)', async () => {
    const t = setup()
    await t.mcp.call('a1', 'ComputerScroll', { dy: 3 })
    await t.mcp.call('a1', 'ComputerType', { text: 'olá' })
    await t.mcp.call('a1', 'ComputerKey', { keys: 'ctrl+s' })
    await t.mcp.call('a1', 'ComputerDrag', { path: [{ x: 0, y: 0 }, { x: 715, y: 402 }] })
    await t.mcp.call('a1', 'ComputerWait', { seconds: 1.5 })
    assert.deepEqual(t.ex.of('scroll'), [{ dx: 0, dy: 3 }])
    assert.deepEqual(t.ex.of('type'), [{ text: 'olá' }])
    assert.deepEqual(t.ex.of('key'), [{ keys: 'ctrl+s' }])
    assert.deepEqual(t.ex.of('drag'), [{ path: [{ x: 0, y: 0 }, { x: 1920, y: 1080 }] }])
    assert.deepEqual(t.slept, [1500])
    assert.equal((await t.mcp.call('a1', 'ComputerWait', { seconds: 301 })).isError, true)
  })

  test('batch: runs in order, stops at the first error, says what did not run, and may end with a capture', async () => {
    const t = setup()
    t.ex.fail.key = new ExecutorError('failed', 'key: unknown key: nope')
    const r = await t.mcp.call('a1', 'ComputerBatch', {
      actions: [{ action: 'click', x: 10, y: 10 }, { action: 'key', keys: 'nope' }, { action: 'type', text: 'never' }, { action: 'wait', seconds: 1 }],
      screenshot: true,
    })
    assert.equal(r.isError, true)
    const info = textOf(r) as { done: Array<{ action: string }>; failed: { index: number; action: string; error: string }; notRun: Array<{ index: number; action: string }>; screenshot: { shotId: string } }
    assert.deepEqual(info.done.map(d => d.action), ['click'])
    assert.equal(info.failed.index, 1)
    assert.match(info.failed.error, /unknown key/)
    assert.deepEqual(info.notRun, [{ index: 2, action: 'type' }, { index: 3, action: 'wait' }])
    assert.equal(t.ex.of('type').length, 0)
    assert.equal(info.screenshot.shotId, 's1')
    assert.ok(r.content.some(c => c.type === 'image'))
  })

  test('batch: all done, no error; an unknown action is the error at its index', async () => {
    const t = setup()
    const ok = await t.mcp.call('a1', 'ComputerBatch', { actions: [{ action: 'move', x: 1, y: 1 }, { action: 'scroll', dy: -2 }] })
    assert.equal(ok.isError, undefined)
    assert.deepEqual((textOf(ok) as { done: unknown[] }).done.length, 2)
    const bad = await t.mcp.call('a1', 'ComputerBatch', { actions: [{ action: 'explode' }] })
    assert.equal(bad.isError, true)
    assert.equal((textOf(bad) as { failed: { index: number } }).failed.index, 0)
  })

  test('executor errors come back as MCP tool errors with a useful message', async () => {
    const t = setup()
    t.ex.fail.screenshot = new ExecutorError('unavailable', 'the computer executor could not start: computer use runs on Windows only')
    const r = await t.mcp.call('a1', 'ComputerScreenshot', {})
    assert.equal(r.isError, true)
    assert.match(String(r.content[0]!.text), /unavailable.*Windows only/)
    t.ex.fail.click = new ExecutorError('timeout', 'click exceeded 30000 ms')
    const c = await t.mcp.call('a1', 'ComputerClick', { x: 1, y: 1 })
    assert.equal(c.isError, true)
    assert.match(String(c.content[0]!.text), /timeout/)
  })
})

describe('tether-computer: the JSON-RPC session', () => {
  test('initialize, tools/list and tools/call through the backend; an unknown tool is a JSON-RPC error; close forgets the slot', async () => {
    const t = setup()
    const sent: Array<Record<string, unknown>> = []
    const transport: McpTransport = { start: async () => undefined, send: async m => { sent.push(m as Record<string, unknown>) }, close: async () => undefined }
    const backend = t.mcp.backendFor('a1')
    await backend.connect(transport)
    const ask = async (id: number, method: string, params?: unknown): Promise<Record<string, unknown>> => {
      transport.onmessage!({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })
      for (let i = 0; i < 50 && !sent.some(m => m.id === id); i++) await new Promise(r => setImmediate(r))
      return sent.find(m => m.id === id)!
    }
    const init = await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x' } })
    assert.equal((init.result as { serverInfo: { name: string } }).serverInfo.name, MCP_SERVER_NAME)
    assert.equal((init.result as { protocolVersion: string }).protocolVersion, '2025-06-18')
    const list = await ask(2, 'tools/list')
    assert.equal((list.result as { tools: unknown[] }).tools.length, TOOLS.length)
    const shot = await ask(3, 'tools/call', { name: 'ComputerScreenshot', arguments: {} })
    assert.equal(((shot.result as { content: Array<{ type: string }> }).content[0]!).type, 'image')
    const unknown = await ask(4, 'tools/call', { name: 'Nope' })
    assert.equal((unknown.error as { code: number }).code, -32602)
    await backend.close()
    assert.equal(t.mcp.lastShotOf('a1'), undefined)
  })
})

// ---- M6: elements, act, windows, focus, open, clipboard, wait for an element, window validation, the stale-image guard ----

const el = (id: string, name: string, role: string, patterns: string[], rect: { x: number; y: number; w: number; h: number } | undefined, extra: Record<string, unknown> = {}) =>
  ({ id, name, role, patterns, ...(rect ? { rect } : {}), enabled: true, offscreen: false, ...extra })

const TREE = {
  root: el('e1', 'Notepad', 'Window', ['Window'], { x: 100, y: 100, w: 800, h: 600 }, {
    children: [
      el('e2', 'Save', 'Button', ['Invoke'], { x: 200, y: 150, w: 80, h: 30 }),
      el('e3', '', 'Pane', [], { x: 100, y: 200, w: 800, h: 400 }),
      el('e4', 'Name', 'Edit', ['Value'], { x: 200, y: 250, w: 300, h: 30 }, { value: 'abc' }),
      el('e5', 'Hidden', 'Button', ['Invoke'], { x: 200, y: 900, w: 80, h: 30 }, { offscreen: true }),
      el('e6', 'Locked', 'Button', ['Invoke'], { x: 300, y: 150, w: 80, h: 30 }, { enabled: false }),
    ],
  }),
  window: 7, count: 6, truncated: false,
}

describe('tether-computer: elements, act and the windows (M6)', () => {
  test('elements: a flat list with ids, parent, depth, actions, and rects in the image space and in screen pixels', async () => {
    const t = setup()
    t.ex.answer.elements = TREE
    const r = await t.mcp.call('a1', 'ComputerElements', { window: 7, depth: 3, maxElements: 50 })
    assert.equal(r.isError, undefined, JSON.stringify(r))
    assert.deepEqual(t.ex.of('elements'), [{ window: 7, maxDepth: 3, maxNodes: 50 }])
    const info = textOf(r) as { window: number; space: { width: number }; elements: Array<Record<string, unknown>> }
    assert.equal(info.window, 7)
    assert.equal(info.space.width, 1430)
    // by default: not the nameless inert pane (e3) nor the off-screen button (e5); the disabled named one stays, without actions
    assert.deepEqual(info.elements.map(e => e.id), ['e1', 'e2', 'e4', 'e6'])
    const save = info.elements[1]!
    assert.deepEqual(save, { id: 'e2', parent: 'e1', depth: 1, role: 'Button', name: 'Save', rect: { x: 74, y: 56, w: 30, h: 11 }, screen: { x: 200, y: 150, w: 80, h: 30 }, actions: ['invoke', 'focus'] })
    assert.deepEqual(info.elements[2]!.actions, ['set_value', 'focus'])
    assert.equal(info.elements[2]!.value, 'abc')
    assert.equal(r.content.some(c => c.type === 'image'), false)
    const all = textOf(await t.mcp.call('a1', 'ComputerElements', { all: true })) as { elements: Array<{ id: string; offscreen?: boolean; enabled?: boolean; actions: string[] }> }
    assert.deepEqual(all.elements.map(e => e.id), ['e1', 'e2', 'e3', 'e4', 'e5', 'e6'])
    assert.equal(all.elements[4]!.offscreen, true)
    assert.deepEqual([all.elements[5]!.enabled, all.elements[5]!.actions], [false, []])
    assert.deepEqual(t.ex.of('elements')[1], { maxDepth: 4, maxNodes: 300 })
  })

  test('elements withImage: the window is captured with numbered marks (the id number) and the rects follow that capture', async () => {
    const t = setup()
    t.ex.answer.elements = TREE
    const r = await t.mcp.call('a1', 'ComputerElements', { withImage: true })
    assert.equal(r.isError, undefined, JSON.stringify(r))
    assert.deepEqual(t.ex.shots, [{ window: 7, marks: [{ n: 2, x: 200, y: 150, w: 80, h: 30 }, { n: 4, x: 200, y: 250, w: 300, h: 30 }] }])
    assert.equal(r.content[0]!.type, 'image')
    const info = textOf(r) as { shotId: string; elements: Array<{ id: string; rect?: unknown }> }
    assert.equal(info.shotId, 's1')
    assert.equal(t.mcp.lastShotOf('a1'), 's1')
    assert.ok(info.elements.every(e => e.rect))
  })

  test('elements: a thin tree carries the hint for Chromium and Electron apps; a capture failure keeps the tree', async () => {
    const t = setup()
    t.ex.answer.elements = { root: el('e1', 'Slack', 'Window', ['Window'], { x: 0, y: 0, w: 100, h: 100 }), window: 9, count: 1, truncated: false }
    t.ex.fail.screenshot = new ExecutorError('failed', 'screenshot: window is minimized: restore it first (op focus)')
    const info = textOf(await t.mcp.call('a1', 'ComputerElements', { window: 9, withImage: true })) as { hint?: string; imageError?: string; elements: unknown[] }
    assert.match(String(info.hint), /again/)
    assert.match(String(info.imageError), /minimized/)
    assert.equal(info.elements.length, 1)
  })

  test('act: names go to the executor\'s, the id may be the mark number, and bad input is refused before it', async () => {
    const t = setup()
    t.ex.answer.act = { action: 'set', state: 'hello' }
    const set = textOf(await t.mcp.call('a1', 'ComputerAct', { id: 'e12', do: 'set_value', value: 'hello' }))
    assert.deepEqual(set, { acted: true, id: 'e12', did: 'set_value', state: 'hello' })
    await t.mcp.call('a1', 'ComputerAct', { id: 12, do: 'scroll_into_view' })
    await t.mcp.call('a1', 'ComputerAct', { id: '7', do: 'expand' })
    assert.deepEqual(t.ex.of('act'), [{ id: 'e12', action: 'set', value: 'hello' }, { id: 'e12', action: 'scroll_into_view' }, { id: 'e7', action: 'expand' }])
    for (const bad of [{ id: 'save', do: 'invoke' }, { id: 'e1', do: 'explode' }, { id: 'e1', do: 'set_value' }, { do: 'invoke' }]) {
      assert.equal((await t.mcp.call('a1', 'ComputerAct', bad)).isError, true, JSON.stringify(bad))
    }
    assert.equal(t.ex.of('act').length, 3)
  })

  test('windows, focus, open and clipboard', async () => {
    const t = setup()
    const win = { window: 7, title: 'Notes', class: 'Notepad', pid: 44, process: 'notepad', rect: { x: 1, y: 2, w: 3, h: 4 }, frame: null, visible: true, minimized: false, cloaked: false, foreground: true, z: 1 }
    t.ex.answer.windows = { windows: [win, { ...win, window: 8, title: 'Other', minimized: true, foreground: false }], count: 2 }
    const list = textOf(await t.mcp.call('a1', 'ComputerWindows', { title: 'no' })) as { count: number; windows: Array<Record<string, unknown>> }
    assert.deepEqual(t.ex.of('windows'), [{ title: 'no' }])
    assert.deepEqual(list.windows[0], { window: 7, title: 'Notes', process: 'notepad', pid: 44, rect: { x: 1, y: 2, w: 3, h: 4 }, foreground: true })
    assert.equal(list.windows[1]!.minimized, true)

    t.ex.answer.focus = { foreground: true, returned: true, attached: false }
    assert.deepEqual(textOf(await t.mcp.call('a1', 'ComputerFocus', { window: 8 })), { window: 8, foreground: true })
    assert.deepEqual(t.ex.of('focus'), [{ window: 8 }])
    assert.equal((await t.mcp.call('a1', 'ComputerFocus', {})).isError, true)
    assert.equal((await t.mcp.call('a1', 'ComputerFocus', { window: 0 })).isError, true)

    t.ex.answer.open = { started: true, pid: 99, process: 'notepad', exited: false, exitCode: null, windows: [win] }
    const opened = textOf(await t.mcp.call('a1', 'ComputerOpen', { target: 'notepad', args: 'a.txt', waitSeconds: 2 })) as { opened: boolean; pid: number; process: string; windows: unknown[] }
    assert.deepEqual(t.ex.of('open'), [{ target: 'notepad', args: 'a.txt', waitMs: 2000 }])
    assert.deepEqual([opened.opened, opened.pid, opened.process, opened.windows.length], [true, 99, 'notepad', 1])
    t.ex.answer.open = { started: true, pid: null, process: null, exited: false, exitCode: null, windows: [] }
    assert.match(String((textOf(await t.mcp.call('a1', 'ComputerOpen', { target: 'https://example.com' })) as { note: string }).note), /no new window/)
    assert.equal((await t.mcp.call('a1', 'ComputerOpen', { target: '  ' })).isError, true)

    assert.deepEqual(textOf(await t.mcp.call('a1', 'ComputerClipboard', { mode: 'write', text: 'olá' })), { written: 3 })
    assert.deepEqual(t.ex.of('clipboard')[0], { mode: 'write', text: 'olá' })
    t.ex.answer.clipboard = { text: 'x'.repeat(100_005), hasText: true, formats: ['UnicodeText'] }
    const read = textOf(await t.mcp.call('a1', 'ComputerClipboard', { mode: 'read' })) as { text: string; length: number; truncated: boolean }
    assert.deepEqual([read.text.length, read.length, read.truncated], [100_000, 100_005, true])
    t.ex.answer.clipboard = { text: null, hasText: false, formats: ['Bitmap'] }
    assert.deepEqual(textOf(await t.mcp.call('a1', 'ComputerClipboard', { mode: 'read' })), { hasText: false, formats: ['Bitmap'] })
    assert.equal((await t.mcp.call('a1', 'ComputerClipboard', { mode: 'erase' })).isError, true)
  })

  test('wait for an element: polls every half second, answers with the element, fails at the timeout', async () => {
    let clock = 1_000
    const ex = new FakeExecutor()
    const slept: number[] = []
    const mcp = new ComputerMcp({ executor: () => ex, now: () => clock, sleep: async ms => { slept.push(ms); clock += ms } })
    ex.findMisses = 2
    ex.answer.find = { found: true, window: 7, checked: 9, element: el('e8', 'Done', 'Button', ['Invoke'], { x: 200, y: 150, w: 80, h: 30 }) }
    const ok = textOf(await mcp.call('a1', 'ComputerWait', { name: 'done', role: 'Button', window: 7 })) as { found: boolean; waited: number; element: { id: string; actions: string[] } }
    assert.deepEqual(ex.of('find'), [{ window: 7, name: 'done', role: 'Button' }, { window: 7, name: 'done', role: 'Button' }, { window: 7, name: 'done', role: 'Button' }])
    assert.deepEqual(slept, [500, 500])
    assert.deepEqual([ok.found, ok.waited, ok.element.id, ok.element.actions], [true, 1, 'e8', ['invoke', 'focus']])

    slept.length = 0
    ex.findMisses = 999
    const late = await mcp.call('a1', 'ComputerWait', { name: 'never', timeout: 2 })
    assert.equal(late.isError, true)
    assert.match(String(late.content[0]!.text), /timed out after 2s.*"never".*foreground/)
    assert.equal(slept.reduce((a, b) => a + b, 0), 2000)
    // neither a condition nor seconds is an error; a plain wait is unchanged
    assert.equal((await mcp.call('a1', 'ComputerWait', {})).isError, true)
    assert.deepEqual(textOf(await mcp.call('a1', 'ComputerWait', { seconds: 1 })), { waited: 1 })
  })

  test('window validation: 0, negatives, fractions and text never reach the executor and point to ComputerWindows', async () => {
    const t = setup()
    for (const [tool, args] of [['ComputerScreenshot', { window: 0 }], ['ComputerScreenshot', { window: -4 }], ['ComputerElements', { window: 1.5 }], ['ComputerElements', { window: '12' }], ['ComputerWait', { name: 'x', window: 0 }], ['ComputerFocus', { window: 0 }]] as const) {
      const r = await t.mcp.call('a1', tool, args)
      assert.equal(r.isError, true, `${tool} ${JSON.stringify(args)}`)
      assert.match(String(r.content[0]!.text), /ComputerWindows/)
    }
    assert.equal(t.ex.calls.length, 0)
    assert.equal(t.ex.shots.length, 0)
    // a window that does not exist: the executor says so and the message points to ComputerWindows too
    t.ex.fail.screenshot = new ExecutorError('failed', 'screenshot: invalid window')
    const gone = await t.mcp.call('a1', 'ComputerScreenshot', { window: 123456 })
    assert.match(String(gone.content[0]!.text), /does not exist.*ComputerWindows/)
  })

  test('batch takes act, focus, open and clipboard', async () => {
    const t = setup()
    t.ex.answer.act = { action: 'invoke', state: null }
    t.ex.answer.focus = { foreground: true, returned: true, attached: false }
    t.ex.answer.open = { started: true, pid: 5, process: 'calc', exited: false, exitCode: null, windows: [] }
    t.ex.answer.find = { found: true, window: 3, checked: 1, element: el('e9', 'OK', 'Button', ['Invoke'], { x: 1, y: 1, w: 10, h: 10 }) }
    // In a batch item "action" names the tool; ComputerAct's own argument is `do` and ComputerClipboard's is `mode`.
    const r = await t.mcp.call('a1', 'ComputerBatch', {
      actions: [
        { action: 'open', target: 'calc', waitSeconds: 0 }, { action: 'focus', window: 3 }, { action: 'act', id: 'e2', do: 'invoke' },
        { action: 'clipboard', mode: 'write', text: 'hi' }, { action: 'wait', name: 'ok', window: 3 }, { action: 'clipboard', mode: 'write' },
      ],
    })
    assert.equal(r.isError, true)
    const info = textOf(r) as { done: Array<{ action: string }>; failed: { index: number; action: string } }
    assert.deepEqual(info.done.map(d => d.action), ['open', 'focus', 'act', 'clipboard', 'wait'])
    assert.deepEqual([info.failed.index, info.failed.action], [5, 'clipboard']) // a write with no text
    assert.deepEqual(t.ex.of('act'), [{ id: 'e2', action: 'invoke' }])
    assert.deepEqual(t.ex.of('clipboard'), [{ mode: 'write', text: 'hi' }])
    for (const name of ['act', 'focus', 'open', 'clipboard']) assert.ok((BATCH_ACTIONS as readonly string[]).includes(name))
  })
})

describe('tether-computer: the stale-image guard (M6)', () => {
  function guarded() {
    const ex = new FakeExecutor()
    ex.withRefs = true
    const mcp = new ComputerMcp({ executor: () => ex, sleep: async () => undefined })
    return { ex, mcp }
  }

  test('an explicit shot sends the guard with the capture\'s ref and the image point; no shot, no guard', async () => {
    const t = guarded()
    await t.mcp.call('a1', 'ComputerScreenshot', {})
    await t.mcp.call('a1', 'ComputerClick', { x: 100, y: 50 })
    await t.mcp.call('a1', 'ComputerClick', { x: 100, y: 50, shot: 's1' })
    await t.mcp.call('a1', 'ComputerMove', { x: 10, y: 20, shot: 's1' })
    await t.mcp.call('a1', 'ComputerDrag', { path: [{ x: 1, y: 2 }, { x: 30, y: 40 }], shot: 's1' })
    await t.mcp.call('a1', 'ComputerScroll', { x: 5, y: 6, dy: 1, shot: 's1' })
    await t.mcp.call('a1', 'ComputerMouseDown', { x: 7, y: 8, shot: 's1' })
    await t.mcp.call('a1', 'ComputerScroll', { dy: 1, shot: 's1' }) // no point, nothing to guard
    const guardOf = (op: string, i = 0) => (t.ex.of(op)[i] as { guard?: unknown }).guard
    assert.equal(guardOf('click', 0), undefined)
    assert.deepEqual(guardOf('click', 1), { ref: 100, x: 100, y: 50 })
    assert.deepEqual(guardOf('move'), { ref: 100, x: 10, y: 20 })
    assert.deepEqual(guardOf('drag'), { ref: 100, x: 1, y: 2 })
    assert.deepEqual(guardOf('scroll', 0), { ref: 100, x: 5, y: 6 })
    assert.deepEqual(guardOf('mouse_down'), { ref: 100, x: 7, y: 8 })
    assert.equal(guardOf('scroll', 1), undefined)
  })

  test('when the executor refuses, the model reads "the screen changed since capture <shot>"; without a shot the error is left alone', async () => {
    const t = guarded()
    await t.mcp.call('a1', 'ComputerScreenshot', {})
    t.ex.fail.click = new ExecutorError('failed', 'click: refused: the screen changed around the point since the capture (3 of 64 blocks differ)')
    const stale = await t.mcp.call('a1', 'ComputerClick', { x: 100, y: 50, shot: 's1' })
    assert.equal(stale.isError, true)
    assert.match(String(stale.content[0]!.text), /the screen changed since capture s1; take another screenshot/)
    const plain = await t.mcp.call('a1', 'ComputerClick', { x: 100, y: 50 })
    assert.match(String(plain.content[0]!.text), /refused: the screen changed around the point/)
  })
})
