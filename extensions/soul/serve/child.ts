// The child processes of the Soul chat (one `soul serve` per agent folder, one `hands` per tab). The only node:child_process
// use of the chat, kept in one small file.
//   - They are direct children, never detached: on Windows libuv puts them in a job that dies with tetherd, even a killed one.
//   - `killAllNow` is the last act of a process that exits in order; it is synchronous because the `exit` event allows no more.
//   - A pid is only ever killed while its child has not reported its exit: the handle is still open, so the pid is still its own.
import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { killTree } from '../../../src/daemon/pty.ts'
import { scrub } from './errors.ts'

const STDERR_TAIL = 2000
/** A line longer than this is dropped whole: nothing the chat reads from a child is that long. */
const MAX_LINE = 1024 * 1024
/** After the exit, what is left of the output gets this long to arrive (a grandchild may hold the pipe open). */
const DRAIN_MS = 200
/** How long a killed tree may take to report its exit. */
const KILL_WAIT_MS = 5000

export interface ChildSpec {
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
  /** `open`: a stdin nobody writes to, closed at the stop (the hands leaves on its own then). */
  stdin: 'open' | 'none'
  /** How long the process gets to leave on its own at the stop, where it has a way to be asked. */
  graceMs: number
  onLine(line: string): void
}

/** Splits a stream into lines and holds at most MAX_LINE of an unfinished one. */
export class BoundedLines {
  private buf = ''
  private dropping = false
  private readonly max: number
  constructor(max = MAX_LINE) { this.max = max }

  push(chunk: string): string[] {
    const parts = (this.buf + chunk).split('\n')
    this.buf = parts.pop()!
    if (this.dropping && parts.length) { parts.shift(); this.dropping = false }
    if (this.dropping || this.buf.length > this.max) { this.buf = ''; this.dropping = true }
    return parts.filter((l) => l.length <= this.max).map((l) => l.replace(/\r$/, ''))
  }
}

export class Child {
  readonly pid: number | undefined
  /** Resolves with the reason (exit code and tail of stderr) once the process is gone. Never rejects. */
  readonly exited: Promise<string>
  gone = false
  private readonly spec: ChildSpec
  private readonly proc
  private stopping: Promise<void> | undefined

  constructor(spec: ChildSpec) {
    this.spec = spec
    const proc = spawn(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, stdio: [spec.stdin === 'open' ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true })
    this.proc = proc
    this.pid = proc.pid
    const text = new StringDecoder('utf8')
    const lines = new BoundedLines()
    let tail = ''
    proc.stdout!.on('data', (b: Buffer) => { for (const l of lines.push(text.write(b))) spec.onLine(l) })
    proc.stderr!.on('data', (b: Buffer) => { tail = (tail + b.toString('utf8')).slice(-STDERR_TAIL) })
    proc.stdin?.on('error', () => { /* the process is gone: `exited` reports it */ })
    this.exited = new Promise((resolve) => {
      const done = (reason: string): void => {
        this.gone = true
        const said = scrub(tail).trim()
        resolve(said ? `${reason}: ${said}` : reason)
      }
      proc.on('error', (e) => { if (proc.pid === undefined) done(e.message) })
      proc.on('exit', (code, signal) => {
        this.gone = true
        const reason = `exit ${code ?? signal ?? '?'}`
        const t = setTimeout(() => done(reason), DRAIN_MS)
        proc.on('close', () => { clearTimeout(t); done(reason) })
      })
    })
  }

  /** Ends the process and its tree, by pid; resolves when it is gone. */
  stop(): Promise<void> {
    this.stopping ??= this.stopNow()
    return this.stopping
  }

  private async stopNow(): Promise<void> {
    if (this.gone) return
    // Windows has no signal another process can catch: only a closed stdin asks there.
    const asked = this.spec.stdin === 'open' || process.platform !== 'win32'
    this.proc.stdin?.end()
    if (process.platform !== 'win32') this.proc.kill('SIGTERM')
    if (asked && await this.within(this.spec.graceMs)) return
    if (!this.gone) await killTree(this.pid)
    if (await this.within(KILL_WAIT_MS)) return
    this.killNow()
  }

  private async within(ms: number): Promise<boolean> {
    let t: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<boolean>((r) => { t = setTimeout(() => r(false), ms) })
    try { return await Promise.race([this.exited.then(() => true), late]) } finally { clearTimeout(t) }
  }

  killNow(): void {
    if (!this.gone) this.proc.kill()
  }
}

/** Every live child of one chat service. */
export class Children {
  private readonly live = new Set<Child>()

  start(spec: ChildSpec): Child {
    const child = new Child(spec)
    this.live.add(child)
    void child.exited.then(() => this.live.delete(child))
    return child
  }

  get size(): number { return this.live.size }
  killAllNow(): void { for (const c of this.live) c.killNow() }
  async stopAll(): Promise<void> { await Promise.all([...this.live].map((c) => c.stop())) }
}
