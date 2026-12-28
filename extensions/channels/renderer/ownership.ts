// Who commands a channel, as the screen asks it: the daemon's own rule (rules.ts `isOwner`) over what the screen holds of a channel, its
// summary. In a channel of another the person is a member: no gesture the daemon would refuse her is drawn there, and what is drawn
// instead is the one that takes the channel.
import type { ChannelSummary } from '../daemon/requests.ts'
import { isOwner, ownerOf, USER, type Channel, type ChannelOwner } from '../rules.ts'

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

/** The person commands the channel. */
export const isHers = (c: Owned): boolean => isOwner(USER, seated(c))
