// `api.io`: the restricted disk facade the daemon extensions use instead of node:fs. Inside tetherd it runs on the
// executor (a worker thread; the loop never waits on the disk); outside it (the CLI, the doctor, Electron main, unit tests
// that build no host) `fsIo` does the same through node:fs/promises. Both speak the same contract, so an extension's code
// is written once. This file must stay free of the synchronous node:fs API (the sync ratchet counts it).
import { mkdir, open, readdir, readFile, realpath, rename, rm, stat, writeFile, appendFile, access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { dirname } from 'node:path'
import type { DaemonIo } from './ext-api.ts'
import type { Executor } from '../exec/executor.ts'

const missing = (e: unknown): boolean => (e as { code?: string } | undefined)?.code === 'ENOENT'
let seq = 0

const TAIL_CEILING = 1024 * 1024
const fail = (code: string, message: string): Error => Object.assign(new Error(message), { code })

/** `readTail` as the executor's operation does it (exec/ops-fs.ts), which the coordinator's graph may not import. */
async function readTail(path: string, maxBytes: number): Promise<{ text: string; size: number; truncated: boolean }> {
  if (!Number.isInteger(maxBytes) || maxBytes <= 0 || maxBytes > TAIL_CEILING) throw fail('EINVAL', `invalid maxBytes: ${maxBytes}`)
  // Non-blocking, so opening a FIFO with no writer answers instead of hanging (the flag does not exist on Windows).
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    const s = await file.stat()
    if (!s.isFile()) throw fail(s.isDirectory() ? 'EISDIR' : 'EINVAL', `not a regular file: ${path}`)
    const from = Math.max(0, s.size - maxBytes)
    const buf = Buffer.alloc(s.size - from)
    let got = 0
    while (got < buf.length) {
      const { bytesRead } = await file.read(buf, got, buf.length - got, from + got)
      if (bytesRead === 0) break
      got += bytesRead
    }
    // A cut may land inside a character: skip its continuation bytes (10xxxxxx, at most three).
    let start = 0
    while (from > 0 && start < 3 && start < got && (buf[start]! & 0xc0) === 0x80) start++
    return { text: buf.toString('utf8', start, got), size: s.size, truncated: from > 0 }
  } finally {
    await file.close()
  }
}

/** The facade over tetherd's executor. Errors keep their errno `code` (ExecError). */
export function createExecutorIo(executor: Executor): DaemonIo {
  const readText = (path: string): Promise<string> => executor.run('readText', [path])
  return {
    readText,
    tryReadText: (path) => readText(path).catch((e) => { if (missing(e)) return undefined; throw e }),
    writeTextAtomic: async (path, text) => { await executor.run('writeTextAtomicDir', [path, text]) },
    appendText: async (path, text) => { await executor.run('appendText', [path, text]) },
    rename: async (from, to) => { await executor.run('rename', [from, to]) },
    rm: async (path) => { await executor.run('rm', [path]) },
    mkdirp: async (path) => { await executor.run('mkdirp', [path]) },
    stat: (path) => executor.run('stat', [path]),
    readdir: (path) => executor.run('readdir', [path]),
    exists: (path) => executor.run('exists', [path]),
    readTail: (path, maxBytes) => executor.run('readTail', [path, maxBytes]),
    realpath: (path) => executor.run('realpath', [path]),
  }
}

/** The same facade for processes without an executor: node's own asynchronous file API. */
export const fsIo: DaemonIo = {
  readText: (path) => readFile(path, 'utf8'),
  tryReadText: (path) => readFile(path, 'utf8').catch((e) => { if (missing(e)) return undefined; throw e }),
  writeTextAtomic: async (path, text) => {
    await mkdir(dirname(path), { recursive: true })
    const tmp = `${path}.${process.pid}.${seq++}.tmp`
    try {
      await writeFile(tmp, text, { mode: 0o600 })
      await rename(tmp, path)
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {})
      throw e
    }
  },
  appendText: (path, text) => appendFile(path, text),
  rename: (from, to) => rename(from, to),
  rm: (path) => rm(path, { recursive: true, force: true }),
  mkdirp: async (path) => { await mkdir(path, { recursive: true }) },
  stat: async (path) => { const s = await stat(path); return { size: s.size, mtimeMs: s.mtimeMs, isFile: s.isFile(), isDirectory: s.isDirectory() } },
  readdir: async (path) => (await readdir(path, { withFileTypes: true })).map((d) => ({ name: d.name, isFile: d.isFile(), isDirectory: d.isDirectory() })),
  exists: (path) => access(path).then(() => true, () => false),
  readTail,
  realpath: (path) => realpath(path),
}
