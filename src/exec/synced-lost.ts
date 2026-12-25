// The versions that lost a conflict of the sync, as the trash holds them (`<home>/sync-trash/<UTC stamp>[-late]/<path in the
// repository>`, written by src/core/sync/providers/git.ts). Asynchronous: the executor's operation (ops-ext.ts) and the processes
// without an executor (src/daemon/ext-io.ts) run the same code.
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { errorCode, retryBusy } from './atomic-write-async.ts'

/** The two kinds of folder of the trash: what lost the merge, and what was written while it was being resolved. */
export const LOST_STAMP = /^(\d{4}-\d\d-\d\dT\d\d)(\d\d)(\d\d\.\d{3}Z)(-late)?$/

const absent = (e: unknown): boolean => ['ENOENT', 'ENOTDIR', 'EISDIR'].includes(errorCode(e) ?? '')

async function entries(dir: string): Promise<{ name: string; isDirectory: boolean }[]> {
  try {
    const found = await readdir(dir, { withFileTypes: true })
    return found.map((d) => ({ name: d.name, isDirectory: d.isDirectory() })).sort((a, b) => (a.name < b.name ? -1 : 1))
  } catch (e) {
    if (absent(e)) return []
    throw e
  }
}

/** Whether both are files with the same bytes; one that is not there is not. */
async function sameFile(a: string, b: string): Promise<boolean> {
  try {
    const [x, y] = await Promise.all([stat(a), stat(b)])
    if (!x.isFile() || !y.isFile() || x.size !== y.size) return false
    return await retryBusy(async () => (await readFile(a)).equals(await readFile(b)))
  } catch (e) {
    if (absent(e)) return false
    throw e
  }
}

/**
 * The files under `sub` ('/' separators) of every stamp of `trash`, oldest first, as `<stamp>/<path from sub>`: without those in
 * `settled`, and without those equal to what the file of `folder` at the same path holds now.
 */
export async function syncedLost(trash: string, sub: string, folder: string, settled: readonly string[]): Promise<string[]> {
  const done = new Set(settled)
  const found: string[] = []
  const walk = async (top: string, stamp: string, parts: readonly string[]): Promise<void> => {
    for (const e of await entries(join(top, ...parts))) {
      const path = [...parts, e.name]
      if (e.isDirectory) { await walk(top, stamp, path); continue }
      const id = [stamp, ...path].join('/')
      if (!done.has(id) && !(await sameFile(join(top, ...path), join(folder, ...path)))) found.push(id)
    }
  }
  for (const { name } of await entries(trash)) if (LOST_STAMP.test(name)) await walk(join(trash, name, ...sub.split('/')), name, [])
  return found
}
