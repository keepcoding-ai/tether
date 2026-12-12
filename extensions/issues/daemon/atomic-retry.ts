// io.writeTextAtomic, tried again when Windows refuses the rename because another process is reading the target.
// Only the codes of a busy file are retried; any other error (ENOSPC, ...) and the last failure surface as they are.
import type { DaemonIo } from '../../../src/daemon/ext-api.ts'

const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES'])
const RETRIES = 4
const PAUSE_MS = 50

export async function writeTextAtomicRetry(io: Pick<DaemonIo, 'writeTextAtomic'>, path: string, text: string): Promise<void> {
  for (let tried = 0; ; tried++) {
    try { return await io.writeTextAtomic(path, text) } catch (e) {
      const code = (e as { code?: unknown } | null)?.code
      if (tried >= RETRIES || typeof code !== 'string' || !BUSY.has(code)) throw e
      await new Promise<void>((r) => setTimeout(r, PAUSE_MS))
    }
  }
}
