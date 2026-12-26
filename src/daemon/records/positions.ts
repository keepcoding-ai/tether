// A file that only grows (one per machine), read from the byte where the last reading ended: that place is all a reader keeps.
import type { DaemonSynced } from '../ext-api.ts'

/**
 * The whole lines after the byte `from`, and where they end. A line `read` throws on, or answers undefined to, is skipped: a crash
 * may have cut it short. `shrank`: the file is smaller than it was; nothing of it is read, and `end` is its new end.
 */
export async function linesFrom<T>(synced: Pick<DaemonSynced, 'readBytes'>, file: string, from: number, read: (line: string) => T | undefined): Promise<{ lines: T[]; end: number; shrank: boolean }> {
  const bytes = Buffer.from(await synced.readBytes(file))
  const end = bytes.lastIndexOf(0x0a) + 1
  if (end < from) return { lines: [], end, shrank: true }
  const lines = bytes.subarray(from, end).toString('utf8').split('\n').flatMap((raw): T[] => {
    if (raw === '') return []
    try {
      const line = read(raw)
      return line === undefined ? [] : [line]
    } catch { return [] }
  })
  return { lines, end, shrank: false }
}
