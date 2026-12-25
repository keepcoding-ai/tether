import { join } from 'node:path'
import { tetherHome, userDir } from '../paths.ts'

/**
 * The two disk areas. `sync` holds small, persistent, one-file-per-entity data that travels between machines
 * (rewritten in place, never appended to); `local` holds the machine's transient state.
 */
export type StorageArea = 'sync' | 'local'

/** The folder of the sync area where each extension has its own (`extensions/<id>/`); the sync engine never looks inside it. */
export const SYNC_EXTENSIONS_DIR = 'extensions'

/**
 * The biggest file the sync carries. GitHub refuses a push with a file over 100 MB, and one that was committed would be refused in
 * every push after it: `api.synced` does not write a bigger one, and the git provider leaves out one put there by hand.
 */
export const SYNCED_FILE_MAX = 95 * 1024 * 1024

/** Where a version that lost a conflict goes, on the machine that lost: `<home>/sync-trash/<UTC stamp>[-late]/<path in the sync folder>`. Nothing empties it. */
export const SYNC_TRASH_DIR = 'sync-trash'

export interface StorageRoots {
  sync: string
  local: string
}

/**
 * Root folder of each area: sync is the `sync` subfolder of the person's folder (`userDir`, which also holds the working
 * files such as settings.json), local is the machine state (`tetherHome`).
 */
export function storageRoots(env: NodeJS.ProcessEnv = process.env): StorageRoots {
  return { sync: join(userDir(env), 'sync'), local: tetherHome(env) }
}
