// The app's own memory ruler: every `everyMs` (60 s) one JSON line in <home>/perf/app.jsonl with the private and working-set
// memory of every Electron process (main, renderers, GPU, utilities), from app.getAppMetrics() (no child process is
// launched). One unref'd timer, async disk only, rotation shared with tether-ptyd's ruler (5 MB, then .1).
import { join } from 'node:path'
import { writePerfLine } from '../../src/ptyd/mem-log.ts'

export interface AppMetric { type: string; pid: number; memory: { privateBytes?: number; workingSetSize: number } }
export interface AppMemLine { t: number; procs: Array<{ type: string; pid: number; privateMB: number; workingSetMB: number }>; totalPrivateMB: number }

export function appMemPath(home: string): string {
  return join(home, 'perf', 'app.jsonl')
}

/** Electron reports memory in KB. */
export function buildAppMemLine(t: number, metrics: AppMetric[]): string {
  const mb = (kb: number | undefined): number => Math.round((kb ?? 0) / 1024)
  const procs = metrics.map((m) => ({ type: m.type, pid: m.pid, privateMB: mb(m.memory.privateBytes), workingSetMB: mb(m.memory.workingSetSize) }))
  const line: AppMemLine = { t, procs, totalPrivateMB: procs.reduce((s, p) => s + p.privateMB, 0) }
  return JSON.stringify(line) + '\n'
}

export interface AppMemLogOptions {
  home: string
  getMetrics: () => AppMetric[]
  everyMs?: number
  maxBytes?: number
}

/** Starts the single timer; returns the stop function. */
export function startAppMemLog(opts: AppMemLogOptions): () => void {
  const path = appMemPath(opts.home)
  const maxBytes = opts.maxBytes ?? 5 * 1024 * 1024
  const timer = setInterval(() => {
    let metrics: AppMetric[]
    try { metrics = opts.getMetrics() } catch { return }
    void writePerfLine(path, buildAppMemLine(Date.now(), metrics), maxBytes)
  }, opts.everyMs ?? 60_000)
  timer.unref()
  return () => clearInterval(timer)
}
