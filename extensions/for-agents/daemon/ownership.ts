// The ownership data of tether for agents in the daemon: reads the desk and pane objects of this extension's space
// (door `objects`) into the facts `effective()` takes, and writes the gestures (give, revoke, take, give back, pause in the
// three scopes, the forgotten owner's mark, the last act). It holds no rule of its own: who commands what is rules.ts; who
// may give or revoke is `mayGiveOrRevoke`; a desk that takes no owner is `deskAcceptsOwner`. Every write is one key of one
// object, so the reconciler (reconcile.ts) learns of it from `objects.onDidChange` like it learns of the app's writes.
//
// A being the person let reach every desk commands every pane without owning it: `commandsAll` asks it of the door's reach, and
// `effectiveFor`, `commandsDesk` and `mayGive` are where it counts. What is about the owner (the hold, the route, the notices)
// reads `effectiveOf`, which knows owners only.
//
// Who may use the hand and the inventory is asked here and nowhere else: `handRefusal` and `inventoryRefusal`, for the verbs and for
// the app's gestures alike. The person's power: everything. An isolated being, and a pane that comes from one: only what is its own
// (`isOwn`), undoing only what it did itself, and never a limit on itself. Any other agent: nothing.
//
// `asPerson` is the one question "does this one have the person's power?": the person, a being of total reach, and a pane that comes
// from one (`powerOf`). The hand, the inventory and the giving of desks ask it here; no verb has a rule of its own. Only authorship
// differs: `by` stays the being, or the pane with its being beside it.
// A gesture may also have an author and a power that are not the same one (`power`): an agent's, by a command of the person's app.
import { isBeingId } from '../../../src/daemon/beings/id.ts'
import type { DoorDesks, DoorObjects, DoorReach, DoorSlots } from '../../../src/daemon/ext-api.ts'
import { lineAuthor, withDeskItem, withPaneItem, type LineAuthor } from '../inventory-lines.ts'
import type { HandGesture } from '../sleep-names.ts'
import {
  OBJECT_KEYS, agentDeskOf, deskAcceptsOwner, effective, mayGiveOrRevoke,
  capabilityOn, type CapabilityId, type DeskFacts, type Effective, type Frozen, type Hand, type Inventory, type LastAct, type OwnerId, type Ownership, type PaneFacts,
} from '../rules.ts'

/** Who makes a gesture: the person (a menu of the app, a command) or an agent (its slotId, through a verb). */
export type Who = 'user' | OwnerId

/** The door's reach as the store asks it. `actingBeing`: the being with whose power a pane acts now, outside the versioned API. */
type StoreReach = Pick<DoorReach, 'sees'> & Partial<Pick<DoorReach, 'current' | 'outside'>> & { actingBeing?(slotId: string): { id: string; name: string } | undefined }

/** Why a gesture was refused. The verbs map these to their own error table. */
export type OwnershipRefusalCode = 'not-owner' | 'not-given' | 'system-desk' | 'unknown-desk' | 'one-agent-desk' | 'self' | 'not-governed' | 'not-reached' | 'with-user' | 'own-limit'

export class OwnershipRefusal extends Error {
  readonly code: OwnershipRefusalCode
  constructor(code: OwnershipRefusalCode, message: string) {
    super(message)
    this.code = code
  }
}

/** Where a hand is put: one pane, or a desk (it then counts for every pane the desk commands, rules.ts). */
export type HandTarget = { pane: string } | { desk: string }

/** What a gesture on the hand, or a write of the inventory, is about. `all`: the agent of that pane (or that being), in everything it commands. */
export interface ActTarget { kind: 'pane' | 'desk'; id: string; all?: boolean | undefined }

const HAND_IS_HERS = 'só a pessoa, ou um ser com o alcance dela, muda com quem a guia está'
const INVENTORY_IS_HERS = 'só a pessoa, ou um ser com o alcance dela, muda o que um agente pode'

/**
 * Whether the person's typing into a pane takes it: a pane an owner commands from outside (given, or inherited from the
 * desk) with the hand still with that owner. The agent's own pane ("de si") is where the person talks to that agent, so
 * typing there does not take it; the tether's own typing into it still waits for her through the gate and the delivery.
 */
export function takesByTyping(eff: Effective): boolean {
  return eff.commander !== undefined && eff.hand === 'owner' && eff.via !== 'self'
}

