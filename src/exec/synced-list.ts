// Every file under a folder of the synced area, with its size and date, in one operation: an extension with tens of thousands of
// files asks once, not once per file. Asynchronous, like synced-lost.ts: the executor's operation (ops-ext.ts) and the processes
// without an executor (src/daemon/ext-io.ts) run the same code.
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { errorCode } from './atomic-write-async.ts'

/** `path` is relative to the folder asked, '/' separators. */
export interface ListedFile { path: string; size: number; mtimeMs: number }

/** How many questions wait on the disk at a time. */
const AT_ONCE = 32

const gone = (e: unknown): undefined => {
  if (['ENOENT', 'ENOTDIR'].includes(errorCode(e) ?? '')) return undefined
  throw e
}

async function each<T>(items: readonly T[], op: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => { while (next < items.length) await op(items[next++]!) }))
}

/** In the order of the paths; without the temps of a write in flight. Empty when there is no such folder. */
export async function syncedList(dir: string): Promise<ListedFile[]> {
  const files: string[] = []
  for (let level = ['']; level.length > 0;) {
    const below: string[] = []
    await each(level, async (at) => {
      for (const e of await readdir(join(dir, at), { withFileTypes: true }).catch(gone) ?? []) {
        if (e.isDirectory()) below.push(`${at}${e.name}/`)
        else if (e.isFile() && !e.name.endsWith('.tmp')) files.push(at + e.name)
      }
    })
    level = below
  }
  const found: ListedFile[] = []
  await each(files, async (path) => {
    const s = await stat(join(dir, path)).catch(gone)
    if (s) found.push({ path, size: s.size, mtimeMs: s.mtimeMs })
  })
  return found.sort((a, b) => (a.path < b.path ? -1 : 1))
}
