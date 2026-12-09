// The daemon's side of the computer use executor: ONE process for the whole daemon, shared by every agent.
//   - starts at the first call (executor/executor.ps1 compiles for 1 to 2 s; on macOS the Swift executor may be compiled first), closes after IDLE_MS with nothing to do (one timer, global);
//   - requests go through a FIFO queue and are sent one at a time: the executor is a single loop, so the cursor and the keyboard
//     belong to one request at a time. The request timeout runs from the moment it is sent;
//   - a timeout kills the process (it may be stuck on a modal dialog) and the next request starts a new one;
//   - if the process dies, the pending requests fail with a clear error and the next request starts it again, up to
//     MAX_FAILURES in a row (any answer resets the count); then calls fail fast until COOLDOWN_MS passes.
// How the process is launched is injected (`launch`): see executor-launcher.ts for the PowerShell one. Nothing here runs at import time.
import { access, stat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { DEFAULT_MAX_PIXELS, DEFAULT_MAX_SIDE, ShotRegistry, SHOT_CAP, type Point, type ShotGeometry } from './geometry.ts'
import { encodeRequest, parseResponseLine, type ExecOp, type ExecOps, type ScreenshotArgs, type ScreenshotResult } from './executor-protocol.ts'

export const IDLE_MS = 5 * 60_000
export const REQUEST_TIMEOUT_MS = 30_000
export const MAX_FAILURES = 3
export const COOLDOWN_MS = 30_000
export const MAX_QUEUE = 256

export type ExecutorErrorCode = 'failed' | 'timeout' | 'crashed' | 'unavailable' | 'closed' | 'busy'

export class ExecutorError extends Error {
  readonly code: ExecutorErrorCode
  constructor(code: ExecutorErrorCode, message: string) {
    super(message)
    this.name = 'ExecutorError'
    this.code = code
  }
}

export interface ExecutorHandlers {
  /** One whole line of the executor's stdout. */
  onLine(line: string): void
  /** The process is gone; `reason` carries the exit code and the tail of stderr. Called once. */
  onExit(reason: string): void
}

export interface ExecutorProcess {
  /** Writes text to the executor's stdin. */
  write(text: string): void
  /** Ends the process (stdin closed, then killed if it lingers). Idempotent. */
  kill(): void
}

/** Starts the executor process for `script`; may throw (nothing to run, wrong platform). */
export type ExecutorLauncher = (script: string, handlers: ExecutorHandlers) => ExecutorProcess

export interface ExecutorHostOptions {
  /** What to launch (executor.ps1 on Windows, the Swift binary on macOS), resolved at every start (see resolveExecutorFor). */
  script: () => Promise<string>
  launch: ExecutorLauncher
  log?: (msg: string) => void
  idleMs?: number
  timeoutMs?: number
  maxFailures?: number
  cooldownMs?: number
  shotCap?: number
  now?: () => number
}

interface Pending {
  id: number
  op: string
  args: Record<string, unknown>
  timeoutMs: number
  resolve: (v: unknown) => void
  reject: (e: Error) => void
}

interface Live {
  proc: ExecutorProcess
  /** Set when the host itself ends the process (idle, timeout, close): its exit is not a crash. */
  ending: boolean
}

export class ExecutorHost {
  private readonly o: ExecutorHostOptions
  private readonly idleMs: number
  private readonly timeoutMs: number
  private readonly maxFailures: number
  private readonly cooldownMs: number
  private readonly now: () => number
  private readonly queue: Pending[] = []
  private readonly registry: ShotRegistry
  private inflight: Pending | undefined
  private inflightTimer: ReturnType<typeof setTimeout> | undefined
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private live: Live | undefined
  private starting = false
  private closed = false
  private failures = 0
  private blockedUntil = 0
  private lastFailure = ''
  private seq = 0

  constructor(o: ExecutorHostOptions) {
    this.o = o
    this.idleMs = o.idleMs ?? IDLE_MS
    this.timeoutMs = o.timeoutMs ?? REQUEST_TIMEOUT_MS
    this.maxFailures = o.maxFailures ?? MAX_FAILURES
    this.cooldownMs = o.cooldownMs ?? COOLDOWN_MS
    this.now = o.now ?? Date.now
    this.registry = new ShotRegistry(o.shotCap ?? SHOT_CAP)
  }

  /** The process is up (or starting). */
  get running(): boolean { return this.live !== undefined || this.starting }
  /** Requests waiting or in flight. */
  get pending(): number { return this.queue.length + (this.inflight ? 1 : 0) }

  /** Runs one op on the executor. Rejects with ExecutorError. */
  call<K extends ExecOp>(op: K, args: ExecOps[K]['args'], opts: { timeoutMs?: number } = {}): Promise<ExecOps[K]['result']> {
    return this.callRaw(op, args as Record<string, unknown>, opts.timeoutMs) as Promise<ExecOps[K]['result']>
  }

  private callRaw(op: string, args: Record<string, unknown>, timeoutMs: number | undefined): Promise<unknown> {
    if (this.closed) return Promise.reject(new ExecutorError('closed', 'the computer executor is closed'))
    if (this.queue.length >= MAX_QUEUE) return Promise.reject(new ExecutorError('busy', `the computer executor has ${MAX_QUEUE} requests waiting`))
    return new Promise((resolve, reject) => {
      this.queue.push({ id: ++this.seq, op, args, timeoutMs: timeoutMs ?? this.timeoutMs, resolve, reject })
      this.clearIdle()
      this.pump()
    })
  }

  /** A screenshot, with the geometry remembered under a `shotId` for toScreen. */
  async screenshot(args: ScreenshotArgs = {}): Promise<ScreenshotResult & { shotId: string }> {
    const r = await this.call('screenshot', {
      ...args,
      max: args.max ?? DEFAULT_MAX_SIDE,
      maxPixels: args.maxPixels ?? DEFAULT_MAX_PIXELS,
      format: args.format ?? 'jpeg',
      quality: args.quality ?? 80,
    })
    const shotId = this.registry.add({ origin: r.origin, srcWidth: r.srcWidth, srcHeight: r.srcHeight, width: r.width, height: r.height, ref: r.ref })
    return { ...r, shotId }
  }

  /** A point of capture `shotId`'s image in screen pixels. Throws GeometryError. */
  toScreen(shotId: string, x: number, y: number): Point { return this.registry.toScreen(shotId, x, y) }

  geometryOf(shotId: string): ShotGeometry | undefined { return this.registry.get(shotId) }

  /** Ends the process and fails what is pending; later calls fail with `closed`. */
  close(): void {
    this.closed = true
    const cur = this.inflight
    this.inflight = undefined
    this.endProcess()
    const err = new ExecutorError('closed', 'the computer executor was closed')
    if (cur) cur.reject(err)
    this.failAll(err)
  }

  // ---- the pump ----

  private pump(): void {
    if (this.inflight || this.closed) return
    const next = this.queue[0]
    if (!next) { this.armIdle(); return }
    if (!this.live) { this.startProcess(); return }
    this.queue.shift()
    this.inflight = next
    this.inflightTimer = setTimeout(() => this.onTimeout(next), next.timeoutMs)
    try {
      this.live.proc.write(encodeRequest({ id: next.id, op: next.op, args: next.args }))
    } catch (e) {
      this.onProcessGone(this.live, `could not write to the executor: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  private startProcess(): void {
    if (this.starting) return
    if (this.failures >= this.maxFailures) {
      if (this.now() < this.blockedUntil) {
        this.failAll(new ExecutorError('unavailable', `the computer executor keeps failing (${this.lastFailure}); try again in a while`))
        return
      }
      this.failures = 0
    }
    this.starting = true
    void this.launchNow()
  }

  private async launchNow(): Promise<void> {
    let live: Live | undefined
    try {
      const script = await this.o.script()
      if (this.closed) return
      const slot: { live?: Live } = {}
      const proc = this.o.launch(script, {
        onLine: line => { if (slot.live === live) this.onLine(line) },
        onExit: reason => { if (slot.live && slot.live.proc === proc) this.onProcessGone(slot.live, reason) },
      })
      live = { proc, ending: false }
      slot.live = live
      this.live = live
      this.log('executor started')
    } catch (e) {
      this.starting = false
      this.noteFailure(`could not start: ${e instanceof Error ? e.message : String(e)}`)
      this.failAll(new ExecutorError('unavailable', `the computer executor could not start: ${this.lastFailure}`))
      return
    }
    this.starting = false
    this.pump()
  }

  private onLine(line: string): void {
    const r = parseResponseLine(line)
    const cur = this.inflight
    if (!r || !cur || r.id !== cur.id) return
    this.failures = 0
    this.inflight = undefined
    clearTimeout(this.inflightTimer)
    if (r.ok) cur.resolve(r.result)
    else cur.reject(new ExecutorError('failed', `${cur.op}: ${r.error ?? 'failed'}`))
    this.pump()
  }

  private onTimeout(p: Pending): void {
    if (this.inflight !== p) return
    this.inflight = undefined
    this.log(`executor: ${p.op} exceeded ${p.timeoutMs} ms; ending the process`)
    this.endProcess()
    p.reject(new ExecutorError('timeout', `${p.op} exceeded ${p.timeoutMs} ms (the target may be hung or showing a modal dialog); the executor was restarted`))
    this.pump()
  }

  private onProcessGone(live: Live, reason: string): void {
    if (this.live !== live) return
    this.live = undefined
    if (live.ending) return
    clearTimeout(this.inflightTimer)
    const cur = this.inflight
    this.inflight = undefined
    this.noteFailure(reason)
    const err = new ExecutorError('crashed', `the computer executor stopped${cur ? ` during ${cur.op}` : ''}: ${reason}`)
    if (cur) cur.reject(err)
    this.failAll(err)
  }

  private noteFailure(reason: string): void {
    this.failures++
    this.lastFailure = reason.slice(0, 300)
    this.blockedUntil = this.now() + this.cooldownMs
    this.log(`executor failure ${this.failures}/${this.maxFailures}: ${this.lastFailure}`)
  }

  private failAll(err: Error): void {
    const q = this.queue.splice(0)
    for (const p of q) p.reject(err)
  }

  private endProcess(): void {
    clearTimeout(this.inflightTimer)
    this.clearIdle()
    const l = this.live
    this.live = undefined
    if (!l) return
    l.ending = true
    try { l.proc.kill() } catch { /* already gone */ }
  }

  // ---- idle: one timer for the whole daemon ----

  private armIdle(): void {
    if (this.idleTimer || !this.live || this.inflight || this.queue.length > 0 || this.idleMs <= 0) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined
      if (this.inflight || this.queue.length > 0) return
      this.log('executor idle: closing')
      this.endProcess()
    }, this.idleMs)
    this.idleTimer.unref()
  }

  private clearIdle(): void {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = undefined }
  }

  private log(msg: string): void { this.o.log?.(msg) }
}

export interface ResolveScriptOptions {
  /** The folder of this extension. Default: where this module lives (undefined in the CJS bundle of the app, which never runs this). */
  dir?: string
  exists?: (path: string) => Promise<boolean>
}

const fileExists = (p: string): Promise<boolean> => access(p).then(() => true, () => false)

/**
 * Finds executor.ps1: next to this module in the worktree (dev), and, when the module sits inside app.asar, in
 * app.asar.unpacked (the packaged app; electron-builder unpacks extensions/**: PowerShell cannot read the asar).
 * Read at call time, never at import time.
 */
export async function resolveExecutorScript(opts: ResolveScriptOptions = {}): Promise<string> {
  const dir = opts.dir ?? import.meta.dirname ?? '.'
  const exists = opts.exists ?? fileExists
  const tries: string[] = []
  const asar = `app.asar${sep}`
  const inAsar = dir.indexOf(asar)
  if (inAsar >= 0) tries.push(join(dir.slice(0, inAsar) + `app.asar.unpacked${sep}` + dir.slice(inAsar + asar.length), 'executor', 'executor.ps1'))
  tries.push(join(dir, 'executor', 'executor.ps1'))
  for (const p of tries) if (await exists(p)) return p
  throw new Error(`executor.ps1 not found (looked in: ${tries.join(', ')})`)
}

/** The macOS executor: its Swift source and the binary built from it, relative to this extension's folder. */
export const MAC_EXECUTOR_SOURCE = join('executor-mac', 'main.swift')
export const MAC_EXECUTOR_BINARY = join('executor-mac', 'build', 'tether-computer-executor')

export interface ResolveMacOptions {
  /** The folder of this extension. Default: where this module lives. */
  dir?: string
  /** The modification time of a file, or undefined when it is not there. */
  mtime?: (path: string) => Promise<number | undefined>
  /** Compiles `source` into `binary` (dev: the worktree has the source and swiftc). Without it, a missing binary is an error. */
  build?: (source: string, binary: string) => Promise<void>
}

const mtimeOf = (p: string): Promise<number | undefined> => stat(p).then(s => s.mtimeMs, () => undefined)

/**
 * Finds the macOS executor binary: in app.asar.unpacked when the module sits inside app.asar (the packaged app ships it
 * prebuilt), else beside this module (dev). In dev it is (re)built from main.swift when missing or older than the source.
 * Read at call time, never at import time.
 */
export async function resolveMacExecutor(opts: ResolveMacOptions = {}): Promise<string> {
  const dir = opts.dir ?? import.meta.dirname ?? '.'
  const mtime = opts.mtime ?? mtimeOf
  const asar = `app.asar${sep}`
  const inAsar = dir.indexOf(asar)
  if (inAsar >= 0) {
    const packed = join(dir.slice(0, inAsar) + `app.asar.unpacked${sep}` + dir.slice(inAsar + asar.length), MAC_EXECUTOR_BINARY)
    if (await mtime(packed) !== undefined) return packed
  }
  const binary = join(dir, MAC_EXECUTOR_BINARY), source = join(dir, MAC_EXECUTOR_SOURCE)
  const [b, s] = await Promise.all([mtime(binary), mtime(source)])
  if (b !== undefined && (s === undefined || b >= s)) return binary
  if (s !== undefined && opts.build) {
    await opts.build(source, binary)
    return binary
  }
  throw new Error(b === undefined && s === undefined
    ? `the macOS executor was not found (looked for ${binary})`
    : `the macOS executor at ${binary} is ${b === undefined ? 'not built' : 'older than its source'}: run npm run computer:mac:build`)
}

/** What computer use launches on `platform`: executor.ps1 on Windows, the Swift binary on macOS; other systems are refused. */
export function resolveExecutorFor(platform: NodeJS.Platform, opts: { dir?: string; build?: ResolveMacOptions['build'] } = {}): Promise<string> {
  if (platform === 'win32') return resolveExecutorScript({ ...(opts.dir ? { dir: opts.dir } : {}) })
  if (platform === 'darwin') return resolveMacExecutor(opts)
  return Promise.reject(new Error(`computer use runs on Windows and macOS only (this system is ${platform})`))
}
