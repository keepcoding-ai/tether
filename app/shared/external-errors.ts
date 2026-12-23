// The loose errors of extensions from outside: an uncaught exception or an unhandled rejection whose stack goes through the
// files of one is that extension's, never the process'. It is logged with its name; more than EXTERNAL_ERROR_LIMIT of them in
// EXTERNAL_ERROR_WINDOW_MS is a fault, told once. Its timers may go on throwing after that (no process takes code back), so from
// then on only a count is logged, at each power of ten. Pure: tetherd's guard, Electron main and the window feed it.

/** Same measure as tetherd's own errors (src/daemon/guard.ts). */
export const EXTERNAL_ERROR_LIMIT = 5
export const EXTERNAL_ERROR_WINDOW_MS = 60_000

/** An extension and the text the address of its files starts with in a stack frame (a file URL of its folder, or its `tether-ext:` host). */
export interface CodePlace { id: string; at: string }

/** The extension whose code is in the error's stack, the nearest to the throw; undefined when none is (or there is no stack). */
export function ownerOf(error: unknown, places: readonly CodePlace[]): string | undefined {
  let stack: unknown
  try { stack = (error as { stack?: unknown } | undefined)?.stack } catch { return undefined }
  if (typeof stack !== 'string') return undefined
  // The message comes first and may name a path: only the frames count.
  for (const line of stack.split('\n')) {
    if (!/^\s+at /.test(line)) continue
    const owner = places.find(p => line.includes(p.at))
    if (owner) return owner.id
  }
  return undefined
}

export interface ExternalErrorsOptions {
  places: readonly CodePlace[]
  log(msg: string): void
  /** Every error taken, those after the fault too (the fault registry has its own limits). */
  onError?(id: string, error: unknown, what: string): void
  /** The errors of `id` passed the limit: once per extension. */
  onFault?(id: string, error: string): void
  now?(): number
}

export interface ExternalErrors {
  /** Whether the error is an extension's; when it is, it was told here and is nobody else's to handle. `what` names it in the log. */
  take(error: unknown, what: string): boolean
}

export function createExternalErrors(opts: ExternalErrorsOptions): ExternalErrors {
  const now = opts.now ?? Date.now
  /** Per extension that erred: the recent times, and how many errors came after the fault. */
  const seen = new Map<string, { recent: number[]; after?: number }>()
  return {
    take(error, what) {
      const id = ownerOf(error, opts.places)
      if (id === undefined) return false
      try { opts.onError?.(id, error, what) } catch { /* reporting never changes who handles the error */ }
      let s = seen.get(id)
      if (!s) { s = { recent: [] }; seen.set(id, s) }
      if (s.after !== undefined) {
        s.after++
        if (/^10+$/.test(String(s.after))) opts.log(`extension ${id}: ${s.after} more errors`)
        return true
      }
      const e = error as Error
      const t = now()
      s.recent = [...s.recent.filter(x => x >= t - EXTERNAL_ERROR_WINDOW_MS), t]
      opts.log(`extension ${id}: ${what}: ${e.stack}`)
      if (s.recent.length > EXTERNAL_ERROR_LIMIT) {
        s.after = 0
        opts.log(`extension ${id}: ${s.recent.length} errors in ${EXTERNAL_ERROR_WINDOW_MS / 1000} s`)
        opts.onFault?.(id, `deu ${s.recent.length} erros seguidos; o último: ${e.message}`)
      }
      return true
    },
  }
}
