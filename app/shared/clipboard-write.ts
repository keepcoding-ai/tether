// The two ends of `writeClipboard`, apart from Electron: main says whether the write threw, the preload turns the reply into a
// promise that never rejects, because most callers ignore it.

/** True when `write` did not throw. */
export function tryCopy(write: () => void): boolean {
  try { write(); return true } catch { return false }
}

/** True only on main's `true`; a failure of the IPC itself is false too. */
export function copyOutcome(reply: Promise<unknown>): Promise<boolean> {
  return reply.then(ok => ok === true, () => false)
}
