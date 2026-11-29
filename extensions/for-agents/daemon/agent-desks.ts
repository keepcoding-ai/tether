// What the core asks this extension when it places a pane an agent opens (`DoorDesks.placeForAgent`): the desks the agent commands,
// the last one it opened something in, and whether a desk lets an agent open panes. The map and the rule are the core's; the
// ownership and the inventory are this extension's, so the core is handed these answers, never the stores.
import type { DoorAgentDesks, DoorObjects } from '../../../src/daemon/ext-api.ts'
import { capabilityOn, OBJECT_KEYS, type Inventory } from '../rules.ts'
import type { OwnershipStore } from './ownership.ts'

export function agentDesks(store: Pick<OwnershipStore, 'ownedDesks'>, objects: DoorObjects): DoorAgentDesks {
  return {
    // The desks given to the agent that is still alive (an effort's desk is given to its owner for real, so it is here too).
    commands: (slotId) => store.ownedDesks().filter(([, o]) => o.owner === slotId && !o.ended).map(([id]) => id),
    // On the slot's pane object: it lives in <home>/objects, so it survives a restart of the tether, and dies with the slot.
    lastUsed: (slotId) => objects.get<string>('pane', slotId, OBJECT_KEYS.lastDesk),
    opened: (slotId, deskId) => { objects.set('pane', slotId, OBJECT_KEYS.lastDesk, deskId).catch(() => {}) },
    mayOpen: (deskId) => capabilityOn('open-close', objects.get<Inventory>('desk', deskId, OBJECT_KEYS.inventory)),
  }
}
