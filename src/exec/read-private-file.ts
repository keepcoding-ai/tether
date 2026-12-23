// Reads a file that holds a secret, only when the FILE itself can be trusted: it belongs to the current user and nobody else can
// read or write it, whatever its folder allows. The check and the read use one open handle, so the file checked is the file read.
// Operation `readPrivateFile` of the executor (ops-fs.ts); the loops call readPrivateFile of src/core/private-file.ts.
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import type { PrivateRead } from './protocol.ts'
import { readPrivateFileWin } from './win-key-file.ts'

/** A key, a token, a small JSON: anything larger is not one of ours, unless the caller says how large its file may be. */
export const PRIVATE_FILE_MAX = 65536

export function readPrivateFileOp(path: string, max = PRIVATE_FILE_MAX): Promise<PrivateRead> {
  return process.platform === 'win32' ? readPrivateFileWin(path, max) : readPrivateFilePosix(path, max)
}

/** Owned by this process' user, with no permission bit for group or others. */
async function readPrivateFilePosix(path: string, max: number): Promise<PrivateRead> {
  let file
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK) // non-blocking: a planted FIFO would hold the open for ever
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? { missing: true } : { refused: `não consegui abrir o arquivo (${code})` }
  }
  try {
    const s = await file.stat()
    if (!s.isFile()) return { refused: 'não é um arquivo comum' }
    if (s.uid !== process.geteuid!()) return { refused: `o dono do arquivo é outra conta (uid ${s.uid})` }
    if ((s.mode & 0o077) !== 0) return { refused: `o arquivo está aberto a outras contas (modo ${(s.mode & 0o777).toString(8)})` }
    if (s.size > max) return { refused: 'o arquivo é grande demais' }
    return { text: await file.readFile('utf8') }
  } finally {
    await file.close()
  }
}
