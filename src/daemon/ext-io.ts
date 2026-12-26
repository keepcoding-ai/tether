// `api.io`: the restricted disk facade the daemon extensions use instead of node:fs. Inside tetherd it runs on the
// executor (a worker thread; the loop never waits on the disk); outside it (the CLI, the doctor, Electron main, unit tests
// that build no host) `fsIo` does the same through node:fs/promises. Both speak the same contract, so an extension's code
// is written once. This file must stay free of the synchronous node:fs API (the sync ratchet counts it).
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile, appendFile, access } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { DaemonIo } from './ext-api.ts'
import type { Executor } from '../exec/executor.ts'
import { changedError, retryBusy, tooBigError } from '../exec/atomic-write-async.ts'
import { syncedList, type ListedFile } from '../exec/synced-list.ts'
import { syncedLost } from '../exec/synced-lost.ts'
import { syncedNew, type NewFile, type NewFileEnd } from '../exec/synced-new.ts'

const missing = (e: unknown): boolean => (e as { code?: string } | undefined)?.code === 'ENOENT'
let seq = 0

/** `{ was: undefined }`, from who does not have the types, would be taken as "no check" and write over what was not read. */
function wasOf(options: { was: Uint8Array | null } | undefined): Uint8Array | null | undefined {
  if (options !== undefined && options.was === undefined) throw new TypeError('writeBytes recebe em `was` os bytes lidos por último, ou null quando o arquivo não existia')
  return options?.was
}

/** What the synced folder (ext-synced.ts) needs of the disk beyond `api.io`; the extensions never get it. */
export interface SyncedDisk extends DaemonIo {
  /**
   * Adds the line and its line feed at the end, creating the file and its folders; a last line cut short is closed first. A file
   * that would pass `max` bytes is left as it is and it rejects with `code: 'too-big'`.
   */
  appendLine(path: string, line: string, max: number): Promise<void>
  /** Creates the files, several at a time and in no order, or (`write` false) only looks; what exists is never written over. One end per file. */
  createNew(files: readonly NewFile[], write: boolean): Promise<NewFileEnd[]>
  /** Every file under `dir`, by path relative to it; empty when there is no such folder. */
  list(dir: string): Promise<ListedFile[]>
  /** Whether the remote of the sync folder `dir`, as last seen here, holds the bytes its file `path` ('/' separators) has now. */
  isSent(dir: string, path: string): Promise<boolean>
  /**
   * What `trash` holds under `sub` ('/' separators) in each of its stamps, as `<stamp>/<path>`, oldest first; without the ones in
   * `settled` and those equal to the file of `folder` at the same path.
   */
  lost(trash: string, sub: string, folder: string, settled: readonly string[]): Promise<string[]>
}

export function createExecutorSyncedDisk(executor: Executor): SyncedDisk {
  return {
    ...createExecutorIo(executor),
    appendLine: async (path, line, max) => { await executor.run('appendLineDir', [path, line, max]) },
    createNew: (files, write) => executor.run('syncedNew', [files, write]),
    list: (dir) => executor.run('syncedList', [dir]),
    isSent: (dir, path) => executor.run('syncedIsSent', [dir, path]),
    lost: (trash, sub, folder, settled) => executor.run('syncedLost', [trash, sub, folder, settled]),
  }
}

/** The facade over tetherd's executor. Errors keep their errno `code` (ExecError). */
export function createExecutorIo(executor: Executor): DaemonIo {
  const readText = (path: string): Promise<string> => executor.run('readText', [path])
  return {
    readText,
    tryReadText: (path) => readText(path).catch((e) => { if (missing(e)) return undefined; throw e }),
    writeTextAtomic: async (path, text) => { await executor.run('writeTextAtomicDir', [path, text]) },
    readBytes: (path) => executor.run('readBytes', [path]),
    writeBytes: async (path, bytes, options) => { const was = wasOf(options); return await executor.run('writeBytesDir', was === undefined ? [path, bytes] : [path, bytes, was]) },
    appendText: async (path, text) => { await executor.run('appendText', [path, text]) },
    rename: async (from, to) => { await executor.run('rename', [from, to]) },
    rm: async (path) => { await executor.run('rm', [path]) },
    mkdirp: async (path) => { await executor.run('mkdirp', [path]) },
    stat: (path) => executor.run('stat', [path]),
    readdir: (path) => executor.run('readdir', [path]),
    exists: (path) => executor.run('exists', [path]),
  }
}

/** The same facade for processes without an executor: node's own asynchronous file API. */
export const fsIo: DaemonIo = {
  readText: (path) => readFile(path, 'utf8'),
  tryReadText: (path) => readFile(path, 'utf8').catch((e) => { if (missing(e)) return undefined; throw e }),
  writeTextAtomic: async (path, text) => {
    await mkdir(dirname(path), { recursive: true })
    const tmp = `${path}.${process.pid}.${seq++}.tmp`
    try {
      await writeFile(tmp, text, { mode: 0o600 })
      await retryBusy(() => rename(tmp, path))
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {})
      throw e
    }
  },
  readBytes: (path) => readFile(path),
  writeBytes: async (path, bytes, options) => {
    const was = wasOf(options)
    const check = async (): Promise<void> => {
      if (was === undefined) return
      const now = await readFile(path).catch((e) => { if (missing(e)) return null; throw e })
      if (now === null || was === null ? now !== was : !now.equals(was)) throw changedError()
    }
    await check()
    const there = await stat(path).catch((e) => { if (missing(e)) return undefined; throw e })
    if (there?.size === bytes.byteLength && (await readFile(path)).equals(bytes)) return false
    await mkdir(dirname(path), { recursive: true })
    const tmp = `${path}.${process.pid}.${seq++}.tmp`
    try {
      await writeFile(tmp, bytes, { mode: 0o600 })
      await retryBusy(async () => { await check(); await rename(tmp, path) })
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {})
      throw e
    }
    return true
  },
  appendText: (path, text) => appendFile(path, text),
  rename: (from, to) => rename(from, to),
  rm: (path) => rm(path, { recursive: true, force: true }),
  mkdirp: async (path) => { await mkdir(path, { recursive: true }) },
  stat: async (path) => { const s = await stat(path); return { size: s.size, mtimeMs: s.mtimeMs, isFile: s.isFile(), isDirectory: s.isDirectory() } },
  readdir: async (path) => (await readdir(path, { withFileTypes: true })).map((d) => ({ name: d.name, isFile: d.isFile(), isDirectory: d.isDirectory() })),
  exists: (path) => access(path).then(() => true, () => false),
}

/** `SyncedDisk` for processes without an executor. */
export const fsSyncedDisk: SyncedDisk = {
  ...fsIo,
  appendLine: async (path, line, max) => {
    if (Buffer.byteLength(line) + 1 > max) throw tooBigError(max) // before the file is created
    await mkdir(dirname(path), { recursive: true })
    const file = await open(path, 'a+', 0o600)
    try {
      const { size } = await file.stat()
      const last = Buffer.alloc(1)
      const cut = size > 0 && (await file.read(last, 0, 1, size - 1)).bytesRead === 1 && last[0] !== 0x0a
      const data = Buffer.from(`${cut ? '\n' : ''}${line}\n`, 'utf8')
      if (size + data.length > max) throw tooBigError(max)
      await file.appendFile(data)
    } finally { await file.close() }
  },
  isSent: async () => false, // the question runs git, in the executor alone; the processes without one never act for an extension
  lost: syncedLost,
  list: syncedList,
  createNew: syncedNew,
}
