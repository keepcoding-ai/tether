// The MCP server `tether-computer`, inside tetherd: one backend object per slot (McpBackend, served by the daemon's HTTP
// host, src/daemon/mcp-http.ts), all of them sharing the daemon's single executor (executor-host.ts). Raw JSON-RPC, in the
// mold of the door's server (src/daemon/door/mcp.ts): initialize, ping, tools/list, tools/call.
//
// Coordinates: every x, y an agent gives is in the space of the last screenshot OF THAT SLOT (its shotId is kept per slot,
// in a map with a cap), or of the capture named by `shot`. Before any screenshot, the space is that of a full-screen capture
// at the default size (what ComputerScreenshot would return), so an agent can act from ComputerDisplays alone. A zoom does
// not move the slot's space (its shotId is returned for `shot`). No restriction on the agent: no approval, no app list.
// Executor and geometry errors come back as MCP tool errors (isError) with a message the model can act on.
import type { McpBackend, McpTransport } from '../../src/daemon/mcp-http.ts'
import { LEGACY_REVISIONS } from '../../src/daemon/ronda-channel.ts'
import { ExecutorError, type ExecutorHost } from './executor-host.ts'
import type { DisplaysResult, Modifier, MouseButton, Rect, ScreenshotArgs } from './executor-protocol.ts'
import { captureSize, GeometryError, imageToScreen, type Point, type ShotGeometry } from './geometry.ts'

/** The MCP server's name, the prefix of the agents' tools (`mcp__tether-computer__*`). Unique among the extensions' servers. */
export const MCP_SERVER_NAME = 'tether-computer'

/** What the server uses of the daemon's executor host (a fake in tests). */
export type ComputerExecutor = Pick<ExecutorHost, 'call' | 'screenshot' | 'toScreen' | 'geometryOf'>

/** Slots whose last capture is remembered (the least recently used goes first). */
export const SLOT_CAP = 256
/** Captures whose window handle is remembered, for a zoom of a window capture (the oldest goes first). */
export const SHOT_META_CAP = 512
/** The longest ComputerWait, in seconds. */
export const MAX_WAIT_S = 300
/** How long the default space (the virtual screen) is reused before asking the executor again. */
const DISPLAYS_TTL_MS = 2000

type Json = Record<string, unknown>
type Id = string | number
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A wrong argument from the model: the message says what to send instead. */
export class ToolInputError extends Error {}

export interface ToolResult { content: Json[]; isError?: boolean }

interface Image { base64: string; mime: string }
/** What one action produced: data for the text part, and an image when it captured. */
interface Outcome { data: Json; image?: Image }

// ---- argument readers ------------------------------------------------------------------------------------------------

function num(a: Json, k: string, opts: { min?: number; max?: number; optional?: boolean } = {}): number | undefined {
  const v = a[k]
  if (v === undefined || v === null) {
    if (opts.optional) return undefined
    throw new ToolInputError(`"${k}" is required`)
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ToolInputError(`"${k}" must be a number`)
  if (opts.min !== undefined && v < opts.min) throw new ToolInputError(`"${k}" must be at least ${opts.min}`)
  if (opts.max !== undefined && v > opts.max) throw new ToolInputError(`"${k}" must be at most ${opts.max}`)
  return v
}
const req = (a: Json, k: string, opts: { min?: number; max?: number } = {}): number => num(a, k, opts)!
const opt = (a: Json, k: string, opts: { min?: number; max?: number } = {}): number | undefined => num(a, k, { ...opts, optional: true })

function str(a: Json, k: string, optional = false): string | undefined {
  const v = a[k]
  if (v === undefined || v === null) { if (optional) return undefined; throw new ToolInputError(`"${k}" is required`) }
  if (typeof v !== 'string') throw new ToolInputError(`"${k}" must be a string`)
  return v
}

const BUTTONS: readonly MouseButton[] = ['left', 'right', 'middle', 'back', 'forward']
const MODIFIERS: readonly Modifier[] = ['ctrl', 'shift', 'alt', 'win']

function button(a: Json): MouseButton | undefined {
  const b = str(a, 'button', true)
  if (b === undefined) return undefined
  if (!BUTTONS.includes(b as MouseButton)) throw new ToolInputError(`"button" must be one of ${BUTTONS.join(', ')}`)
  return b as MouseButton
}

function modifiers(a: Json): Modifier[] | undefined {
  const v = a.modifiers
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v) || v.some(m => !MODIFIERS.includes(m as Modifier))) throw new ToolInputError(`"modifiers" must be a list of ${MODIFIERS.join(', ')}`)
  return v as Modifier[]
}

