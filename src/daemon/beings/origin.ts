// Which being a pane or a background process comes from. A pane a being opened names it as its creator; a pane opened by one
// that comes from a being is stamped with that being at birth, so the answer needs no walk up the chain and stands whatever
// happens to the panes in between. A pane opened by one that is limited by an isolated being (door/host.ts) comes from that being, even
// when the opener was born of another: closing the opener, or taking it back, does not set free what it opened. The stamp is a fact of birth: how far the being reaches is asked of reach.ts each time.
import type { SlotCreator, SlotMeta } from '../../core/event.ts'
import { isBeingId } from './id.ts'

/** What the daemon keeps on disk with a slot's meta or a process's card: the being it comes from. No client reads it. */
export type OfBeing<T> = T & { ofBeing?: string }

export function originOf(meta: OfBeing<SlotMeta> | undefined): string | undefined {
  if (!meta) return undefined
  const maker = meta.creator?.slotId ?? meta.createdBy?.slotId
  return maker !== undefined && isBeingId(maker) ? maker : meta.ofBeing
}

/** The stamp of a pane `creator` makes; none when the creator itself says it, or no being is up the chain. `limitOf`: the isolated being whose sight is all a pane has now. */
export function bornOf(creator: SlotCreator, metaOf: (slotId: string) => SlotMeta | undefined, limitOf: (slotId: string) => string | undefined = () => undefined): { ofBeing?: string } {
  if (creator.slotId === undefined || isBeingId(creator.slotId)) return {}
  const origin = limitOf(creator.slotId) ?? originOf(metaOf(creator.slotId))
  return origin === undefined ? {} : { ofBeing: origin }
}
