// Disk side of `perf:history`: reads the rulers' files only when asked (no timer). Each file is read in chunks (the
// awaits between them keep the main's loop free), at most its last 5 MB, and only the bytes appended since the previous
// call: what did not change is not read again.
import { open, stat } from 'node:fs/promises'
import type { IpcMain } from 'electron'
import { perfLogPath } from '../../src/exec/perf-log.ts'
import { ptydPerfPath } from '../../src/ptyd/mem-log.ts'
import { buildPerfHistory, HISTORY_MAX_HOURS, historyHours, parseHistoryLine, type HistoryRecord, type HistorySource, type PerfHistory } from '../shared/perf-history.ts'
import { appMemPath } from './mem-log.ts'
import { appStallsPath } from './stall-log.ts'

const MAX_READ_BYTES = 5 * 1024 * 1024
const CHUNK_BYTES = 256 * 1024

interface FileCache {
  ino: bigint
  size: number
  mtimeNs: bigint
  /** End of the last complete line parsed. */
  offset: number
  records: HistoryRecord[]
}

export class PerfHistoryReader {
  private readonly files: Array<{ source: HistorySource; path: string }>
  private readonly cache = new Map<string, FileCache>()
  private busy: Promise<unknown> = Promise.resolve()
  /** Bytes read from disk since the start (tests: proves unchanged content is not read again). */
  bytesRead = 0

  constructor(home: string) {
    const sources: Array<[HistorySource, string]> = [['tetherd', perfLogPath(home)], ['app', appMemPath(home)], ['ptyd', ptydPerfPath(home)], ['stalls', appStallsPath(home)]]
    this.files = sources.flatMap(([source, path]) => [{ source, path: `${path}.1` }, { source, path }])
  }

  /** Serialized: two calls never append to the same cache at once. */
  read(hours?: unknown, now: number = Date.now()): Promise<PerfHistory> {
    const run = this.busy.then(async () => {
      const all: HistoryRecord[][] = []
      for (const f of this.files) all.push(await this.load(f.source, f.path, now))
      return buildPerfHistory(all.flat(), now, historyHours(hours))
    })
    this.busy = run.catch(() => {})
    return run
  }

  /** The file's records, brought up to date; empty when it is absent or unreadable. */
  private async load(source: HistorySource, path: string, now: number): Promise<HistoryRecord[]> {
    try {
      const st = await stat(path, { bigint: true })
      const size = Number(st.size)
      let c = this.cache.get(path)
      if (c && c.ino === st.ino && c.size === size && c.mtimeNs === st.mtimeNs) return c.records
      // Grown in place: go on from the last line. Anything else (rotated, replaced, rewritten): read it again.
      if (!c || c.ino !== st.ino || size <= c.size) c = { ino: st.ino, size: 0, mtimeNs: 0n, offset: 0, records: [] }
      const oldest = now - HISTORY_MAX_HOURS * 3_600_000
      const records = c.records.filter((r) => r.t >= oldest)
      const offset = await this.parse(source, path, c.offset, size, (r) => { if (r.t >= oldest) records.push(r) })
      this.cache.set(path, { ino: st.ino, size, mtimeNs: st.mtimeNs, offset, records })
      return records
    } catch {
      this.cache.delete(path)
      return []
    }
  }

  /** Parses the complete lines of [from, size) and returns where the last one ends (a line still being written waits). */
  private async parse(source: HistorySource, path: string, from: number, size: number, add: (r: HistoryRecord) => void): Promise<number> {
    let pos = Math.max(from, size - MAX_READ_BYTES)
    let skip = pos > from // landed in the middle of a line
    let end = pos
    let rest = Buffer.alloc(0)
    const file = await open(path, 'r')
    try {
      const chunk = Buffer.alloc(CHUNK_BYTES)
      while (pos < size) {
        const { bytesRead } = await file.read(chunk, 0, Math.min(CHUNK_BYTES, size - pos), pos)
        if (bytesRead === 0) break
        pos += bytesRead
        this.bytesRead += bytesRead
        const data = Buffer.concat([rest, chunk.subarray(0, bytesRead)])
        let start = 0
        for (let nl = data.indexOf(10); nl !== -1; nl = data.indexOf(10, start)) {
          if (!skip) {
            const r = parseHistoryLine(source, data.toString('utf8', start, nl))
            if (r) add(r)
          }
          skip = false
          start = nl + 1
        }
        rest = data.subarray(start)
        end = pos - rest.length
      }
    } finally {
      await file.close()
    }
    return end
  }
}

/** Answers `perf:history`. */
export function registerPerfHistory(ipc: IpcMain, home: string): void {
  const reader = new PerfHistoryReader(home)
  ipc.handle('perf:history', (_e, hours?: unknown): Promise<PerfHistory> => reader.read(hours))
}
