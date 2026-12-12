// The wire between the daemon and the executor process: one JSON object per line each way.
//   daemon -> executor: {"id": 7, "op": "click", "args": {...}}
//   executor -> daemon: {"id": 7, "ok": true, "result": {...}, "ms": 12.3}  |  {"id": 7, "ok": false, "error": "...", "ms": 0.4}

export interface ExecRequest { id: number; op: string; args: Record<string, unknown> }

export interface ExecResponse { id: number; ok: boolean; result?: unknown; error?: string; ms?: number }

/** Parses one executor output line; undefined when it is not a response (noise on stdout is ignored). */
export function parseResponseLine(line: string): ExecResponse | undefined {
  const text = line.trim()
  if (!text.startsWith('{')) return undefined
  let v: unknown
  try { v = JSON.parse(text) } catch { return undefined }
  if (typeof v !== 'object' || v === null) return undefined
  const o = v as Record<string, unknown>
  if (typeof o.id !== 'number' || typeof o.ok !== 'boolean') return undefined
  const r: ExecResponse = { id: o.id, ok: o.ok }
  if ('result' in o) r.result = o.result
  if (typeof o.error === 'string') r.error = o.error
  if (typeof o.ms === 'number') r.ms = o.ms
  return r
}

export function encodeRequest(req: ExecRequest): string { return `${JSON.stringify(req)}\n` }

/** Splits a stream of text chunks into lines (a line may arrive in many chunks; a screenshot line is megabytes). */
export class LineSplitter {
  private buf = ''
  push(chunk: string): string[] {
    this.buf += chunk
    if (!this.buf.includes('\n')) return []
    const parts = this.buf.split('\n')
    this.buf = parts.pop() ?? ''
    return parts.map(p => p.endsWith('\r') ? p.slice(0, -1) : p).filter(p => p.length > 0)
  }
}

export interface Rect { x: number; y: number; w: number; h: number }

export type ImageFormat = 'jpeg' | 'png'

/** A numbered box drawn over a screen rectangle of the delivered image (set-of-marks); `n` is the number shown. */
export interface Mark extends Rect { n: number }

/** The stale-image guard of a mouse action that cites a capture: `ref` is the capture's ref, x and y its image pixels. */
export interface Guard { ref: number; x: number; y: number }

/** What a screenshot targets: the whole virtual screen when none of `window`, `monitor` or `region` is given. */
export interface ScreenshotArgs {
  /** Numbered boxes to draw over the image (screen pixels). */
  marks?: Mark[]
  /** A window by handle (captured even covered, cropped to its visible frame). */
  window?: number
  /** A monitor by index (see `displays`). */
  monitor?: number
  /** A region in screen pixels; with `window`, it cuts the window capture. */
  region?: Rect
  /** Longest side of the delivered image. */
  max?: number
  /** Largest area of the delivered image. */
  maxPixels?: number
  format?: ImageFormat
  /** JPEG quality, 1 to 100. */
  quality?: number
  /** false: capture and measure only, no image data. */
  data?: boolean
  /** Also return `thumb`: a small JPEG (longest side this many pixels) of the delivered image, marks included. */
  thumb?: number
  /** Also return `original`: a PNG of the capture at its native size (srcWidth × srcHeight), before scaling and marks. */
  original?: boolean
}

/** The executor's answer to `screenshot`. */
export interface ScreenshotResult {
  format: ImageFormat
  mime: string
  width: number
  height: number
  srcWidth: number
  srcHeight: number
  scale: number
  origin: { x: number; y: number }
  source: 'screen' | 'monitor' | 'region' | 'window' | 'window-region'
  pwOk: boolean
  /** The executor's handle of this capture, for the stale-image guard. */
  ref: number
  bytes: number
  captureMs: number
  totalMs: number
  base64: string | null
  /** Base64 of the small JPEG asked with `thumb` (null or absent otherwise). */
  thumb?: string | null
  /** Base64 of the native-size PNG asked with `original` (null or absent otherwise). Never sent to the agent. */
  original?: string | null
}

/**
 * The executor's low-level input hooks: 'on', 'off' (never started) or 'failed(...)' (the executor goes on without them).
 * `idleMs`: milliseconds since the person's last PHYSICAL mouse or keyboard input (injected input never counts); null when
 * none came since the executor started, or no hook is on.
 */
export interface InputResult { hook: string; idleMs: number | null }

/** The macOS permissions computer use needs: Screen Recording to capture, Accessibility to inject input and to tell the person's input apart. */
export interface MacPermissions { screenRecording: boolean; accessibility: boolean }

