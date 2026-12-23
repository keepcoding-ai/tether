// Writes a file that holds a secret, or that decides whom the tether trusts: born private to the user (never open to another
// account, not for an instant, whatever its folder allows), then renamed over `path`, so a reader sees the whole old file or the
// whole new one. The other half of read-private-file.ts. Operation `writePrivateFile` of the executor (ops-fs.ts).
import { randomBytes } from 'node:crypto'
import { open, rename, unlink } from 'node:fs/promises'
import { writePrivateFileWin } from './win-key-file.ts'

export async function writePrivateFileOp(path: string, text: string): Promise<null> {
  const staged = `${path}.${process.pid}-${randomBytes(4).toString('hex')}.new`
  await (process.platform === 'win32' ? writePrivateFileWin(staged, path, text) : writePrivateFilePosix(staged, path, text))
  return null
}

async function writePrivateFilePosix(staged: string, path: string, text: string): Promise<void> {
  const file = await open(staged, 'wx', 0o600)
  try {
    try { await file.writeFile(text, 'utf8') } finally { await file.close() }
    await rename(staged, path)
  } catch (e) {
    await unlink(staged).catch(() => {})
    throw e
  }
}
