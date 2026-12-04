// tether-ptyd's own ruler: every `everyMs` (60 s) one JSON line in <home>/perf/ptyd.jsonl with the process memory and the
// run counts, so the memory per live run can be read over hours (node-pty keeps a worker per terminal). One unref'd timer,
// async disk only; past `maxBytes` the file becomes ptyd.jsonl.1 (the older .1 is replaced).
import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { memoryMB, type MemoryMB } from '../exec/perf-log.ts'

export function ptydPerfPath(home: string): string {
  return join(home, 'perf', 'ptyd.jsonl')
}

/** What the event loop is keeping alive (process.getActiveResourcesInfo, ~10 us): a count and the count per kind. */
export interface Handles { total: number; byType: Record<string, number> }

export function summarizeHandles(resources: readonly string[]): Handles {
  const byType: Record<string, number> = {}
  for (const r of resources) byType[r] = (byType[r] ?? 0) + 1
  return { total: resources.length, byType }
}

export function activeHandles(): Handles {
  return summarizeHandles(process.getActiveResourcesInfo())
}

export interface PtydPerfLine { t: number; mem: MemoryMB; runs: { live: number; total: number }; handles?: Handles }

export interface PtydPerfOptions {
  home: string
  runs: () => { live: number; total: number }
  everyMs?: number
  maxBytes?: number
  now?: () => number
  mem?: () => MemoryMB
  handles?: () => Handles
}

export function buildPtydPerfLine(t: number, mem: MemoryMB, runs: { live: number; total: number }, handles?: Handles): string {
  const line: PtydPerfLine = { t, mem, runs, ...(handles ? { handles } : {}) }
  return JSON.stringify(line) + '\n'
}

/** Appends one line, rotating first when it would pass maxBytes. Never throws. */
export async function writePerfLine(path: string, line: string, maxBytes: number): Promise<void> {
  try {
    await mkdir(join(path, '..'), { recursive: true })
    let size = 0
    try { size = (await stat(path)).size } catch { /* new file */ }
    if (size > 0 && size + line.length > maxBytes) {
      try { await rename(path, `${path}.1`) } catch { /* keep appending to the big file */ }
    }
    await appendFile(path, line)
  } catch { /* disk full or gone: the ruler never hurts the host */ }
}

/** Starts the single timer; returns the stop function. */
export function startPtydPerfLog(opts: PtydPerfOptions): () => void {
  const path = ptydPerfPath(opts.home)
  const maxBytes = opts.maxBytes ?? 5 * 1024 * 1024
  const timer = setInterval(() => {
    void writePerfLine(path, buildPtydPerfLine((opts.now ?? Date.now)(), (opts.mem ?? memoryMB)(), opts.runs(), (opts.handles ?? activeHandles)()), maxBytes)
  }, opts.everyMs ?? 60_000)
  timer.unref()
  return () => clearInterval(timer)
}
