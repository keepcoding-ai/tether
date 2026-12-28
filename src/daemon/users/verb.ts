// `users list`: who is in the tether, in one shape, for an agent of a pane and for a being alike. The seat stays inside.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { DoorUsers, DoorVerbs } from '../door/types.ts'
import type { User } from './identity.ts'

const shown = ({ identity: { type, id, name }, owner }: User): Record<string, string> => ({ type, id, name, ...(owner !== undefined ? { owner } : {}) })
const line = ({ identity: { type, id, name }, owner }: User): string => `${type} ${id} ${JSON.stringify(name)}${owner !== undefined ? `, of ${owner}` : ''}`

export function registerUsersVerb(door: { verbs: Pick<DoorVerbs, 'register'> }, users: DoorUsers): IDisposable {
  return door.verbs.register({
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
      return { text: found.map(line).join('\n'), data: { users: found.map(shown) } }
    },
  })
}
