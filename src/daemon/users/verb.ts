// `users list` and `users card`: who is in the tether, in one shape, and what each says about itself, for an agent of a pane and
// for a being alike. The seat stays inside.
import { DisposableStore, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { DoorUsers, DoorVerbs } from '../door/types.ts'
import { briefCard, readCard, type CardStore } from './card.ts'
import { PERSON_SEAT, PERSON_WAS, sameId, type User, type UserType } from './identity.ts'

export const shownUser = ({ identity: { type, id, name }, owner }: User): { type: UserType; id: string; name: string; owner?: string } => ({ type, id, name, ...(owner !== undefined ? { owner } : {}) })
/** The user of a card: the person also says how the tether showed her before. `users list` keeps the plain shape. */
export const cardUser = (user: User): ReturnType<typeof shownUser> & { was?: typeof PERSON_WAS } => ({ ...shownUser(user), ...(user.seat === PERSON_SEAT ? { was: PERSON_WAS } : {}) })
const line = ({ identity: { type, id, name }, owner }: User): string => `${type} ${id} ${JSON.stringify(name)}${owner !== undefined ? `, of ${owner}` : ''}`

const refused = (text: string): { text: string; isError: true } => ({ text, isError: true })

export function registerUsersVerb(door: { verbs: Pick<DoorVerbs, 'register'> }, users: DoorUsers, cards: () => CardStore | undefined): IDisposable {
  const own = new DisposableStore()
  own.add(door.verbs.register({
    ns: 'users', name: 'list', beings: true,
    description: 'Lists who is in the tether: the person, the beings and the agents, each with type (human, soul or agent), id and name; an agent also says whose it is (`owner`, the id of a user). Shows only what you reach. With `user`, only that one.',
    help: 'lista quem está no tether: a pessoa, os seres e os agentes',
    input: { type: 'object', properties: { user: { type: 'string', description: 'Only the user with this id.' } } },
    outputSchema: {
      type: 'object',
      properties: {
        users: {
          type: 'array',
          items: {
            type: 'object',
            properties: { type: { type: 'string', enum: ['human', 'soul', 'agent'] }, id: { type: 'string' }, name: { type: 'string' }, owner: { type: 'string' } },
            required: ['type', 'id', 'name'],
          },
        },
      },
      required: ['users'],
    },
    positional: ['user'],
    exits: ['mcp', 'cli'],
    run: (_caller, { user }) => {
      if (user !== undefined && typeof user !== 'string') return { text: 'user must be the id of a user', isError: true }
      const one = user === undefined ? undefined : users.byId(user)
      if (user !== undefined && !one) return { text: `there is no user ${JSON.stringify(user.slice(0, 100))}`, isError: true }
      const found = one ? [one] : users.list()
      return { text: found.map(line).join('\n'), data: { users: found.map(shownUser) } }
    },
  }))
  own.add(door.verbs.register({
    ns: 'users', name: 'card', beings: true,
    description: 'The card of a user: what it says about itself (`avatar`, `bio` and any field it chose). It only informs and gives no permission. Without `user`, your own; with it, that of a user you reach. `set` replaces your own card whole (`{}` clears it): nobody writes another\'s. `user.was`, only on the person, lists the ids and names the tether showed this same person by before. `avatar` is an emoji or up to 16 characters, an https:// address, or a data:image/png|jpeg|webp|gif;base64 image up to 48 KB; an image reads back as a short text with its type and size, so send the image itself again when you set. `bio` up to 1000 characters; the card without the avatar up to 4 KB of JSON.',
    help: 'lê o cartão de um usuário ou grava (--set) o seu',
    input: { type: 'object', properties: { user: { type: 'string', description: 'The id of the user (`users list`); absent, yourself.' }, set: { type: 'object', description: 'Your whole new card: texts, numbers or booleans.' } } },
    positional: ['user'],
    exits: ['mcp', 'cli'],
    run: async (caller, { user, set }) => {
      if (user !== undefined && typeof user !== 'string') return refused('user must be the id of a user')
      const me = users.get(caller.slotId)
      const writes = set !== undefined && set !== null
      const store = cards()
      if (!store) return refused('os cartões não estão disponíveis agora')
      if (writes) {
        if (!caller.proven) return refused('só quem prova quem é grava o próprio cartão: nada foi feito')
        if (!me) return refused('quem chama não é um usuário do tether: nada foi feito')
        if (user !== undefined && !sameId(user, me.identity.id)) return refused('cada um escreve só o seu cartão: nada foi feito')
        let value: unknown = set
        // Some clients send an object as its JSON text.
        if (typeof set === 'string') try { value = JSON.parse(set) } catch { return refused('set: esperava um objeto JSON') }
        const card = readCard(value)
        if (typeof card === 'string') return refused(`set: ${card}`)
        await store.set(me.seat, card)
      }
      const whose = user === undefined || writes ? me : users.byId(user)
      if (!whose) return refused(user === undefined ? 'quem chama não é um usuário do tether: diga de quem é o cartão em `user`' : `there is no user ${JSON.stringify(user.slice(0, 100))}`)
      const data = { user: cardUser(whose), card: briefCard(await store.get(whose.seat)) }
      return { text: JSON.stringify(data), data }
    },
  }))
  return own
}
