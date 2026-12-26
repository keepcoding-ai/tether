// Whether the folder an extension came from may also be somewhere besides this computer, as far as the disk tells without running
// anything or touching the network: it is on the network, in a git repository with a remote, or not there to be looked at. The
// "Extensões" screen says "only on this computer" only when this is false. Asynchronous, and it only reads.
import { lstat, readFile, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isNetworkPath } from '../../src/core/extension-install.ts'

const REMOTE = /^\s*\[remote\s/m

export async function mayBeElsewhere(folder: string): Promise<boolean> {
  if (isNetworkPath(folder) || isNetworkPath(resolve(folder))) return true
  const real = await realpath(folder).catch(() => undefined)
  if (real === undefined || isNetworkPath(real)) return true
  for (let at = real; ; at = dirname(at)) {
    const git = join(at, '.git')
    const found = await lstat(git).catch(() => undefined)
    // A `.git` that is a file (a worktree, a submodule) belongs to a repository somewhere else: not looked into, not claimed.
    if (found) return !found.isDirectory() || await readFile(join(git, 'config'), 'utf8').then(t => REMOTE.test(t), () => true)
    if (dirname(at) === at) return false
  }
}
