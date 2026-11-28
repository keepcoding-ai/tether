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

  call = (async (op: string, args: Record<string, unknown>) => {
    this.calls.push({ op, args })
    if (this.fail[op]) throw this.fail[op]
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
    const shotId = this.reg.add(g)
    return {
      format: 'jpeg', mime: 'image/jpeg', width: g.width, height: g.height, srcWidth: g.srcWidth, srcHeight: g.srcHeight, scale: k, origin: g.origin,
      source: args.hwnd !== undefined ? 'window' : args.region ? 'region' : args.monitor !== undefined ? 'monitor' : 'screen', pwOk: true, bytes: 4, captureMs: 1, totalMs: 1, base64: 'QUJD', shotId,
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
    assert.deepEqual(names, ['ComputerScreenshot', 'ComputerZoom', 'ComputerDisplays', 'ComputerCursor', 'ComputerClick', 'ComputerMove', 'ComputerDrag', 'ComputerMouseDown', 'ComputerMouseUp', 'ComputerScroll', 'ComputerType', 'ComputerKey', 'ComputerWait', 'ComputerBatch'])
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

  test('screenshot of a display or a window goes to the executor as monitor / hwnd', async () => {
    const t = setup()
    await t.mcp.call('a1', 'ComputerScreenshot', { display: 0 })
    await t.mcp.call('a1', 'ComputerScreenshot', { window: 4242 })
    assert.deepEqual(t.ex.shots, [{ monitor: 0 }, { hwnd: 4242 }])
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
