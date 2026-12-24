// Why a detached process of the tether (tetherd, tether-procd, tether-ptyd) left right after it was launched. It has no console
// and no pipe yet, so its reason goes to its own log, in a line with its pid; whoever launched it reads it from there instead
// of waiting for an answer that never comes.
import { open } from 'node:fs/promises'

const TAIL_BYTES = 64 * 1024
const POLL_MS = 500

const ISO_LENGTH = 24 // 2026-01-02T00:00:00.000Z
const REASON_MAX = 500

/**
 * The reason in the last refusal line of `pid` written between `since` and `now` (pids are reused); undefined when there is none.
 * Losing the pipe to another one is not a refusal. The log is text others may have had a hand in: a line is looked into only
 * after its fixed start matches, in time linear in its length, and the reason comes out short and without control characters.
 */
export function refusalIn(log: string, pid: number, since: number, now: number = Date.now()): string | undefined {
  const start = ` [${pid}] cannot `
  for (const line of log.split('\n').reverse()) {
    if (!line.startsWith(start, ISO_LENGTH)) continue
    const at = Date.parse(line.slice(0, ISO_LENGTH))
    if (!(at >= since && at <= now)) continue
    const said = line.slice(ISO_LENGTH + start.length)
    const colon = said.indexOf(': ')
    if (colon < 0 || !(said.startsWith('start: ') || said.startsWith('listen on '))) continue
    let reason = said.slice(colon + 2).trimEnd()
    if (reason.endsWith('; leaving')) reason = reason.slice(0, -'; leaving'.length)
    if (reason.includes('EADDRINUSE')) return undefined
    const clean = reason.slice(0, REASON_MAX * 4).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim()
    return clean.length > REASON_MAX ? `${clean.slice(0, REASON_MAX - 1)}…` : clean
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
