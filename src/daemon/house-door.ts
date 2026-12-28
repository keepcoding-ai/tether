// The agent door of a tetherd with everything it serves by itself: main.ts and the bench flight (test/bench/functions-flight-daemon.ts)
// open the same one. The extensions add their own to it when they activate.
import { treeValueAt } from '../../app/shared/settings-file.ts'
import { DoorHost } from './door/host.ts'
import { beingFunctions } from './functions/beings.ts'

/** The person's name, kept where the channels ask her for it. */
const PERSON_NAME_KEY = 'extensions.channels.moderatorName'

export function houseDoor({ home, log, settings }: { home: string; log(msg: string): void; settings: { get(): unknown } }): DoorHost {
  const personName = (): string | undefined => {
    const name = treeValueAt(settings.get(), PERSON_NAME_KEY)
    return typeof name === 'string' ? name.trim() || undefined : undefined
  }
  const door = new DoorHost({ log, personName, ask: true, beings: true })
  door.functions.declare(beingFunctions({ registry: () => door.beings?.registry, home, total: (id) => !door.isolated(id), log }))
  return door
}
