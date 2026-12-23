// Stalls of the main process and of the window, on disk: <home>/perf/app-stalls.jsonl. No timer: a write happens only when
// there is an incident; those arriving while one is in flight leave together in the next line. Async disk only, rotation
// of the other rulers (5 MB, then .1).
import { join } from 'node:path'
import { writePerfLine } from '../../src/ptyd/mem-log.ts'

/** Incidents waiting for the disk, per origin: past this the oldest are dropped. */
const PENDING_CAP = 100

export function appStallsPath(home: string): string {
  return join(home, 'perf', 'app-stalls.jsonl')
}

export class StallLog {
  private readonly path: string
  private readonly maxBytes: number
  private pending: { main: object[]; window: object[] } = { main: [], window: [] }
  private writing: Promise<void> | undefined

  constructor(home: string, maxBytes = 5 * 1024 * 1024) {
    this.path = appStallsPath(home)
    this.maxBytes = maxBytes
  }

  add(where: 'main' | 'window', incident: object): void {
    const list = this.pending[where]
    list.push(incident)
    if (list.length > PENDING_CAP) list.shift()
    this.writing ??= this.drain()
  }

  /** Resolves when everything added so far is on disk (or lost to a failed write). */
  async flush(): Promise<void> {
    await this.writing
  }

  private async drain(): Promise<void> {
    await null // the incidents of the same turn share the line
    while (this.pending.main.length || this.pending.window.length) {
      const batch = this.pending
      this.pending = { main: [], window: [] }
      await writePerfLine(this.path, JSON.stringify({ t: Date.now(), ...batch }) + '\n', this.maxBytes)
    }
    this.writing = undefined
  }
}
