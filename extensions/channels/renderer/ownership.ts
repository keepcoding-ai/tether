// Who commands a channel, as the screen asks it: the daemon's own rule (rules.ts `isOwner`) over what the screen holds of a channel, its
// summary. In a channel of another the person is a member: no gesture the daemon would refuse her is drawn there, and what is drawn
// instead is the one that takes the channel.
import type { ChannelSummary } from '../daemon/requests.ts'
import { isOwner, ownerOf, USER, type Channel, type ChannelOwner } from '../rules.ts'

type Owned = Pick<ChannelSummary, 'owner' | 'ownerEnded' | 'desk'>

/** The summary counts the members and does not say who they are; an owner that left is told by `ownerEnded`, so one still named is in. */
const seated = (c: Owned): Channel => ({ ...c, members: c.owner.kind === 'agent' ? { [c.owner.id]: {} } : {} }) as unknown as Channel

/** The owner now: the agent, until it gives the channel up. */
export const ownerNow = (c: Owned): ChannelOwner => ownerOf(seated(c))

/** The person commands the channel. */
export const isHers = (c: Owned): boolean => isOwner(USER, seated(c))