function region(v: unknown, k = 'region'): Rect {
  if (!isObject(v)) throw new ToolInputError(`"${k}" must be an object { x, y, w, h }`)
  const r = { x: req(v, 'x', { min: 0 }), y: req(v, 'y', { min: 0 }), w: req(v, 'w', { min: 1 }), h: req(v, 'h', { min: 1 }) }
  return r
}

// ---- the tools -------------------------------------------------------------------------------------------------------

const COORDS = 'x and y are pixels of the latest ComputerScreenshot image of this agent (or of the capture named by `shot`); before any screenshot they are pixels of a full-screen screenshot at the default size (see ComputerDisplays.defaultSpace).'
const SHOT_PROP = { shot: { type: 'string', description: 'Optional shotId of an earlier capture (screenshot or zoom) whose image space x and y refer to. Default: the latest ComputerScreenshot of this agent.' } }
const POINT_PROPS = { x: { type: 'number', description: 'Horizontal pixel in the image space.' }, y: { type: 'number', description: 'Vertical pixel in the image space.' } }
const BUTTON_PROP = { button: { type: 'string', enum: BUTTONS, description: 'Mouse button. Default left.' } }
const MODS_PROP = { modifiers: { type: 'array', items: { type: 'string', enum: MODIFIERS }, description: 'Keys held during the action.' } }
const REGION_SCHEMA = {
  type: 'object', description: 'A rectangle in the image space (same space as x, y).',
  properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } }, required: ['x', 'y', 'w', 'h'],
}

const SCREENSHOT_PROPS = {
  display: { type: 'integer', description: 'Capture only this monitor (its index from ComputerDisplays).' },
  window: { type: 'integer', description: 'Capture only this window, by its handle (hwnd), even when covered by others. Not minimized.' },
  region: { ...REGION_SCHEMA, description: 'Capture only this rectangle, given in the current image space (the latest screenshot, or `shot`). With `window`, it cuts the window capture.' },
  ...SHOT_PROP,
}

/** The actions ComputerBatch runs (the tool of the same name, without the `Computer` prefix). */
export const BATCH_ACTIONS = ['click', 'move', 'drag', 'mouse_down', 'mouse_up', 'scroll', 'type', 'key', 'wait', 'cursor'] as const
type BatchAction = typeof BATCH_ACTIONS[number]

const TOOL_OF: Record<BatchAction, string> = {
  click: 'ComputerClick', move: 'ComputerMove', drag: 'ComputerDrag', mouse_down: 'ComputerMouseDown', mouse_up: 'ComputerMouseUp',
  scroll: 'ComputerScroll', type: 'ComputerType', key: 'ComputerKey', wait: 'ComputerWait', cursor: 'ComputerCursor',
}

