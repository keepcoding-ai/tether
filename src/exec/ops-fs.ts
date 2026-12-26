// Basic filesystem operations, synchronous on purpose: they run inside an executor worker (or, in the inline
// fallback, in the loop through setImmediate). This is an exempt area of the sync ratchet; the coordinator never imports it.
import { createHash } from 'node:crypto'
import { appendFileSync, closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'

import { writeAtomicSync } from './atomic-write.ts'
import { readPrivateFileOp } from './read-private-file.ts'
import { writePrivateFileOp } from './write-private-file.ts'

let tmpSeq = 0

const READ_CEILING = 1024 * 1024
const fail = (code: string, message: string): Error => Object.assign(new Error(message), { code })

/** Opens a regular file and reads the span chosen from its size; `bytes` is shorter if the file shrank meanwhile. */
function readSpan(path: string, span: (size: number) => { from: number; length: number }): { bytes: Buffer; size: number } {
  // Non-blocking, so opening a FIFO with no writer answers instead of hanging the lane (the flag does not exist on Windows).
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    const s = fstatSync(fd)
    if (!s.isFile()) throw fail(s.isDirectory() ? 'EISDIR' : 'EINVAL', `not a regular file: ${path}`)
    const { from, length } = span(s.size)
    const buf = Buffer.alloc(length)
    let got = 0
    while (got < buf.length) {
      const n = readSync(fd, buf, got, buf.length - got, from + got)
      if (n === 0) break
      got += n
    }
    return { bytes: buf.subarray(0, got), size: s.size }
  } finally {
    closeSync(fd)
  }
}

/** See `DaemonIo.readTail`; `fsIo` (daemon/ext-io.ts) keeps the same contract. */
function readTail(path: string, maxBytes: number): { text: string; size: number; truncated: boolean } {
  if (!Number.isInteger(maxBytes) || maxBytes <= 0 || maxBytes > READ_CEILING) throw fail('EINVAL', `invalid maxBytes: ${maxBytes}`)
  let from = 0
  const { bytes, size } = readSpan(path, (size) => {
    from = Math.max(0, size - maxBytes)
    return { from, length: size - from }
  })
  // A cut may land inside a character: skip its continuation bytes (10xxxxxx, at most three).
  let start = 0
  while (from > 0 && start < 3 && start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++
  return { text: bytes.toString('utf8', start), size, truncated: from > 0 }
}

/** How much of `buf` can be decoded now: all of it, minus a last UTF-8 character that later bytes could still complete. */
function decodable(buf: Buffer): number {
  // A character is at most four bytes, so an unfinished one starts within the last three.
  for (let i = buf.length - 1; i >= 0 && i >= buf.length - 3; i--) {
    const lead = buf[i]!
    if ((lead & 0xc0) === 0x80) continue
    const need = lead >= 0xc2 && lead <= 0xdf ? 2 : lead >= 0xe0 && lead <= 0xef ? 3 : lead >= 0xf0 && lead <= 0xf4 ? 4 : 1
    if (buf.length - i >= need) break
    // Some leads narrow their second byte: no overlong forms, surrogates or code points past U+10FFFF.
    const second = buf[i + 1]
    if (second !== undefined && (second < (lead === 0xe0 ? 0xa0 : lead === 0xf0 ? 0x90 : 0x80) || second > (lead === 0xed ? 0x9f : lead === 0xf4 ? 0x8f : 0xbf))) break
    return i
  }
  return buf.length
}

/** See `DaemonIo.readRange`; `fsIo` (daemon/ext-io.ts) keeps the same contract. */
function readRange(path: string, from: number, maxBytes: number): { text: string; next: number; size: number } {
  if (!Number.isSafeInteger(from) || from < 0) throw fail('EINVAL', `invalid from: ${from}`)
  if (!Number.isInteger(maxBytes) || maxBytes < 4 || maxBytes > READ_CEILING) throw fail('EINVAL', `invalid maxBytes: ${maxBytes}`)
  const { bytes, size } = readSpan(path, (size) => ({ from, length: Math.max(0, Math.min(maxBytes, size - from)) }))
  const used = decodable(bytes)
  return { text: bytes.toString('utf8', 0, used), next: from + used, size }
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
  readRange,
}
