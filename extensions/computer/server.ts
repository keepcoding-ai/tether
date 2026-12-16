// The MCP server `tether-computer`, inside tetherd: one backend object per slot (McpBackend, served by the daemon's HTTP
// host, src/daemon/mcp-http.ts), all of them sharing the daemon's single executor (executor-host.ts). Raw JSON-RPC, in the
// mold of the door's server (src/daemon/door/mcp.ts): initialize, ping, tools/list, tools/call.
//
// Coordinates: every x, y an agent gives is in the space of the last screenshot OF THAT SLOT (its shotId is kept per slot,
// in a map with a cap), or of the capture named by `shot`. Before any screenshot, the space is that of a full-screen capture
// at the default size (what ComputerScreenshot would return), so an agent can act from ComputerDisplays alone. A zoom does
// not move the slot's space (its shotId is returned for `shot`). No restriction on the agent: no approval, no app list.
// Executor and geometry errors come back as MCP tool errors (isError) with a message the model can act on.
//
// With a `control` (control.ts), the mouse and keyboard tools obey the person's switch, her hands and the turn of the cursor
// between slots (a refusal is a tool error with the reason); a ComputerBatch with such actions holds the turn throughout. Every
// act on the machine, these or not, also passes `control.act`: none while the person is at a decision only she can take.
// With a `journal` (journal.ts), every call is recorded with the thumbnails of the captures it took. An action that changes the
// screen (SCREEN_TOOLS) and took no capture of its own gets one, small (AUTO_SHOT_SIDE) and never sent to the agent, right after
// it: the person's replay sees every screen. The line keeps where the action aimed (`point`, screen pixels) and what its last
// capture covers (`frame`, a screen rectangle), so the replay marks the point on the image. Read-only tools capture nothing.
import type { McpBackend, McpTransport } from '../../src/daemon/mcp-http.ts'
import { LEGACY_REVISIONS } from '../../src/daemon/ronda-channel.ts'
import { actsOnMachine, ControlRefusal, isGated, type ComputerControl, type ComputerState, type ControlActor, type InputProbe, type RefusalReason } from './control.ts'
import { ExecutorError, type ExecutorHost } from './executor-host.ts'
import { briefArgs, briefText, LOG_PAGE_MAX, SESSIONLESS_TOOLS, THUMB_SIDE, type Capture, type ComputerJournal } from './journal.ts'
import { type ComputerSessions, SESSION_IDLE_MS, SESSION_MAX_MS, sessionView } from './sessions.ts'
import { LIFECYCLE_RULE } from '../../app/shared/resource-life.ts'
import { LEASE_RULE, parseSpan, spanText } from '../../app/shared/resource-lease.ts'
import type { ActAction, DisplaysResult, ElementNode, Guard, Mark, Modifier, MouseButton, Rect, ScreenshotArgs, WindowInfo } from './executor-protocol.ts'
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
/** Longest side of the capture taken for the record after a screen-changing action (never sent to the agent). */
export const AUTO_SHOT_SIDE = 320
/** The screen gets this long to paint the action's effect before that capture. */
export const AUTO_SETTLE_MS = 150
/** The tools whose action changes the screen: each is followed by a capture for the record when it took none. */
export const SCREEN_TOOLS: ReadonlySet<string> = new Set([
  'ComputerClick', 'ComputerDrag', 'ComputerMouseUp', 'ComputerScroll', 'ComputerType', 'ComputerKey', 'ComputerAct', 'ComputerOpen', 'ComputerFocus',
])

type Json = Record<string, unknown>
type Id = string | number
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A wrong argument from the model: the message says what to send instead. */
export class ToolInputError extends Error {}

export interface ToolResult { content: Json[]; isError?: boolean }

interface Image { base64: string; mime: string }
/** What one action produced: data for the text part, an image when it captured, the thumbnails for the journal and what they cover. */
interface Outcome { data: Json; image?: Image; thumbs?: Capture[]; rect?: Rect }
/** Where a call aimed (screen pixels), what its last capture covers, and whether that capture was the record's own. */
interface CallMarks { point?: Point; rect?: Rect; auto?: true }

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

/**
 * What the executor runs on: the one part of a display answer that belongs to the system (names stay neutral). On macOS the
 * screen units are points (see executor-mac/main.swift); the image contract the agent sees is the same.
 */
const EXECUTOR_PLATFORM: NodeJS.Platform = process.platform

const WINDOW_HINT = 'use ComputerWindows to list the windows and read their ids'

/**
 * The one place that takes the old name of the window argument. Journals and replays written before `hwnd` became `window` carry
 * it, and an agent resuming from one may still send it. `window` wins when both are there.
 */
function withLegacyWindow(a: Json): Json {
  // legacy alias: remove after journals migrate
  if (a.hwnd === undefined) return a
  const { hwnd, ...rest } = a
  return rest.window === undefined ? { ...rest, window: hwnd } : rest
}

/** A window handle: a positive whole number. Anything else (0, negatives, text) never reaches the executor. */
function windowOf(a: Json, k = 'window'): number | undefined {
  const v = a[k]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw new ToolInputError(`"${k}" must be the id of a window, a positive whole number (got ${JSON.stringify(v)}); ${WINDOW_HINT}. Leave "${k}" out to use the window in the foreground.`)
  return v
}

/** An element id as ComputerElements gives it ("e12"); a bare number (the mark drawn on the image) or "12" is accepted too. */
function elementIdOf(a: Json, k = 'id'): string {
  const v = a[k]
  const m = typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? String(v) : typeof v === 'string' ? /^e?(\d+)$/i.exec(v.trim())?.[1] : undefined
  if (!m) throw new ToolInputError(`"${k}" must be an element id from ComputerElements (like "e12", or the number of its mark)`)
  return `e${m}`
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
  window: { type: 'integer', description: 'Capture only this window, by its id (as it came in ComputerWindows), even when covered by others. Not minimized.' },
  region: { ...REGION_SCHEMA, description: 'Capture only this rectangle, given in the current image space (the latest screenshot, or `shot`). With `window`, it cuts the window capture.' },
  ...SHOT_PROP,
}

/** The actions ComputerBatch runs (the tool of the same name, without the `Computer` prefix). */
export const BATCH_ACTIONS = ['click', 'move', 'drag', 'mouse_down', 'mouse_up', 'scroll', 'type', 'key', 'wait', 'cursor', 'act', 'focus', 'open', 'clipboard'] as const
type BatchAction = typeof BATCH_ACTIONS[number]

const TOOL_OF: Record<BatchAction, string> = {
  click: 'ComputerClick', move: 'ComputerMove', drag: 'ComputerDrag', mouse_down: 'ComputerMouseDown', mouse_up: 'ComputerMouseUp',
  scroll: 'ComputerScroll', type: 'ComputerType', key: 'ComputerKey', wait: 'ComputerWait', cursor: 'ComputerCursor',
  act: 'ComputerAct', focus: 'ComputerFocus', open: 'ComputerOpen', clipboard: 'ComputerClipboard',
}

