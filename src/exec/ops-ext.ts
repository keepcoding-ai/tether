// Operations the daemon extensions need beyond the basic file set (api.io): a private atomic write that also creates
// the folders. Synchronous on purpose, like ops-fs.ts: it runs inside an executor worker (exempt area of the sync ratchet).
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { writeAtomicSync } from './atomic-write.ts'

let seq = 0

export const extOps = {
  /** mkdir -p of the parent, then temp + rename with owner-only mode (a no-op on Windows: the folder's DACL rules). */
  writeTextAtomicDir: (path: string, text: string): null => {
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.${process.pid}.${seq++}.tmp`
    writeAtomicSync(tmp, path, text, 0o600)
    return null
  },
}
