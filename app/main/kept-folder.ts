// Where the folder an extension came from is, as far as the disk tells without running anything or touching the network, for what
// the "Extensões" screen says of the code that is on this computer alone. Asynchronous, and it only reads.
import { lstat, readFile, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isNetworkPath } from '../../src/core/extension-install.ts'

/**
 * `here`: on this computer and in no repository with a remote. `gone`: it was on a disk that is here, and is not there any more.
 * `elsewhere`: it may be in another place too, or cannot be told: the network, a repository with a remote, a drive that is away.
 */
export type FolderPlace = 'here' | 'gone' | 'elsewhere'

const REMOTE = /^\s*\[remote\s/m
const isMissing = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')

/** A folder that is not there: gone only when what is left of its path is a plain folder of this computer. */
async function missing(folder: string): Promise<FolderPlace> {
  for (let at = resolve(folder); ; at = dirname(at)) {
    try {
      // A link that leads nowhere now (to a drive or a share that is away) says nothing of what is behind it.
      if ((await lstat(at)).isSymbolicLink()) return 'elsewhere'
      return isNetworkPath(await realpath(at)) ? 'elsewhere' : 'gone'
    } catch (e) { if (!isMissing(e) || dirname(at) === at) return 'elsewhere' }
  }
}

export async function placeOf(folder: string): Promise<FolderPlace> {
  if (isNetworkPath(folder) || isNetworkPath(resolve(folder))) return 'elsewhere'
  let real: string
  try { real = await realpath(folder) } catch (e) { return isMissing(e) ? missing(folder) : 'elsewhere' }
  if (isNetworkPath(real)) return 'elsewhere'
  for (let at = real; ; at = dirname(at)) {
    const git = join(at, '.git')
    const found = await lstat(git).catch(() => undefined)
    // A `.git` that is a file (a worktree, a submodule) belongs to a repository somewhere else: not looked into, not claimed.
    if (found) return !found.isDirectory() || await readFile(join(git, 'config'), 'utf8').then(t => REMOTE.test(t), () => true) ? 'elsewhere' : 'here'
    if (dirname(at) === at) return 'here'
  }
}
