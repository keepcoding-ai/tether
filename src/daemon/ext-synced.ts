// `api.synced`: the folder of one extension in the synced area, `<sync folder>/extensions/<id>/`. It only checks the paths and
// asks the disk facade (ext-io.ts); committing, sending and joining the files is the sync's (src/core/sync), which never looks
// inside them. Works the same with no sync connected.
import { isAbsolute, join } from 'node:path'
import { isReservedName } from '../../app/shared/installed-extensions.ts'
import { SYNC_EXTENSIONS_DIR, storageRoots } from '../core/storage/areas.ts'
import { retryBusy } from '../exec/atomic-write-async.ts'
import type { DaemonIo, DaemonSynced } from './ext-api.ts'
import type { SyncedDisk } from './ext-io.ts'

const NAME = /^[a-z0-9_-](?:[a-z0-9._-]*[a-z0-9_-])?$/
const PATH_MAX = 512

/** One name of a path: what any system of the person's can hold, and never a write in flight (`.tmp`). */
const isName = (name: string): boolean => NAME.test(name) && !name.endsWith('.tmp') && !isReservedName(name)

/** A path the synced folder refuses. */
export class SyncedPathError extends Error {
  readonly code = 'invalid-path'
  constructor(path: unknown) {
    super(`caminho recusado na pasta sincronizada: ${JSON.stringify(path)}; use nomes com letras minúsculas sem acento, dígitos, "-", "_" e ".", separados por "/", sem ponto no começo ou no fim, sem final ".tmp" e sem nome reservado do Windows`)
    this.name = 'SyncedPathError'
  }
}

/**
 * The sync folder this home really uses: the one its connection was made from (<home>/sync.json `dir`), else the default of the
 * area. Read at each call: connecting may change it while tetherd runs.
 */
export async function syncFolder(home: string, io: Pick<DaemonIo, 'tryReadText'>, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const text = await io.tryReadText(join(home, 'sync.json'))
  if (text !== undefined) {
    let dir: unknown
    try { dir = (JSON.parse(text) as { dir?: unknown } | null)?.dir } catch { /* unreadable: the sync takes it as not connected too */ }
    if (typeof dir === 'string' && isAbsolute(dir)) return dir
  }
  return storageRoots({ ...env, TETHER_HOME: home }).sync
}

export interface SyncedOptions {
  /** The extension's id. */
  id: string
  disk: SyncedDisk
  /** The sync folder, asked at each call. */
  folder: () => Promise<string>
}

export function createSynced({ id, disk, folder }: SyncedOptions): DaemonSynced {
  /** The absolute path; rejects one that is not allowed before touching the disk. `''` (the extension's folder) only where `root` says so. */
  const at = async (path: string, root = false): Promise<string> => {
    const parts = root && path === '' ? [] : typeof path === 'string' && path.length <= PATH_MAX ? path.split('/') : ['']
    if (!isName(id) || !parts.every(isName)) throw new SyncedPathError(path)
    return join(await folder(), SYNC_EXTENSIONS_DIR, id, ...parts)
  }
  let last: Promise<unknown> = Promise.resolve()
  /** One write at a time, in the order they were called; one that fails does not hold the next. */
  const inOrder = <T>(op: () => Promise<T>): Promise<T> => {
    const run = last.then(op)
    last = run.catch(() => {})
    return run
  }
  return {
    readText: async (path) => await disk.readText(await at(path)),
    tryReadText: async (path) => await disk.tryReadText(await at(path)),
    readBytes: async (path) => {
      const bytes = await disk.readBytes(await at(path))
      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    },
    readdir: async (path) => {
      const dir = await at(path, true)
      const entries = await disk.readdir(dir).catch((e: unknown) => {
        if ((e as { code?: string }).code === 'ENOENT') return []
        throw e
      })
      return entries.filter((e) => isName(e.name)).sort((a, b) => (a.name < b.name ? -1 : 1))
    },
    exists: async (path) => await disk.exists(await at(path)),
    write: (path, data) => {
      const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data) // a copy: the caller may reuse its buffer
      return inOrder(async () => ({ changed: await disk.writeBytes(await at(path), bytes) }))
    },
    appendLine: (path, line) => inOrder(async () => {
      const file = await at(path)
      if (typeof line !== 'string' || line === '' || /[\r\n]/.test(line)) throw new TypeError('appendLine recebe uma linha só, com texto e sem quebra de linha')
      await disk.appendLine(file, line)
    }),
    rm: (path) => inOrder(async () => {
      const target = await at(path)
      await retryBusy(() => disk.rm(target))
    }),
  }
}
