// The steps of a background command: what the pane that launched it declared (`agents declare`) and the count `agents work` makes
// from it. A step is one line of the output that begins with one of the declared marks.
//
// - The declarations of a pane are one file, `<home>/slots/<slot>.workplan.json`, written whole. An agent can write there, so it is
//   checked on every read like anything from outside; a file that is not valid is an error, never "nothing declared".
// - The count has no clock: it advances when someone reads, over the bytes that are new, and every reader shares it. What is kept
//   between reads is a position, a number and how far the current line matches; never the text of a line.
import { join } from 'node:path'
import { toDisposable, type IDisposable } from '../../../../app/shared/vscode-lifecycle.ts'
import { slotsDir } from '../../../../src/core/paths.ts'
import type { VerbApi } from './common.ts'

export const TOTAL_MAX = 1_000_000
export const MARKS_MAX = 5
export const MARK_MAX = 40
/** The most a declaration file may have (what one `readRange` brings); the ones the tether writes are far smaller. */
const FILE_MAX = 1024 * 1024
export const PIECE_BYTES = 1024 * 1024
/** The least `readRange` takes. */
const READ_MIN = 4
/** Pieces of one read of the count: 8 MiB. */
const PIECES_MAX = 8
/** Counts kept in memory; the one unused for longest leaves, and is made again from the beginning if asked for. */
const COUNTS_MAX = 2000
// C0 controls (line breaks included), DEL, the C1 range and the Unicode line separators.
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

export interface WorkPlan { total: number; marks: string[]; at: string }

type PlanApi = Pick<VerbApi, 'io' | 'home' | 'log'>

export const isTotal = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= TOTAL_MAX

export const areMarks = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length >= 1 && v.length <= MARKS_MAX
  && v.every((m) => typeof m === 'string' && m.trim() !== '' && [...m].length <= MARK_MAX && !CONTROL_RE.test(m))

// ---- the declarations of a pane ----------------------------------------------------------------

/** The file was read and is not a valid one; any other error of `readPlans` is the disk's. */
export class InvalidPlans extends Error {}

const planPath = (home: string, slotId: string): string => join(slotsDir(home), `${slotId}.workplan.json`)

/** One operation at a time per file, in the order they were asked for; an idle file leaves nothing here. */
const queues = new Map<string, Promise<void>>()
function inTurn<T>(path: string, op: () => Promise<T>): Promise<T> {
  const mine = (queues.get(path) ?? Promise.resolve()).then(op)
  const settled = mine.then(() => {}, () => {}).then(() => { if (queues.get(path) === settled) queues.delete(path) })
  queues.set(path, settled)
  return mine
}

type PlansListener = (slotId: string) => void

/** By home, as the files are: two services in one process (or two tests) do not hear each other. */
const listeners = new Map<string, Set<PlansListener>>()

/** Calls `listener` with the pane after each write of its declarations that worked, their removal included. */
export function onPlansChanged(api: Pick<PlanApi, 'home'>, listener: PlansListener): IDisposable {
  const { home } = api
  const own: PlansListener = (slotId) => listener(slotId) // the same function registered twice is two registrations
  const heard = listeners.get(home) ?? new Set()
  listeners.set(home, heard.add(own))
  return toDisposable(() => {
    heard.delete(own)
    if (heard.size === 0 && listeners.get(home) === heard) listeners.delete(home)
  })
}

/** The write is done by now: a listener that throws is logged and changes nothing of it. */
function plansChanged(api: PlanApi, slotId: string): void {
  for (const listener of [...(listeners.get(api.home) ?? [])]) {
    try { listener(slotId) } catch (e) { api.log(`avisar que os passos declarados de ${slotId} mudaram falhou: ${(e as Error | null)?.message}`) }
  }
}

function parsePlans(text: string): Map<string, WorkPlan> {
  let raw: unknown
  try { raw = JSON.parse(text) } catch { throw new InvalidPlans('not JSON') }
  const { v, plans } = (raw ?? {}) as { v?: unknown; plans?: unknown }
  if (v !== 1 || typeof plans !== 'object' || plans === null || Array.isArray(plans)) throw new InvalidPlans('not a declaration file')
  return new Map(Object.entries(plans).map(([id, p]) => {
    const { total, marks, at } = (p ?? {}) as Record<string, unknown>
    if (!isTotal(total) || !areMarks(marks) || typeof at !== 'string' || Number.isNaN(Date.parse(at))) throw new InvalidPlans('not a declaration')
    return [id, { total, marks, at }]
  }))
}

async function load(api: PlanApi, path: string): Promise<Map<string, WorkPlan>> {
  let read: { text: string; next: number; size: number }
  try { read = await api.io.readRange(path, 0, FILE_MAX) } catch (e) {
    if ((e as { code?: string } | null)?.code === 'ENOENT') return new Map()
    throw e
  }
  if (read.next < read.size) throw new InvalidPlans('too long, or cut')
  return parsePlans(read.text)
}

