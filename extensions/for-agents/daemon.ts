// The for-agents extension in tetherd: the ownership (daemon/ownership.ts), the one reconciler that turns it into the
// door's `held` and rerouted attention (daemon/reconcile.ts), and the gate of raw typing (daemon/guard.ts). The verbs and
// the notices come in their own slices and get the same three pieces from `wire`.
//
// Turned off (the store disposed), every hold of this extension and every route goes; the data stays in its file.
import { toDisposable, type IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { slotTitle } from '../../app/shared/agent-info.ts'
import { isBeingId } from '../../src/daemon/beings/id.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { agentDesks, registerResumePanes } from './daemon/agent-desks.ts'
import { markBeing, ownerIsThere } from './daemon/owner.ts'
import { OwnershipStore, takesByTyping } from './daemon/ownership.ts'
import { Reconciler } from './daemon/reconcile.ts'
import { WriteGate } from './daemon/guard.ts'
import type { OpeningClock } from './opening.ts'
import { bindDeskOwners } from './desk-owners.ts'
import { OBJECT_KEYS, type BeingMark, type Ownership } from './rules.ts'
import { registerDenyOnScreen } from './daemon/deny-on-screen.ts'
import { registerDirect } from './daemon/direct.ts'
import { registerGestures, registerGive } from './daemon/give-by-command.ts'
import { registerNotices } from './daemon/notices.ts'
import { registerVerbs } from './daemon/verbs.ts'
import { StepCounts } from './daemon/verbs/work-steps.ts'
import { registerWatch } from './daemon/watch.ts'
import { WithYou, registerWithYou } from './daemon/with-you.ts'
import { registerWorkClock } from './daemon/work-clock.ts'
import { registerSilenceFollow, SilenceFollow } from './daemon/work-silence-follow.ts'

export { manifest } from './manifest.ts'
/** The same pure rules the renderer draws from. */
export { effective } from './rules.ts'

/** What the next slices of the daemon (verbs, notices, the watch) build on. */
export interface ForAgentsDaemon {
  store: OwnershipStore
  reconciler: Reconciler
  gate: WriteGate
  /** The pane that stays with the person: the quiet periods, the nudge and the owners' requests (daemon/with-you.ts). */
  withYou: WithYou
  /** Resolves when the reconciler has nothing left to apply. */
  idle(): Promise<void>
}

/**
 * Builds the pieces and hooks them to the door. The listeners land in the extension's store (the door's `own`); the
 * returned disposable undoes the door's state, and runs after them (it is added last). `openingClock`: a test's clock.
 */
export function wire(api: TetherDaemon, opts: { openingClock?: OpeningClock } = {}): { forAgents: ForAgentsDaemon; disposables: IDisposable[] } {
  const store = new OwnershipStore(api.objects, api.desks, undefined, (m) => api.log(m), api.reach)
  const reconciler = new Reconciler({ slots: api.slots, attention: api.attention, desks: api.desks, store, log: (m) => api.log(m), ready: () => Promise.all([api.objects.ready, api.desks.ready]) })
  const gate = new WriteGate(store, api.slots)
  const withYou = new WithYou(api, store)
  const typingTakes = (slotId: string): void => {
    if (!takesByTyping(store.effectiveOf(slotId))) return
    store.take({ pane: slotId }, 'taken', 'typing').catch((e: unknown) => api.log(`tomar ${slotId} digitando falhou: ${(e as Error).message}`))
  }
  const forgotten = (slotId: string, name: string): void => {
    store.markEnded(slotId, name).catch((e: unknown) => api.log(`marcar o fim de ${slotId} falhou: ${(e as Error).message}`))
  }
  // A being has no slot: the drop of its pane object, which every being that owns has (`markBeing`), says it was removed.
  const beingOwns = (e: { key: string; value: unknown }): void => {
    const o = e.key === OBJECT_KEYS.owner ? e.value as Ownership | undefined : undefined
    if (o && !o.ended && isBeingId(o.owner)) markBeing(api, o.owner).catch((err: unknown) => api.log(`marca do ser ${o.owner} falhou: ${(err as Error).message}`))
  }
  // The Direto of each agent (the person's chat over its transcript): requests of the app, a watcher per open Direto only.
  const direct = registerDirect(api)
  // One count of the steps for the verb and the clock: what one read the other does not read again.
  const counts = new StepCounts()
  // The silence of the background commands: the verb reads it, the notices tell the owner. It only looks.
  const silence = new SilenceFollow({ io: api.io, slots: api.slots, effectiveOf: (id) => store.effectiveOf(id), isThere: (owner) => ownerIsThere(api, owner), log: (m) => api.log(m) })
  const disposables: IDisposable[] = [
    ...bindDeskOwners(api.objects),
    api.desks.useAgentDesks(agentDesks(store, api.objects, gate)),
    registerResumePanes(api),
    registerGive(api, store),
    registerGestures(api, store),
    api.objects.onDidChange((e) => { store.ownerChanged(e); beingOwns(e); reconciler.objectChanged(e) }),
    api.objects.onDidDrop((e) => { store.ownerDropped(e); if (e.kind === 'pane') { reconciler.paneDropped(e.id); if (isBeingId(e.id)) forgotten(e.id, (e.data[OBJECT_KEYS.being] as BeingMark | undefined)?.name ?? e.id) } }),
    api.desks.onDidChange((map) => reconciler.deskMapChanged(map)),
    api.slots.onUserTyped(typingTakes),
    // The name the struck mark keeps is read here: by the time a pane object drops, its slot is no longer listed.
    api.onSlot((ev) => { if (ev.kind === 'removed') forgotten(ev.slot.slotId, slotTitle(ev.slot)) }),
    // Before the notices: a hand given back by a request leaves its reason for the hand notice in the same change event.
    ...registerWithYou(api, withYou),
    ...registerVerbs(api, { store, gate, withYou, direct: direct.service, counts, silence, ...opts }),
    ...registerWorkClock(api, counts),
    ...registerNotices(api, { store, gate, handReason: (id) => withYou.takeReason(id), silence }),
    ...registerSilenceFollow(api, silence),
    ...registerDenyOnScreen(api, { store }),
    ...registerWatch(api, { store, gate, reconciler }),
    ...direct.disposables,
    api.onStarted(() => { reconciler.start().catch((e: unknown) => api.log(`a passada de partida falhou: ${(e as Error).message}`)) }),
    toDisposable(() => { reconciler.undo().catch((e: unknown) => api.log(`desfazer a posse falhou: ${(e as Error).message}`)) }),
  ]
  return { forAgents: { store, reconciler, gate, withYou, idle: () => reconciler.idle() }, disposables }
}

/**
 * What another extension that keeps a desk (the efforts) may do with desk ownership: a real ownership whose `givenBy` names
 * the keeper. The person's gesture and the agents' verbs are unchanged (only the person gives a desk through them).
 */
export interface DeskPort {
  /** Gives the desk to `slotId`; refuses (`OwnershipRefusal`: `unknown-desk`, `system-desk`). `previous` is the ownership it had. */
  giveDesk(deskId: string, slotId: string, givenBy: string): Promise<{ value: Ownership; previous?: Ownership }>
  /** Takes the desk back only if `givenBy` is still the one who gave it; false when it did nothing. */
  revokeDesk(deskId: string, givenBy: string): Promise<boolean>
  /** The ownership stored on the desk now, when it has one. */
  ownerOf(deskId: string): Ownership | undefined
}

let port: DeskPort | undefined

/** The door for another daemon extension: the desk port while for-agents is active in this process, else undefined. */
export function deskPort(): DeskPort | undefined {
  return port
}

export function activate(api: TetherDaemon): IDisposable[] {
  const { forAgents, disposables } = wire(api)
  const mine: DeskPort = {
    giveDesk: (deskId, slotId, givenBy) => forAgents.store.giveDeskFor(deskId, slotId, givenBy),
    revokeDesk: (deskId, givenBy) => forAgents.store.revokeDeskFor(deskId, givenBy),
    ownerOf: (deskId) => forAgents.store.deskOwnership(deskId),
  }
  port = mine
  return [...disposables, toDisposable(() => { if (port === mine) port = undefined })]
}