const isRecord =(v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const LOG_LINE_MAX = 300

/** A log line with no line break or control character (a forged second line is one line again), at most `LOG_LINE_MAX` long. */
export function tameLogLine(line: string): string {
  const flat = line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?') /*  */
  return flat.length > LOG_LINE_MAX ? `${flat.slice(0, LOG_LINE_MAX)}...` : flat
}

/** Whether `slotId` is the live (not forgotten) owner of the desk: the one rule `agents open` and the pipe's `create { desk }` share. */
export function ownsDesk(store: Pick<OwnershipStore, 'ownedDesks'>, slotId: string, deskId: string): boolean {
  return store.ownedDesks().some(([id, o]) => id === deskId && o.owner === slotId && !o.ended)
}

/** What the store holds under 'owner', when it has the shape; anything else reads as no owner (the app writes the same file). */
function asOwnership(v: unknown): Ownership | undefined {
  if (!isRecord(v) || typeof v.owner !== 'string' || !v.owner) return undefined
  return v as unknown as Ownership
}

function asHand(v: unknown): Hand | undefined {
  if (!isRecord(v) || v.with !== 'user' || (v.why !== 'taken' && v.why !== 'paused')) return undefined
  return v as unknown as Hand
}

function asInventory(v: unknown): Inventory | undefined {
  return isRecord(v) ? v as Inventory : undefined
}

export class OwnershipStore {
  private readonly objects: DoorObjects
  private readonly desks: DoorDesks
  private readonly now: () => string
  /** The owners paused everywhere ('frozen' on their own pane). Kept from the change events; `refreshFrozen` rebuilds it. */
  private readonly frozenSet = new Set<OwnerId>()

  private readonly log: (msg: string) => void
  private readonly reach: StoreReach | undefined
  /** The keys (`kind:id:key`) this store is writing now, and for whom: the change event of an 'owner' among them is its own, already logged. */
  private readonly ownWrites = new Map<string, string>()

  constructor(objects: DoorObjects, desks: DoorDesks, now: () => string = () => new Date().toISOString(), log: (msg: string) => void = () => {}, reach?: StoreReach) {
    this.reach = reach
    this.objects = objects
    this.desks = desks
    this.now = now
    this.log = log
  }

  // ---- the trace of ownership in the log -------------------------------------------------------
  // One line per give or revoke: the verb, the target (desk or pane), the relation (self or agent), who did it and by which way.
  // Only ids and fixed words, never a user's text.

  private traceOwner(verb: 'deu' | 'tirou', kind: 'desk' | 'pane', id: string, owner: OwnerId | undefined, by: string, via: string): void {
    const target = `${kind === 'desk' ? 'a mesa' : 'a guia'} ${id}`
    const being = this.powerOf(by)?.id
    if (being !== undefined) by = `${being} na guia ${by}`
    const rel = owner === undefined ? '' : ` (relação ${owner === id ? 'self' : 'agente'}, por ${by}, via ${via})`
    const who = owner === undefined ? ` (por ${by}, via ${via})` : rel
    this.say(`posse: ${verb} ${target}${verb === 'deu' ? ` a ${owner}` : owner === undefined ? '' : ` de ${owner}`}${who}`)
  }

  /**
   * The one way a line leaves this store for the log. Some fields come from the object store, which any pipe client writes (an
   * `owner` or `givenBy` with a line break would forge a line the log's readers, agents included, take for the daemon's): control
   * characters and line separators become `?`, and the line is capped.
   */
  private say(line: string): void { this.log(tameLogLine(line)) }

  /** A gesture on the hand that an agent made (`via`: the way it asked): some leave nothing in the store that could name it. */
  traceGesture(gesture: string, kind: 'desk' | 'pane', id: string, by: OwnerId, via: string): void {
    const being = this.powerOf(by)?.id
    this.say(`posse: ${gesture} em ${kind === 'desk' ? 'a mesa' : 'a guia'} ${id} (por ${being === undefined ? by : `${being} na guia ${by}`}, via ${via})`)
  }

  /** `by` of a gesture of this store: the person's gesture, or an agent's verb. */
  private route(by: Who): string { return by === 'user' ? 'gesto' : 'verbo' }

  /** Who is writing this key of the object (by default its owner), asked from inside its change event; undefined when the write is not this store's, or is the person's hand. */
  authorOf(kind: 'desk' | 'pane', id: string, key: string = OBJECT_KEYS.owner): string | undefined { return this.ownWrites.get(`${kind}:${id}:${key}`) }

  private async writeAs(kind: 'desk' | 'pane', id: string, key: string, value: unknown, by: string | undefined): Promise<void> {
    const write = `${kind}:${id}:${key}`
    if (by !== undefined) this.ownWrites.set(write, by)
    try { await this.objects.set(kind, id, key, value) } finally { if (by !== undefined) this.ownWrites.delete(write) }
  }

  private writeOwner(kind: 'desk' | 'pane', id: string, value: Ownership | undefined, by: string): Promise<void> {
    return this.writeAs(kind, id, OBJECT_KEYS.owner, value, by)
  }

  /** The door's change event: an 'owner' written by someone else (the app's gesture) leaves its line; this store's writes do not. */
  ownerChanged(e: { kind: 'desk' | 'pane'; id: string; key: string; value: unknown }): void {
    if (e.key !== OBJECT_KEYS.owner || this.ownWrites.has(`${e.kind}:${e.id}:${e.key}`)) return
    const o = asOwnership(e.value)
    if (o) this.traceOwner('deu', e.kind, e.id, o.owner, String(o.givenBy ?? 'user'), 'gesto do app')
    else this.traceOwner('tirou', e.kind, e.id, undefined, 'a pessoa', 'gesto do app')
  }

  /** The door's drop event: a pane (or desk) that vanished with an owner of its own loses it; says why. */
  ownerDropped(e: { kind: 'desk' | 'pane'; id: string; data: Record<string, unknown> }): void {
    const o = asOwnership(e.data[OBJECT_KEYS.owner])
    if (!o) return
    this.traceOwner('tirou', e.kind, e.id, o.owner, e.kind === 'pane' ? 'o slot esquecido' : 'a mesa fora do mapa', e.kind === 'pane' ? 'esquecimento do slot' : 'mapa de mesas')
  }

  // ---- reads ------------------------------------------------------------------------------------

  paneFacts(paneId: string): PaneFacts {
    return {
      id: paneId,
      owner: asOwnership(this.objects.get('pane', paneId, OBJECT_KEYS.owner)),
      hand: asHand(this.objects.get('pane', paneId, OBJECT_KEYS.hand)),
    }
  }

  deskFacts(deskId: string): DeskFacts {
    return {
      id: deskId,
      owner: asOwnership(this.objects.get('desk', deskId, OBJECT_KEYS.owner)),
      hand: asHand(this.objects.get('desk', deskId, OBJECT_KEYS.hand)),
    }
  }

  /** The facts of the desk the pane sits in now (desk map), undefined in the drawer or with no map. */
  deskOfPane(paneId: string): DeskFacts | undefined {
    const desk = this.desks.deskOf(paneId)
    return desk ? this.deskFacts(desk.id) : undefined
  }

  frozen(): ReadonlySet<OwnerId> { return this.frozenSet }

  /** Rebuilds the frozen owners from the store (start, and after a change of a 'frozen' key). */
  refreshFrozen(): void {
    this.frozenSet.clear()
    for (const [id, v] of this.objects.entries<Frozen>('pane', OBJECT_KEYS.frozen)) if (isRecord(v)) this.frozenSet.add(id)
  }

  /** The effective ownership of a pane now: the pane's data, the desk it sits in, the frozen owners. */
  effectiveOf(paneId: string): Effective {
    return effective(this.paneFacts(paneId), this.deskOfPane(paneId), this.frozenSet)
  }

  /** The being of total reach with whose power this pane acts; undefined for a pane with only its own, for a being and for the person. */
  powerOf(who: Who): { id: string; name: string } | undefined {
    return who === 'user' || isBeingId(who) ? undefined : this.reach?.actingBeing?.(who)
  }

  /** This store as a caller that did not prove itself is answered from: no pane has more than its own. */
  unproven(): OwnershipStore { return Object.create(this, { powerOf: { value: () => undefined } }) as OwnershipStore }

  /** The being whose reach answers for `who`: itself, or the one its pane acts with the power of. */
  private beingOf(who: OwnerId): string | undefined { return isBeingId(who) ? who : this.powerOf(who)?.id }

  private reaches(who: OwnerId, kind: string, id: string): boolean {
    const being = this.beingOf(who)
    return being !== undefined && this.reach?.sees(being, { kind, id }) === true
  }

  /** Whether `who` has all the power of the person: she, a being of total reach, or a pane that comes from one. Asked of the reach anew each time. */
  asPerson(who: Who): boolean { return who === 'user' || this.reaches(who, 'person', 'person') }

  /** The person let this being (or the one this pane comes from) reach every desk: it commands what others own, and what nobody does. Asked anew each time. */
  commandsAll(who: OwnerId): boolean {
    return this.reaches(who, 'desks', 'all')
  }

  /**
   * The ownership of a pane as `who` acts on it: `effectiveOf`, but with a being that reaches every desk as the commander of any
   * pane that exists. The hand stays as it is: with the person on what she took or paused, and everywhere for a being she paused.
   * For one with the person's power the hand is never in the way.
   */
  effectiveFor(who: OwnerId, paneId: string): Effective {
    const { handWhy, ...eff }: Effective = this.effectiveFrom(who, paneId)
    if (eff.commander === who && this.asPerson(who)) return { ...eff, hand: 'owner' }
    return handWhy ? { ...eff, handWhy } : eff
  }

  private effectiveFrom(who: OwnerId, paneId: string): Effective {
    const eff = this.effectiveOf(paneId)
    if (eff.commander === who || !this.commandsAll(who) || !this.reaches(who, 'pane', paneId)) return eff
    const { viewer: _, ...rest } = eff
    // On a pane somebody owns the hand is already told by `effectiveOf`.
    const hand = eff.commander === undefined ? this.paneFacts(paneId).hand ?? this.deskOfPane(paneId)?.hand : undefined
    const why = eff.handWhy ?? hand?.why ?? (this.frozenSet.has(who) ? 'paused' : undefined)
    return { ...rest, commander: who, ...(why ? { hand: 'user', handWhy: why } : { hand: 'owner' }) }
  }

  /** The being kept beside the pane that acted with its power. */
  private beside(by: Who): { being?: OwnerId } { const being = this.powerOf(by)?.id; return being === undefined ? {} : { being } }

  /** The signature of an agent's act on a hand or a line; nothing for the person's. */
  private signed(author: OwnerId | undefined): Partial<LineAuthor> { return author === undefined ? {} : { author, ...this.beside(author) } }

  // ---- who may use the hand and the inventory -----------------------------------------------------

  /** Runs `fn` with the whole tether in sight: a rule that asks what is NOT the caller's must see it. */
  private whole<T>(fn: () => T): T { return this.reach?.outside ? this.reach.outside(fn) : fn() }

  /** How far `who` goes: over everything, over what is its own, or not at all. The call of a pane that comes from an isolated being runs in the sight of that being. */
  private rangeOf(who: Who): 'all' | 'own' | 'none' {
    if (this.asPerson(who)) return 'all'
    return isBeingId(who) || this.reach?.current?.() !== undefined ? 'own' : 'none'
  }

  private liveOwnerOf(deskId: string): OwnerId | undefined { const o = this.deskOwnership(deskId); return o && !o.ended ? o.owner : undefined }

  /** Whether the pane or the desk is `who`'s own: it owns the desk, or commands the pane. The hand does not count. */
  private isOwn(who: Who, kind: ActTarget['kind'], id: string): boolean {
    const deskId = kind === 'desk' ? id : this.desks.deskOf(id)?.id
    return (deskId !== undefined && this.liveOwnerOf(deskId) === who) || (kind === 'pane' && this.effectiveOf(id).commander === who)
  }

  private frozenOf(owner: OwnerId | undefined): Frozen | undefined {
    const v = owner === undefined ? undefined : this.objects.get<Frozen>('pane', owner, OBJECT_KEYS.frozen)
    return isRecord(v) ? v : undefined
  }

  /** What keeps the owner from acting there now, the nearest first (the order of `effective`); undefined: the hand is with it. */
  private holdOf({ kind, id, all }: ActTarget): Hand | Frozen | undefined {
    if (all) return this.frozenOf(id)
    if (kind === 'desk') return this.deskFacts(id).hand ?? this.frozenOf(this.liveOwnerOf(id))
    const { via, commander } = this.effectiveOf(id)
    return this.paneFacts(id).hand ?? (via === 'desk' ? this.deskOfPane(id)?.hand : undefined) ?? this.frozenOf(commander)
  }

  /** The mark a gesture of giving back takes away; undefined: there is none, and nothing to undo. */
  handOn({ kind, id, all }: ActTarget): Hand | Frozen | undefined {
    return this.whole(() => (all ? this.frozenOf(id) : (kind === 'desk' ? this.deskFacts(id) : this.paneFacts(id)).hand))
  }

  /** Who has the hand there now, as `agents hand` tells it. */
  handOf(t: ActTarget): 'owner' | 'taken' | 'paused' {
    const hold = this.whole(() => this.holdOf(t))
    return hold === undefined ? 'owner' : 'why' in hold ? hold.why : 'paused'
  }

  /** The panes whose hand goes back to the owner once that mark is gone. */
  panesUnder({ kind, id, all }: ActTarget): string[] {
    if (kind === 'pane' && !all) return [id]
    return this.whole(() => {
      const panes = all ? [...this.panesOf(id)] : (this.desks.map()?.desks.find((d) => d.id === id)?.panes ?? []).map((p) => p.id)
      return panes.filter((p) => { const { commander, via } = this.effectiveOf(p); return !this.paneFacts(p).hand && (all ? commander === id && via !== 'self' : via === 'desk') })
    })
  }

  /** Whether the person is typing in one of these panes now. */
  typingIn(panes: readonly string[], slots: Pick<DoorSlots, 'get' | 'userFree'>): boolean {
    return this.whole(() => panes.some((p) => slots.get(p) !== undefined && !slots.userFree(p)))
  }

  /** Whether the person used one of the panes after an agent stopped its owner there: it is hers from then on, and not that agent's to undo. */
  usedSinceHeld(t: ActTarget, slots: Pick<DoorSlots, 'userTypedAt'>): boolean {
    return this.whole(() => {
      const since = Date.parse(this.holdOf(t)?.since ?? '')
      return this.panesUnder(t).some((p) => (slots.userTypedAt(p) ?? 0) >= since)
    })
  }

  /**
   * Why `who` may not make a gesture on the hand; undefined: it may. `not-reached`: the target is not its own, to be answered as one
   * that does not exist. An isolated one never undoes, nor signs over, what another did; and it stops an agent everywhere only when
   * all that agent commands is its own.
   */
  handRefusal(who: Who, gesture: HandGesture, t: ActTarget): OwnershipRefusal | undefined {
    const range = this.rangeOf(who)
    if (range === 'all') return undefined
    if (range === 'none') return new OwnershipRefusal('not-owner', HAND_IS_HERS)
    return this.whole(() => {
      if (!this.isOwn(who, t.kind, t.id)) return new OwnershipRefusal('not-reached', HAND_IS_HERS)
      const hold = this.holdOf(t)
      if (hold && hold.author !== who) return new OwnershipRefusal('with-user', 'não foi você que tomou ou pausou aqui: só quem o fez, ou a pessoa, desfaz')
      if (t.all && gesture === 'pause' && (this.ownedDesks().some(([, o]) => o.owner === t.id && !o.ended) || ![...this.panesOf(t.id)].every((p) => this.isOwn(who, 'pane', p)))) {
        return new OwnershipRefusal('not-owner', 'esse agente comanda também o que não é seu: pausá-lo em tudo é da pessoa')
      }
      return undefined
    })
  }

  /**
   * Why `who` may not write these lines of an inventory; undefined: it may. A desk's lines limit its owner, and a pane's whoever
   * commands it: an isolated one writes only where that is another, and only over lines it set.
   */
  inventoryRefusal(who: Who, t: ActTarget, caps: readonly CapabilityId[]): OwnershipRefusal | undefined {
    const range = this.rangeOf(who)
    if (range === 'all') return undefined
    if (range === 'none') return new OwnershipRefusal('not-owner', INVENTORY_IS_HERS)
    return this.whole(() => {
      if (!this.isOwn(who, t.kind, t.id)) return new OwnershipRefusal('not-reached', INVENTORY_IS_HERS)
      const limited = t.kind === 'desk' ? who : this.effectiveOf(t.id).commander
      if (limited === undefined || limited === who) return new OwnershipRefusal('own-limit', 'estas linhas dizem o que você pode, e não outro agente: só a pessoa as muda')
      const stored = this.storedInventory(t)
      const hers = caps.find((c) => stored?.[c] !== undefined && lineAuthor(stored, c) !== who)
      return hers === undefined ? undefined : new OwnershipRefusal('not-owner', `${hers}: não foi você que pôs esta linha: só quem a pôs, ou a pessoa, a muda`)
    })
  }

  /** Why `who` may not change the mode of the agent of this pane: the mode is what that agent may do with no one asked, and nobody but the person's power sets its own. */
  modeRefusal(who: Who, paneId: string): OwnershipRefusal | undefined {
    if (paneId !== who || this.asPerson(who)) return undefined
    return new OwnershipRefusal('own-limit', 'o modo diz o que você pode, e não outro agente: só a pessoa o muda')
  }

  /**
   * Why `who` may not give this pane to itself: a pane with an owner of its own does not follow the desk (`capabilityOn`), so a
   * line the desk has off would come on for the very one that gives. What stays off, or is on by a line of the pane, is no obstacle.
   */
  private selfGiftRefusal(who: Who, paneId: string, to: OwnerId): OwnershipRefusal | undefined {
    if (to !== who || this.asPerson(who)) return undefined
    const { desk, pane } = this.whole(() => this.inventoryOf(paneId))
    const freed = Object.keys(desk ?? {}).filter((c) => !capabilityOn(c, desk, pane, 'desk') && capabilityOn(c, desk, pane, 'pane'))
    if (freed.length === 0) return undefined
    return new OwnershipRefusal('own-limit', `a mesa desta guia limita o que você pode (${freed.join(', ')}), e dada a você ela deixaria de seguir a mesa: só a pessoa a dá a você`)
  }

  private storedInventory({ kind, id }: ActTarget): Inventory | undefined { return asInventory(this.objects.get(kind, id, OBJECT_KEYS.inventory)) }

  /**
   * Writes lines of the inventory of a desk or a pane, all of them or none: true on, false off, null as it is born (on a pane, as
   * its desk). An isolated one turns a line on by taking its own away: an explicit "on" would outlive the pane's owner and win over
   * what the desk says for whoever commands it next, itself included.
   */
  async setInventory(t: ActTarget, lines: Readonly<Record<CapabilityId, boolean | null>>, by: OwnerId): Promise<void> {
    const why = this.inventoryRefusal(by, t, Object.keys(lines))
    if (why) throw why
    const says = this.asPerson(by)
    const author: LineAuthor = { author: by, ...this.beside(by) }
    let inv = this.storedInventory(t)
    for (const [cap, v] of Object.entries(lines)) {
      inv = t.kind === 'desk' ? withDeskItem(inv, cap, v !== false, author) : withPaneItem(inv, cap, v === false ? 'off' : v && says ? 'on' : 'desk', author)
    }
    await this.objects.set(t.kind, t.id, OBJECT_KEYS.inventory, inv)
    this.traceGesture(`inventário ${JSON.stringify(lines)}`, t.kind, t.id, by, 'verbo')
  }

  /** Whether `who` rules the desk: its live owner, or a being that reaches every desk. */
  commandsDesk(who: OwnerId, deskId: string): boolean {
    return ownsDesk(this, who, deskId) || (this.commandsAll(who) && this.reaches(who, 'desk', deskId))
  }

  /** Whether `who` gives and revokes the pane (rules.ts `mayGiveOrRevoke`), or reaches every desk. */
  mayGive(who: Who, paneId: string): boolean {
    return mayGiveOrRevoke(who, this.deskOfPane(paneId)) || (who !== 'user' && this.commandsAll(who) && this.reaches(who, 'pane', paneId))
  }

  /** The two inventories a pane's capability is read from (rules.ts `capabilityOn`). */
  inventoryOf(paneId: string): { desk?: Inventory; pane?: Inventory } {
    const desk = this.desks.deskOf(paneId)
    const deskInv = desk ? asInventory(this.objects.get('desk', desk.id, OBJECT_KEYS.inventory)) : undefined
    const paneInv = asInventory(this.objects.get('pane', paneId, OBJECT_KEYS.inventory))
    return { ...(deskInv ? { desk: deskInv } : {}), ...(paneInv ? { pane: paneInv } : {}) }
  }

  /** Every pane (by id) with an 'owner' of its own, and every desk with one: what the start pass and a forgotten owner walk. */
  ownedPanes(): [string, Ownership][] { return this.owned('pane') }
  ownedDesks(): [string, Ownership][] { return this.owned('desk') }

  private owned(kind: 'pane' | 'desk'): [string, Ownership][] {
    const out: [string, Ownership][] = []
    for (const [id, v] of this.objects.entries<unknown>(kind, OBJECT_KEYS.owner)) {
      const o = asOwnership(v)
      if (o) out.push([id, o])
    }
    return out
  }

  /**
   * The panes `owner` may command, whatever the hand: the panes given to it (its own pane included, when it is "de si"),
   * and the panes of the desks it owns. A superset is fine: the reconciler applies each one through `effective()`.
   */
  panesOf(owner: OwnerId): Set<string> {
    const out = new Set<string>([owner])
    for (const [id, o] of this.ownedPanes()) if (o.owner === owner) out.add(id)
    const map = this.desks.map()
    for (const [deskId, o] of this.ownedDesks()) {
      if (o.owner !== owner) continue
      for (const p of map?.desks.find((d) => d.id === deskId)?.panes ?? []) out.add(p.id)
    }
    return out
  }

  // ---- gestures ---------------------------------------------------------------------------------

  /**
   * Gives a desk. The person gives (or passes: a desk that has an owner changes owner and keeps its inventory and its hand)
   * any desk but a system one, and so does a being with her power. An agent gives only a new agent desk (marked agent, with no owner yet: what `agents give-desk`
   * creates) and only to an agent it governs, never to itself (`refuseAgentGift`); `givenBy` then names it. With no desk map
   * the desk cannot be checked. `by` signs it; `power` is who it is allowed as.
   */
  async giveDesk(deskId: string, owner: OwnerId, by: Who = 'user', power: Who = by): Promise<Ownership> {
    if (!this.asPerson(power)) {
      const desk = this.desks.map()?.desks.find((d) => d.id === deskId)
      if (desk && desk.agent !== true) throw new OwnershipRefusal('not-owner', 'uma mesa comum só a pessoa dá; um agente dá só uma mesa de agente nova')
      if (desk && this.deskOwnership(deskId)) throw new OwnershipRefusal('not-owner', `a mesa ${desk.name} já tem dono: um agente só dá uma mesa de agente nova`)
      this.refuseAgentGift(power, owner)
    }
    this.deskThatAccepts(deskId, owner)
    const value: Ownership = { owner, since: this.now(), givenBy: by, ...this.beside(by) }
    await this.writeOwner('desk', deskId, value, by)
    this.traceOwner('deu', 'desk', deskId, owner, by, this.route(power))
    return value
  }

  /**
   * A desk just made for a being, which is born its owner: nobody gives it (`givenBy` is the being itself). Only a new agent
   * desk: one that has an owner, or is not marked agent, is refused.
   */
  async bornDesk(deskId: string, being: OwnerId): Promise<Ownership> {
    this.deskThatAccepts(deskId, being)
    if (this.desks.map()?.desks.find((d) => d.id === deskId)?.agent !== true || this.deskOwnership(deskId)) throw new OwnershipRefusal('not-owner', `a mesa ${deskId} não é uma mesa nova`)
    const value: Ownership = { owner: being, since: this.now(), givenBy: being }
    await this.writeOwner('desk', deskId, value, being)
    this.traceOwner('deu', 'desk', deskId, being, being, this.route(being))
    return value
  }

  /**
   * A pane a being opened in a desk that is not its own: it is born its owner, as nobody else would tell it what happens there.
   * In a desk of its own the pane needs nothing: the desk's owner commands it.
   */
  async bornPane(paneId: string, deskId: string, being: OwnerId): Promise<void> {
    if (ownsDesk(this, being, deskId)) return
    await this.writeOwner('pane', paneId, { owner: being, since: this.now(), givenBy: being }, being)
    this.traceOwner('deu', 'pane', paneId, being, being, this.route(being))
  }

  /**
   * Agent `by` giving an agent desk to `to`: refused to itself (`self`) and to an agent whose own pane it does not command now
   * (`not-governed`; governing is `effective()` on that pane, so it does not pass down a chain). `nameOf` names them in the text.
   * One with the person's power gives to anyone.
   */
  refuseAgentGift(by: OwnerId, to: OwnerId, nameOf: (id: OwnerId) => string = (id) => id): void {
    if (this.asPerson(by)) return
    if (to === by) throw new OwnershipRefusal('self', 'um agente não dá uma mesa de agente a si mesmo: quem dá uma mesa a você é a pessoa')
    if (this.effectiveFor(by, to).commander !== by) {
      throw new OwnershipRefusal('not-governed', `você não governa ${nameOf(to)}: só se dá uma mesa de agente a um agente que você comanda (a guia dele numa mesa sua, ou dada a você); governar não passa adiante`)
    }
  }

  /** The agent desk `owner` owns now (a live owner), with its name: an agent has at most one. */
  agentDeskOf(owner: OwnerId): { id: string; name: string } | undefined {
    const desks = this.desks.map()?.desks ?? []
    const id = agentDeskOf(desks, (d) => asOwnership(this.objects.get('desk', d, OBJECT_KEYS.owner)), owner)
    const desk = id === undefined ? undefined : desks.find((d) => d.id === id)
    return desk ? { id: desk.id, name: desk.name } : undefined
  }

  /** The desk of the map that takes `owner`; refuses a desk that is gone, a system desk and a second agent desk for one agent (a being owns any number). */
  private deskThatAccepts(deskId: string, owner: OwnerId): void {
    const desks = this.desks.map()?.desks ?? []
    const desk = desks.find((d) => d.id === deskId)
    if (!desk) throw new OwnershipRefusal('unknown-desk', `a mesa ${deskId} não existe`)
    if (!deskAcceptsOwner(desk.kind)) throw new OwnershipRefusal('system-desk', `a mesa ${desk.name} é de sistema: não recebe dono`)
    const held = desk.agent === true && !isBeingId(owner) ? this.agentDeskOf(owner) : undefined
    if (held !== undefined && held.id !== deskId) {
      throw new OwnershipRefusal('one-agent-desk', `esse agente já tem a mesa de agente ${held.name}: uma por agente`)
    }
  }

  /**
   * The door for another extension that is the desk's keeper while it holds it (the efforts: the owner of an effort owns its
   * desk). A real ownership like the person's, with `givenBy` naming the keeper (never `'user'`). The verbs' rule that only the
   * person gives a desk is untouched: it is about an agent's request, this is the extension's own act. `previous` is what the
   * desk had before.
   */
  async giveDeskFor(deskId: string, owner: OwnerId, givenBy: string): Promise<{ value: Ownership; previous?: Ownership }> {
    if (!givenBy || givenBy === 'user') throw new OwnershipRefusal('not-owner', 'quem dá a mesa por uma extensão se identifica (não é a pessoa)')
    await Promise.all([this.objects.ready, this.desks.ready])
    this.deskThatAccepts(deskId, owner)
    const previous = asOwnership(this.objects.get('desk', deskId, OBJECT_KEYS.owner))
    const value: Ownership = { owner, since: this.now(), givenBy }
    await this.writeOwner('desk', deskId, value, givenBy)
    this.traceOwner('deu', 'desk', deskId, owner, givenBy, 'extensão')
    return { value, ...(previous ? { previous } : {}) }
  }

  /** Takes a desk back from the keeper that gave it, and only from it: false (nothing done) when the desk is another's now. */
  async revokeDeskFor(deskId: string, givenBy: string): Promise<boolean> {
    await this.objects.ready
    const was = asOwnership(this.objects.get('desk', deskId, OBJECT_KEYS.owner))
    if (!was || was.givenBy !== givenBy) return false
    await this.writeOwner('desk', deskId, undefined, givenBy)
    this.traceOwner('tirou', 'desk', deskId, was.owner, givenBy, 'extensão')
    return true
  }

  /** What a desk's owner is now, as stored (a forgotten owner included: `ended`). */
  deskOwnership(deskId: string): Ownership | undefined {
    return asOwnership(this.objects.get('desk', deskId, OBJECT_KEYS.owner))
  }

  /** The person, or a being with her power, takes a desk back from its owner (also how a forgotten owner's struck mark is cleared: "Ficar com a mesa"). */
  async revokeDesk(deskId: string, by: Who = 'user', power: Who = by): Promise<void> {
    if (!this.asPerson(power)) throw new OwnershipRefusal('not-owner', 'só a pessoa revoga uma mesa')
    const was = asOwnership(this.objects.get('desk', deskId, OBJECT_KEYS.owner))
    if (!was) throw new OwnershipRefusal('not-given', `a mesa ${deskId} não tem dono`)
    await this.writeOwner('desk', deskId, undefined, by)
    this.traceOwner('tirou', 'desk', deskId, was.owner, by, this.route(power))
  }

  /**
   * Gives a pane to `to` (an agent's slotId; the pane's own id makes it the agent's own pane, "de si"). The person always
   * may; an agent only as the live owner of the desk the pane is in, and to itself only where that frees it of no limit of the desk
   * (asked of `by`, whatever the power it is allowed as). Giving again changes the owner. The hand is left as
   * it is: a pane the person took stays with the person until she gives it back. `by` signs it; `power` is who it is allowed as.
   */
  async givePane(paneId: string, to: OwnerId, by: Who = 'user', power: Who = by): Promise<Ownership> {
    if (!this.mayGive(power, paneId)) throw new OwnershipRefusal('not-owner', `só a pessoa ou o dono da mesa dá a guia ${paneId}`)
    const why = this.selfGiftRefusal(by, paneId, to)
    if (why) throw why
    const value: Ownership = { owner: to, since: this.now(), givenBy: by, ...this.beside(by) }
    await this.writeOwner('pane', paneId, value, by)
    this.traceOwner('deu', 'pane', paneId, to, by, this.route(power))
    return value
  }

  /** Takes a pane's own owner away (it falls back to the desk's owner, or to the person). Same permission as giving. */
  async revokePane(paneId: string, by: Who = 'user', power: Who = by): Promise<void> {
    if (!this.mayGive(power, paneId)) throw new OwnershipRefusal('not-owner', `só a pessoa ou o dono da mesa revoga a guia ${paneId}`)
    const was = asOwnership(this.objects.get('pane', paneId, OBJECT_KEYS.owner))
    if (!was) throw new OwnershipRefusal('not-given', `a guia ${paneId} não foi dada a ninguém`)
    await this.writeOwner('pane', paneId, undefined, by)
    this.traceOwner('tirou', 'pane', paneId, was.owner, by, this.route(power))
  }

  /** The person takes (`why: 'taken'`) or pauses (`why: 'paused'`) a pane or a desk. Typing into a commanded pane is `by: 'typing'`. `author`: the agent that did it. */
  async take(target: HandTarget, why: Hand['why'], by: Hand['by'] = 'gesture', author?: OwnerId): Promise<Hand> {
    const value: Hand = { with: 'user', why, by, since: this.now(), ...this.signed(author) }
    await this.writeAs(...this.handKey(target), value, author)
    return value
  }

  /** "Pegar para mim": the hand she has gets the lock; a pane still with its owner is taken with it. */
  async keep(paneId: string, author?: OwnerId): Promise<void> {
    const { author: _, being: __, ...held }: Hand = this.paneFacts(paneId).hand ?? { with: 'user', why: 'taken', by: 'gesture', since: this.now() }
    await this.writeAs(...this.handKey({ pane: paneId }), { ...held, keep: true, ...this.signed(author) } satisfies Hand, author)
  }

  /** Gives the hand back (taken or paused): the owner commands there again. `author`: the agent that did it. */
  async giveBack(target: HandTarget, author?: OwnerId): Promise<void> {
    await this.writeAs(...this.handKey(target), undefined, author)
  }

  /** "Pausar <dono> em tudo": the mark on the owner's own pane; every pane it commands goes to the person, paused. */
  async freeze(owner: OwnerId, author?: OwnerId): Promise<Frozen> {
    const value: Frozen = { since: this.now(), ...this.signed(author) }
    await this.writeAs('pane', owner, OBJECT_KEYS.frozen, value, author)
    return value
  }

  async unfreeze(owner: OwnerId, author?: OwnerId): Promise<void> {
    await this.writeAs('pane', owner, OBJECT_KEYS.frozen, undefined, author)
  }

  /** The owner was forgotten: every live 'owner' that names it, on desks and panes, gets the struck mark. */
  async markEnded(owner: OwnerId, name: string): Promise<string[]> {
    const at = this.now()
    const touched: string[] = []
    for (const kind of ['desk', 'pane'] as const) {
      for (const [id, o] of this.owned(kind)) {
        if (o.owner !== owner || o.ended) continue
        await this.writeOwner(kind, id, { ...o, ended: { at, name } } satisfies Ownership, 'tether')
        this.say(`posse: dono ${owner} esquecido; marca de fim em ${kind === 'desk' ? 'a mesa' : 'a guia'} ${id} (via esquecimento do slot)`)
        touched.push(`${kind}:${id}`)
      }
    }
    return touched
  }

  /** The last thing an owner did on a pane (the line "Atrium pela mesa · enviou pedido 14:02"). */
  async recordLast(paneId: string, by: OwnerId, verb: string): Promise<LastAct> {
    const value: LastAct = { by, verb, at: this.now(), ...this.beside(by) }
    await this.objects.set('pane', paneId, OBJECT_KEYS.last, value)
    return value
  }

  // ---- the outcome of the owner's sends ---------------------------------------------------------
  // In memory on purpose: it only decides whether the core's silence heuristic (a typed Enter marks the turn busy, a redrawn
  // box then reads as `done`) may be told as "terminou". It is about the moment, not a fact worth keeping across a restart.

  private readonly sends = new Map<string, { inFlight: number; failedAt: number | undefined; waiters: (() => void)[] }>()

  /** A send to the pane starts; call the returned function once with whether it failed (text left in the box, unconfirmed). */
  beginSend(paneId: string): (failed: boolean) => void {
    let e = this.sends.get(paneId)
    if (!e) this.sends.set(paneId, e = { inFlight: 0, failedAt: undefined, waiters: [] })
    const entry = e
    entry.inFlight++
    let ended = false
    return (failed) => {
      if (ended) return
      ended = true
      entry.inFlight--
      entry.failedAt = failed ? Date.now() : undefined
      if (entry.inFlight === 0) for (const w of entry.waiters.splice(0)) w()
    }
  }

  /** Resolves when no send to the pane is in flight (at most `capMs`: a stuck send never holds a notice for good). */
  sendSettled(paneId: string, capMs = 20_000): Promise<void> {
    const e = this.sends.get(paneId)
    if (!e || e.inFlight === 0) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const t = setTimeout(resolve, capMs)
      t.unref?.()
      e.waiters.push(() => { clearTimeout(t); resolve() })
    })
  }

  /**
   * True when the owner's last finished send to the pane failed, no send succeeded after it, and it ended within `windowMs`
   * (the heuristic's false `done` comes seconds after the Enter). Taking it clears it: it explains one `done`, not the next turns.
   */
  takeSendFailure(paneId: string, windowMs = 10_000): boolean {
    const e = this.sends.get(paneId)
    if (!e || e.failedAt === undefined) return false
    const recent = Date.now() - e.failedAt <= windowMs
    e.failedAt = undefined
    return recent
  }

  private handKey(target: HandTarget): ['pane' | 'desk', string, string] {
    return 'pane' in target ? ['pane', target.pane, OBJECT_KEYS.hand] : ['desk', target.desk, OBJECT_KEYS.hand]
  }
}
