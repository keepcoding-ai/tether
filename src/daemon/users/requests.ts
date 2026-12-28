// The pipe's `user-card` and `user-card-set` requests: the person, from the app, reads anybody's card and writes hers, and only
// hers. As the `being-*` ones they are of class `person` (asker-guard.ts), and a pane acting with a being's power is refused too.
import { DoorError, doorUnavailable, type DoorReplyBody, type DoorRequestHandler } from '../door/port.ts'
import type { DoorUsers } from '../door/types.ts'
import { readCard, type CardStore } from './card.ts'
import { PERSON_SEAT, type User } from './identity.ts'
import { shownUser } from './verb.ts'

export interface CardRequestsDeps {
  users: DoorUsers
  /** Undefined until the server's port arrived. */
  cards(): CardStore | undefined
}

export function cardRequests(deps: CardRequestsDeps): [string, DoorRequestHandler][] {
  type Ctx = Parameters<DoorRequestHandler>[1]
  const store = ({ as }: Ctx): CardStore => {
    if (as) throw new DoorError('door-denied', 'só a pessoa faz isto: um agente usa o verbo `users card`')
    const cards = deps.cards()
    if (!cards) throw doorUnavailable('users')
    return cards
  }
  const reply = async (cards: CardStore, user: User): Promise<DoorReplyBody> => ({ user: shownUser(user), card: await cards.get(user.seat) })
  const person = (): User => deps.users.get(PERSON_SEAT)!

  return [
    ['user-card', (req, ctx) => {
      const cards = store(ctx)
      const { user: id } = req
      if (id !== undefined && typeof id !== 'string') throw new DoorError('bad-request', 'user-card: user é o id de um usuário')
      const user = id === undefined ? person() : deps.users.byId(id)
      if (!user) throw new DoorError('bad-request', 'não existe um usuário com esse id')
      return reply(cards, user)
    }],
    ['user-card-set', async (req, ctx) => {
      const cards = store(ctx)
      const card = readCard(req.card)
      if (typeof card === 'string') throw new DoorError('bad-request', card)
      await cards.set(PERSON_SEAT, card)
      return reply(cards, person())
    }],
  ]
}
