// The app's own memory and CPU ruler: every `everyMs` (60 s) one JSON line in <home>/perf/app.jsonl with the private and
// working-set memory of every Electron process (main, renderers, GPU, utilities) and the CPU each one used since the
// previous line, from app.getAppMetrics() (no child process is launched). CPU comes from the difference of
// `cumulativeCPUUsage` over the wall time between samples (never `percentCPUUsage`, which is relative to the last call by
// anyone, and priority.ts also calls the API). One unref'd timer, async disk only, rotation shared with tether-ptyd's ruler
// (5 MB, then .1).
import { join } from 'node:path'
import { writePerfLine } from '../../src/ptyd/mem-log.ts'

export interface AppMetric {
  type: string
  pid: number
  memory: { privateBytes?: number; workingSetSize: number }
  /** cumulativeCPUUsage: seconds of CPU since the process started (optional in Electron's typings). */
  cpu?: { cumulativeCPUUsage?: number }
}
export interface AppProcLine { type: string; pid: number; privateMB: number; workingSetMB: number; cpuPct?: number; view?: string }
export interface AppMemLine { t: number; procs: AppProcLine[]; totalPrivateMB: number; totalCpuPct?: number }

/** State between two samples: the last cumulative CPU of each live pid and when it was read. */
export interface CpuState { at: number; cum: Map<number, number> }

export function newCpuState(): CpuState {
  return { at: 0, cum: new Map() }
}

export function appMemPath(home: string): string {
  return join(home, 'perf', 'app.jsonl')
}

const round1 = (n: number): number => Math.round(n * 10) / 10

/**
 * Electron reports memory in KB. With `state`, each proc gets `cpuPct` (percent of one core since the previous sample) when it
 * can be known, and the state is advanced to this sample (pids absent from it are dropped). `views` maps a pid to its view name.
 */
export function buildAppMemLine(t: number, metrics: AppMetric[], state?: CpuState, views?: ReadonlyMap<number, string>): string {
  const mb = (kb: number | undefined): number => Math.round((kb ?? 0) / 1024)
  const wallSec = state && state.at > 0 ? (t - state.at) / 1000 : 0
  const next = new Map<number, number>()
  let totalCpu = 0
  let anyCpu = false
  const procs = metrics.map((m) => {
    const p: AppProcLine = { type: m.type, pid: m.pid, privateMB: mb(m.memory.privateBytes), workingSetMB: mb(m.memory.workingSetSize) }
    const cum = m.cpu?.cumulativeCPUUsage
    if (state && typeof cum === 'number' && Number.isFinite(cum)) {
      next.set(m.pid, cum)
      const prev = state.cum.get(m.pid)
      if (prev !== undefined && wallSec > 0 && cum >= prev) {
        p.cpuPct = round1(((cum - prev) / wallSec) * 100)
        totalCpu += p.cpuPct
        anyCpu = true
      }
    }
    const view = views?.get(m.pid)
    if (view && m.type === 'Tab') p.view = view
    return p
  })
  if (state) { state.at = t; state.cum = next }
  const line: AppMemLine = { t, procs, totalPrivateMB: procs.reduce((s, p) => s + p.privateMB, 0) }
  if (anyCpu) line.totalCpuPct = round1(totalCpu)
  return JSON.stringify(line) + '\n'
}

export interface AppMemLogOptions {
  home: string
  getMetrics: () => AppMetric[]
  /** pid -> view name ('window' only for the app's main window, 'other-window' for other BrowserWindows, else the webContents type); read at each sample. */
  getViews?: () => ReadonlyMap<number, string>
  everyMs?: number
  maxBytes?: number
}

/** Starts the single timer; returns the stop function. */
export function startAppMemLog(opts: AppMemLogOptions): () => void {
  const path = appMemPath(opts.home)
  const maxBytes = opts.maxBytes ?? 5 * 1024 * 1024
  const state = newCpuState()
  const timer = setInterval(() => {
    let metrics: AppMetric[]
    try { metrics = opts.getMetrics() } catch { return }
    let views: ReadonlyMap<number, string> | undefined
    try { views = opts.getViews?.() } catch { views = undefined }
    void writePerfLine(path, buildAppMemLine(Date.now(), metrics, state, views), maxBytes)
  }, opts.everyMs ?? 60_000)
  timer.unref()
  return () => clearInterval(timer)
}
