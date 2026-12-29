// Two questions the screen asks of a channel, by the daemon's own rules (rules.ts) over what it holds of it, its summary. Whose it is
// (`isHers`): the crown, her role, giving it, and the gesture that takes one of another. Whether she commands it (`canModerate`): every
// other gesture on the channel and its members, also where another owns it and where she was muted or removed.
import type { ChannelSummary } from '../daemon/requests.ts'
import { isOwner, mayModerate, ownerOf, USER, type Channel, type ChannelOwner } from '../rules.ts'

type Owned = Pick<ChannelSummary, 'owner' | 'ownerEnded' | 'desk'>
type Known = Owned & Pick<ChannelSummary, 'createdAt'>

/** The summary counts the members and does not say who they are; an owner that left is told by `ownerEnded`, so one still named is in. */
const seated = (c: Owned): Channel => ({ ...c, members: c.owner.kind === 'agent' ? { [c.owner.id]: {} } : {} }) as unknown as Channel

/** The owner now: the agent, until it gives the channel up. */
export const ownerNow = (c: Owned): ChannelOwner => ownerOf(seated(c))

/**
 * The agent that owns the channel now, `null` when it is the person's, or undefined when the view does not know: a summary no daemon
 * wrote (the remote web's, of a channel it knows only by its marks; a conversation of two) has no date, and its owner is a filler.
 */
export function ownerIdNow(c: Known): string | null | undefined {
  if (c.createdAt === '') return undefined
  const owner = ownerNow(c)
  return owner.kind === 'agent' ? owner.id : null
}

/** The channel is the person's. */
export const isHers = (c: Owned): boolean => isOwner(USER, seated(c))

/** The person commands the channel and its members, whoever owns it. */
export const canModerate = (c: Owned): boolean => mayModerate(USER, seated(c))
