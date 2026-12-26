// Many new files of the synced folder in one operation, several at a time: a new thing of a thousand parts, or a migration, is not a
// trip to the disk per file. It only creates: a file that exists is compared, never written over. Asynchronous, like synced-list.ts:
// the executor's operation (ops-ext.ts) and the processes without an executor (src/daemon/ext-io.ts) run the same code.
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { errorCode, retryBusy } from './atomic-write-async.ts'
import { serializeError, type SerializedError } from './protocol.ts'

export type NewFile = readonly [path: string, bytes: Uint8Array]
/**
 * What became of a file. `none`: there is no such file, and none was made. `there`: it already holds these bytes. `other`: it holds
 * other bytes, and was left alone.
 */
export type NewFileEnd = 'none' | 'written' | 'there' | 'other' | { error: SerializedError }

/** How many files are on their way at a time. Node's pool runs 4 disk calls at once: this keeps it full, and more only makes the rest of tetherd wait behind. */
const AT_ONCE = 8

let seq = 0

async function look(path: string, bytes: Uint8Array): Promise<'none' | 'there' | 'other'> {
  try {
    if ((await stat(path)).size !== bytes.byteLength) return 'other'
    return (await readFile(path)).equals(bytes) ? 'there' : 'other'
  } catch (e) {
    if (['ENOENT', 'ENOTDIR'].includes(errorCode(e) ?? '')) return 'none'
    throw e
  }
}

/** Temp + rename, as every write of the synced folder; whether the file is still missing is asked right before each try of the rename. */
async function create(path: string, bytes: Uint8Array): Promise<NewFileEnd> {
  const tmp = `${path}.${process.pid}.new${seq++}.tmp`
  let end: NewFileEnd = 'none'
  try {
    await writeFile(tmp, bytes, { mode: 0o600 })
    end = await retryBusy(async () => {
      const now = await look(path, bytes)
      if (now !== 'none') return now
      await rename(tmp, path)
      return 'written'
    })
    return end
  } finally {
    if (end !== 'written') await rm(tmp, { force: true }).catch(() => {})
  }
}

/**
 * With `write` false only looks; with it, creates the files that do not exist, in no order. One end per file, in the order given. The
 * first that fails or holds other bytes stops the ones not started yet, which stay `none`.
 */
export async function syncedNew(files: readonly NewFile[], write: boolean): Promise<NewFileEnd[]> {
  const ends: NewFileEnd[] = files.map(() => 'none')
  const folders = new Map<string, Promise<unknown>>()
  const folder = (dir: string): Promise<unknown> => {
    const made = folders.get(dir) ?? mkdir(dir, { recursive: true })
    folders.set(dir, made)
    return made
  }
  let next = 0
  let stopped = false
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, files.length) }, async () => {
    while (next < files.length && !stopped) {
      const i = next++
      const [path, bytes] = files[i]!
      try {
        if (write) await folder(dirname(path))
        ends[i] = write ? await create(path, bytes) : await look(path, bytes)
      } catch (e) { ends[i] = { error: serializeError(e) } }
      if (write && (ends[i] === 'other' || typeof ends[i] === 'object')) stopped = true
    }
  }))
  return ends
}
