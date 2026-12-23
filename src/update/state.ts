// What the last check of the update channel found, and how far staging got: <TETHER_HOME>/update/state.json. Written by the
// checker (checker.ts) and by staging (stage.ts), each keeping the other's fields; `tether update status` and `tether doctor`
// only read it. Fields are only added: the previous version must read what this one writes.
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { errorCode, retryBusy, writeAtomic } from '../exec/atomic-write-async.ts'

export type UpdateResultKind = 'unknown' | 'none' | 'available' | 'required' | 'blocked-current'
export type UpdateErrorCode = 'network' | 'http' | 'timeout' | 'signature' | 'format' | 'rollback-refused'
export type UpdateDisabled = 'sem chave' | 'roda do fonte'

export interface UpdateResult {
  /** `unknown`: no manifest was accepted yet for this address and version. */
  kind: UpdateResultKind
  version?: string
  notes?: string[]
  minVersion?: string
}

export interface UpdateError {
  code: UpdateErrorCode
  message: string
  at: string
  /** The manifest itself was refused (signature, format or an old sequence), not merely unreachable. */
  security?: true
}

export interface UpdateStaging {
  version: string
  step: 'downloading' | 'unpacking' | 'verifying' | 'ready' | 'failed'
  at: string
  /** With `failed`. */
  error?: { code: string; message: string }
}

export interface UpdateState {
  v: 1
  channel: string
  url: string
  /** The version that was running at the check. */
  current: string
  lastCheck?: string
  /** Sequence of the last accepted manifest of `url`: a lower one is refused. */
  lastSequence?: number
  result: UpdateResult
  lastError?: UpdateError
  /** No check is made, and why. */
  disabled?: UpdateDisabled
  staging?: UpdateStaging
}

export function updateStatePath(home: string): string {
  return join(home, 'update', 'state.json')
}

/** The state on disk; undefined when there is none or it does not read as one. Any other I/O error is thrown. */
export async function readUpdateState(path: string): Promise<UpdateState | undefined> {
  let text: string
  try { text = await retryBusy(() => readFile(path, 'utf8')) } catch (e) {
    if (errorCode(e) === 'ENOENT') return undefined
    throw e
  }
  try {
    const s = JSON.parse(text) as Partial<UpdateState> | null
    return s?.v === 1 && typeof s.url === 'string' && typeof s.result?.kind === 'string' ? s as UpdateState : undefined
  } catch { return undefined }
}

/** Atomic (temp + rename), so a reader never sees half a file. */
export async function writeUpdateState(path: string, state: UpdateState): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeAtomic(`${path}.${process.pid}.tmp`, path, JSON.stringify(state, null, 2) + '\n')
}

const queues = new Map<string, Promise<unknown>>()

/**
 * Reads, changes and writes the state, one change of a path at a time in this process. `change` returning undefined writes
 * nothing. Resolves to what `change` returned.
 */
export function updateUpdateState<T extends UpdateState | undefined>(path: string, change: (before: UpdateState | undefined) => T): Promise<T> {
  const next = (queues.get(path) ?? Promise.resolve()).then(async () => {
    const state = change(await readUpdateState(path))
    if (state) await writeUpdateState(path, state)
    return state
  })
  queues.set(path, next.catch(() => {}))
  return next
}
