// Temp + rename, with the rename tried again when Windows refuses it because another process is reading the target.
// Synchronous on purpose, like ops-fs.ts (runs inside an executor worker). Only EPERM/EBUSY/EACCES of the rename are
// retried, a few times within ~0.5 s; any other error and the last failure surface as they are, with the temp removed.
import { renameSync, rmSync, writeFileSync } from 'node:fs'

const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES'])
const PAUSES_MS = [20, 40, 80, 120, 200]

export type AtomicFs = {
  write(path: string, text: string, mode?: number): void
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

export function writeAtomicSync(tmp: string, path: string, text: string, mode?: number, fs: AtomicFs = realAtomicFs): void {
  try {
    fs.write(tmp, text, mode)
    for (let tried = 0; ; tried++) {
      try { fs.rename(tmp, path); return } catch (e) {
        const code = (e as { code?: unknown } | null)?.code
        if (tried >= PAUSES_MS.length || typeof code !== 'string' || !BUSY.has(code)) throw e
        fs.sleep(PAUSES_MS[tried]!)
      }
    }
  } catch (e) {
    try { fs.rm(tmp) } catch { /* best effort */ }
    throw e
  }
}
