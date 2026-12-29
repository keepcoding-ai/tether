// Who a user is, as the channels show it (the type and the id beside the name). Pure: no DOM, no daemon.
import type { Card } from '../../../src/daemon/users/card.ts'
import type { UserType } from '../../../src/daemon/users/identity.ts'

/** The core's request on cards (`user-card`), which is where the screen learns who the person is. */
export interface UserCards {
  /** The user with this id and its card; the person's own without one. */
  card(user?: string): Promise<{ user: UserRef; card: Card }>
}

/** A user of the tether, as a line or a member says it. */
export interface UserRef { type: UserType; id: string; name: string; /** Whose it is: an agent's alone. */ owner?: string }

export const USER_TYPE_TEXT: Readonly<Record<UserType, string>> = { human: 'humano', soul: 'soul', agent: 'agente' }

const ID_WHOLE_MAX = 20
const ID_CUT = 8

/** An id as it fits beside a name: whole when short, else its first characters and "…". */
export const shortUserId = (id: string): string => (id.length > ID_WHOLE_MAX ? `${id.slice(0, ID_CUT)}…` : id)

/** "agente · 1a2b3c4d" */
export const userTag = (u: Pick<UserRef, 'type' | 'id'>): string => `${USER_TYPE_TEXT[u.type]} · ${shortUserId(u.id)}`
