// Basic filesystem operations, synchronous on purpose: they run inside an executor worker (or, in the inline
// fallback, in the loop through setImmediate). This is an exempt area of the sync ratchet; the coordinator never imports it.
import { createHash } from 'node:crypto'
import { appendFileSync, closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'

import { writeAtomicSync } from './atomic-write.ts'
import { readPrivateFileOp } from './read-private-file.ts'
import { writePrivateFileOp } from './write-private-file.ts'

let tmpSeq = 0

const TAIL_CEILING = 1024 * 1024
const fail = (code: string, message: string): Error => Object.assign(new Error(message), { code })

/** See `DaemonIo.readTail`; `fsIo` (daemon/ext-io.ts) keeps the same contract. */
function readTail(path: string, maxBytes: number): { text: string; size: number; truncated: boolean } {
  if (!Number.isInteger(maxBytes) || maxBytes <= 0 || maxBytes > TAIL_CEILING) throw fail('EINVAL', `invalid maxBytes: ${maxBytes}`)
  // Non-blocking, so opening a FIFO with no writer answers instead of hanging the lane (the flag does not exist on Windows).
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    const s = fstatSync(fd)
    if (!s.isFile()) throw fail(s.isDirectory() ? 'EISDIR' : 'EINVAL', `not a regular file: ${path}`)
    const from = Math.max(0, s.size - maxBytes)
    const buf = Buffer.alloc(s.size - from)
    let got = 0
    while (got < buf.length) {
      const n = readSync(fd, buf, got, buf.length - got, from + got)
      if (n === 0) break
      got += n
    }
    // A cut may land inside a character: skip its continuation bytes (10xxxxxx, at most three).
    let start = 0
    while (from > 0 && start < 3 && start < got && (buf[start]! & 0xc0) === 0x80) start++
    return { text: buf.toString('utf8', start, got), size: s.size, truncated: from > 0 }
  } finally {
    closeSync(fd)
  }
}

export const fsOps = {
  readText: (path: string): string => readFileSync(path, 'utf8'),
  /** Write to a temp name beside the target and rename over it, so a reader never sees half a file. */
  writeTextAtomic: (path: string, text: string): null => {
    const tmp = `${path}.${process.pid}.${tmpSeq++}.tmp`
    writeAtomicSync(tmp, path, text)
    return null
  },
  appendText: (path: string, text: string): null => { appendFileSync(path, text); return null },
  rename: (from: string, to: string): null => { renameSync(from, to); return null },
  rm: (path: string): null => { rmSync(path, { recursive: true, force: true }); return null },
  mkdirp: (path: string): null => { mkdirSync(path, { recursive: true }); return null },
  stat: (path: string) => {
    const s = statSync(path)
    return { size: s.size, mtimeMs: s.mtimeMs, isFile: s.isFile(), isDirectory: s.isDirectory() }
  },
  readdir: (path: string) => readdirSync(path, { withFileTypes: true }).map((d) => ({ name: d.name, isFile: d.isFile(), isDirectory: d.isDirectory() })),
  exists: (path: string): boolean => existsSync(path),
  /** sha256 hex of a file: the long kind of operation, lane `work`. */
  hashFile: (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex'),
  /** A file that holds a secret, read only when nobody but the user can reach it. */
  readPrivateFile: readPrivateFileOp,
  /** Its writer: the file is born private and replaces the old one whole. */
  writePrivateFile: writePrivateFileOp,
  readTail,
  realpath: (path: string): string => realpathSync.native(path),
}
