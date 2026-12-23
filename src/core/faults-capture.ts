// Plugs a process' fault registry (faults-store.ts) into the capture (app/shared/fault-sink.ts). tetherd and Electron main
// call it once at their start; both write `<home>/faults`.
import { join } from 'node:path'
import { setFaultSink } from '../../app/shared/fault-sink.ts'
import { createFaultStore, type FaultStore, type FaultStoreOptions } from './faults-store.ts'

/** How long an exit waits for the registry: a stuck disk must not hold the process. */
export const SETTLE_MS = 1_500

export interface FaultCapture {
  /** Writes everything still pending, waiting at most `ms`. Never rejects. */
  settle(ms?: number): Promise<void>
}

export function installFaultCapture(opts: FaultStoreOptions, store: FaultStore = createFaultStore(opts)): FaultCapture {
  setFaultSink(input => store.record(input))
  return {
    async settle(ms = SETTLE_MS) {
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<void>(resolve => { timer = setTimeout(resolve, ms) })
      try { await Promise.race([store.flush(), late]) } catch { /* the exit goes on */ } finally { clearTimeout(timer) }
    },
  }
}

export function faultsDir(home: string): string { return join(home, 'faults') }

/** Every value the profiles set in the environment: secrets as far as the registry is concerned. */
export function profileSecrets(profiles: readonly { env?: Record<string, string> }[]): string[] {
  return profiles.flatMap(p => Object.values(p.env ?? {}))
}