export const TOOLS: readonly Json[] = [
  {
    name: 'ComputerScreenshot',
    description: 'Capture the screen of this Windows computer and return the image. Default: the whole screen (all monitors). Optionally one monitor (`display`), one window (`window`, its hwnd), or a `region`. The image may be scaled down; the text part gives its shotId, width and height. From now on, x and y of the other Computer tools are pixels of THIS image, until the next screenshot.',
    inputSchema: { type: 'object', properties: SCREENSHOT_PROPS },
  },
  {
    name: 'ComputerZoom',
    description: 'Look closer: capture a region of the current image space (the latest screenshot, or `shot`) at full resolution, scaled down only to the default size, and return the image. It does not change the space of the other tools; to act on the zoomed image, pass its shotId as `shot`.',
    inputSchema: { type: 'object', properties: { region: REGION_SCHEMA, ...SHOT_PROP }, required: ['region'] },
  },
  {
    name: 'ComputerDisplays',
    description: 'List the monitors (index, position, size, DPI scale, which is primary) in screen pixels, and `defaultSpace`: the size of a full-screen screenshot at the default size, with each monitor in that space (the coordinates before any screenshot).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'ComputerCursor',
    description: 'Where the mouse pointer is: in screen pixels, and in the image space of the latest screenshot when it lies inside it.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'ComputerClick',
    description: `Move the mouse to (x, y) and click. ${COORDS} \`times\` 2 is a double click, 3 a triple click.`,
    inputSchema: { type: 'object', properties: { ...POINT_PROPS, ...BUTTON_PROP, times: { type: 'integer', minimum: 1, maximum: 3, description: 'Clicks in a row. Default 1.' }, ...MODS_PROP, ...SHOT_PROP }, required: ['x', 'y'] },
  },
  {
    name: 'ComputerMove',
    description: `Move the mouse pointer to (x, y) without clicking (hover). ${COORDS}`,
    inputSchema: { type: 'object', properties: { ...POINT_PROPS, ...SHOT_PROP }, required: ['x', 'y'] },
  },
  {
    name: 'ComputerDrag',
    description: `Press a mouse button at the first point of \`path\`, move through each point in order, release at the last. ${COORDS}`,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'array', minItems: 2, maxItems: 256, items: { type: 'object', properties: POINT_PROPS, required: ['x', 'y'] }, description: 'At least 2 points: from, (via...), to.' },
        ...BUTTON_PROP, ...MODS_PROP, ...SHOT_PROP,
      },
      required: ['path'],
    },
  },
  {
    name: 'ComputerMouseDown',
    description: `Press and hold a mouse button, at (x, y) when given, else where the pointer is. Release it with ComputerMouseUp. ${COORDS}`,
    inputSchema: { type: 'object', properties: { ...POINT_PROPS, ...BUTTON_PROP, ...SHOT_PROP } },
  },
  {
    name: 'ComputerMouseUp',
    description: `Release a mouse button, at (x, y) when given, else where the pointer is. ${COORDS}`,
    inputSchema: { type: 'object', properties: { ...POINT_PROPS, ...BUTTON_PROP, ...SHOT_PROP } },
  },
  {
    name: 'ComputerScroll',
    description: `Turn the mouse wheel, over (x, y) when given, else where the pointer is. dy > 0 scrolls down, dy < 0 up; dx > 0 scrolls right, dx < 0 left. The unit is one wheel notch (up to 200). ${COORDS}`,
    inputSchema: {
      type: 'object',
      properties: { ...POINT_PROPS, dx: { type: 'integer', description: 'Horizontal notches. Default 0.' }, dy: { type: 'integer', description: 'Vertical notches. Default 0.' }, ...MODS_PROP, ...SHOT_PROP },
    },
  },
  {
    name: 'ComputerType',
    description: 'Type text into the window that has the keyboard focus, as if typed on the keyboard (any Unicode; "\\n" is Enter, "\\t" is Tab). Click the target field first.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' }, delayMs: { type: 'integer', minimum: 0, maximum: 1000, description: 'Pause after each character, for apps that drop fast input. Default 0.' } }, required: ['text'] },
  },
  {
    name: 'ComputerKey',
    description: 'Press a key or a combination, e.g. "enter", "ctrl+c", "alt+tab", "win+r", "ctrl+shift+esc", "f5", "pagedown". `repeat` presses it again; `hold` keeps it down for some seconds; `down` or `up` only presses or only releases (to hold a modifier across other actions).',
    inputSchema: {
      type: 'object',
      properties: {
        keys: { type: 'string', description: 'Key names joined by "+": letters, digits, f1-f24, enter, tab, esc, space, backspace, delete, home, end, pageup, pagedown, left, up, right, down, ctrl, shift, alt, win, and punctuation.' },
        repeat: { type: 'integer', minimum: 1, maximum: 200 }, hold: { type: 'number', minimum: 0, maximum: 30, description: 'Seconds.' },
        down: { type: 'boolean' }, up: { type: 'boolean' },
      },
      required: ['keys'],
    },
  },
  {
    name: 'ComputerWait',
    description: `Wait some seconds (up to ${MAX_WAIT_S}) for the screen to settle (an app opening, a page loading), then go on.`,
    inputSchema: { type: 'object', properties: { seconds: { type: 'number', minimum: 0, maximum: MAX_WAIT_S } }, required: ['seconds'] },
  },
  {
    name: 'ComputerBatch',
    description: `Run several actions in order, in one call: each item is { "action": one of ${BATCH_ACTIONS.join(', ')}, ...the arguments of the Computer tool of that name }. Stops at the first error and says which actions did not run. With \`screenshot\`, it ends with a capture (true for the whole screen, or the arguments of ComputerScreenshot), taken also after an error.`,
    inputSchema: {
      type: 'object',
      properties: {
        actions: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', properties: { action: { type: 'string', enum: BATCH_ACTIONS } }, required: ['action'] } },
        screenshot: { description: 'true, or an object with the arguments of ComputerScreenshot.', anyOf: [{ type: 'boolean' }, { type: 'object', properties: SCREENSHOT_PROPS }] },
      },
      required: ['actions'],
    },
  },
]

