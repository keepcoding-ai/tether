// The agent door of a tetherd with everything it serves by itself: main.ts and the bench flight (test/bench/functions-flight-daemon.ts)
// open the same one. The extensions add their own to it when they activate.
import { DoorHost } from './door/host.ts'
import { beingFunctions } from './functions/beings.ts'

export function houseDoor({ home, log, settings }: { home: string; log(msg: string): void; settings?: () => Record<string, unknown> }): DoorHost {
  const door = new DoorHost({ log, ask: true, beings: true, ...(settings ? { settings } : {}) })
  door.functions.declare(beingFunctions({ registry: () => door.beings?.registry, home, total: (id) => !door.isolated(id), log }))
  return door
}
