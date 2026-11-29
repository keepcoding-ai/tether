// One operation: run git (no shell) in a folder and give back what it printed. It runs inside an executor worker, so the
// CreateProcess of git never stalls the tetherd loop (exempt area of the sync ratchet). Read-only use: the callers ask the
// questions; nothing here changes a repository. Never rejects: a git that cannot start, a missing folder or a timeout
// answer with `code: null`.
import { execFile } from 'node:child_process'

const TIMEOUT_MS = 15_000
const MAX_BUFFER = 8 * 1024 * 1024

export interface GitReply { code: number | null; out: string }

/** `git <args>` in `cwd`. `GIT_OPTIONAL_LOCKS=0` so a read never takes the index lock from a working agent. */
export function gitRun(cwd: string, args: string[]): Promise<GitReply> {
  return new Promise((resolve) => {
    try {
      execFile('git', args, {
        cwd, windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: 'utf8',
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      }, (err, stdout) => {
        if (!err) { resolve({ code: 0, out: stdout }); return }
        const code = (err as { code?: unknown }).code
        resolve({ code: typeof code === 'number' ? code : null, out: stdout ?? '' })
      })
    } catch { resolve({ code: null, out: '' }) }
  })
}

export const gitOps = { gitRun }
