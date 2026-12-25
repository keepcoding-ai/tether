// Run git (no shell) in a folder and give back what it printed; and one question to the sync's repository. They run inside an executor worker, so the
// CreateProcess of git never stalls the tetherd loop (exempt area of the sync ratchet). Read-only use: the callers ask the
// questions; nothing here changes a repository. Never rejects: a git that cannot start, a missing folder or a timeout
// answer with `code: null`.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gitEnv, isolationArgs, isolationPaths, SYNC_BRANCH } from '../core/sync/providers/git-isolation.ts'

const TIMEOUT_MS = 15_000
const MAX_BUFFER = 8 * 1024 * 1024

export interface GitReply { code: number | null; out: string }

/** `git <args>` in `cwd`. `GIT_OPTIONAL_LOCKS=0` so a read never takes the index lock from a working agent. */
export function gitRun(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<GitReply> {
  return new Promise((resolve) => {
    try {
      execFile('git', args, {
        cwd, windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: 'utf8',
        env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      }, (err, stdout) => {
        if (!err) { resolve({ code: 0, out: stdout }); return }
        const code = (err as { code?: unknown }).code
        resolve({ code: typeof code === 'number' ? code : null, out: stdout ?? '' })
      })
    } catch { resolve({ code: null, out: '' }) }
  })
}

/**
 * Whether the remote of the sync folder `dir`, as this machine last saw it (the tracking ref a push or a fetch leaves), holds at
 * `path` ('/' separators) exactly the bytes the file has now. No network. What cannot be proved is `false`: no repository, no git.
 */
export async function syncedIsSent(dir: string, path: string): Promise<boolean> {
  const { hooksDir, emptyFile } = isolationPaths(dir)
  // --git-dir: a sync folder that is no repository must not answer for one above it.
  const args = [...isolationArgs(hooksDir, emptyFile), `--git-dir=${join(dir, '.git')}`, 'rev-parse', '--verify', '-q', `refs/remotes/origin/${SYNC_BRANCH}:${path}`]
  const r = await gitRun(dir, args, gitEnv(process.env))
  const blob = r.out.trim()
  if (r.code !== 0 || blob === '') return false
  let bytes: Buffer
  try { bytes = await readFile(join(dir, ...path.split('/'))) } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'EISDIR') return false
    throw e
  }
  // The files are stored byte for byte (git.ts RAW_ATTRIBUTES), so git's name for these bytes is computed here.
  return createHash(blob.length === 64 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') === blob
}

export const gitOps = { gitRun: (cwd: string, args: string[]): Promise<GitReply> => gitRun(cwd, args), syncedIsSent }
