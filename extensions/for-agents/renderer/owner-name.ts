// The name of an owner in the app: a being (an agent living outside the tether) has no slot, so its name is the mark the daemon
// keeps on the pane object of its id (rules.ts `BeingMark`). A mark that says the id says no name.
import type { TetherUi } from '../../../app/renderer/ext-api.ts'
import { isBeingId } from '../../../src/daemon/beings/id.ts'
import { OBJECT_KEYS, type BeingMark, type OwnerId } from '../rules.ts'

export function beingName(ui: Pick<TetherUi, 'objects'>, id: OwnerId): string | undefined {
  const name = isBeingId(id) ? ui.objects.get<BeingMark>('pane', id, OBJECT_KEYS.being)?.name : undefined
  return name === id ? undefined : name
}
