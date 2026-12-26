// The removal's own process, seen from tetherd: one at a time in the whole daemon, the next jobs waiting in line. The engine
// (clean/remove.ts) never runs here; clean/main.ts runs it in a node child that the executor's worker starts and listens to
// (src/exec/ops-ext.ts). Nothing of a job is kept: a child that dies leaves its last targets without an answer, and the engine takes up a
// removal cut short when it is asked again.
import { fileURLToPath } from 'node:url'
import { agentExecutor } from '../../../src/agents/agent-exec.ts'
import type { CleanJob, CleanLine } from '../clean/main.ts'
import type { Result } from '../clean/remove.ts'
import { IssueError } from '../rules.ts'

/** Jobs in line behind the one at work. */
export const LINE_MAX = 8
/** How long the verb waits before it answers that the work goes on. */
export const ANSWER_MS = 40_000
/** A child that says nothing for this long is told in the log, and again every QUIET_EVERY_MS of the same silence. It is never ended for it. */
export const QUIET_MS = 180_000
export const QUIET_EVERY_MS = 300_000
const READ_MS = 1000

export interface CleanerOptions {
  /** The person's home and the tether's. */
  home: string
  tetherHome: string
  log(msg: string): void
  /** For tests. */
  script?: string
  answerMs?: number
  quietMs?: number
}

export interface Cleaner {
  readonly home: string
  readonly tetherHome: string
  readonly answerMs: number
  log(msg: string): void
  /** Puts `work` in line, holding `keys` until it ends: refused when one of them is held, or when the line is full. */
  queue<T>(keys: readonly string[], busy: (held: string[]) => IssueError, work: () => Promise<T>): Promise<T>
  /** The engine's results by target id; a target without one is not known. Never throws. */
  remove(job: CleanJob): Promise<Map<string, Result>>
}

const RESULTS: ReadonlySet<unknown> = new Set<Result['result']>(['removed', 'gone', 'refused', 'held', 'failed'])

/** The result a line carries, when it is one of a target of this job. */
function resultOf(line: string, job: CleanJob): Result | undefined {
  let r: Partial<Result> | undefined
  try { r = (JSON.parse(line) as Partial<CleanLine> | null)?.result } catch { return undefined }
  if (typeof r !== 'object' || r === null || !RESULTS.has(r.result)) return undefined
  return job.targets.some((t) => t.id === r.id && t.path === r.path) ? r as Result : undefined
}

/** Tells a silence that lasts, from how long the child has been quiet at each reading; once it speaks, the next silence counts anew. */
export function quietTeller(say: (quietMs: number) => void, quietMs = QUIET_MS, everyMs = QUIET_EVERY_MS): (nowQuietMs: number) => void {
  let last = 0
  let due = quietMs
  return (now) => {
    if (now < last) due = quietMs
    last = now
    if (now < due) return
    due = now + everyMs
    say(now)
  }
}

export function createCleaner(o: CleanerOptions): Cleaner {
  const held = new Set<string>()
  let waiting = 0
  let tail: Promise<unknown> = Promise.resolve()
  // Resolved at the first job: this module is also loaded by a bundle where import.meta.url is empty, which never cleans.
  const script = (): string => o.script ?? fileURLToPath(new URL('../clean/main.ts', import.meta.url))

  return {
    home: o.home, tetherHome: o.tetherHome, answerMs: o.answerMs ?? ANSWER_MS, log: o.log,

    async queue(keys, busy, work) {
      const taken = keys.filter((k) => held.has(k))
      if (taken.length > 0) throw busy(taken)
      if (waiting > LINE_MAX) throw new IssueError('too-many', `já há ${waiting} limpezas na fila deste tether, o máximo; nada foi feito. Espere uma delas terminar e peça de novo`)
      for (const k of keys) held.add(k)
      waiting++
      const mine = tail.then(work)
      tail = mine.catch(() => undefined)
      try { return await mine } finally {
        waiting--
        for (const k of keys) held.delete(k)
      }
    },

    async remove(job) {
      const found = new Map<string, Result>()
      if (job.targets.length === 0) return found
      const ex = agentExecutor()
      const heard = quietTeller((ms) => o.log(`limpeza: o processo está há ${Math.round(ms / 1000)} s sem dar sinal; a espera continua`), o.quietMs)
      let task: number | undefined
      try {
        task = await ex.run('nodeTaskStart', [script(), JSON.stringify(job)])
        for (let from = 0; ;) {
          const said = await ex.run('nodeTaskRead', [task, from, READ_MS])
          if (said === null) { o.log('limpeza: o processo se perdeu com o worker que o ouvia'); break }
          from += said.lines.length
          for (const line of said.lines) { const r = resultOf(line, job); if (r) found.set(r.id, r) }
          if (said.end) {
            if (said.end.code !== 0) o.log(`limpeza: o processo terminou com ${String(said.end.code)}: ${said.end.why}`)
            break
          }
          heard(said.quietMs)
        }
      } catch (e) { o.log(`limpeza: ${(e as Error).message}`) } finally {
        if (task !== undefined) await ex.run('nodeTaskEnd', [task]).catch(() => undefined)
      }
      return found
    },
  }
}
