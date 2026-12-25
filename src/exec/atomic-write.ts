// Temp + rename, with the rename tried again when Windows refuses it because another process is reading the target.
// Synchronous on purpose, like ops-fs.ts (runs inside an executor worker). Only EPERM/EBUSY/EACCES of the rename are
// retried, a few times within ~0.5 s; any other error and the last failure surface as they are, with the temp removed.
import { renameSync, rmSync, writeFileSync } from 'node:fs'
import { BUSY_CODES, BUSY_PAUSES_MS, errorCode } from './atomic-write-async.ts'

const BUSY = BUSY_CODES
const PAUSES_MS = BUSY_PAUSES_MS

export type AtomicFs = {
  write(path: string, text: string | Uint8Array, mode?: number): void
  rename(from: string, to: string): void
  rm(path: string): void
  sleep(ms: number): void
}

export const realAtomicFs: AtomicFs = {
  write: (path, text, mode) => writeFileSync(path, text, mode === undefined ? undefined : { mode }),
  rename: renameSync,
  rm: (path) => rmSync(path, { force: true }),
  sleep: (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) },
}

/** `check` runs right before each try of the rename: when it throws, the target is left as it is. */
export function writeAtomicSync(tmp: string, path: string, text: string | Uint8Array, mode?: number, fs: AtomicFs = realAtomicFs, check?: () => void): void {
  try {
    fs.write(tmp, text, mode)
    for (let tried = 0; ; tried++) {
      check?.()
      try { fs.rename(tmp, path); return } catch (e) {
        const code = errorCode(e)
        if (tried >= PAUSES_MS.length || code === undefined || !BUSY.has(code)) throw e
        fs.sleep(PAUSES_MS[tried]!)
      }
    }
  } catch (e) {
    try { fs.rm(tmp) } catch { /* best effort */ }
    throw e
  }
}
