// The agent door's host: owns the request registry and the server hooks (DoorSeams), and builds the door part of each
// daemon extension's API (DoorApi). Inertia rule: registering always works (it lands in the extension's store and goes
// with it); acting rejects with `door-unavailable` until a service is live. A satellite (CLI, Electron main) never gets a
// SlotPort, so its door stays inert for good. Reads that find nothing answer empty rather than throw, except readScreen,
// which has no honest empty answer.
import { DisposableStore, toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { agentRegistry } from '../../agents/registry.ts'
import { faultsDir } from '../../core/faults-capture.ts'
import { createFaultStore } from '../../core/faults-store.ts'
import { LIMIT_LEFT, limitEntered, limitReason, type PaneLimited } from '../../../app/shared/limit-text.ts'
import { FAULT_HAND_REQUEST } from '../../../app/shared/fault-hand.ts'
import { createFaultHand } from '../fault-hand.ts'
import type { LaunchPlan } from '../../agents/types.ts'
import type { SlotMeta } from '../../core/event.ts'
import type { DeskMap, SlotState } from '../protocol.ts'
import { madeByAgent, type PaneAct, type PaneVerdict } from '../asker-guard.ts'
import { DoorError, type DoorRequestHandler, type DoorSeams, type InputMark, type InputOrigin, type LaunchContext, type LaunchGrant, type SlotPort } from './port.ts'
import { DecisionHolds } from './decision.ts'
import { BeingRegistry, ISOLATED } from '../beings/registry.ts'
import { isBeingId } from '../beings/id.ts'
import { originOf } from '../beings/origin.ts'
import { beingRequests } from '../beings/requests.ts'
import { BeingServer } from '../beings/server.ts'
import { DeliveryService, type DeliveryBeings } from './delivery.ts'
import { DeskService } from './desks.ts'
import { ExtRequestService } from './ext-requests.ts'
import { DoorMcp } from './mcp.ts'
import { Limits, type Limit } from './limits.ts'
import { AttentionRouteService } from './attention-route.ts'
import { ObjectService } from './objects.ts'
import { Reach, teachCore } from './reach.ts'
import { SlotKeys } from './slot-key.ts'
import { SlotsService } from './slots.ts'
import { SuspendWaker } from './suspend.ts'
import { DOOR_MCP_SERVER, ENV_SLOT_KEY, type DeliveryClaim, type DoorApi, type DoorAttention, type DoorDelivery, type DoorDesks, type DoorEvents, type DoorObjects, type DoorPerson, type DoorReach, type DoorRequests, type DoorSlots, type DoorUsers, type DoorVerbs } from './types.ts'
import { VerbRegistry } from './verbs.ts'
import { AskQueue, ASK_OWNER } from '../ask.ts'
import { Users } from '../users/users.ts'
import { registerUsersVerb } from '../users/verb.ts'
import { CardStore } from '../users/card.ts'
import { cardRequests } from '../users/requests.ts'
import { FunctionRegistry } from '../functions/registry.ts'

/** Where the owner of a pane or a desk is written, and the name and type of every being (extensions/for-agents/rules.ts OBJECT_KEYS). */
const OWNERSHIP = { ext: 'for-agents', key: 'owner', being: 'being' }

export interface DoorHostOptions {
  log: (msg: string) => void
  /** The name the person chose, read at each question. Default: none, and she is called by the machine's account. */
  personName?: () => string | undefined
  /** tetherd's own door: the core's verbs, under `core`: the notices and questions to the person (src/daemon/ask.ts) and the users. */
  ask?: boolean
  /** tetherd's own door: the registered beings are served (src/daemon/beings/). */
  beings?: boolean
  /** How long `decision-hold` waits for what is under way. Default: DECISION_SETTLE_MS. */
  decisionSettleMs?: number
  /** The deadline of a function call to the app (tests). Default: APP_CALL_MS. */
  appCallMs?: number
}

export class DoorHost implements DoorSeams {
  private readonly opts: DoorHostOptions
  private readonly handlers = new Map<string, DoorRequestHandler>()
  private portRef: SlotPort | undefined
  /** What each being reaches, and the scope its calls run in: the services below read it. */
  readonly reach = new Reach()
  /** The person, the beings and the agents as users of one shape. */
  readonly users: Users
  /** What each user says about itself, once the server's port arrived. */
  private cards: CardStore | undefined
  /** The beings and their server, once the server's port arrived; only in tetherd's own door. */
  beings: { registry: BeingRegistry; server: BeingServer } | undefined
  /** The per-launch slot keys (digests only) that prove a CLI verb call came from that slot's environment. */
  readonly slotKeys = new SlotKeys()
  /** The contributed verbs: the CLI's `verb-list`/`verb` read it here, and the MCP server (D5) reads the same one. */
  readonly verbs: VerbRegistry
  /** Every function an agent can find and run: tetherd's own, the verbs and what the app offers. */
  readonly functions: FunctionRegistry
  /** The desk map (D2): kept in <home>/desks.json, fed by the app's `desk-map`. */
  readonly desks: DeskService
  /** The slots service (D1): drives slots through the port, fans `stateChanged` out, answers `read-screen`. */
  private readonly slotsService: SlotsService
  /** The per-object data (D3): kept in <home>/objects/<ext>.json, pruned by a forgotten slot and by a desk-map. */
  readonly objects: ObjectService
  /** The rerouted attention (D7): the route is in the slot's meta; the service silences the state at the source. */
  private readonly attentionService: AttentionRouteService
  /** The `tether` MCP server (D5): the verbs with the `mcp` exit as tools, and the channel the delivery uses from inside. */
  readonly mcp: DoorMcp
  /** The delivery (D6): inside through `mcp`, through the terminal of a held pane, or queued in <home>/slots/<slot>.inbox.jsonl. */
  readonly delivery: DeliveryService
  /** Resumes a pane the app suspended (an idle agent stopped to save resources) when something from outside needs it. */
  readonly suspend: SuspendWaker
  /** The decisions only the person can take that are on her screen now: what acts on the machine refuses meanwhile. */
  readonly decisions: DecisionHolds
  /** The extensions' own requests and events (N1): `ext-request` reaches the handler of that extension and name; `ext-event` goes to every client. */
  private readonly extRequests = new ExtRequestService(() => this.portRef, (msg) => this.opts.log(`door: ${msg}`), (conn, call) => this.functions.authorOf(conn, call))

  /** Per adopted agent, the MCP servers it was left without (SlotState.lostMcp). Emptied when its run ends. */
  private readonly lostMcp = new Map<string, Set<string>>()

  /** The core's notices and questions to the person (`person notify`, `person ask`); only in tetherd's own door. */
  readonly ask: AskQueue | undefined
  /** What the core itself registers (the ask queue's verbs, requests and delivery). */
  private readonly coreOwn = new DisposableStore()

  constructor(opts: DoorHostOptions) {
    this.opts = opts
    this.suspend = new SuspendWaker({ port: () => this.portRef, panes: () => this.desks, log: (msg) => this.opts.log(msg) })
    this.verbs = new VerbRegistry({ keys: this.slotKeys, stateOf: (slotId) => this.portRef?.stateOf(slotId), reach: this.reach, isolatedIn: (slotId) => this.isolatedIn(slotId) })
    this.coreReach()
    this.functions = new FunctionRegistry({ verbs: this.verbs, log: (msg) => this.log(msg), reach: this.reach, inFront: () => this.desks.inFront(), ...(opts.appCallMs !== undefined ? { appCallMs: opts.appCallMs } : {}) })
    this.requests.register('functions-offer', this.functions.handleOffer)
    this.requests.register('function-result', this.functions.handleResult)
    this.slotsService = new SlotsService(() => this.portRef, (msg) => this.opts.log(msg), () => this.desks, () => ({ isFree: (slotId) => this.delivery.presence.isFree(slotId, Date.now(), 'user'), typedAt: (slotId) => this.delivery.presence.typedAt(slotId, 'user') }), () => this.suspend, this.reach)
    this.requests.register('read-screen', this.slotsService.handleReadScreen)
    this.desks = new DeskService({ log: (msg) => this.log(msg), reach: this.reach })
    this.requests.register('desk-map', this.desks.handleMap)
    this.requests.register('desks-get', this.desks.handleGet)
    this.requests.register('place-for-agent', this.desks.handlePlace)
    this.requests.register('habits', this.desks.handleHabits)
    this.requests.register('habit', this.desks.habits.handleHabit)
    this.requests.register('habits-apply', this.desks.habits.handleHabitsApply)
    this.requests.register('agent-opened', this.desks.handleOpened)
    this.attentionService = new AttentionRouteService(() => this.portRef, (msg) => this.log(msg))
    this.objects = new ObjectService({ log: (msg) => this.log(msg), reach: this.reach })
    this.requests.register('object-get', this.objects.handleGet)
    this.requests.register('object-set', this.objects.handleSet)
    this.objects.apiFor(OWNERSHIP.ext, this.coreOwn).onDidChange((e) => { if (e.key === OWNERSHIP.key) this.limitsMayChange() })
    this.desks.onDidChange(() => this.limitsMayChange())
    this.desks.onDidChange((map) => { this.objects.handleDeskMap(map).catch((e: unknown) => this.log(`objects: ${(e as Error).message}`)) })
    this.requests.register('verb-list', this.verbs.handleList)
    this.requests.register('verb', this.verbs.handleRun)
    this.requests.register('ext-request', this.extRequests.handleRequest)
    this.decisions = new DecisionHolds({ log: (msg) => this.log(msg), ...(opts.decisionSettleMs !== undefined ? { settleMs: opts.decisionSettleMs } : {}) })
    this.requests.register('decision-hold', this.decisions.handleHold)
    this.requests.register('decision-release', this.decisions.handleRelease)
    for (const [t, handler] of beingRequests({ registry: () => this.beings?.registry, home: () => this.portRef?.home, log: (msg) => this.opts.log(msg) })) this.requests.register(t, handler)
    this.mcp = new DoorMcp({ log: (msg) => this.opts.log(msg), verbs: this.verbs, port: () => this.portRef, onLost: (slotId, lost) => this.mcpLost(slotId, DOOR_MCP_SERVER, lost) })
    this.delivery = new DeliveryService({ log: (msg) => this.opts.log(msg), mcp: this.mcp, port: () => this.portRef, outside: (fn) => this.reach.outside(fn), beings: () => this.deliveryBeings, identityOf: (seat) => this.users.get(seat)?.identity, wake: (slotId) => { this.suspend.resume(slotId, 'entrega') } })
    this.users = new Users({
      reach: this.reach, personName: () => opts.personName?.(), beings: () => this.beings?.registry, slots: () => this.portRef,
      beingOnline: (id) => this.beings?.server.online(id) === true,
      paneOwnerOf: (slotId) => this.desks.paneOwnerOf(slotId),
    })
    for (const [t, handler] of cardRequests({ users: this.users, cards: () => this.cards })) this.requests.register(t, handler)
    this.ask = opts.ask ? this.coreAsk() : undefined
    if (opts.ask) this.coreFaultHand()
    if (opts.ask) this.coreOwn.add(registerUsersVerb({ verbs: { register: (verb) => this.verbs.register(ASK_OWNER, verb) } }, this.users, () => this.cards))
  }

  private get deliveryBeings(): DeliveryBeings | undefined {
    const server = this.beings?.server
    return server && { has: (id) => server.has(id), push: (id, event) => server.push(id, event), toolCallOf: (id, open) => server.toolCallOf(id, open), acting: () => this.reach.acting() }
  }

  /** Reads the registry; it is served only from `adopted` on, when this tetherd is known to own the pipe. */
  private attachBeings(home: string): void {
    const registry = new BeingRegistry(home, (msg) => this.opts.log(msg))
    this.beings = { registry, server: new BeingServer({ home, registry, functions: this.functions, log: (msg) => this.opts.log(msg), idTaken: (id, beingId) => this.users.taken(id, beingId) }) }
    this.beings.server.onDidLeave((id) => this.delivery.beingLeft(id))
    registry.onDidChange(({ type, being }) => {
      if (type === 'reach') this.mcp.toolsChanged((slotId) => this.isolatedIn(slotId) === being.id)
      if (type === 'reach' || type === 'removed') this.limitsMayChange(true)
      if (type === 'added' || type === 'identity') this.ownerIdentified(being.id)
      if (type !== 'removed') return
      this.ask?.forgotten(being.id)
      void this.cards?.drop(being.id)
      this.objects.dropPane(being.id).catch((e: unknown) => this.log(`objects: ${(e as Error).message}`))
    })
  }

  /** A being is known at the start, is registered or declares another identity: the mark the app names and draws it by, and the panes that say whose limit they have, follow it. */
  private ownerIdentified(id: string): void {
    this.reach.outside(() => {
      const who = this.users.get(id)?.identity
      const marks = this.objects.apiFor(OWNERSHIP.ext, this.coreOwn)
      const had = marks.get<{ name?: string; type?: string }>('pane', id, OWNERSHIP.being)
      if (who && (had?.name !== who.name || had?.type !== who.type)) marks.set('pane', id, OWNERSHIP.being, { name: who.name, type: who.type }).catch((e: unknown) => this.log(`objects: ${(e as Error).message}`))
      for (const s of this.portRef?.list() ?? []) if (s.limited?.owner === id) this.portRef?.broadcastState(s.slotId)
    })
  }

  private coreReach(): void {
    // A removed being owns nothing, whatever is still written: what is left to its panes are those panes.
    const live = (owner: string | undefined): string | undefined => (owner !== undefined && isBeingId(owner) && this.beings?.registry.has(owner) === false ? undefined : owner)
    teachCore(this.reach, {
      recordOf: (beingId) => this.beings?.registry.reachOf(beingId) ?? ISOLATED,
      deskExists: (deskId) => this.desks.hasDesk(deskId),
      ownerOf: (deskId) => live(this.desks.ownerOf(deskId)),
      paneOwnerOf: (paneId) => live(this.desks.paneOwnerOf(paneId)),
      paneExists: (paneId) => this.desks.hasPane(paneId) || this.portRef?.meta(paneId) !== undefined,
      deskOf: (paneId) => this.desks.deskOf(paneId)?.id,
      openerOf: (paneId) => originOf(this.portRef?.meta(paneId)),
      limitOf: (paneId) => this.limits.of(paneId)?.being,
    })
  }

  /** The ask queue on the core's own parts of the door: verbs and delivery as an extension gets them, under `core`. */
  private coreAsk(): AskQueue {
    const own = this.coreOwn
    const delivery = this.delivery.apiFor(ASK_OWNER, own)
    const ask = new AskQueue({
      verbs: { register: (verb) => this.verbs.register(ASK_OWNER, verb), instructions: (text, summary) => this.verbs.instructions(ASK_OWNER, text, summary) },
      delivery: { deliver: (slotId, msg) => delivery.deliver(slotId, msg), enable: () => this.mcp.enableDelivery() },
      events: this.extRequests.eventsFor(ASK_OWNER, own),
      requests: this.extRequests.requestsFor(ASK_OWNER, own),
      log: (msg) => this.log(msg),
    })
    ask.register(own)
    return ask
  }

  /** The app's request that hands a recorded fault to an agent (../fault-hand.ts). It turns nothing on: launches go as the ask queue left them. */
  private coreFaultHand(): void {
    const own = this.coreOwn
    const hand = createFaultHand({
      faultLines: async (sig) => this.portRef ? createFaultStore({ dir: faultsDir(this.portRef.home) }).lines(sig) : [],
      slots: this.slotsService.apiFor(ASK_OWNER, own),
      delivery: this.delivery.apiFor(ASK_OWNER, own),
      takesChannel: (kind) => { const a = agentRegistry.get(kind); return !!a?.mcp?.http && !!(a.channel || a.channelPlan) },
      channelOpen: (slotId, ms) => new Promise((resolve) => {
        const done = (): void => { clearTimeout(timer); sub.dispose(); resolve() }
        const sub = this.mcp.onDidStream((id, open) => { if (id === slotId && open) done() })
        const timer = setTimeout(done, ms)
        if (this.mcp.connected(slotId)) done()
      }),
      desk: (ref) => {
        const desk = this.desks.pointed(ref)
        if (desk.kind === 'system') throw new DoorError('bad-request', `a mesa "${desk.name}" é de sistema`)
        return desk.id
      },
    })
    this.extRequests.requestsFor(ASK_OWNER, own).handle(FAULT_HAND_REQUEST, (args, ctx) => {
      if (ctx.client !== 'app') throw new DoorError('door-denied', 'só o app entrega uma falha a um agente')
      return hand(args)
    })
  }

  /** Tells the person's clients something of the core's own: an `ext-event` under `core`. */
  tellPerson(name: string, payload: unknown): void { this.extRequests.eventsFor(ASK_OWNER, this.coreOwn).emit(name, payload, { to: 'person' }) }

  /** tetherd closes: the open questions go back to their agents as `dismissed` while the slots still run; then the beings' port closes. */
  async closing(): Promise<void> {
    try { await this.ask?.dispose() } finally { await this.beings?.server.stop() }
  }

  /** The server's port; undefined in a satellite. */
  get port(): SlotPort | undefined { return this.portRef }

  /** tetherd owns the pipe here: the door may act. */
  get live(): boolean { return this.portRef !== undefined }

  // ---- request registry (the `default` of the server's switch) --------------------------------

  readonly requests = {
    /** One handler per request type; the core's own types never reach it (the server's switch answers them first). */
    register: (t: string, handler: DoorRequestHandler): IDisposable => {
      if (this.handlers.has(t)) throw new Error(`o pedido ${t} já tem quem responda`)
      this.handlers.set(t, handler)
      return toDisposable(() => { if (this.handlers.get(t) === handler) this.handlers.delete(t) })
    },
  }

  // ---- DoorSeams -------------------------------------------------------------------------------

  attach(port: SlotPort): void {
    if (this.portRef) throw new Error('a porta do agente já tem um servidor')
    this.portRef = port
    this.desks.attach(port)
    this.slotKeys.attach(port.home, (msg) => this.log(msg))
    this.objects.attach(port)
    this.cards = new CardStore(port.home, (msg) => this.log(msg))
    this.delivery.attach(port)
    if (this.opts.beings) this.attachBeings(port.home)
  }

  requestHandler(t: string): DoorRequestHandler | undefined {
    return this.handlers.get(t)
  }

  adopted(slotIds: readonly string[]): Promise<void> {
    void this.beings?.server.start() // a busy port may take seconds: the boot does not wait for it
    const known = this.portRef && this.keysReady().then(() => {
      // How each pane is at the start is no news to its agent.
      for (const { slotId, kind } of this.portRef!.list()) if (kind !== 'shell') this.limits.meet(slotId)
      this.limitsKnown = true
      for (const { id } of this.beings?.registry.list() ?? []) this.ownerIdentified(id)
    })
    return this.mcp.restore(slotIds, known)
  }

  mcpLost(slotId: string, server: string, lost: boolean): void {
    const of = this.lostMcp.get(slotId) ?? new Set<string>()
    if (lost) of.add(server)
    else of.delete(server)
    if (of.size > 0) this.lostMcp.set(slotId, of)
    else this.lostMcp.delete(slotId)
    this.portRef?.broadcastState(slotId)
  }

  decorate(meta: SlotMeta, state: SlotState): void { const lost = this.lostMcp.get(meta.slotId); if (lost) state.lostMcp = [...lost]; this.attentionService.decorate(meta, state); this.desks.decorate(meta, state); const limited = this.limitedOf(meta); if (limited) state.limited = limited }

  /** What a slot born now records as its origin (see DeskService.originFor). */
  originFor(deskId: string | undefined): Pick<SlotMeta, 'originDesk' | 'originPending'> { return this.desks.originFor(deskId) }

  /** Whoever caused the change, those who hear it work for everybody: never in a being's scope. */
  stateChanged(state: SlotState): void { this.reach.outside(() => { if (this.limitsKnown && state.kind !== 'shell') this.limits.meet(state.slotId); this.suspend.stateChanged(state); this.attentionService.stateChanged(state); this.slotsService.stateChanged(state); this.delivery.stateChanged(state) }) }

  output(slotId: string): void { this.slotsService.output(slotId) }

  userFree(slotId: string): boolean { return this.delivery.presence.isFree(slotId, Date.now(), 'user') }

  resumeSuspended(slotId: string, why: string): boolean { return this.suspend.resume(slotId, why) }

  /**
   * Where a pane born through the pipe's `create` goes: `ref` is the desk pointed at; without it, `auto` lets the affinity rule
   * decide (the agent's own, or the person's screen). `asker`: the slot's identity the request came with; it must prove itself
   * (its key). A shell pane is the person's own terminal inside the tether (it carries the same environment): she counts as the person.
   * `agent`: the agent the asker acts as, when the core already resolved it (a shell an agent created).
   * `opened` runs once the pane is born.
   */
  deskRequest(ref: string | undefined, asker?: { slotId: string; key?: string }, auto = false, agent?: string): { paneRequest: { deskId: string }; opened?: () => void } | undefined {
    if (asker && !this.slotKeys.verify(asker.slotId, asker.key)) throw new DoorError('door-denied', 'a identidade do painel não confere')
    const agentSlot = agent ?? (asker && this.portRef?.stateOf(asker.slotId)?.kind !== 'shell' ? asker.slotId : undefined)
    return this.desks.requestForTarget(ref, agentSlot, auto)
  }

  async keysReady(): Promise<void> { await Promise.all([this.beings?.registry.ready, this.slotKeys.ready, this.objects.ready.catch(() => {}), this.desks.ready]) }

  isolated(beingId: string): boolean { return !this.reach.sees(beingId, { kind: 'person', id: 'person' }) }

  sees(beingId: string, kind: string, id: string): boolean { return this.reach.sees(beingId, { kind, id }) }

  within<T>(beingId: string, fn: () => T): T { return this.reach.within(beingId, fn) }

  asSeen(beingId: string, state: SlotState): SlotState { return this.reach.within(beingId, () => this.slotsService.seen(state)) }

  mapSeen(beingId: string): DeskMap | undefined { return this.reach.within(beingId, () => this.desks.shown()) }

  beingName(beingId: string): string { return this.beings?.registry.get(beingId)?.name ?? beingId }

  /** The folder the being attaches files from, besides those of its panes; undefined when it has none it can use now. */
  async beingHome(beingId: string): Promise<string | undefined> { return this.beings?.registry.homeOf(beingId) }

  /** The being with whose power, the person's, this slot acts now. */
  actingBeing(slotId: string): { id: string; name: string } | undefined {
    const id = (this.beings?.registry.size ?? 0) > 0 ? this.portRef?.actingBeing?.(slotId) : undefined
    return id === undefined ? undefined : { id, name: this.beingName(id) }
  }

  /** The isolated beings the panes are limited by: by their origin, their owners and the owners of their desks. */
  private readonly limits = new Limits({
    originOf: (paneId) => originOf(this.portRef?.meta(paneId)),
    paneOwnerOf: (paneId) => this.reach.outside(() => this.desks.paneOwnerOf(paneId)),
    deskOwnerOf: (paneId) => this.reach.outside(() => { const desk = this.desks.deskOf(paneId); return desk && this.desks.ownerOf(desk.id) }),
    registered: (id) => this.beings?.registry.has(id) === true,
    isolated: (id) => this.isolated(id),
    any: () => (this.beings?.registry.size ?? 0) > 0,
  })
  /** The owners and the desks were read, and the panes met: from here on a limit that changes is told. */
  private limitsKnown = false
  /** Per pane, its last notice about the limit: the id while it may still wait in the queue. */
  private readonly limitNotices = new Map<string, Promise<string | undefined>>()
  private namingOwner = false

  /** What the state of an agent's pane says of its limit; none for what its birth limits. */
  private limitedOf(meta: SlotMeta): PaneLimited | undefined {
    // The owner's name comes from its state, which would ask for its own limit, and so on up.
    if (meta.agent === 'shell' || this.namingOwner) return undefined
    const { by, owner } = this.limits.of(meta.slotId) ?? {}
    if (by === undefined || owner === undefined) return undefined
    this.namingOwner = true
    try { return { by, owner, name: this.reach.outside(() => this.users.get(owner)?.identity.name) ?? owner } } finally { this.namingOwner = false }
  }

  /** Why the pane is limited, for a refusal; undefined when no owner limits it. */
  limitReason(slotId: string): string | undefined {
    const meta = this.portRef?.meta(slotId)
    const limited = meta && this.limitedOf(meta)
    return limited && limitReason(limited)
  }

  /** An owner, a desk or a reach changed: each pane whose limit is another now has its tools, its state and its agent told. */
  private limitsMayChange(gone = false): void {
    const port = this.portRef
    if (!port || !this.limitsKnown || (!gone && this.beings?.registry.size === 0)) return
    this.reach.outside(() => {
      const changes = this.limits.changes()
      if (changes.length === 0) return
      const panes = new Set(changes.map((c) => c.paneId))
      this.mcp.toolsChanged((slotId) => panes.has(slotId))
      for (const { paneId, was, now } of changes) { port.broadcastState(paneId); this.tellLimit(port, paneId, was, now) }
    })
  }

  /** One notice as a limit of an owner begins, changes or ends. One still waiting in the queue is taken back: it is no longer so. */
  private tellLimit(port: SlotPort, slotId: string, was: Limit | undefined, now: Limit | undefined): void {
    const meta = port.meta(slotId)
    if (!meta || !port.isAlive(slotId) || (was?.by === now?.by && was?.owner === now?.owner)) return
    const limited = this.limitedOf(meta)
    const body = limited ? limitEntered(limited) : now === undefined ? LIMIT_LEFT : undefined
    const delivery = this.delivery.apiFor(ASK_OWNER, this.coreOwn)
    const before = this.limitNotices.get(slotId)
    this.limitNotices.set(slotId, (async () => {
      const waiting = await before
      const unheard = waiting !== undefined && delivery.cancel(waiting)
      if (body === undefined || (unheard && !limited)) return undefined
      const { id } = await delivery.deliver(slotId, { kind: 'notice', from: { name: 'tether', id: 'tether', role: 'system' }, body })
      return id
    })().catch((e: unknown) => { this.log(`aviso do limite de ${slotId} falhou: ${(e as Error).message}`); return undefined }))
  }

  /** An agent's pane: its limit (limits.ts). A shell: the being it comes from, else the limit of an agent that made it, used it or commands it. */
  isolatedIn(slotId: string): string | undefined {
    const port = this.portRef
    const meta = port?.meta(slotId)
    if (!port || !meta) return undefined
    if (meta.agent !== 'shell') return this.limits.of(slotId)?.being
    const origin = originOf(meta)
    if (origin !== undefined && this.isolated(origin)) return origin
    const commander = (this.beings?.registry.size ?? 0) > 0 ? this.reach.outside(() => this.commanderOf(slotId)) : undefined
    const maker = madeByAgent(meta.creator) ? meta.creator.slotId : undefined
    return [...(maker !== undefined ? [maker] : []), ...(meta.usedByAgents ?? []), ...(commander !== undefined ? [commander] : [])]
      .map((id) => (isBeingId(id) ? (this.isolated(id) ? id : undefined) : this.limits.of(id)?.being)).find((id) => id !== undefined)
  }

  proves(slotId: string, key: string | undefined): boolean { return this.slotKeys.verify(slotId, key) }

  actOn(slotId: string, paneId: string, act: PaneAct): PaneVerdict { return this.desks.actOn(slotId, paneId, act) }

  commanderOf(paneId: string): string | undefined { return this.desks.commanderOf(paneId) }

  noteHabit(deskId: string, what: { folder?: string; profileId?: string }): void { this.desks.noteHabit(deskId, what) }

  input(slotId: string, data: string, origin: InputOrigin, mark?: InputMark): void { this.delivery.input(slotId, data, origin, mark);this.slotsService.input(slotId, data, origin) }

  /**
   * A new slot key goes into the run's environment, after the profile's env (a profile cannot set it). Then the `tether` MCP
   * server, only when this launch gets it (a promise then: its MCP file must be on disk before the spawn); otherwise the
   * grant is plain and the plan is the given one plus the slot key.
   */
  prepareLaunch(plan: LaunchPlan, ctx: LaunchContext): LaunchGrant | Promise<LaunchGrant> {
    const slotId = ctx.meta.slotId
    const key = this.slotKeys.issue(slotId)
    const keyed: LaunchGrant = { plan: { ...plan, env: { ...plan.env, [ENV_SLOT_KEY]: key } }, revoke: () => this.slotKeys.revoke(slotId, key) }
    if (!this.mcp.offers(ctx, keyed.plan)) return keyed
    return this.mcp.prepare(keyed.plan, ctx).then((offer) => ({
      plan: offer.plan,
      channel: offer.channel,
      revoke: () => { keyed.revoke(); if (offer.offered) this.mcp.revoke(slotId, offer.run) },
    }))
  }

  claimed(slotId: string): boolean { return this.delivery.claimed(slotId) }

  claim(slotId: string, why: string): DeliveryClaim { return this.delivery.claim(slotId, why) }

  pauseReleased(slotIds?: readonly string[]): void { this.delivery.pauseReleased(slotIds) }

  connClosed(conn: number): void { this.decisions.connClosed(conn); this.functions.connClosed(conn); this.extRequests.connClosed(conn) }
  exited(slotId: string): void { this.lostMcp.delete(slotId); this.slotKeys.revoke(slotId); this.mcp.revoke(slotId); this.attentionService.exited(slotId) }

  forgotten(slotId: string): Promise<void> { this.limits.forget(slotId); this.limitNotices.delete(slotId); this.lostMcp.delete(slotId); this.ask?.forgotten(slotId); this.slotKeys.revoke(slotId); this.mcp.revoke(slotId); this.slotsService.forgotten(slotId); this.suspend.forgotten(slotId); return Promise.all([this.attentionService.forgotten(slotId), this.objects.dropPane(slotId), this.delivery.forgotten(slotId), this.cards?.drop(slotId)]).then(() => undefined) }

  /**
   * The start, after the extensions activated: a hold whose extension is not active (turned off, failed, gone) is a hold
   * nobody keeps, so it goes, with the attention route of the same slot (the route is the hold's other half). A hold of an
   * active extension is left to it. One log line per slot cleared.
   */
  async releaseInactive(active: readonly string[]): Promise<void> {
    const port = this.portRef
    if (!port) return
    const keep = new Set(active)
    for (const s of port.list()) {
      const meta = port.meta(s.slotId)
      if (!meta?.held || keep.has(meta.held.ext)) continue
      const ext = meta.held.ext
      delete meta.held
      const routed = meta.attentionTo !== undefined
      if (routed) { delete meta.attentionTo; this.attentionService.unindex(s.slotId) }
      try { await port.saveMeta(s.slotId) } catch (e) { this.log(`não gravei o meta de ${s.slotId}: ${(e as Error).message}`) }
      port.broadcastState(s.slotId)
      this.log(`slot ${s.slotId}: posse da extensão inativa ${ext} desfeita${routed ? ', com a rota de atenção' : ''}`)
    }
  }

  // ---- the extensions' API ---------------------------------------------------------------------

  /** The door part of extension `ext`'s TetherDaemon; its registrations land in `own`. */
  apiFor(ext: string, own: DisposableStore): DoorApi {
    const slots: DoorSlots = this.slotsService.apiFor(ext, own)
    const desksService = this.desks
    const desks: DoorDesks = {
      map: () => this.desks.map(),
      deskOf: (paneId) => this.desks.deskOf(paneId),
      onScreen: () => this.desks.onScreen(),
      onDidChange: (listener) => own.add(this.desks.onDidChange(listener)),
      requestPane: (slotId, deskId) => this.desks.requestPane(slotId, deskId),
      placeForAgent: (slotId, pointed) => this.desks.placeForAgent(slotId, pointed),
      pointed: (ref) => this.desks.pointed(ref),
      agentOpened: (slotId, deskId) => this.desks.agentOpened(slotId, deskId),
      noteHabit: (deskId, what) => this.desks.noteHabit(deskId, what),
      habitsOf: (deskId) => this.desks.habitsOf(deskId),
      useAgentDesks: (provider) => own.add(this.desks.useAgentDesks(provider)),
      get ready() { return desksService.ready },
    }
    const verbs: DoorVerbs = {
      register: (verb) => own.add(this.verbs.register(ext, verb)),
      instructions: (text, summary) => own.add(this.verbs.instructions(ext, text, summary)),
    }
    const delivery: DoorDelivery = {
      ...this.delivery.apiFor(ext, own),
      enable: () => own.add(this.mcp.enableDelivery()),
    }
    const attention: DoorAttention = this.attentionService.apiFor(ext, own)
    const objects: DoorObjects = this.objects.apiFor(ext, own)
    const requests: DoorRequests = this.extRequests.requestsFor(ext, own)
    const events: DoorEvents = this.extRequests.eventsFor(ext, own)
    const person: DoorPerson = {
      ask: (slotId, question) => this.ask ? this.ask.ask(slotId, question) : Promise.reject(new DoorError('bad-request', 'the person cannot be asked from here')),
      deciding: () => this.decisions.open,
      onDeciding: (settle) => own.add(this.decisions.guard(ext, settle)),
    }
    // `actingBeing` and `beingHome` are for the tether's own extensions: outside the versioned API.
    const reach: DoorReach & Pick<DoorHost, 'actingBeing' | 'beingHome'> = {
      beingHome: (beingId) => this.beingHome(beingId),
      actingBeing: (slotId) => this.actingBeing(slotId),
      teach: (kind, resolver) => own.add(this.reach.teach(kind, resolver)),
      sees: (beingId, target) => this.reach.sees(beingId, target),
      current: () => this.reach.current(),
      nameOf: (beingId) => this.beings?.registry.get(beingId)?.name,
      outside: (fn) => this.reach.outside(fn),
    }
    const users: DoorUsers = { get: (seat) => this.users.get(seat), byId: (id) => this.users.byId(id), list: () => this.users.list(), online: (seat) => this.users.online(seat) }
    return { slots, desks, verbs, delivery, attention, objects, requests, events, person, reach, users }
  }

  /** Logs through tetherd's log (for the services the next slices add). */
  protected log(msg: string): void { this.opts.log(`door: ${msg}`) }
}
