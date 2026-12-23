// The window's errors on their way to the registry, which lives in Electron main: the window's half (watchPageErrors) sends
// them over `faults:record`, main's half (faultFromPage, pageLimiter) reads them as what they are, data from a page. Pure.
import { describeThrown, type FaultInput } from './fault-sink.ts'
import { ownerOf, type CodePlace } from './external-errors.ts'

export const PAGE_FAULT_CHANNEL = 'faults:record'
/** Reports main takes per window of PAGE_WINDOW_MS; the rest are dropped. */
export const PAGE_LIMIT = 200
export const PAGE_WINDOW_MS = 60_000

export interface PageFault {
  kind: 'uncaught' | 'rejection' | 'load'
  message: string
  stack: string
  /** The extension whose activation failed. */
  ext?: string
}

export function pageFault(kind: PageFault['kind'], error: unknown, ext?: string): PageFault {
  return { kind, ...describeThrown(error), ...(ext === undefined ? {} : { ext }) }
}

interface PageTarget { addEventListener(type: string, listener: (e: any) => void): void }

export function watchPageErrors(target: PageTarget, send: (f: PageFault) => void): void {
  const report = (kind: PageFault['kind'], error: unknown): void => {
    try { send(pageFault(kind, error)) } catch { /* a reporter that fails is silent */ }
  }
  target.addEventListener('error', (e: { error?: unknown; message?: string }) => {
    // The browser's notice that a resize observation waited one frame: not a defect.
    if (e.message?.startsWith('ResizeObserver loop')) return
    report('uncaught', e.error ?? e.message)
  })
  target.addEventListener('unhandledrejection', (e: { reason?: unknown }) => report('rejection', e.reason))
}

/** The input a page's report stands for; undefined when it is not one. `known`: the ids of the extensions there are. */
export function faultFromPage(payload: unknown, known: readonly string[], places: readonly CodePlace[]): FaultInput | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const { kind, message, stack, ext } = payload as Partial<Record<keyof PageFault, unknown>>
  if ((kind !== 'uncaught' && kind !== 'rejection' && kind !== 'load') || typeof message !== 'string') return undefined
  const trace = typeof stack === 'string' ? stack.slice(0, 32_000) : ''
  const id = typeof ext === 'string' && known.includes(ext) ? ext : ownerOf({ stack: trace }, places)
  return { kind, source: id === undefined ? 'renderer' : `ext:${id}`, message: message.slice(0, 8_000), stack: trace }
}

export function pageLimiter(now: () => number = Date.now): () => boolean {
  let start = 0
  let n = 0
  return () => {
    const t = now()
    if (t - start >= PAGE_WINDOW_MS) { start = t; n = 0 }
    return ++n <= PAGE_LIMIT
  }
}