export const INSTRUCTIONS = [
  'These tools see and drive the screen, mouse and keyboard of this Windows computer, as the person at it would.',
  'Start with ComputerScreenshot; x and y of every other tool are pixels of the latest screenshot image of yours (or of the capture named by `shot`).',
  'Take a new screenshot after acting to see the result. Use ComputerZoom to read small text, and ComputerBatch to chain several actions in one call.',
].join(' ')

// ---- the server ------------------------------------------------------------------------------------------------------

export interface ComputerMcpOptions {
  /** The daemon's executor host, made at the first tool call (never at activation). */
  executor(): ComputerExecutor
  log?(msg: string): void
  slotCap?: number
  /** Injected in tests. */
  sleep?(ms: number): Promise<void>
  now?(): number
}

export class ComputerMcp {
  private readonly o: ComputerMcpOptions
  private readonly slotCap: number
  /** Per slot, the shotId of its latest screenshot (insertion order = least recently used first). */
  private readonly last = new Map<string, string>()
  /** Per capture, the window it was taken of (a zoom of a window capture cuts the same window). */
  private readonly shotWindow = new Map<string, number>()
  private displays: { at: number; value: DisplaysResult } | undefined
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number

  constructor(o: ComputerMcpOptions) {
    this.o = o
    this.slotCap = Math.max(1, o.slotCap ?? SLOT_CAP)
    this.sleep = o.sleep ?? (ms => new Promise(r => setTimeout(r, ms)))
    this.now = o.now ?? Date.now
  }

  /** The server of one slot (McpBackendSpec.create). */
  backendFor(slotId: string): McpBackend { return new ComputerBackend(slotId, this) }

  /** The slot's run is over: what it remembered goes. */
  forget(slotId: string): void { this.last.delete(slotId) }

  /** The latest screenshot of a slot (tests, the batch). */
  lastShotOf(slotId: string): string | undefined { return this.last.get(slotId) }

  tools(): readonly Json[] { return TOOLS }

  /** `tools/call`. Never rejects: every failure is a tool error the model reads. */
  async call(slotId: string, name: string, args: Json): Promise<ToolResult> {
    try {
      if (name === 'ComputerBatch') return await this.batch(slotId, args)
      const out = await this.run(slotId, name, args)
      return resultOf(out)
    } catch (e) {
      return errorResult(e)
    }
  }

  // ---- actions ----

  private ex(): ComputerExecutor { return this.o.executor() }

