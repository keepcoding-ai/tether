// Who a user of the tether is. The person, a being and an agent of a pane are the same kind of thing: a user, with an identity
// the others see and the seat the tether delivers to. `human` is the person who owns the tether and nobody else: the tether knows
// by which way each one came in, and refuses it to whoever comes in as a being (beings/server.ts). Between `soul` and `agent`,
// `type` is only what a being says it is.

export type UserType = 'human' | 'soul' | 'agent'

export interface Identity {
  type: UserType
  id: string
  name: string
}

export interface User {
  identity: Identity
  /** The internal address the tether delivers to: PERSON_SEAT, `being-<slug>`, or the slot id of an agent. Never shown to an agent. */
  seat: string
  /** Only of an `agent`: the identity id of the user it belongs to. Information only, no reach or power comes from it. */
  owner?: string
}

export const PERSON_SEAT = 'user'

/** The ids and names the tether showed the person by before: what it says of her, never read from a declared identity or a card. */
export const PERSON_WAS: readonly { id: string; name: string }[] = [{ id: PERSON_SEAT, name: 'usuário' }]

const TYPES: readonly unknown[] = ['human', 'soul', 'agent'] satisfies UserType[]
const TEXT_MAX = 80

const isText = (v: unknown): v is string => typeof v === 'string' && v.length <= TEXT_MAX && v !== '' && v === v.trim() && !/\p{Cc}/u.test(v)

/** The identity in `v`, only its own fields; or, as a text, why it is none. */
export function readIdentity(v: unknown): Identity | string {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return 'a identidade deve ser um objeto { type, id, name }'
  const { type, id, name } = v as Record<string, unknown>
  if (!TYPES.includes(type)) return 'type deve ser soul ou agent'
  for (const [field, text] of [['id', id], ['name', name]] as const) {
    if (!isText(text)) return `${field} deve ser um texto de 1 a ${TEXT_MAX} caracteres, sem caracteres de controle nem espaços nas pontas`
  }
  return { type: type as UserType, id: id as string, name: name as string }
}

const folded = (id: string): string => id.normalize('NFKC').toLowerCase()

/** Two ids are the same whatever their case. */
export const sameId = (a: string, b: string): boolean => folded(a) === folded(b)
