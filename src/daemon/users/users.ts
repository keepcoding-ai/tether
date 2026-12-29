// The users of the tether in one shape (identity.ts): the person, the registered beings and the agents of the panes. It keeps
// nothing: each answer is read, synchronously and from memory, from who already knows (the settings, the beings' registry, the
// slots), so a change of name holds from the next question on.
//
// In a being's call it shows the person, the being itself, what the being reaches (door/reach.ts) and who the kind `user` says it
// knows (an extension teaches it: the channels, who is in a room with it); the rest is not there.
import { userInfo } from 'node:os'
import { slotTitle } from '../../../app/shared/agent-info.ts'
import { agentName } from '../../core/agent-names.ts'
import { isBeingId } from '../beings/id.ts'
import type { Being, BeingRegistry } from '../beings/registry.ts'
import type { SlotPort } from '../door/port.ts'
import type { Reach } from '../door/reach.ts'
import type { DoorUsers } from '../door/types.ts'
import type { SlotState } from '../protocol.ts'
import { PERSON_SEAT, sameId, type Identity, type User } from './identity.ts'

export interface UsersDeps {
  reach: Reach
  /** The name the person chose, as it is now; undefined when she chose none. */
  personName(): string | undefined
  beings(): Pick<BeingRegistry, 'get' | 'list'> | undefined
  /** Whether the being's client is connected now. */
  beingOnline(id: string): boolean
  slots(): Pick<SlotPort, 'stateOf' | 'list'> | undefined
  /** The seat of the live owner a pane was given to. */
  paneOwnerOf(slotId: string): string | undefined
}

/** Ids no user declares: the tether's own name and the seat of the person. */
const RESERVED_IDS: readonly string[] = ['tether', PERSON_SEAT]

/** A being that says nothing of itself is a soul; only who declares `agent` is one. */
const ofBeing = (b: Being): Identity => b.identity ?? { type: 'soul', id: b.id, name: b.name }
const ofPane = (s: SlotState): Identity => ({ type: 'agent', id: s.slotId, name: agentName(s.slotId, slotTitle(s)) })

export class Users implements DoorUsers {
  private readonly deps: UsersDeps
  private readonly account = userInfo().username

  constructor(deps: UsersDeps) { this.deps = deps }

  get(seat: string): User | undefined {
    const identity = this.sees(seat) ? this.identityOf(seat) : undefined
    return identity && this.userOf(seat, identity)
  }

  byId(id: string): User | undefined {
    for (const seat of this.seatsOf(id)) { const user = this.get(seat); if (user) return user }
    return undefined
  }

  list(): User[] {
    const all: [seat: string, identity: Identity][] = [
      [PERSON_SEAT, this.person()],
      ...(this.deps.beings()?.list() ?? []).map((b): [string, Identity] => [b.id, ofBeing(b)]),
      ...(this.deps.slots()?.list() ?? []).filter((s) => s.kind !== 'shell').map((s): [string, Identity] => [s.slotId, ofPane(s)]),
    ]
    return all.filter(([seat]) => this.sees(seat)).map(([seat, identity]) => this.userOf(seat, identity))
  }

  online(seat: string): boolean | undefined {
    return isBeingId(seat) && this.get(seat) ? this.deps.beingOnline(seat) : undefined
  }

  /**
   * Whether the user of `seat` may not declare this id, whoever asks: it is reserved, it is another being's id in the registry
   * (even while that being goes by another one), or it is the id of another user.
   */
  taken(id: string, seat: string): boolean {
    return RESERVED_IDS.some((reserved) => sameId(id, reserved))
      || (this.deps.beings()?.list() ?? []).some((b) => b.id !== seat && sameId(id, b.id))
      || this.seatsOf(id).some((s) => s !== seat)
  }

  private person(): Identity {
    return { type: 'human', id: this.account, name: this.deps.personName() ?? this.account }
  }

  private identityOf(seat: string): Identity | undefined {
    if (seat === PERSON_SEAT) return this.person()
    if (isBeingId(seat)) { const being = this.deps.beings()?.get(seat); return being && ofBeing(being) }
    const state = this.deps.slots()?.stateOf(seat)
    return state && state.kind !== 'shell' ? ofPane(state) : undefined
  }

  private userOf(seat: string, identity: Identity): User {
    const owner = identity.type === 'agent' ? this.ownerOf(seat) : undefined
    return { identity, seat, ...(owner !== undefined ? { owner } : {}) }
  }

  /**
   * The identity id of whom an agent belongs to: the live owner its pane was given to, else the person. One step only, never the
   * owner's own owner. Undefined for a caller that does not see that owner.
   */
  private ownerOf(seat: string): string | undefined {
    const given = isBeingId(seat) ? undefined : this.deps.reach.outside(() => this.deps.paneOwnerOf(seat))
    const owner = given === undefined || given === seat ? undefined : this.identityOf(given)
    if (!owner) return this.account
    return this.sees(given!) ? owner.id : undefined
  }

  /** The seats whose user has this id. A pane is looked up by its id, never searched for. */
  private seatsOf(id: string): string[] {
    const panes = [...new Set([id, id.toLowerCase()])].filter((slotId) => !isBeingId(slotId) && slotId !== PERSON_SEAT && this.identityOf(slotId))
    return [
      ...(sameId(id, this.account) ? [PERSON_SEAT] : []),
      ...(this.deps.beings()?.list() ?? []).filter((b) => sameId(id, ofBeing(b).id)).map((b) => b.id),
      ...panes,
    ]
  }

  private sees(seat: string): boolean {
    const { reach } = this.deps
    const being = reach.current()
    if (being === undefined || seat === PERSON_SEAT || seat === being) return true
    // Of the other beings, only one with the person's power knows (as `being.list`), or one that shares something with them.
    return reach.sees(being, isBeingId(seat) ? { kind: 'person', id: 'person' } : { kind: 'pane', id: seat }) || reach.sees(being, { kind: 'user', id: seat })
  }
}