/** What was declared for the commands of the pane, by command id; empty when nothing was. Rejects when it cannot be told. */
export function readPlans(api: PlanApi, slotId: string): Promise<Map<string, WorkPlan>> {
  const path = planPath(api.home, slotId)
  return inTurn(path, () => load(api, path))
}

/**
 * Writes what `change` makes of the declarations of the pane, with no other change in between; what `change` throws writes
 * nothing. A file that was not valid is replaced (`lost: true`), or it would never take a declaration again.
 */
export function changePlans<T>(api: PlanApi, slotId: string, change: (plans: Map<string, WorkPlan>) => T): Promise<{ result: T; lost: boolean }> {
  const path = planPath(api.home, slotId)
  return inTurn(path, async () => {
    let lost = false
    const plans = await load(api, path).catch((e: unknown) => {
      if (!(e instanceof InvalidPlans)) throw e
      lost = true
      return new Map<string, WorkPlan>()
    })
    const result = change(plans)
    await api.io.writeTextAtomic(path, JSON.stringify({ v: 1, plans: Object.fromEntries(plans) }) + '\n')
    plansChanged(api, slotId)
    return { result, lost }
  })
}

/** The pane was forgotten: its file goes, behind any write already asked for. */
export function dropPlans(api: PlanApi, slotId: string): Promise<void> {
  const path = planPath(api.home, slotId)
  return inTurn(path, async () => {
    await api.io.rm(path)
    plansChanged(api, slotId)
  })
}

// ---- the count ---------------------------------------------------------------------------------

export interface StepCount { done: number; /** Bytes of the output counted. */ read: number; size: number; /** Whether the count reached the end of the output. */ whole: boolean }

/** The lines that begin with a mark, over a text that comes in pieces. */
class LineCounter {
  done = 0
  private readonly marks: readonly string[]
  /** The marks the current line may still begin with; empty once the line was decided. */
  private alive: readonly string[]
  /** Characters of the current line compared so far (while it is undecided). */
  private at = 0

  constructor(marks: readonly string[]) { this.marks = marks; this.alive = marks }

  add(text: string): void {
    let i = 0
    while (i < text.length) {
      if (this.alive.length === 0) { // decided: on to the next line
        const end = text.indexOf('\n', i)
        if (end < 0) return
        i = end + 1
        this.alive = this.marks
        this.at = 0
        continue
      }
      // A mark holds no line break, so one that comes before the line is decided leaves no mark alive and is looked at again above.
      const c = text[i]
      const { at } = this
      this.alive = this.alive.filter((m) => m[at] === c)
      if (this.alive.length === 0) continue
      this.at++
      i++
      if (this.alive.some((m) => m.length === this.at)) { this.done++; this.alive = [] }
    }
  }
}

interface Count { from: number; lines: LineCounter; running?: { limit: number; result: Promise<StepCount> } }

type CountIo = Pick<PlanApi['io'], 'readRange'>

export class StepCounts {
  private readonly max: number
  private readonly counts = new Map<string, Count>()

  constructor(max = COUNTS_MAX) { this.max = max }

  /** Brings the count of a command up to the end of its output, or as far as `limit` bytes go. `path` was already checked. */
  count(io: CountIo, paneId: string, id: string, path: string, plan: WorkPlan, limit = PIECES_MAX * PIECE_BYTES): Promise<StepCount> {
    const key = JSON.stringify([paneId, id, path, plan.at, plan.total, plan.marks])
    const c: Count = this.counts.get(key) ?? { from: 0, lines: new LineCounter(plan.marks) }
    this.counts.delete(key) // set again below, as the newest
    this.counts.set(key, c)
    if (this.counts.size > this.max) this.counts.delete(this.counts.keys().next().value!)
    // Whoever asks while it is being counted waits for the same count, and goes on from it when it was a shorter one.
    if (c.running) {
      const { limit: theirs, result } = c.running
      return theirs >= limit ? result : result.then((r) => (r.whole ? r : this.count(io, paneId, id, path, plan, limit)))
    }
    const result = this.advance(io, path, plan, c, limit).finally(() => { c.running = undefined })
    c.running = { limit, result }
    return result
  }

  private async advance(io: CountIo, path: string, plan: WorkPlan, c: Count, limit: number): Promise<StepCount> {
    let size = 0
    let left = limit
    for (let piece = 0; piece < PIECES_MAX && left >= READ_MIN; piece++) {
      const r = await io.readRange(path, c.from, Math.min(left, PIECE_BYTES))
      size = r.size
      if (size < c.from) { // it shrank: another output, from its beginning
        c.from = 0
        c.lines = new LineCounter(plan.marks)
        continue
      }
      c.lines.add(r.text)
      // No progress before the end is a character still being written: there is nothing more to count yet.
      const stuck = r.next === c.from
      left -= r.next - c.from
      c.from = r.next
      if (stuck || c.from >= size) return { done: c.lines.done, read: c.from, size, whole: true }
    }
    return { done: c.lines.done, read: c.from, size, whole: false }
  }
}