  private async run(slotId: string, name: string, a: Json): Promise<Outcome> {
    switch (name) {
      case 'ComputerScreenshot': return this.screenshot(slotId, a)
      case 'ComputerZoom': return this.zoom(slotId, a)
      case 'ComputerDisplays': return this.displaysTool()
      case 'ComputerCursor': return this.cursor(slotId)
      case 'ComputerClick': {
        const p = await this.point(slotId, a)
        const times = opt(a, 'times', { min: 1, max: 3 })
        if (times !== undefined && !Number.isInteger(times)) throw new ToolInputError('"times" must be 1, 2 or 3')
        const b = button(a), m = modifiers(a)
        const r = await this.ex().call('click', { ...p, ...(b ? { button: b } : {}), ...(times ? { times: times as 1 | 2 | 3 } : {}), ...(m ? { modifiers: m } : {}) })
        return { data: { clicked: true, screen: { x: r.x, y: r.y } } }
      }
      case 'ComputerMove': {
        const p = await this.point(slotId, a)
        await this.ex().call('move', p)
        return { data: { moved: true, screen: p } }
      }
      case 'ComputerDrag': {
        const raw = a.path
        if (!Array.isArray(raw) || raw.length < 2) throw new ToolInputError('"path" must be a list of at least 2 points { x, y }')
        if (raw.length > 256) throw new ToolInputError('"path" has more than 256 points')
        const space = await this.space(slotId, str(a, 'shot', true))
        const path = raw.map((p, i) => {
          if (!isObject(p)) throw new ToolInputError(`path[${i}] must be { x, y }`)
          return this.convert(space, req(p, 'x'), req(p, 'y'))
        })
        const b = button(a), m = modifiers(a)
        const r = await this.ex().call('drag', { path, ...(b ? { button: b } : {}), ...(m ? { modifiers: m } : {}) })
        return { data: { dragged: true, points: r.points } }
      }
      case 'ComputerMouseDown':
      case 'ComputerMouseUp': {
        const p = a.x !== undefined || a.y !== undefined ? await this.point(slotId, a) : undefined
        const b = button(a)
        const op = name === 'ComputerMouseDown' ? 'mouse_down' : 'mouse_up'
        await this.ex().call(op, { ...(p ?? {}), ...(b ? { button: b } : {}) })
        return { data: { button: b ?? 'left', pressed: op === 'mouse_down' } }
      }
      case 'ComputerScroll': {
        const p = a.x !== undefined || a.y !== undefined ? await this.point(slotId, a) : undefined
        const dx = opt(a, 'dx', { min: -200, max: 200 }) ?? 0
        const dy = opt(a, 'dy', { min: -200, max: 200 }) ?? 0
        if (!Number.isInteger(dx) || !Number.isInteger(dy)) throw new ToolInputError('"dx" and "dy" must be whole notches')
        const m = modifiers(a)
        await this.ex().call('scroll', { ...(p ?? {}), dx, dy, ...(m ? { modifiers: m } : {}) })
        return { data: { scrolled: true, dx, dy } }
      }
      case 'ComputerType': {
        const text = str(a, 'text')!
        const delayMs = opt(a, 'delayMs', { min: 0, max: 1000 }) ?? 0
        const r = await this.ex().call('type', { text, ...(delayMs ? { delayMs } : {}) }, { timeoutMs: 30_000 + text.length * (delayMs + 2) })
        return { data: { typed: r.chars } }
      }
      case 'ComputerKey': {
        const keys = str(a, 'keys')!
        const repeat = opt(a, 'repeat', { min: 1, max: 200 })
        const hold = opt(a, 'hold', { min: 0, max: 30 })
        const down = a.down === true, up = a.up === true
        if (down && up) throw new ToolInputError('"down" and "up" are exclusive')
        const timeoutMs = 30_000 + (repeat ?? 1) * ((hold ?? 0) * 1000 + 50)
        await this.ex().call('key', { keys, ...(repeat ? { repeat } : {}), ...(hold ? { hold } : {}), ...(down ? { down } : {}), ...(up ? { up } : {}) }, { timeoutMs })
        return { data: { pressed: keys, ...(down ? { held: true } : {}), ...(up ? { released: true } : {}) } }
      }
      case 'ComputerWait': {
        const s = req(a, 'seconds', { min: 0, max: MAX_WAIT_S })
        await this.sleep(Math.round(s * 1000))
        return { data: { waited: s } }
      }
      default: throw new ToolInputError(`unknown tool: ${name}`)
    }
  }

