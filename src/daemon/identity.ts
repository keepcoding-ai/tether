// Who a user of the tether is. The person, a being and the agent of a pane are the same class: each has an identity (type, id,
// name), worked out here from the `from` of a message, so nothing stored changes. The type gives nobody any power.
import { userInfo } from 'node:os'
import { isBeingId } from './beings/id.ts'

export interface Identity {
  type: 'human' | 'soul' | 'agent'
  id: string
  name: string
}

/** The person in every `from` and record of the tether. */
export const PERSON_ID = 'user'
/** Where the person writes her own name (settings.json). */
export const PERSON_NAME_KEY = 'extensions.channels.moderatorName'

let osUser: string | undefined
/** The person's account on this machine. */
function osUserName(): string {
  if (osUser === undefined) { try { osUser = userInfo().username } catch { osUser = PERSON_ID } }
  return osUser
}

/** `name`: the value of PERSON_NAME_KEY, whatever it holds; none: the account's name. */
export function personIdentity(name: unknown): Identity {
  const id = osUserName()
  return { type: 'human', id, name: typeof name === 'string' && name.trim() ? name.trim() : id }
}

export interface KnownNames {
  /** The value of PERSON_NAME_KEY. */
  personName(): unknown
  /** The name a registered being or an existing pane has now; undefined for one that is gone. */
  nameOf(id: string): string | undefined
}

/** The identity of who spoke; undefined for the tether itself. One that is gone keeps the name it spoke with. */
export function identityOf(from: { id: string; name: string; role: string }, known: KnownNames): Identity | undefined {
  if (from.role === 'system') return undefined
  if (from.id === PERSON_ID) return personIdentity(known.personName())
  return { type: isBeingId(from.id) ? 'soul' : 'agent', id: from.id, name: known.nameOf(from.id) ?? from.name }
}
