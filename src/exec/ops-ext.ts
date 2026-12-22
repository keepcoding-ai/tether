// Operations the daemon extensions need beyond the basic file set (api.io): a private atomic write that also creates
// the folders, and the byte-exact reads and writes of the synced folder (api.synced). Synchronous on purpose, like ops-fs.ts: it runs inside an executor worker (exempt area of the sync ratchet).
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeSync } from 'node:fs'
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
  readBytes: (path: string): Uint8Array => readFileSync(path),
  /** writeTextAtomicDir for bytes, only when the file does not already hold them. Answers whether it wrote. */
  writeBytesDir: (path: string, bytes: Uint8Array): boolean => {
    if (statSync(path, { throwIfNoEntry: false })?.size === bytes.byteLength && readFileSync(path).equals(bytes)) return false
    mkdirSync(dirname(path), { recursive: true })
    writeAtomicSync(`${path}.${process.pid}.${seq++}.tmp`, path, bytes, 0o600)
    return true
  },
  /**
   * Adds `line` and its line feed in a single write, creating the file and its folders. A last line cut short by a crash is
   * closed first, so it never swallows the new one.
   */
  appendLineDir: (path: string, line: string): null => {
    mkdirSync(dirname(path), { recursive: true })
    const fd = openSync(path, 'a+', 0o600)
    try {
      const { size } = fstatSync(fd)
      const last = Buffer.alloc(1)
      const cut = size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a
      const data = Buffer.from(`${cut ? '\n' : ''}${line}\n`, 'utf8')
      for (let at = 0; at < data.length;) at += writeSync(fd, data, at)
    } finally { closeSync(fd) }
    return null
  },
}