  private async screenshot(slotId: string, a: Json): Promise<Outcome> {
    const args: ScreenshotArgs = {}
    const display = opt(a, 'display', { min: 0 })
    const win = opt(a, 'window')
    if (display !== undefined && win !== undefined) throw new ToolInputError('give "display" or "window", not both')
    if (display !== undefined) args.monitor = display
    if (win !== undefined) args.hwnd = win
    if (a.region !== undefined && a.region !== null) {
      if (display !== undefined) throw new ToolInputError('give "display" or "region", not both')
      args.region = this.regionToScreen(await this.space(slotId, str(a, 'shot', true)), region(a.region))
    }
    const r = await this.ex().screenshot(args)
    this.remember(slotId, r.shotId, args.hwnd)
    return {
      data: {
        shotId: r.shotId, width: r.width, height: r.height, captured: r.source,
        ...(args.monitor !== undefined ? { display: args.monitor } : {}), ...(args.hwnd !== undefined ? { window: args.hwnd } : {}),
        screenRect: { x: r.origin.x, y: r.origin.y, w: r.srcWidth, h: r.srcHeight },
        ...(r.source.startsWith('window') && !r.pwOk ? { note: 'the window did not paint itself for the capture: the image may be blank or stale' } : {}),
      },
      ...(r.base64 ? { image: { base64: r.base64, mime: r.mime } } : {}),
    }
  }

  private async zoom(slotId: string, a: Json): Promise<Outcome> {
    const shot = str(a, 'shot', true)
    const space = await this.space(slotId, shot)
    const rect = this.regionToScreen(space, region(a.region))
    const hwnd = space.shotId ? this.shotWindow.get(space.shotId) : undefined
    const r = await this.ex().screenshot({ region: rect, ...(hwnd !== undefined ? { hwnd } : {}) })
    this.rememberWindow(r.shotId, hwnd)
    return {
      data: { shotId: r.shotId, width: r.width, height: r.height, captured: r.source, screenRect: { x: r.origin.x, y: r.origin.y, w: r.srcWidth, h: r.srcHeight }, note: `to act on this image, pass shot "${r.shotId}"` },
      ...(r.base64 ? { image: { base64: r.base64, mime: r.mime } } : {}),
    }
  }

  private async displaysTool(): Promise<Outcome> {
    const d = await this.displaysNow(true)
    const g = defaultGeometryOf(d)
    const toDefault = (r: Rect): Rect => ({
      x: Math.round((r.x - g.origin.x) * g.width / g.srcWidth), y: Math.round((r.y - g.origin.y) * g.height / g.srcHeight),
      w: Math.round(r.w * g.width / g.srcWidth), h: Math.round(r.h * g.height / g.srcHeight),
    })
    return {
      data: {
        monitors: d.monitors.map(m => ({ index: m.index, primary: m.primary, x: m.x, y: m.y, w: m.w, h: m.h, dpi: m.dpi, scale: m.scale })),
        virtual: d.virtual,
        defaultSpace: { width: g.width, height: g.height, monitors: d.monitors.map(m => ({ index: m.index, ...toDefault(m) })) },
      },
    }
  }

  private async cursor(slotId: string): Promise<Outcome> {
    const c = await this.ex().call('cursor', {})
    const shotId = this.last.get(slotId)
    const g = shotId ? this.ex().geometryOf(shotId) : undefined
    const inside = g ? screenToImage(g, c) : undefined
    return { data: { screen: { x: c.x, y: c.y }, ...(inside && shotId ? { inShot: { shot: shotId, ...inside } } : {}) } }
  }