/** What an element can be asked to do, by name (ComputerAct.do), and the executor's name for it. */
export const ACT_ACTIONS = ['invoke', 'set_value', 'toggle', 'select', 'expand', 'collapse', 'scroll_into_view', 'focus'] as const
const ACT_EXEC: Record<typeof ACT_ACTIONS[number], ActAction> = {
  invoke: 'invoke', set_value: 'set', toggle: 'toggle', select: 'select', expand: 'expand', collapse: 'collapse', scroll_into_view: 'scroll_into_view', focus: 'focus',
}
/** The UIA pattern that gives an element each action. */
const ACTIONS_OF_PATTERN: Record<string, string[]> = {
  Invoke: ['invoke'], Value: ['set_value'], Toggle: ['toggle'], SelectionItem: ['select'], ExpandCollapse: ['expand', 'collapse'], ScrollItem: ['scroll_into_view'],
}

/** Most elements one ComputerElements walks, most marks drawn on its image, most characters of the clipboard returned. */
export const MAX_ELEMENTS = 2000
export const MAX_MARKS = 150
export const MAX_CLIPBOARD_CHARS = 100_000
/** How often ComputerWait looks for its element. */
const WAIT_POLL_MS = 500

/** What ComputerControl does. */
export const CONTROL_ACTIONS = ['status', 'pause', 'resume'] as const
export const SESSION_ACTIONS = ['status', 'close', 'delete', 'lease'] as const
/** The tools that read the agent's own record or session: they never start (nor keep alive) a session. */
const SESSIONLESS = SESSIONLESS_TOOLS

