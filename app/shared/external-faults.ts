// Why an extension from outside was turned off by the tether: `<TETHER_HOME>/extensions/faults.json`, its format and its rules.
// Electron main is its one writer (app/main/external-boot.ts). A cause lasts while the extension is off and until the person
// turns it on again; `retried` keeps when she did, so what an older run still reports (a tetherd that was not restarted) does
// not turn it off a second time. Pure.
import { isPlainObject } from './installed-extensions.ts'

export const FAULTS_FILE = 'faults.json'
export const FAULTS_FORMAT = 1

export type FaultProcess = 'daemon' | 'main' | 'window'
const PROCESSES: readonly FaultProcess[] = ['daemon', 'main', 'window']

export interface ExtensionFault {
  /** The build that failed: a cause of another build is not this one's. */
  digest: string
  process: FaultProcess
  /** As the person reads it. */
  error: string
  /** ISO 8601. */
  at: string
}

export interface Faults {
  faults: Readonly<Record<string, ExtensionFault>>
  /** id → when the person turned it on after a fault. */
  retried: Readonly<Record<string, string>>
}

/** An extension's failure as its process tells it; `digest` and `at` only on a fault of the extension itself, which turns it off. */
export interface ReportedFailure { id: string; error: string; digest?: string; at?: string }

/** The `ext-event` (under `core`, to the person's clients) by which tetherd tells a fault that came after its start; the payload is a ReportedFailure. */
export const EXT_FAULT_EVENT = 'ext-fault'

/** What main tells the window of the extensions from outside, for the "Extensões" screen. */
export interface ExternalReport {
  /** Every one in the catalog. */
  ids: readonly string[]
  /** In the catalog, with nothing of it running: why. */
  blocked: readonly { id: string; error: string }[]
  /** Turned off by the tether: why. */
  faults: readonly { id: string; error: string }[]
  /** Installed but not in the catalog (its id is one of the product's, its registry is wrong): a row of its own. */
  apart: readonly { id: string; error: string; displayName?: string }[]
}

const ERROR_MAX = 600
export const NO_FAULTS: Faults = { faults: {}, retried: {} }

/** The file's text; what does not hold is left out. Never throws. */
export function parseFaults(text: string): Faults {
  let file: unknown
  try { file = JSON.parse(text) } catch { return NO_FAULTS }
  if (!isPlainObject(file) || file.v !== FAULTS_FORMAT) return NO_FAULTS
  const isFault = (f: unknown): boolean => isPlainObject(f) && (['digest', 'error', 'at'] as const).every(k => typeof f[k] === 'string') && PROCESSES.includes(f.process as FaultProcess)
  const kept = <T>(v: unknown, ok: (x: unknown) => boolean): Record<string, T> => Object.fromEntries(Object.entries(isPlainObject(v) ? v : {}).filter(([, x]) => ok(x))) as Record<string, T>
  return { faults: kept<ExtensionFault>(file.faults, isFault), retried: kept<string>(file.retried, x => typeof x === 'string') }
}

export const faultsText = (f: Faults): string => JSON.stringify({ v: FAULTS_FORMAT, ...f }, null, 2)

/** With a new cause for `id`; the same object when there is nothing new: it has one already, or it happened before she turned it on again. */
export function withFault(f: Faults, id: string, fault: ExtensionFault): Faults {
  const retried = f.retried[id]
  if (f.faults[id]?.digest === fault.digest || (retried !== undefined && fault.at <= retried)) return f
  return { ...f, faults: { ...f.faults, [id]: { ...fault, error: fault.error.slice(0, ERROR_MAX) } } }
}

/** The person turned `ids` on at `at`: their causes go. The same object when none had one. */
export function withoutFaults(f: Faults, ids: readonly string[], at: string): Faults {
  const gone = ids.filter(id => Object.hasOwn(f.faults, id))
  if (!gone.length) return f
  return {
    faults: Object.fromEntries(Object.entries(f.faults).filter(([id]) => !gone.includes(id))),
    retried: { ...f.retried, ...Object.fromEntries(gone.map(id => [id, at])) },
  }
}
