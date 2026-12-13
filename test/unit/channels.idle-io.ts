// A DaemonIo over the real files that counts the operations in flight: a test waits for `idle()` (nothing in flight and every
// promise chain that was waiting on one has run) instead of sleeping, and disposes its channels only after it.
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'

export interface IdleIo { io: DaemonIo; idle(): Promise<void> }

const turn = (): Promise<void> => new Promise((r) => setImmediate(r))

export function idleIo(): IdleIo {
  let inFlight = 0
  const io = {} as Record<string, unknown>
  for (const [k, fn] of Object.entries(fsIo)) {
    io[k] = (...args: unknown[]): Promise<unknown> => {
      inFlight++
      return (fn as (...a: unknown[]) => Promise<unknown>)(...args).finally(() => { inFlight-- })
    }
  }
  return {
    io: io as unknown as DaemonIo,
    // An operation that ends runs its continuation (the next operation of the chain) in microtasks, before the next macrotask:
    // two macrotask turns with nothing in flight mean the chains have nothing left to start.
    async idle() {
      for (let calm = 0; calm < 2;) {
        await turn()
        if (inFlight === 0) calm++; else calm = 0
      }
    },
  }
}
