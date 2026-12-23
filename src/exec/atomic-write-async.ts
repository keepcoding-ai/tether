// Async twin of atomic-write.ts: temp + rename with the rename (and a remove) tried again when Windows refuses it because
// another process has the file open. For callers in a long-lived event loop (the tetherd), so waits are timers and this file
// imports no synchronous fs. The codes and pauses live here and atomic-write.ts (sync) reads them from here.
import { rename, rm, writeFile } from 'node:fs/promises'

/** Codes Windows answers with while another process has the file open. */
export const BUSY_CODES: ReadonlySet<string> = new Set(['EPERM', 'EBUSY', 'EACCES'])
/** Pauses between the tries (one retry after each), ~0.5 s in all. */
export const BUSY_PAUSES_MS: readonly number[] = [20, 40, 80, 120, 200]

export function errorCode(e: unknown): string | undefined {
  const code = (e as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : undefined
}

export type AsyncAtomicFs = {
  write(path: string, text: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  rm(path: string): Promise<void>
  sleep(ms: number): Promise<void>
}

export const realAsyncAtomicFs: AsyncAtomicFs = {
  write: (path, text) => writeFile(path, text, 'utf8'),
  rename,
  rm: (path) => rm(path, { force: true }),
  sleep: (ms) => new Promise<void>((resolve) => { setTimeout(resolve, ms) }),
}

/** Runs `op`, tried again after each pause while it fails with a busy code; any other error and the last failure are thrown. */
export async function retryBusy<T>(op: () => Promise<T>, sleep: (ms: number) => Promise<void> = realAsyncAtomicFs.sleep, pauses: readonly number[] = BUSY_PAUSES_MS): Promise<T> {
  for (let tried = 0; ; tried++) {
    try { return await op() } catch (e) {
      const code = errorCode(e)
      if (tried >= pauses.length || code === undefined || !BUSY_CODES.has(code)) throw e
      await sleep(pauses[tried]!)
    }
  }
}

/** Async `writeAtomicSync`: temp + rename with the rename retried; on failure the temp is removed and the error thrown. */
export async function writeAtomic(tmp: string, path: string, text: string, fs: AsyncAtomicFs = realAsyncAtomicFs): Promise<void> {
  try {
    await fs.write(tmp, text)
    await retryBusy(() => fs.rename(tmp, path), fs.sleep)
  } catch (e) {
    try { await fs.rm(tmp) } catch { /* best effort */ }
    throw e
  }
}

/** Removes `path` (absent is fine), tried again while Windows refuses it because another process has it open. */
export function removeBusy(path: string, fs: AsyncAtomicFs = realAsyncAtomicFs): Promise<void> {
  return retryBusy(() => fs.rm(path), fs.sleep)
}
