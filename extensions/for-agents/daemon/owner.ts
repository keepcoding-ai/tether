// An owner as the daemon asks about it: is it there to be told, and what is it called. An agent of a pane is there while its slot
// is live. A being (an agent living outside the tether) has no slot: while it is registered it is always there, because what is
// delivered to it is stored for it; its name is the mark on the pane object of its id (rules.ts `BeingMark`), kept, with
// its type, as it is as a user of the tether (`markBeing`; the core renews it when the being changes its identity).
import { slotIsLive, slotTitle } from '../../../app/shared/agent-info.ts'
import { isBeingId } from '../../../src/daemon/beings/id.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import { OBJECT_KEYS, type BeingMark, type OwnerId } from '../rules.ts'
import type { OwnershipStore } from './ownership.ts'

/** Whether a notice to the owner reaches it now. */
export function ownerIsThere(api: Pick<TetherDaemon, 'slots' | 'delivery'>, owner: OwnerId): boolean {
  if (isBeingId(owner)) return api.delivery.routeOf(owner) !== 'wait'
  const slot = api.slots.get(owner)
  return slot !== undefined && slotIsLive(slot)
}

/** The name to show for a pane's agent or a being; the id when none is known. */
export function ownerName(api: Pick<TetherDaemon, 'slots' | 'objects'>, id: OwnerId): string {
  if (isBeingId(id)) return api.objects.get<BeingMark>('pane', id, OBJECT_KEYS.being)?.name ?? id
  const slot = api.slots.get(id)
  return slot ? slotTitle(slot) : id
}

/** The name an act is signed with: a pane that acts with the power of a being says both. */
export function signature(api: Pick<TetherDaemon, 'slots' | 'objects'>, store: Pick<OwnershipStore, 'powerOf'>, id: OwnerId): string {
  const being = store.powerOf(id)
  return being ? `${being.name}, na guia ${ownerName(api, id)}` : ownerName(api, id)
}

/**
 * Keeps the being's mark, with the name and the type it has now (`name`: when the users do not say). There is always one, so the being's end is
 * heard for every owner; the id in it stands for no name.
 */
export async function markBeing(api: Pick<TetherDaemon, 'objects'> & Partial<Pick<TetherDaemon, 'users' | 'reach'>>, id: OwnerId, name?: string): Promise<void> {
  const who = api.reach?.outside(() => api.users?.get(id)?.identity)
  const had = api.objects.get<BeingMark>('pane', id, OBJECT_KEYS.being)
  const type = who?.type ?? had?.type
  const next: BeingMark = { name: who?.name ?? name ?? had?.name ?? id, ...(type ? { type } : {}) }
  if (had !== undefined && had.name === next.name && had.type === next.type) return
  await api.objects.set('pane', id, OBJECT_KEYS.being, next)
}