export const TOOLS: readonly Json[] = [
  {
    name: 'ComputerScreenshot',
    description: 'Capture the screen of this Windows computer and return the image. Default: the whole screen (all monitors). Optionally one monitor (`display`), one window (`window`, its id), or a `region`. The image may be scaled down; the text part gives its shotId, width and height. From now on, x and y of the other Computer tools are pixels of THIS image, until the next screenshot.',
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
    description: 'Press a key or a combination, e.g. "enter", "ctrl+c", "alt+tab", "win+r", "ctrl+shift+esc", "f5", "pagedown". Keys go to the window in the foreground: the result names it (`foreground`), and `window` (its id) brings that window forward first and refuses to press if another one is still in front, so a shortcut like "alt+f4" never hits the wrong window. `repeat` presses it again; `hold` keeps it down for some seconds; `down` or `up` only presses or only releases (to hold a modifier across other actions).',
    inputSchema: {
      type: 'object',
      properties: {
        keys: { type: 'string', description: 'Key names joined by "+": letters, digits, f1-f24, enter, tab, esc, space, backspace, delete, home, end, pageup, pagedown, left, up, right, down, ctrl, shift, alt, win, and punctuation.' },
        repeat: { type: 'integer', minimum: 1, maximum: 200 }, hold: { type: 'number', minimum: 0, maximum: 30, description: 'Seconds.' },
        down: { type: 'boolean' }, up: { type: 'boolean' },
        window: { type: 'integer', description: 'id of the window (as it came in ComputerWindows) that must receive the keys: it is focused first, and nothing is pressed if it is not in front. Default: whatever is in front.' },
      },
      required: ['keys'],
    },
  },
  {
    name: 'ComputerWait',
    description: `Wait, then go on. Either give \`seconds\` (up to ${MAX_WAIT_S}) to let the screen settle (an app opening, a page loading), or wait for a CONDITION: give \`name\` (part of the element's name, any case) and/or \`role\` (Button, Edit, MenuItem, ListItem, Text...) and the call returns as soon as such an element exists in \`window\` (default: the window in the foreground), or fails after \`timeout\` seconds (default 30). Looks every half second; the answer carries the element (its id works with ComputerAct).`,
    inputSchema: {
      type: 'object',
      properties: {
        seconds: { type: 'number', minimum: 0, maximum: MAX_WAIT_S, description: 'A plain wait of this many seconds.' },
        name: { type: 'string', description: 'Wait for an element whose name contains this text.' },
        role: { type: 'string', description: 'Wait for an element of this UI Automation role (Button, Edit, CheckBox, ComboBox, ListItem, MenuItem, TabItem, Text, Window, Hyperlink...).' },
        window: { type: 'integer', description: 'id of the window to look in (as it came in ComputerWindows). Default: the window in the foreground.' },
        timeout: { type: 'number', minimum: 0, maximum: MAX_WAIT_S, description: `Seconds to wait for the element before failing. Default 30, up to ${MAX_WAIT_S}.` },
      },
    },
  },
  {
    name: 'ComputerElements',
    description: 'Read the UI Automation tree of a window (`window`, its id) or of the window in the foreground: the buttons, fields, menus, lists and text an app exposes, WITHOUT the mouse. Each element has a stable `id` (like "e12"), name, role, `rect` (pixels of the latest screenshot image of this agent, or of the one this call takes with `withImage`), `screen` (the same rectangle in screen pixels), its `actions` (for ComputerAct), and its value or state. Use it to find what to act on or click; `parent` and `depth` give the hierarchy. With `withImage`, it also takes a screenshot of that window with numbered boxes drawn over the actionable elements: the number on a box is the element id (box 12 = "e12"). Apps built on Chromium or Electron (Chrome, Edge, VS Code, Slack...) fill their tree only for a while after the first read: if it is thin, call again.',
    inputSchema: {
      type: 'object',
      properties: {
        window: { type: 'integer', description: 'id of the window (as it came in ComputerWindows). Default: the window in the foreground.' },
        depth: { type: 'integer', minimum: 0, maximum: 12, description: 'How many levels below the window to read. Default 4.' },
        maxElements: { type: 'integer', minimum: 1, maximum: MAX_ELEMENTS, description: `Stop after walking this many elements (the result says if it was cut). Default 300, up to ${MAX_ELEMENTS}.` },
        all: { type: 'boolean', description: 'Also list elements that are off screen, nameless or inert (by default only the ones with a name, a value or an action, on screen).' },
        withImage: { type: 'boolean', description: 'Also capture the window with numbered boxes over the elements (becomes this agent\'s latest screenshot).' },
      },
    },
  },
  {
    name: 'ComputerAct',
    description: 'Act on an element by its id from ComputerElements, without moving the mouse or pressing keys: `invoke` (press a button, follow a link, pick a menu item), `set_value` (replace the text of a field; give `value`), `toggle` (check box, switch), `select` (list or tab item), `expand` / `collapse` (tree node, combo box, menu), `scroll_into_view` (bring the element into view), `focus` (give it the keyboard focus). The element\'s `actions` in ComputerElements say which it supports. Ids come from the latest ComputerElements; if the window changed a lot, read it again.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Element id like "e12" (or just its mark number, 12).' },
        do: { type: 'string', enum: ACT_ACTIONS, description: 'What to do to the element.' },
        value: { type: 'string', description: 'The text for set_value.' },
      },
      required: ['id', 'do'],
    },
  },
  {
    name: 'ComputerWindows',
    description: 'List the open windows: id, title, process name and pid, rectangle (screen pixels), whether it is minimized and whether it is the one in the foreground. Use `title` to filter by part of the title (any case); `all` also lists hidden and untitled ones. The id is what `window` of the other tools takes.',
    inputSchema: { type: 'object', properties: { title: { type: 'string', description: 'Only windows whose title contains this text.' }, all: { type: 'boolean', description: 'Include hidden, cloaked and untitled windows.' } } },
  },
  {
    name: 'ComputerFocus',
    description: 'Bring a window to the front and give it the keyboard focus (restoring it first when minimized). `window` is its id, as it came in ComputerWindows.',
    inputSchema: { type: 'object', properties: { window: { type: 'integer', description: 'id of the window, as it came in ComputerWindows.' } }, required: ['window'] },
  },
  {
    name: 'ComputerOpen',
    description: 'Open a program, a file or an address the way the Windows Run box does (ShellExecute): "notepad", "C:\\Users\\me\\report.pdf" (opens with its default app), "https://example.com", "ms-settings:", "calc". `args` are the program\'s arguments, `cwd` its working directory, `verb` e.g. "runas" or "edit". Waits up to `waitSeconds` for new windows and returns the process (pid, name) and the windows that appeared, as far as Windows says; a program that hands the job to a running instance may show no process of its own.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Program, file path or URL.' },
        args: { type: 'string', description: 'Command line arguments (for a program).' },
        cwd: { type: 'string', description: 'Working directory.' },
        verb: { type: 'string', description: 'Shell verb: open (default), edit, print, runas...' },
        waitSeconds: { type: 'number', minimum: 0, maximum: 15, description: 'Seconds to wait for a new window. Default 3.' },
      },
      required: ['target'],
    },
  },
  {
    name: 'ComputerClipboard',
    description: `Read or write the text on the clipboard. \`mode\` "read" returns the text (up to ${MAX_CLIPBOARD_CHARS} characters) and the formats present; "write" replaces the clipboard with \`text\`. Useful to move long text into an app (write, then ComputerKey ctrl+v) or to read what an app copied.`,
    inputSchema: {
      type: 'object',
      properties: { mode: { type: 'string', enum: ['read', 'write'] }, text: { type: 'string', description: 'The text to put on the clipboard (mode write).' } },
      required: ['mode'],
    },
  },
  {
    name: 'ComputerControl',
    description: 'The switch of computer use for every agent of this computer, the same one the person has on the "Computador" pad: `status` says whether the mouse and keyboard are open to agents or paused, who paused or resumed it (the person or an agent), which agent holds the turn of the cursor and whether the person is using the mouse or keyboard now; `pause` refuses every agent\'s mouse and keyboard actions (this one\'s too) until someone resumes; `resume` opens them again. Pausing and resuming are recorded in your log.',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: CONTROL_ACTIONS } }, required: ['action'] },
  },
  {
    name: 'ComputerLog',
    description: `Read your own record of what you did with the computer (only yours): one entry per tool call with time, tool, arguments, result, duration and refusal, most recent first, paged with \`offset\` and \`limit\` (default 50, up to ${LOG_PAGE_MAX}; the answer's \`next\` is the offset of the following page). Entries name their thumbnails in \`shots\`; \`shot\` with one of those names returns that thumbnail as an image. With \`export\` true, writes the whole session as one self-contained HTML page (with the thumbnails in order) and returns its path.`,
    inputSchema: {
      type: 'object',
      properties: {
        offset: { type: 'integer', minimum: 0, description: 'Entries to skip, from the newest. Default 0.' },
        limit: { type: 'integer', minimum: 1, maximum: LOG_PAGE_MAX, description: 'Entries to return. Default 50.' },
        shot: { type: 'string', description: 'The name of one of your thumbnails (from an entry\'s `shots`): returns it as an image.' },
        export: { type: 'boolean', description: 'Write the session as an HTML page and return its path.' },
        session: { type: 'string', description: 'Only the entries of this session of yours (an id from ComputerSession).' },
      },
    },
  },
  {
    name: 'ComputerSession',
    description: `Your sessions of computer use: a session is one run of your actions; it starts with your first action and closes when you close it, when your run ends, after ${SESSION_IDLE_MS / 60_000} minutes without an action (the control goes back), or after ${spanText(SESSION_MAX_MS)} on (its lease). \`lease\` asks for another lease on your active session: \`minutes\` from now (up to ${spanText(SESSION_MAX_MS)}) and a \`reason\` (required); ask again to renew; every lease is logged for the person. \`status\` lists your sessions (the active one first is \`current\`); \`close\` ends a session (your active one by default) and keeps it, with its log, where you can see it (ComputerLog with \`session\`); \`delete\` throws a session away (active or closed): it leaves your sight and its log entries leave ComputerLog, kept only in the person's reserve. When you finish a task on the computer, close the session if you or the person will look at what was done, or delete it if nobody needs it. ${LEASE_RULE} ${LIFECYCLE_RULE}`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: SESSION_ACTIONS },
        session: { type: 'string', description: 'A session id of yours (from status). Default: your active session.' },
        minutes: { type: 'number', description: `lease: how long from now, in minutes (up to ${SESSION_MAX_MS / 60_000}).` },
        reason: { type: 'string', description: 'lease: why you need the computer that long (required).' },
      },
      required: ['action'],
    },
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
  'To work without the mouse: ComputerWindows finds windows, ComputerOpen starts programs, ComputerElements reads what a window offers (with ids), ComputerAct presses, fills and selects by id, ComputerClipboard moves text, and ComputerWait can wait for an element to appear.',
  'Your actions form sessions (ComputerSession): when you finish a task, close the session if you or the person will look back at it, or delete it if nobody needs it.',
  `Say what each session is for, and close it as soon as you are done: the control goes back after ${SESSION_IDLE_MS / 60_000} minutes without an action and a session runs ${spanText(SESSION_MAX_MS)} at most; for longer, ask ComputerSession \`lease\` with a reason.`,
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
  /** Who may drive the mouse and the keyboard (absent: every action goes through, as before the control existed). */
  control?: ComputerControl
  /** The record of each call (absent: nothing is recorded). */
  journal?: ComputerJournal
  /** The sessions of the lifecycle (absent: no sessions, every line without one). */
  sessions?: ComputerSessions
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
  /** The person check of the control: the executor's input hooks. */
  private readonly probe: InputProbe

  constructor(o: ComputerMcpOptions) {
    this.o = o
    this.slotCap = Math.max(1, o.slotCap ?? SLOT_CAP)
    this.sleep = o.sleep ?? (ms => new Promise(r => setTimeout(r, ms)))
    this.now = o.now ?? Date.now
    this.probe = () => this.ex().call('input', {})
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
    const start = this.now()
    const thumbs: Capture[] = []
    const marks: CallMarks = {}
    let refused: RefusalReason | undefined
    let result: ToolResult
    try {
      const control = this.o.control
      if (name === 'ComputerBatch') {
        const b = await this.batch(slotId, args, thumbs, marks)
        result = b.result
        refused = b.refused
      } else if (control && isGated(name)) {
        await control.admit(slotId, this.probe)
        try { result = collect(await control.act(() => this.run(slotId, name, args, marks)), thumbs, marks) } finally { control.done(slotId) }
      } else if (control && actsOnMachine(name, args)) {
        result = collect(await control.act(() => this.run(slotId, name, args, marks)), thumbs, marks)
      } else {
        result = collect(await this.run(slotId, name, args, marks), thumbs, marks)
      }
    } catch (e) {
      if (e instanceof ControlRefusal) refused = e.reason
      result = errorResult(e)
    }
    if (this.o.journal && refused === undefined && thumbs.length === 0 && changesScreen(name, args)) await this.autoShot(thumbs, marks)
    this.note(slotId, name, args, result, start, refused, thumbs, marks)
    return result
  }

  /** The call's line in the journal and the slot's last action in the control. */
  private note(slotId: string, tool: string, args: Json, result: ToolResult, start: number, refused: RefusalReason | undefined, thumbs: Capture[], marks: CallMarks = {}): void {
    const { control, journal, sessions } = this.o
    if (!control && !journal) return
    const at = this.now()
    const ms = Math.max(0, Math.round(at - start))
    const text = result.content.find(c => c.type === 'text')?.text
    const summary = briefText(typeof text === 'string' ? text : '')
    const ok = !result.isError
    // An action belongs to the agent's active session (a new one after a pause of the idle window); reading the record does not.
    const session = sessions && !SESSIONLESS.has(tool) ? sessions.touch(slotId, control?.name(slotId)) : undefined
    const where = {
      ...(marks.point ? { point: { x: Math.round(marks.point.x), y: Math.round(marks.point.y) } } : {}),
      ...(marks.rect && thumbs.length ? { frame: marks.rect } : {}), ...(marks.auto && thumbs.length ? { auto: true as const } : {}),
    }
    const entry = journal?.record(slotId, { at, tool, args: briefArgs(args) as Json, ok, result: summary, ms, control: control?.control ?? 'agent', ...(refused ? { refused } : {}), ...(session ? { session } : {}), ...where }, thumbs)
    const shot = entry?.shots?.at(-1)
    if (session) sessions!.noteResult(session, { failed: !ok, ...(shot !== undefined ? { shot } : {}), ...(!ok && !refused ? { error: summary } : {}) })
    control?.noteAction({ slotId, tool, at, ms, ok, ...(refused ? { refused } : {}), summary })
  }

  /**
   * The record's own capture after a screen-changing action: the whole screen, small, no image for the agent (`data: false`),
   * after AUTO_SETTLE_MS for the screen to paint. It does not move the slot's space (the agent's coordinates stay on its own
   * last screenshot). A failure leaves the line without a screen.
   */
  private async autoShot(thumbs: Capture[], marks: CallMarks): Promise<void> {
    try {
      const ex = this.ex()
      await this.sleep(AUTO_SETTLE_MS)
      const r = await ex.screenshot({ max: AUTO_SHOT_SIDE, quality: 50, data: false, thumb: AUTO_SHOT_SIDE, original: true })
      const c = captureOf(r)
      if (!c) return
      thumbs.push(c)
      marks.rect = { x: r.origin.x, y: r.origin.y, w: r.srcWidth, h: r.srcHeight }
      marks.auto = true
    } catch { /* the line goes without a screen */ }
  }

  /** The screenshot arguments with a thumbnail and the native original asked when there is a journal to keep them. */
  private shotArgs(args: ScreenshotArgs): ScreenshotArgs {
    return this.o.journal ? { ...args, thumb: THUMB_SIDE, original: true } : args
  }

  // ---- actions ----

  private ex(): ComputerExecutor { return this.o.executor() }

  private async run(slotId: string, name: string, args: Json, marks: CallMarks = {}): Promise<Outcome> {
    const a = withLegacyWindow(args)
    switch (name) {
      case 'ComputerScreenshot': return this.screenshot(slotId, a)
      case 'ComputerZoom': return this.zoom(slotId, a)
      case 'ComputerDisplays': return this.displaysTool()
      case 'ComputerCursor': return this.cursor(slotId)
      case 'ComputerClick': {
        const { p, guard } = await this.aim(slotId, a, marks)
        const times = opt(a, 'times', { min: 1, max: 3 })
        if (times !== undefined && !Number.isInteger(times)) throw new ToolInputError('"times" must be 1, 2 or 3')
        const b = button(a), m = modifiers(a)
        const r = await this.guarded(a, () => this.ex().call('click', { ...p, ...(b ? { button: b } : {}), ...(times ? { times: times as 1 | 2 | 3 } : {}), ...(m ? { modifiers: m } : {}), ...(guard ? { guard } : {}) }))
        return { data: { clicked: true, screen: { x: r.x, y: r.y } } }
      }
      case 'ComputerMove': {
        const { p, guard } = await this.aim(slotId, a, marks)
        await this.guarded(a, () => this.ex().call('move', { ...p, ...(guard ? { guard } : {}) }))
        return { data: { moved: true, screen: p } }
      }
      case 'ComputerDrag': {
        const raw = a.path
        if (!Array.isArray(raw) || raw.length < 2) throw new ToolInputError('"path" must be a list of at least 2 points { x, y }')
        if (raw.length > 256) throw new ToolInputError('"path" has more than 256 points')
        const shot = str(a, 'shot', true)
        const space = await this.space(slotId, shot)
        const xy: Array<{ x: number; y: number }> = []
        const path = raw.map((p, i) => {
          if (!isObject(p)) throw new ToolInputError(`path[${i}] must be { x, y }`)
          const x = req(p, 'x'), y = req(p, 'y')
          xy.push({ x, y })
          return this.convert(space, x, y)
        })
        marks.point = path[0]
        const guard = shot !== undefined && space.g.ref !== undefined ? { ref: space.g.ref, ...xy[0]! } : undefined
        const b = button(a), m = modifiers(a)
        const r = await this.guarded(a, () => this.ex().call('drag', { path, ...(b ? { button: b } : {}), ...(m ? { modifiers: m } : {}), ...(guard ? { guard } : {}) }))
        return { data: { dragged: true, points: r.points } }
      }
      case 'ComputerMouseDown':
      case 'ComputerMouseUp': {
        const aimed = a.x !== undefined || a.y !== undefined ? await this.aim(slotId, a, marks) : undefined
        const b = button(a)
        const op = name === 'ComputerMouseDown' ? 'mouse_down' : 'mouse_up'
        await this.guarded(a, () => this.ex().call(op, { ...(aimed?.p ?? {}), ...(b ? { button: b } : {}), ...(aimed?.guard ? { guard: aimed.guard } : {}) }))
        return { data: { button: b ?? 'left', pressed: op === 'mouse_down' } }
      }
      case 'ComputerScroll': {
        const aimed = a.x !== undefined || a.y !== undefined ? await this.aim(slotId, a, marks) : undefined
        const dx = opt(a, 'dx', { min: -200, max: 200 }) ?? 0
        const dy = opt(a, 'dy', { min: -200, max: 200 }) ?? 0
        if (!Number.isInteger(dx) || !Number.isInteger(dy)) throw new ToolInputError('"dx" and "dy" must be whole notches')
        const m = modifiers(a)
        await this.guarded(a, () => this.ex().call('scroll', { ...(aimed?.p ?? {}), dx, dy, ...(m ? { modifiers: m } : {}), ...(aimed?.guard ? { guard: aimed.guard } : {}) }))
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
        const window = windowOf(a)
        if (window !== undefined) await this.ex().call('focus', { window })
        const r = await this.ex().call('key', { keys, ...(repeat ? { repeat } : {}), ...(hold ? { hold } : {}), ...(down ? { down } : {}), ...(up ? { up } : {}), ...(window !== undefined ? { expect: window } : {}) }, { timeoutMs })
        return { data: { pressed: keys, ...(down ? { held: true } : {}), ...(up ? { released: true } : {}), ...(r.foreground ? { foreground: r.foreground } : {}) } }
      }
      case 'ComputerWait': return this.wait(slotId, a)
      case 'ComputerControl': return this.controlTool(slotId, a)
      case 'ComputerLog': return this.logTool(slotId, a)
      case 'ComputerSession': return this.sessionTool(slotId, a)
      case 'ComputerElements': return this.elements(slotId, a)
      case 'ComputerAct': {
        const id = elementIdOf(a)
        const action = str(a, 'do')!
        if (!(ACT_ACTIONS as readonly string[]).includes(action)) throw new ToolInputError(`"do" must be one of ${ACT_ACTIONS.join(', ')}`)
        const value = str(a, 'value', true)
        if (action === 'set_value' && value === undefined) throw new ToolInputError('"value" is required for set_value')
        const r = await this.ex().call('act', { id, action: ACT_EXEC[action as typeof ACT_ACTIONS[number]], ...(value !== undefined ? { value } : {}) })
        return { data: { acted: true, id, did: action, ...(r.state ? { state: r.state } : {}) } }
      }
      case 'ComputerWindows': {
        const title = str(a, 'title', true)
        const r = await this.ex().call('windows', { ...(a.all === true ? { all: true } : {}), ...(title ? { title } : {}) })
        return { data: { count: r.count, windows: r.windows.map(w => windowBrief(w, a.all === true)) } }
      }
      case 'ComputerFocus': {
        const window = windowOf(a)
        if (window === undefined) throw new ToolInputError(`"window" is required: the id of the window to bring forward; ${WINDOW_HINT}`)
        const r = await this.ex().call('focus', { window })
        return { data: { window, foreground: r.foreground, ...(r.foreground ? {} : { note: 'Windows kept another window in front (it protects the foreground); try again, or click the window' }) } }
      }
      case 'ComputerOpen': {
        const target = str(a, 'target')!.trim()
        if (!target) throw new ToolInputError('"target" must be a program, a file path or an address')
        const args = str(a, 'args', true), cwd = str(a, 'cwd', true), verb = str(a, 'verb', true)
        const wait = opt(a, 'waitSeconds', { min: 0, max: 15 }) ?? 3
        const r = await this.ex().call('open', { target, ...(args ? { args } : {}), ...(cwd ? { cwd } : {}), ...(verb ? { verb } : {}), waitMs: Math.round(wait * 1000) }, { timeoutMs: 30_000 + wait * 1000 })
        return {
          data: {
            opened: true, ...(r.pid ? { pid: r.pid, process: r.process } : {}), ...(r.exited ? { exited: true, exitCode: r.exitCode } : {}),
            windows: r.windows.map(w => windowBrief(w, false)),
            ...(r.windows.length === 0 ? { note: `no new window appeared in ${wait}s: it may still be starting (ComputerWait for an element, or ComputerWindows later), or it handed the job to a running instance` } : {}),
          },
        }
      }
      case 'ComputerClipboard': {
        const action = str(a, 'mode')
        if (action === 'write') {
          const text = str(a, 'text')!
          if (text.length > 1_000_000) throw new ToolInputError('"text" is longer than 1000000 characters')
          await this.ex().call('clipboard', { mode: 'write', text })
          return { data: { written: text.length } }
        }
        if (action !== 'read') throw new ToolInputError('"mode" must be read or write')
        const r = await this.ex().call('clipboard', { mode: 'read' })
        const text = typeof r.text === 'string' ? r.text : undefined
        return { data: { hasText: text !== undefined, ...(text !== undefined ? { text: text.slice(0, MAX_CLIPBOARD_CHARS), length: text.length, ...(text.length > MAX_CLIPBOARD_CHARS ? { truncated: true } : {}) } : {}), formats: r.formats ?? [] } }
      }
      default: throw new ToolInputError(`unknown tool: ${name}`)
    }
  }

  /** ComputerControl: the person's switch, as the pad has it. Pausing and resuming are the agent's too (no lock). */
  private async controlTool(slotId: string, a: Json): Promise<Outcome> {
    const control = this.o.control
    if (!control) throw new ToolInputError('the control of computer use is not available here')
    const action = str(a, 'action')!
    if (!(CONTROL_ACTIONS as readonly string[]).includes(action)) throw new ToolInputError(`"action" must be one of ${CONTROL_ACTIONS.join(', ')}`)
    const changed = action === 'pause' ? control.pause(slotId) : action === 'resume' ? control.resume(slotId) : undefined
    return { data: { action, ...(changed !== undefined ? { changed } : {}), ...controlView(slotId, control.state()) } }
  }

  /** ComputerSession: the agent's sessions, and closing or deleting one of its own. */
  private async sessionTool(slotId: string, a: Json): Promise<Outcome> {
    const sessions = this.o.sessions
    if (!sessions) throw new ToolInputError('the sessions of computer use are not available here')
    const action = str(a, 'action')!
    if (!(SESSION_ACTIONS as readonly string[]).includes(action)) throw new ToolInputError(`"action" must be one of ${SESSION_ACTIONS.join(', ')}`)
    const id = str(a, 'session', true)
    if (action === 'status') {
      const list = sessions.visibleOf(slotId)
      const current = sessions.current(slotId)
      return { data: { current: current ?? null, sessions: list.map(sessionView) } }
    }
    if (action === 'lease') {
      const ms = parseSpan(a.minutes)
      if (ms === undefined) throw new ToolInputError('"minutes" is required for lease: how long from now, in minutes')
      const r = sessions.lease(slotId, ms, a.reason)
      if (!r.ok) throw new ToolInputError(r.why)
      return { data: { session: r.session!.id, lease: { until: new Date(r.lease.until!).toISOString(), reason: r.lease.reason, renewals: r.lease.renewals.length } } }
    }
    if (action === 'close') {
      const s = sessions.close(slotId, id)
      if (!s) throw new ToolInputError(id ? `no active session "${id}" of yours to close (ComputerSession status lists them)` : 'you have no active session: it closes by itself after a pause, or it is closed already')
      return { data: { closed: s.id, kept: 'you still see it: ComputerSession status, ComputerLog with session' } }
    }
    const s = sessions.delete(slotId, id)
    if (!s) throw new ToolInputError(id ? `no session "${id}" of yours to delete (ComputerSession status lists them)` : 'you have no active session to delete: give its id (ComputerSession status)')
    return { data: { deleted: s.id, note: 'it went to the person\'s reserve: you can no longer see it or its log entries' } }
  }

  /** ComputerLog: the slot's own record (a page, one thumbnail, or the HTML export). */
  private async logTool(slotId: string, a: Json): Promise<Outcome> {
    const journal = this.o.journal
    if (!journal) throw new ToolInputError('the record of computer use is not available here')
    if (a.export === true) {
      const r = await journal.exportSession(slotId, this.o.control?.name(slotId), undefined, this.o.sessions?.agentFilter(slotId))
      return { data: { exported: true, path: r.path, entries: r.entries, shots: r.shots } }
    }
    const shot = str(a, 'shot', true)
    if (shot !== undefined) {
      const base64 = await journal.shot(slotId, shot)
      if (base64 === undefined) throw new ToolInputError(`no thumbnail named "${shot}" of yours (names come from an entry's \`shots\`; the oldest are removed to save disk)`)
      return { data: { shot }, image: { base64, mime: 'image/jpeg' } }
    }
    const offset = opt(a, 'offset', { min: 0 }), limit = opt(a, 'limit', { min: 1, max: LOG_PAGE_MAX })
    const sessions = this.o.sessions
    const session = str(a, 'session', true)
    // The agent's deleted sessions are out of its sight: their lines too.
    if (session !== undefined && sessions && sessions.get(session)?.slotId !== slotId) throw new ToolInputError(`no session "${session}" of yours (ComputerSession status lists them)`)
    if (session !== undefined && sessions?.get(session)?.state === 'deleted') throw new ToolInputError(`no session "${session}" of yours (ComputerSession status lists them)`)
    const page = await journal.read(slotId, { offset, limit, ...(sessions ? sessions.agentFilter(slotId, session) : session !== undefined ? { session } : {}) })
    return { data: { total: page.total, ...(page.next !== undefined ? { next: page.next } : {}), entries: page.entries.map(e => ({ time: new Date(e.at).toISOString(), ...e })) } }
  }

  private async screenshot(slotId: string, a: Json): Promise<Outcome> {
    const args: ScreenshotArgs = {}
    const display = opt(a, 'display', { min: 0 })
    const win = windowOf(a)
    if (display !== undefined && win !== undefined) throw new ToolInputError('give "display" or "window", not both')
    if (display !== undefined) args.monitor = display
    if (win !== undefined) args.window = win
    if (a.region !== undefined && a.region !== null) {
      if (display !== undefined) throw new ToolInputError('give "display" or "region", not both')
      args.region = this.regionToScreen(await this.space(slotId, str(a, 'shot', true)), region(a.region))
    }
    const r = await this.ex().screenshot(this.shotArgs(args))
    this.remember(slotId, r.shotId, args.window)
    return {
      ...(r.thumb ? { thumbs: [captureOf(r)!], rect: { x: r.origin.x, y: r.origin.y, w: r.srcWidth, h: r.srcHeight } } : {}),
      data: {
        shotId: r.shotId, width: r.width, height: r.height, captured: r.source,
        ...(args.monitor !== undefined ? { display: args.monitor } : {}), ...(args.window !== undefined ? { window: args.window } : {}),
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
    const window = space.shotId ? this.shotWindow.get(space.shotId) : undefined
    const r = await this.ex().screenshot(this.shotArgs({ region: rect, ...(window !== undefined ? { window } : {}) }))
    this.rememberWindow(r.shotId, window)
    return {
      ...(r.thumb ? { thumbs: [captureOf(r)!], rect: { x: r.origin.x, y: r.origin.y, w: r.srcWidth, h: r.srcHeight } } : {}),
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
        platform: EXECUTOR_PLATFORM,
        monitors: d.monitors.map(m => ({ index: m.index, primary: m.primary, x: m.x, y: m.y, w: m.w, h: m.h, dpi: m.dpi, scale: m.scale })),
        virtual: d.virtual,
        defaultSpace: { width: g.width, height: g.height, monitors: d.monitors.map(m => ({ index: m.index, ...toDefault(m) })) },
      },
    }
  }

  /** A point of the image space, in screen pixels; with an explicit `shot`, also the guard that checks the screen did not change. */
  private async aim(slotId: string, a: Json, marks?: CallMarks): Promise<{ p: Point; guard?: Guard }> {
    const shot = str(a, 'shot', true)
    const x = req(a, 'x'), y = req(a, 'y')
    const space = await this.space(slotId, shot)
    const p = this.convert(space, x, y)
    if (marks) marks.point = p
    return shot !== undefined && space.g.ref !== undefined ? { p, guard: { ref: space.g.ref, x, y } } : { p }
  }

  /** Runs a mouse action; when the executor's guard refuses because the screen moved on, says so in terms of the capture. */
  private async guarded<T>(a: Json, run: () => Promise<T>): Promise<T> {
    try { return await run() } catch (e) {
      const shot = str(a, 'shot', true)
      if (shot !== undefined && e instanceof ExecutorError && e.code === 'failed' && e.message.includes(STALE_MARK)) {
        throw new ToolInputError(`the screen changed since capture ${shot}; take another screenshot (ComputerScreenshot or ComputerZoom) and aim again`)
      }
      throw e
    }
  }

  private async wait(slotId: string, a: Json): Promise<Outcome> {
    const name = str(a, 'name', true), role = str(a, 'role', true)
    if (!name && !role) {
      const s = req(a, 'seconds', { min: 0, max: MAX_WAIT_S })
      await this.sleep(Math.round(s * 1000))
      return { data: { waited: s } }
    }
    const window = windowOf(a)
    const timeout = opt(a, 'timeout', { min: 0, max: MAX_WAIT_S }) ?? 30
    const start = this.now(), deadline = start + timeout * 1000
    for (;;) {
      const r = await this.ex().call('find', { ...(window !== undefined ? { window } : {}), ...(name ? { name } : {}), ...(role ? { role } : {}) })
      if (r.found && r.element) {
        const g = (await this.space(slotId, undefined)).g
        return { data: { found: true, waited: Math.round(this.now() - start) / 1000, window: r.window, element: elementBrief(r.element, g) } }
      }
      const left = deadline - this.now()
      if (left <= 0) {
        throw new Error(`timed out after ${timeout}s waiting for an element${name ? ` named "${name}"` : ''}${role ? ` with role ${role}` : ''} in ${window !== undefined ? `window ${window}` : 'the foreground window'}`)
      }
      await this.sleep(Math.min(WAIT_POLL_MS, left))
    }
  }

  private async elements(slotId: string, a: Json): Promise<Outcome> {
    const window = windowOf(a)
    const depth = opt(a, 'depth', { min: 0, max: 12 }) ?? 4
    const maxElements = opt(a, 'maxElements', { min: 1, max: MAX_ELEMENTS }) ?? 300
    if (!Number.isInteger(depth) || !Number.isInteger(maxElements)) throw new ToolInputError('"depth" and "maxElements" must be whole numbers')
    const all = a.all === true, withImage = a.withImage === true
    const r = await this.ex().call('elements', { ...(window !== undefined ? { window } : {}), maxDepth: depth, maxNodes: maxElements }, { timeoutMs: 30_000 })
    const flat = flatten(r.root).filter(e => all || worth(e.node))
    let image: Image | undefined
    let imageError: string | undefined
    let shotId: string | undefined
    let thumb: Capture | undefined
    if (withImage) {
      const marks: Mark[] = []
      for (const e of flat) {
        const rc = e.node.rect
        if (marks.length < MAX_MARKS && rc && rc.w > 0 && rc.h > 0 && !e.node.offscreen && actionsOf(e.node).some(x => x !== 'focus')) marks.push({ n: Number(e.node.id.slice(1)), ...rc })
      }
      try {
        const shot = await this.ex().screenshot(this.shotArgs({ window: r.window, marks }))
        this.remember(slotId, shot.shotId, r.window)
        shotId = shot.shotId
        thumb = captureOf(shot)
        if (shot.base64) image = { base64: shot.base64, mime: shot.mime }
      } catch (e) { imageError = messageOf(e) }
    }
    const space = await this.space(slotId, shotId)
    const g = space.g
    const elements = flat.map(e => {
      const n = e.node
      const rc = n.rect && n.rect.w > 0 && n.rect.h > 0 ? n.rect : undefined
      const inImage = rc ? rectToImage(g, rc) : undefined
      return {
        id: n.id, ...(e.parent ? { parent: e.parent } : {}), depth: e.depth, role: n.role, name: n.name,
        ...(inImage ? { rect: inImage } : {}), ...(rc ? { screen: rc } : {}),
        actions: actionsOf(n),
        ...(n.value !== undefined ? { value: n.value } : {}), ...(n.password ? { password: true } : {}),
        ...(n.toggle ? { toggle: n.toggle } : {}), ...(n.selected !== undefined ? { selected: n.selected } : {}), ...(n.expanded ? { expanded: n.expanded } : {}),
        ...(n.enabled ? {} : { enabled: false }), ...(n.focused ? { focused: true } : {}), ...(n.offscreen ? { offscreen: true } : {}),
      }
    })
    return {
      data: {
        window: r.window, ...(shotId ? { shotId } : {}), space: { width: g.width, height: g.height }, walked: r.count, ...(r.truncated ? { truncated: true, note: 'cut at maxElements: raise it, or read a smaller window part' } : {}),
        ...(imageError ? { imageError } : {}),
        ...(r.count <= 3 ? { hint: 'the tree is very thin: the app may build it only after being asked (Chromium and Electron apps do); call ComputerElements again in a moment' } : {}),
        elements,
      },
      ...(image ? { image } : {}),
      ...(thumb ? { thumbs: [thumb] } : {}),
    }
  }

  private async cursor(slotId: string): Promise<Outcome> {
    const c = await this.ex().call('cursor', {})
    const shotId = this.last.get(slotId)
    const g = shotId ? this.ex().geometryOf(shotId) : undefined
    const inside = g ? screenToImage(g, c) : undefined
    return { data: { screen: { x: c.x, y: c.y }, ...(inside && shotId ? { inShot: { shot: shotId, ...inside } } : {}) } }
  }

  private async batch(slotId: string, a: Json, thumbs: Capture[], marks: CallMarks = {}): Promise<{ result: ToolResult; refused?: RefusalReason }> {
    const list = a.actions
    if (!Array.isArray(list) || list.length === 0) throw new ToolInputError('"actions" must be a non-empty list')
    if (list.length > 100) throw new ToolInputError('"actions" holds at most 100 items')
    const finalShot = a.screenshot === true ? {} : isObject(a.screenshot) ? a.screenshot : undefined
    const control = this.o.control
    const toolOf = (item: unknown): string | undefined => {
      const action = isObject(item) ? item.action : undefined
      return typeof action === 'string' && (BATCH_ACTIONS as readonly string[]).includes(action) ? TOOL_OF[action as BatchAction] : undefined
    }
    // A batch with mouse or keyboard actions takes the turn of the cursor at its start and holds it to its end.
    const holds = !!control && list.some(item => { const t = toolOf(item); return t !== undefined && isGated(t) })
    if (control && list.some(item => { const t = toolOf(item); return t !== undefined && actsOnMachine(t, item as Json) })) control.refuseWhileDeciding()
    if (holds) await control!.beginBatch(slotId)
    let refused: RefusalReason | undefined
    try {
      const done: Json[] = []
      let failed: Json | undefined
      let i = 0
      for (; i < list.length; i++) {
        const item = list[i]
        const action = isObject(item) ? item.action : undefined
        const tool = toolOf(item)
        if (tool === undefined) {
          failed = { index: i, action: typeof action === 'string' ? action : null, error: `"action" must be one of ${BATCH_ACTIONS.join(', ')}` }
          break
        }
        const { action: _, ...args } = item as Json
        try {
          if (control && isGated(tool)) await control.admit(slotId, this.probe)
          const run = (): Promise<Outcome> => this.run(slotId, tool, args, marks)
          const out = await (control && actsOnMachine(tool, args) ? control.act(run) : run())
          if (out.thumbs) { thumbs.push(...out.thumbs); marks.rect = out.rect }
          done.push({ index: i, action, ...out.data })
        } catch (e) {
          if (e instanceof ControlRefusal) refused = e.reason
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
          if (shot.thumbs) { thumbs.push(...shot.thumbs); marks.rect = shot.rect }
          summary.screenshot = shot.data
          content.push({ type: 'text', text: JSON.stringify(summary) })
          if (shot.image) content.push({ type: 'image', data: shot.image.base64, mimeType: shot.image.mime })
        } catch (e) { shotFailed = messageOf(e) }
      }
      if (shotFailed !== undefined) summary.screenshotError = shotFailed
      if (content.length === 0) content.push({ type: 'text', text: JSON.stringify(summary) })
      return { result: { content, ...(failed || shotFailed !== undefined ? { isError: true } : {}) }, ...(refused ? { refused } : {}) }
    } finally {
      if (holds) control!.endBatch(slotId)
    }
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

  private remember(slotId: string, shotId: string, window: number | undefined): void {
    this.last.delete(slotId)
    this.last.set(slotId, shotId)
    while (this.last.size > this.slotCap) this.last.delete(this.last.keys().next().value as string)
    this.rememberWindow(shotId, window)
  }

  private rememberWindow(shotId: string, window: number | undefined): void {
    if (window === undefined) return
    this.shotWindow.set(shotId, window)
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

/** The words of the executor's guard refusal (executor.ps1, Guard). */
const STALE_MARK = 'the screen changed around the point'

interface Flat { node: ElementNode; parent?: string; depth: number }

/** The tree in reading order, each element with its parent id and depth. */
function flatten(root: ElementNode): Flat[] {
  const out: Flat[] = []
  const walk = (n: ElementNode, parent: string | undefined, depth: number): void => {
    out.push({ node: n, ...(parent ? { parent } : {}), depth })
    for (const c of n.children ?? []) walk(c, n.id, depth + 1)
  }
  walk(root, undefined, 0)
  return out
}

/** What an element can be asked to do (ComputerAct names), from its UI Automation patterns; every element can take the focus. */
export function actionsOf(n: ElementNode): string[] {
  if (!n.enabled) return []
  const out: string[] = []
  for (const p of n.patterns) out.push(...(ACTIONS_OF_PATTERN[p] ?? []))
  out.push('focus')
  return out
}

/** Elements worth listing by default: on screen, and named, valued or actionable. */
function worth(n: ElementNode): boolean {
  if (n.offscreen) return false
  return n.name !== '' || n.value !== undefined || actionsOf(n).some(a => a !== 'focus')
}

/** A screen rectangle in a capture's image space, clamped to the image; undefined when it lies outside it. */
export function rectToImage(g: ShotGeometry, r: Rect): Rect | undefined {
  const kx = g.width / g.srcWidth, ky = g.height / g.srcHeight
  const x0 = Math.max(0, Math.round((r.x - g.origin.x) * kx)), y0 = Math.max(0, Math.round((r.y - g.origin.y) * ky))
  const x1 = Math.min(g.width, Math.round((r.x + r.w - g.origin.x) * kx)), y1 = Math.min(g.height, Math.round((r.y + r.h - g.origin.y) * ky))
  if (x1 <= x0 || y1 <= y0) return undefined
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

function elementBrief(n: ElementNode, g: ShotGeometry): Json {
  const rc = n.rect && n.rect.w > 0 && n.rect.h > 0 ? n.rect : undefined
  const inImage = rc ? rectToImage(g, rc) : undefined
  return { id: n.id, role: n.role, name: n.name, ...(inImage ? { rect: inImage } : {}), ...(rc ? { screen: rc } : {}), actions: actionsOf(n), ...(n.value !== undefined ? { value: n.value } : {}) }
}

function windowBrief(w: WindowInfo, all: boolean): Json {
  return {
    window: w.window, title: w.title, process: w.process, pid: w.pid, rect: w.rect,
    ...(w.minimized ? { minimized: true } : {}), ...(w.foreground ? { foreground: true } : {}),
    ...(all ? { class: w.class, visible: w.visible, ...(w.cloaked ? { cloaked: true } : {}) } : {}),
  }
}

const actorView = (who: ControlActor | null | undefined, slotId: string): Json | null =>
  !who ? null : who.kind === 'person' ? { kind: 'person' } : { kind: 'agent', name: who.name, you: who.slotId === slotId }

/** The control's state as an agent reads it (ISO times; `you` marks the agent itself). */
export function controlView(slotId: string, s: ComputerState): Json {
  const iso = (t: number | null | undefined): string | null => (typeof t === 'number' ? new Date(t).toISOString() : null)
  return {
    control: s.control,
    ...(s.control === 'paused' ? { pausedBy: actorView(s.pausedBy, slotId), pausedAt: iso(s.pausedAt) } : { resumedBy: actorView(s.resumedBy, slotId), resumedAt: iso(s.resumedAt) }),
    personActive: s.person.active,
    turn: s.turn ? { holder: s.turn.name, you: s.turn.slotId === slotId, ...(s.turn.until !== null ? { freeInMs: Math.max(0, s.turn.until - s.now) } : { holdsUntilBatchEnds: true }) } : null,
  }
}

function messageOf(e: unknown): string {
  if (e instanceof ExecutorError) {
    if (e.code === 'failed' && e.message.includes('invalid window')) return `${e.message} (that window does not exist: ${WINDOW_HINT})`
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

/** The tool result of an outcome; its thumbnails go to `thumbs` (for the journal), what they cover to `marks`. */
function collect(out: Outcome, thumbs: Capture[], marks?: CallMarks): ToolResult {
  if (out.thumbs) { thumbs.push(...out.thumbs); if (marks) marks.rect = out.rect }
  return resultOf(out)
}

/** A screenshot's capture for the journal: its thumbnail and its native original (never part of what the agent receives). */
function captureOf(r: { thumb?: string | null; original?: string | null }): Capture | undefined {
  return r.thumb ? { thumb: r.thumb, ...(r.original ? { original: r.original } : {}) } : undefined
}

/** Whether a call changed the screen (a batch: when one of its actions does). */
export function changesScreen(tool: string, args: Json): boolean {
  if (tool !== 'ComputerBatch') return SCREEN_TOOLS.has(tool)
  const list = args.actions
  return Array.isArray(list) && list.some(item => {
    const action = isObject(item) ? item.action : undefined
    return typeof action === 'string' && (BATCH_ACTIONS as readonly string[]).includes(action) && SCREEN_TOOLS.has(TOOL_OF[action as BatchAction])
  })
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
