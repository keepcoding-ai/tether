// Operations the daemon extensions need beyond the basic file set (api.io): a private atomic write that also creates
// the folders, the byte-exact reads and writes of the synced folder (api.synced), and a short-lived node child for work that would
// hold a worker. The file operations are synchronous on purpose, like ops-fs.ts (exempt area of the sync ratchet); syncedLost,
// syncedList, syncedNew and the child operations are not. All of it runs inside an executor worker.
import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { realAtomicFs, writeAtomicSync } from './atomic-write.ts'
import { changedError, tooBigError } from './atomic-write-async.ts'
import type { NodeTaskRead } from './protocol.ts'
import { syncedList } from './synced-list.ts'
import { syncedLost } from './synced-lost.ts'
import { syncedNew } from './synced-new.ts'

let seq = 0

/** Throws `changed` unless the file holds `was` (null: unless there is no file). */
function mustHold(path: string, was: Uint8Array | null): void {
  let now: Buffer | null
  try { now = readFileSync(path) } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    now = null
  }
  if (now === null || was === null ? now !== was : !now.equals(was)) throw changedError()
}

// ---- a node child ----
// Read by short waits and not by one operation as long as the child: closing the executor waits for the operations under way, and
// a child at work must not hold tetherd's end.

interface Task { child: ChildProcess; lines: string[]; last: number; why: string; end?: { code: number | null }; wake: Set<() => void>; forget?: NodeJS.Timeout }
const tasks = new Map<number, Task>()
let taskSeq = 0
const WHY_TAIL = 400
// How long an ended task is still answered when nobody called nodeTaskEnd.
const ENDED_TTL_MS = 60_000

/**
 * Runs `script` (a .ts of the tether, by its path on the disk) under the node this process runs on: tetherd's own executable,
 * a plain node both from the source and in the packaged app, where src/ and extensions/ are outside the asar.
 */
function nodeTaskStart(script: string, input: string): number {
  const child = spawn(process.execPath, [script], { cwd: dirname(process.execPath), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const task: Task = { child, lines: [], last: performance.now(), why: '', wake: new Set() }
  const id = ++taskSeq
  tasks.set(id, task)
  const woke = (): void => { for (const w of [...task.wake]) w() }
  const ended = (code: number | null): void => {
    if (!task.end) {
      task.end = { code }
      task.forget = setTimeout(() => tasks.delete(id), ENDED_TTL_MS).unref()
    }
    woke()
  }
  const text = new StringDecoder('utf8')
  let rest = ''
  child.stdout!.on('data', (b: Buffer) => {
    task.last = performance.now()
    const parts = (rest + text.write(b)).split('\n')
    rest = parts.pop()!
    const said = parts.map((l) => l.trim()).filter((l) => l !== '')
    if (said.length === 0) return
    task.lines.push(...said)
    woke()
  })
  child.stderr!.on('data', (b: Buffer) => { task.why = (task.why + b.toString('utf8')).slice(-WHY_TAIL) })
  child.stdin!.on('error', () => { /* it left before reading: its end says so */ })
  child.on('error', (e) => { task.why ||= e.message; ended(null) })
  child.on('close', ended) // after stdout ended: `lines` is complete
  child.stdin!.end(input)
  return id
}

async function nodeTaskRead(id: number, from: number, waitMs: number): Promise<NodeTaskRead | null> {
  const task = tasks.get(id)
  if (!task) return null
  if (task.lines.length <= from && !task.end) {
    await new Promise<void>((resolve) => {
      const done = (): void => { clearTimeout(timer); task.wake.delete(done); resolve() }
      const timer = setTimeout(done, waitMs)
      task.wake.add(done)
    })
  }
  return { lines: task.lines.slice(from), quietMs: Math.round(performance.now() - task.last), ...(task.end ? { end: { ...task.end, why: task.why.trim() } } : {}) }
}

function nodeTaskEnd(id: number): null {
  const task = tasks.get(id)
  tasks.delete(id)
  clearTimeout(task?.forget)
  if (task && !task.end) task.child.kill()
  return null
}

export const extOps = {
  /** mkdir -p of the parent, then temp + rename with owner-only mode (a no-op on Windows: the folder's DACL rules). */
  writeTextAtomicDir: (path: string, text: string): null => {
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.${process.pid}.${seq++}.tmp`
    writeAtomicSync(tmp, path, text, 0o600)
    return null
  },
  readBytes: (path: string): Uint8Array => readFileSync(path),
  /**
   * writeTextAtomicDir for bytes, only when the file does not already hold them. Answers whether it wrote. With `was`, only over
   * those bytes (null: over no file), looked at again right before the rename; else it throws `changed`.
   */
  writeBytesDir: (path: string, bytes: Uint8Array, was?: Uint8Array | null): boolean => {
    const check = was === undefined ? undefined : () => mustHold(path, was)
    check?.()
    if (statSync(path, { throwIfNoEntry: false })?.size === bytes.byteLength && readFileSync(path).equals(bytes)) return false
    mkdirSync(dirname(path), { recursive: true })
    writeAtomicSync(`${path}.${process.pid}.${seq++}.tmp`, path, bytes, 0o600, realAtomicFs, check)
    return true
  },
  /**
   * Adds `line` and its line feed in a single write, creating the file and its folders. A last line cut short by a crash is
   * closed first, so it never swallows the new one. A file that would pass `max` bytes is left as it is: `too-big`.
   */
  appendLineDir: (path: string, line: string, max: number): null => {
    if (Buffer.byteLength(line) + 1 > max) throw tooBigError(max) // before the file is created
    mkdirSync(dirname(path), { recursive: true })
    const fd = openSync(path, 'a+', 0o600)
    try {
      const { size } = fstatSync(fd)
      const last = Buffer.alloc(1)
      const cut = size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a
      const data = Buffer.from(`${cut ? '\n' : ''}${line}\n`, 'utf8')
      if (size + data.length > max) throw tooBigError(max)
      for (let at = 0; at < data.length;) at += writeSync(fd, data, at)
    } finally { closeSync(fd) }
    return null
  },
  syncedList,
  syncedNew,
  syncedLost,
  nodeTaskStart, nodeTaskRead, nodeTaskEnd,
}
