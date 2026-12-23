// Basic filesystem operations, synchronous on purpose: they run inside an executor worker (or, in the inline
// fallback, in the loop through setImmediate). This is an exempt area of the sync ratchet; the coordinator never imports it.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'

import { writeAtomicSync } from './atomic-write.ts'
import { readPrivateFileOp } from './read-private-file.ts'
import { writePrivateFileOp } from './write-private-file.ts'

let tmpSeq = 0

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
}
