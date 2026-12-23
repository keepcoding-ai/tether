// Where the code of a process hands its errors to the fault registry. Pure (no node, no Electron): tetherd, Electron main,
// the window and the extensions' services import it. The process that owns a registry plugs it in (setFaultSink); with none,
// capturing does nothing. Nothing here ever throws: a failure while recording never comes back as another fault.
import type { FaultInput } from '../../src/core/faults.ts'

export type { FaultInput }

let sink: ((input: FaultInput) => unknown) | undefined
let busy = false

export function setFaultSink(next: ((input: FaultInput) => unknown) | undefined): void { sink = next }

export function captureFault(input: FaultInput): void {
  if (!sink || busy) return // busy: an error raised by the recording itself is not recorded again
  busy = true
  try {
    const r = sink(input)
    if (r instanceof Promise) r.catch(() => {})
  } catch { /* see above */ } finally { busy = false }
}

/**
 * Message and stack of a thrown value. A value that is not an Error is never serialized (it may be a response or a bag of
 * credentials): it is described by its type, and an object by its key names only.
 */
export function describeThrown(e: unknown): { message: string; stack: string } {
  try {
    if (typeof e === 'string') return { message: e, stack: '' }
    if (e === null || e === undefined || typeof e === 'number' || typeof e === 'boolean') return { message: String(e), stack: '' }
    if (typeof e !== 'object') return { message: `non-Error value (${typeof e})`, stack: '' }
    const { name, message, stack } = e as Partial<Error>
    if (typeof message === 'string' && typeof stack === 'string') {
      return { message: typeof name === 'string' && name !== 'Error' && name ? `${name}: ${message}` : message, stack }
    }
    if (Array.isArray(e)) return { message: `non-Error value (Array of ${e.length})`, stack: '' }
    return { message: `non-Error value (object with keys: ${Object.keys(e).slice(0, 20).map(k => k.slice(0, 40)).join(', ')})`, stack: '' }
  } catch { return { message: 'non-Error value (unreadable)', stack: '' } }
}

export function captureThrown(kind: FaultInput['kind'], source: string, error: unknown): void {
  captureFault({ kind, source, ...describeThrown(error) })
}

/** The part of `process` that tells the uncaught errors. */
export interface ProcessErrors { emit(event: string | symbol, ...args: unknown[]): boolean }

/**
 * Records what `source` is told as uncaught or unhandled, then lets it go on to whoever listened before. It wraps `emit`
 * instead of adding a listener: a listener would silence Electron's error box and Node's treatment of rejections, changing
 * whether the process survives. A rejection that Node turns into an uncaught exception is recorded once.
 */
export function watchProcessErrors(source: ProcessErrors, name: string): void {
  const emit = source.emit.bind(source)
  source.emit = (event, ...args) => {
    if (event === 'unhandledRejection') captureThrown('rejection', name, args[0])
    else if (event === 'uncaughtException' && args[1] !== 'unhandledRejection') captureThrown('uncaught', name, args[0])
    return emit(event, ...args)
  }
}

/** A renderer or a child process that went away; undefined for an orderly exit. */
export function goneFault(what: 'renderer' | 'child', d: { reason: string; exitCode: number; type?: string; name?: string }): FaultInput | undefined {
  if (d.reason === 'clean-exit') return undefined
  const who = what === 'renderer' ? 'render-process-gone' : `child-process-gone: ${d.type ?? '?'}${d.name ? ` (${d.name})` : ''}`
  return { kind: 'gone', source: what === 'renderer' ? 'renderer' : 'main', message: `${who}, ${d.reason}, exit code ${d.exitCode}` }
}