  private async batch(slotId: string, a: Json): Promise<ToolResult> {
    const list = a.actions
    if (!Array.isArray(list) || list.length === 0) throw new ToolInputError('"actions" must be a non-empty list')
    if (list.length > 100) throw new ToolInputError('"actions" holds at most 100 items')
    const finalShot = a.screenshot === true ? {} : isObject(a.screenshot) ? a.screenshot : undefined
    const done: Json[] = []
    let failed: Json | undefined
    let i = 0
    for (; i < list.length; i++) {
      const item = list[i]
      const action = isObject(item) ? item.action : undefined
      if (typeof action !== 'string' || !(BATCH_ACTIONS as readonly string[]).includes(action)) {
        failed = { index: i, action: typeof action === 'string' ? action : null, error: `"action" must be one of ${BATCH_ACTIONS.join(', ')}` }
        break
      }
      const { action: _, ...args } = item as Json
      try {
        const out = await this.run(slotId, TOOL_OF[action as BatchAction], args)
        done.push({ index: i, action, ...out.data })
      } catch (e) {
        failed = { index: i, action, error: messageOf(e) }
        break
      }
    }
    const notRun = failed ? list.slice(i + 1).map((item, k) => ({ index: i + 1 + k, action: isObject(item) ? item.action ?? null : null })) : []
    const summary: Json = { done, ...(failed ? { failed, notRun } : {}) }
    const content: Json[] = []
    let shotFailed: string | undefined
    if (finalShot) {
      try {
        const shot = await this.screenshot(slotId, finalShot)
        summary.screenshot = shot.data
        content.push({ type: 'text', text: JSON.stringify(summary) })
        if (shot.image) content.push({ type: 'image', data: shot.image.base64, mimeType: shot.image.mime })
      } catch (e) { shotFailed = messageOf(e) }
    }
    if (shotFailed !== undefined) summary.screenshotError = shotFailed
    if (content.length === 0) content.push({ type: 'text', text: JSON.stringify(summary) })
    return { content, ...(failed || shotFailed !== undefined ? { isError: true } : {}) }
  }

  // ---- coordinates ----

  /** The image space x, y refer to: a capture (`shot`, else the slot's latest), else the default full-screen space. */
  private async space(slotId: string, shot: string | undefined): Promise<{ shotId?: string; g: ShotGeometry }> {
    const id = shot ?? this.last.get(slotId)
    if (id !== undefined) {
      const g = this.ex().geometryOf(id)
      if (!g) throw new GeometryError(`unknown capture "${id}" (too old, or never taken): take a new ComputerScreenshot`)
      return { shotId: id, g }
    }
    return { g: defaultGeometryOf(await this.displaysNow(false)) }
  }

  private convert(space: { shotId?: string; g: ShotGeometry }, x: number, y: number): Point {
    return space.shotId !== undefined ? this.ex().toScreen(space.shotId, x, y) : imageToScreen(space.g, x, y)
  }

  private async point(slotId: string, a: Json): Promise<Point> {
    const x = req(a, 'x'), y = req(a, 'y')
    return this.convert(await this.space(slotId, str(a, 'shot', true)), x, y)
  }

  private regionToScreen(space: { shotId?: string; g: ShotGeometry }, r: Rect): Rect {
    const tl = this.convert(space, r.x, r.y)
    const right = Math.min(space.g.width, r.x + r.w), bottom = Math.min(space.g.height, r.y + r.h)
    const br = this.convert(space, right, bottom)
    // The bottom-right corner on the image's edge maps to the last pixel: the rectangle includes it.
    return { x: tl.x, y: tl.y, w: Math.max(1, br.x - tl.x + (right >= space.g.width ? 1 : 0)), h: Math.max(1, br.y - tl.y + (bottom >= space.g.height ? 1 : 0)) }
  }

  private async displaysNow(fresh: boolean): Promise<DisplaysResult> {
    const t = this.now()
    if (!fresh && this.displays && t - this.displays.at < DISPLAYS_TTL_MS) return this.displays.value
    const value = await this.ex().call('displays', {})
    this.displays = { at: t, value }
    return value
  }

  private remember(slotId: string, shotId: string, hwnd: number | undefined): void {
    this.last.delete(slotId)
    this.last.set(slotId, shotId)
    while (this.last.size > this.slotCap) this.last.delete(this.last.keys().next().value as string)
    this.rememberWindow(shotId, hwnd)
  }

  private rememberWindow(shotId: string, hwnd: number | undefined): void {
    if (hwnd === undefined) return
    this.shotWindow.set(shotId, hwnd)
    while (this.shotWindow.size > SHOT_META_CAP) this.shotWindow.delete(this.shotWindow.keys().next().value as string)
  }

