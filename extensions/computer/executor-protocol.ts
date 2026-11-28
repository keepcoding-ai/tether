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

/** What a screenshot targets: the whole virtual screen when none of `hwnd`, `monitor` or `region` is given. */
export interface ScreenshotArgs {
  /** A window by handle (captured even covered, cropped to its visible frame). */
  hwnd?: number
  /** A monitor by index (see `displays`). */
  monitor?: number
  /** A region in screen pixels; with `hwnd`, it cuts the window capture. */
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
  bytes: number
  captureMs: number
  totalMs: number
  base64: string | null
}

export interface DisplaysResult {
  monitors: Array<Rect & { index: number; primary: boolean; workArea: Rect; dpi: number; scale: number; logicalW: number; logicalH: number }>
  virtual: Rect
  dpiAwareness: string
}

export type MouseButton = 'left' | 'right' | 'middle' | 'back' | 'forward'
export type Modifier = 'ctrl' | 'shift' | 'alt' | 'win'

/** The ops of the executor and their arguments (screen pixels everywhere). */
export interface ExecOps {
  ping: { args: Record<string, never>; result: { pong: true; protocol: number; pid: number; bootMs: number; dpi: string } }
  displays: { args: Record<string, never>; result: DisplaysResult }
  screenshot: { args: ScreenshotArgs; result: ScreenshotResult }
  cursor: { args: Record<string, never>; result: { x: number; y: number } }
  click: { args: { x: number; y: number; button?: MouseButton; times?: 1 | 2 | 3; modifiers?: Modifier[]; expect?: number }; result: { x: number; y: number; cursor: { x: number; y: number } } }
  move: { args: { x: number; y: number }; result: { cursor: { x: number; y: number } } }
  drag: { args: { path: Array<{ x: number; y: number }>; button?: MouseButton; modifiers?: Modifier[]; stepMs?: number }; result: { points: number; cursor: { x: number; y: number } } }
  mouse_down: { args: { x?: number; y?: number; button?: MouseButton }; result: { pressed: true } }
  mouse_up: { args: { x?: number; y?: number; button?: MouseButton }; result: { pressed: false } }
  scroll: { args: { x?: number; y?: number; dx?: number; dy?: number; modifiers?: Modifier[] }; result: { dx: number; dy: number } }
  type: { args: { text: string; delayMs?: number; expect?: number }; result: { chars: number } }
  key: { args: { keys: string; repeat?: number; hold?: number; down?: boolean; up?: boolean }; result: { keys?: number } }
  windows: { args: { all?: boolean; title?: string }; result: { windows: unknown[]; count: number } }
  elements: { args: { hwnd?: number; id?: string; maxDepth?: number; maxNodes?: number; timeoutMs?: number }; result: { root: unknown; count: number; truncated: boolean } }
  act: { args: { id: string; action?: 'invoke' | 'set' | 'toggle'; value?: string; timeoutMs?: number }; result: { action: string; state: string | null } }
  clipboard: { args: { mode?: 'read' | 'write' | 'save' | 'restore' | 'clear'; text?: string }; result: Record<string, unknown> }
  focus: { args: { hwnd: number }; result: { foreground: boolean } }
  hit: { args: { x: number; y: number }; result: { hwnd: number; title: string } }
  close: { args: { hwnd: number }; result: { posted: boolean } }
}

export type ExecOp = keyof ExecOps