export interface DisplaysResult {
  monitors: Array<Rect & { index: number; primary: boolean; workArea: Rect; dpi: number; scale: number; logicalW: number; logicalH: number }>
  virtual: Rect
  dpiAwareness: string
}

export type MouseButton = 'left' | 'right' | 'middle' | 'back' | 'forward'
export type Modifier = 'ctrl' | 'shift' | 'alt' | 'win'

/** What `act` does to an element (the executor's names). */
export type ActAction = 'invoke' | 'set' | 'toggle' | 'select' | 'expand' | 'collapse' | 'scroll_into_view' | 'focus'

/** One top-level window, in screen pixels. */
export interface WindowInfo {
  window: number
  title: string
  class: string
  pid: number
  process: string
  rect: Rect
  frame: Rect | null
  visible: boolean
  minimized: boolean
  cloaked: boolean
  foreground: boolean
  z: number
}

/** One UI Automation element, in screen pixels; `patterns` are the UIA patterns it supports. */
export interface ElementNode {
  id: string
  name: string
  role: string
  automationId?: string
  class?: string
  rect?: Rect
  enabled: boolean
  offscreen: boolean
  focused?: boolean
  patterns: string[]
  value?: string
  password?: boolean
  toggle?: string
  selected?: boolean
  expanded?: string
  children?: ElementNode[]
  hasMore?: boolean
}

/** The ops of the executor and their arguments (screen pixels everywhere). */
export interface ExecOps {
  /** macOS adds `platform`, the two TCC permissions it needs and the app macOS attributes them to (`responsible`). */
  ping: { args: Record<string, never>; result: { pong: true; protocol: number; pid: number; bootMs: number; dpi: string; hook: string; platform?: string; permissions?: MacPermissions; responsible?: string } }
  input: { args: Record<string, never>; result: InputResult }
  displays: { args: Record<string, never>; result: DisplaysResult }
  screenshot: { args: ScreenshotArgs; result: ScreenshotResult }
  cursor: { args: Record<string, never>; result: { x: number; y: number } }
  click: { args: { x: number; y: number; button?: MouseButton; times?: 1 | 2 | 3; modifiers?: Modifier[]; expect?: number; guard?: Guard }; result: { x: number; y: number; cursor: { x: number; y: number } } }
  move: { args: { x: number; y: number; guard?: Guard }; result: { cursor: { x: number; y: number } } }
  drag: { args: { path: Array<{ x: number; y: number }>; button?: MouseButton; modifiers?: Modifier[]; stepMs?: number; guard?: Guard }; result: { points: number; cursor: { x: number; y: number } } }
  mouse_down: { args: { x?: number; y?: number; button?: MouseButton; guard?: Guard }; result: { pressed: true } }
  mouse_up: { args: { x?: number; y?: number; button?: MouseButton; guard?: Guard }; result: { pressed: false } }
  scroll: { args: { x?: number; y?: number; dx?: number; dy?: number; modifiers?: Modifier[]; guard?: Guard }; result: { dx: number; dy: number } }
  type: { args: { text: string; delayMs?: number; expect?: number }; result: { chars: number } }
  key: { args: { keys: string; repeat?: number; hold?: number; down?: boolean; up?: boolean; expect?: number; dry?: boolean }; result: { keys?: number; down?: number; up?: number; foreground?: { window: number; title: string }; events?: Array<{ vk: number; scan: number; flags: number }> } }
  windows: { args: { all?: boolean; title?: string }; result: { windows: WindowInfo[]; count: number } }
  elements: { args: { window?: number; id?: string; maxDepth?: number; maxNodes?: number; timeoutMs?: number }; result: { root: ElementNode; window: number; count: number; truncated: boolean } }
  find: { args: { window?: number; name?: string; role?: string; timeoutMs?: number }; result: { found: boolean; window: number; checked: number; element?: ElementNode } }
  act: { args: { id: string; action?: ActAction; value?: string; timeoutMs?: number }; result: { action: string; state: string | null } }
  open: { args: { target: string; args?: string; cwd?: string; verb?: string; waitMs?: number }; result: { started: true; pid: number | null; process: string | null; exited: boolean; exitCode: number | null; windows: WindowInfo[] } }
  clipboard: { args: { mode?: 'read' | 'write' | 'save' | 'restore' | 'clear'; text?: string }; result: { text?: string | null; hasText?: boolean; formats?: string[]; written?: number } }
  focus: { args: { window: number }; result: { foreground: boolean; returned: boolean; attached: boolean } }
  hit: { args: { x: number; y: number }; result: { window: number; title: string } }
  /** macOS presses the window's close button; `reason` says why nothing was pressed (a window without one). */
  close: { args: { window: number }; result: { posted: boolean; reason?: string } }
}

export type ExecOp = keyof ExecOps