  /** @internal The `initialize` result. */
  initializeResult(asked: unknown): Json {
    const want = typeof asked === 'string' ? asked : ''
    return {
      protocolVersion: LEGACY_REVISIONS.includes(want) ? want : LEGACY_REVISIONS.at(-1)!,
      serverInfo: { name: MCP_SERVER_NAME, version: '0.1.0' },
      capabilities: { tools: {} },
      instructions: INSTRUCTIONS,
    }
  }
}

/** The space of a full-screen capture at the default size, for the virtual screen of `d`. */
export function defaultGeometryOf(d: DisplaysResult): ShotGeometry {
  const v = d.virtual
  const s = captureSize(v.w, v.h)
  return { origin: { x: v.x, y: v.y }, srcWidth: v.w, srcHeight: v.h, width: s.width, height: s.height }
}

/** A screen point in a capture's image space, or undefined when it lies outside. */
export function screenToImage(g: ShotGeometry, p: Point): Point | undefined {
  const dx = p.x - g.origin.x, dy = p.y - g.origin.y
  if (dx < 0 || dy < 0 || dx >= g.srcWidth || dy >= g.srcHeight) return undefined
  return { x: Math.round(dx * g.width / g.srcWidth), y: Math.round(dy * g.height / g.srcHeight) }
}

function messageOf(e: unknown): string {
  if (e instanceof ExecutorError) {
    const hint = e.code === 'unavailable' ? ' (computer use is not available right now on this machine)'
      : e.code === 'timeout' ? ' (try again; take a screenshot to see the state)'
      : e.code === 'crashed' ? ' (it restarts by itself at the next call)'
      : ''
    return `computer executor ${e.code}: ${e.message}${hint}`
  }
  if (e instanceof GeometryError || e instanceof ToolInputError) return e.message
  return e instanceof Error ? e.message : String(e)
}

function errorResult(e: unknown): ToolResult {
  return { content: [{ type: 'text', text: messageOf(e) }], isError: true }
}

function resultOf(out: Outcome): ToolResult {
  const content: Json[] = [{ type: 'text', text: JSON.stringify(out.data) }]
  if (out.image) content.unshift({ type: 'image', data: out.image.base64, mimeType: out.image.mime })
  return { content }
}

/** One slot's server: the handshake and the tools, bound to the session the HTTP host hands it. */
class ComputerBackend implements McpBackend {
  private transport: McpTransport | undefined
  private readonly slotId: string
  private readonly owner: ComputerMcp
  constructor(slotId: string, owner: ComputerMcp) { this.slotId = slotId; this.owner = owner }

  async connect(t: McpTransport): Promise<void> {
    const previous = this.transport
    this.transport = undefined
    await previous?.close()
    this.transport = t
    t.onmessage = raw => {
      if (!isObject(raw)) return
      const m = raw as { id?: Id; method?: unknown; params?: unknown }
      if (typeof m.method !== 'string' || m.id === undefined) return // notifications and answers
      const id = m.id
      const reply = (body: Json): void => { void t.send({ jsonrpc: '2.0', id, ...body }) }
      const params = isObject(m.params) ? m.params : {}
      if (m.method === 'initialize') reply({ result: this.owner.initializeResult(params.protocolVersion) })
      else if (m.method === 'ping') reply({ result: {} })
      else if (m.method === 'tools/list') reply({ result: { tools: this.owner.tools() } })
      else if (m.method === 'tools/call') {
        const name = params.name
        const args = params.arguments
        if (typeof name !== 'string' || !TOOLS.some(tool => tool.name === name)) { reply({ error: { code: -32602, message: `Unknown tool: ${typeof name === 'string' ? name : ''}` } }); return }
        if (args !== undefined && !isObject(args)) { reply({ error: { code: -32602, message: 'arguments must be an object' } }); return }
        void this.owner.call(this.slotId, name, args ?? {}).then(result => reply({ result }))
      }
      else reply({ error: { code: -32601, message: 'Method not found' } })
    }
    await t.start()
  }

  async close(): Promise<void> {
    this.owner.forget(this.slotId)
    const t = this.transport
    this.transport = undefined
    await t?.close().catch(() => undefined)
  }
}
