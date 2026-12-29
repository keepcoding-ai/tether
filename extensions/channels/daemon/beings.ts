// A being (an agent living outside the tether) in the channels. It has no slot: while it is registered it is always there,
// because what is delivered to it is kept for it until it comes back. Its name is what its last call said (the caller brings the
// record's), kept as a mark on the pane object of its id; the mark is also how its end is heard (`objects.onDidDrop`). Before
// its first call the name is the readable part of its id. What it reaches of the channels is taught here, and only here.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { BEING_ID_PREFIX, isBeingId } from '../../../src/daemon/beings/id.ts'
import type { Identity, User } from '../../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import { agentOwnerOf, isMember, type AgentId } from '../rules.ts'
import type { Channels } from './fanout.ts'
import type { ChannelStore } from './store.ts'

export { isBeingId }

export type BeingsApi = Pick<TetherDaemon, 'delivery'> & Partial<Pick<TetherDaemon, 'objects' | 'reach' | 'users'>>

/**
 * Key of the mark on the pane object of a being's id: `{ name? }`, the name absent until the being calls. It is in the channels' own
 * objects, apart from the mark the app draws by (for-agents `BeingMark`, same key).
 */
export const BEING_KEY = 'being'
interface BeingMark { name?: string }

/** Runs `fn` with the whole tether in sight: what a room shows of its members does not depend on who asks. */
export const outside = <T>(api: BeingsApi, fn: () => T): T => (api.reach ? api.reach.outside(fn) : fn())

/** The user in a seat (the person, a being, an agent's pane), whoever asks; undefined when nobody is there. */
export const userAt = (api: BeingsApi, seat: string): User | undefined => outside(api, () => api.users?.get(seat))

/** Who the user in a seat is. */
export const identityOf = (api: BeingsApi, seat: string): Identity | undefined => userAt(api, seat)?.identity

/** What is in a seat; with nobody there, the id says: a being is a soul, the rest agents. */
export const typeOf = (api: BeingsApi, seat: string): Identity['type'] => identityOf(api, seat)?.type ?? (isBeingId(seat) ? 'soul' : 'agent')

/** The seat of the user with this identity id, whatever its case and whoever asks: the caller of this checks what it may name. */
export const seatById = (api: BeingsApi, id: string): string | undefined => outside(api, () => api.users?.byId(id)?.seat)

export const beingIsThere = (api: BeingsApi, id: AgentId): boolean => isBeingId(id) && api.delivery.routeOf(id) !== 'wait'

/** The name the being's record gave at its last call; undefined before the first. */
export const knownBeingName = (api: BeingsApi, id: AgentId): string | undefined =>
  outside(api, () => api.objects?.get<BeingMark>('pane', id, BEING_KEY)?.name)

export const readableBeingId = (id: AgentId): string => id.slice(BEING_ID_PREFIX.length)

/** Keeps the being's mark. With no `name`, only makes sure there is one. True when the name is news. */
export async function markBeing(api: BeingsApi, id: AgentId, name?: string): Promise<boolean> {
  if (!api.objects) return false
  const had = outside(api, () => api.objects!.get<BeingMark>('pane', id, BEING_KEY))
  if (had !== undefined && (name === undefined || had.name === name)) return false
  await outside(api, () => api.objects!.set('pane', id, BEING_KEY, name === undefined ? {} : { name } satisfies BeingMark))
  return name !== undefined
}

const fold = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()

/** A registered being by its id, its name, or the readable part of its id. */
export function beingByRef(api: BeingsApi, ref: string): AgentId | undefined {
  if (beingIsThere(api, ref)) return ref
  const want = fold(ref)
  const named = outside(api, () => api.objects?.entries<BeingMark>('pane', BEING_KEY) ?? []).find(([id, m]) => m.name !== undefined && fold(m.name) === want && beingIsThere(api, id))
  if (named) return named[0]
  const id = BEING_ID_PREFIX + want.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return beingIsThere(api, id) ? id : undefined
}

/** Total reach: all the power of the person. */
export const hasPersonsPower = (api: BeingsApi, id: AgentId): boolean => isBeingId(id) && api.reach?.sees(id, { kind: 'person', id: 'person' }) === true

/**
 * Teaches the kind `channel`: with total reach, every channel there is; without, the ones the being is in or owns and the
 * channel of a desk it reaches. And the kind `user` (a seat): who is in a room with the being, which only says who the user is and
 * shows its card (src/daemon/users/users.ts), never its pane or desk. The record not open yet: none.
 */
export function teachChannels(api: BeingsApi, store: () => ChannelStore | undefined): IDisposable[] {
  if (!api.reach) return []
  return [api.reach.teach('channel', (being, id) => {
    const ch = store()?.get(id)
    if (!ch) return false
    return hasPersonsPower(api, being) || isMember(ch, being) || agentOwnerOf(ch) === being
      || (ch.desk !== undefined && api.reach!.sees(being, { kind: 'desk', id: ch.desk }))
  }), api.reach.teach('user', (being, seat) => store()?.channelsOf(being).some((ch) => Object.hasOwn(ch.members, seat)) ?? false)]
}

/** A being taken out of the registry leaves its channels, as an agent whose pane was closed. */
export function wireBeings(api: BeingsApi & Pick<TetherDaemon, 'log'>, ready: Promise<Channels>): IDisposable[] {
  if (!api.objects) return []
  return [api.objects.onDidDrop((e) => {
    if (e.kind !== 'pane' || !isBeingId(e.id)) return
    const name = (e.data[BEING_KEY] as BeingMark | undefined)?.name
    void ready.then((c) => c.forgotten(e.id, name)).catch((err: unknown) => api.log(`canais: ser removido ${e.id}: ${(err as Error).message}`))
  })]
}
