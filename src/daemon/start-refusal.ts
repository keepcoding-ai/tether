// Why a detached process of the tether (tetherd, tether-procd, tether-ptyd) left right after it was launched. It has no console
// and no pipe yet, so its reason goes to its own log, in a line with its pid; whoever launched it reads it from there instead
// of waiting for an answer that never comes.
import { open } from 'node:fs/promises'

const TAIL_BYTES = 64 * 1024
const POLL_MS = 500

/** The reason in the last refusal line of `pid` written from `since` on (pids are reused); undefined when there is none. Losing the pipe to another one is not a refusal. */
export function refusalIn(log: string, pid: number, since: number): string | undefined {
  for (const line of log.split('\n').reverse()) {
    const m = /^(\S+) \[(\d+)\] cannot (?:start|listen on \S+): (.*?)(?:; leaving)?\s*$/.exec(line)
    if (m && Number(m[2]) === pid && Date.parse(m[1]!) >= since) return m[3]!.includes('EADDRINUSE') ? undefined : m[3]
  }
  return undefined
}

async function tailOf(file: string): Promise<string> {
  const fh = await open(file, 'r')
  try {
    const { size } = await fh.stat()
    const start = Math.max(0, size - TAIL_BYTES)
    const buf = Buffer.alloc(size - start)
    const { bytesRead } = await fh.read(buf, 0, buf.length, start)
    return buf.toString('utf8', 0, bytesRead)
  } finally {
    await fh.close()
  }
}

/** For a loop that waits for a launched process: throws `<what> recusou subir: <reason>` once its log says so (looked at twice a second). */
export function refusalWatch(what: string, logFile: string, pid: number | undefined, since: number): () => Promise<void> {
  let next = 0
  return async () => {
    if (pid === undefined || Date.now() < next) return
    next = Date.now() + POLL_MS
    const reason = refusalIn(await tailOf(logFile).catch(() => ''), pid, since)
    if (reason !== undefined) throw new Error(`${what} recusou subir: ${reason}`)
  }
}
