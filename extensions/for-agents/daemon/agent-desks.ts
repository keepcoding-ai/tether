// What the core asks this extension when it places a pane an agent opens (`DoorDesks.placeForAgent`): the desks the agent commands,
// the last one it opened something in, whether a desk lets an agent open panes, and, for the pipe's guard, whether the agent may act
// on a pane and which agent has the hand on it. The map and the rule are the core's; the
// ownership and the inventory are this extension's, so the core is handed these answers, never the stores.
// Also the person's "Retomar" of an agent desk (`resume-panes`): the renderer cannot start a slot, so it asks here.
import type { DoorAgentDesks, DoorObjects, TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { capabilityOn, OBJECT_KEYS, type Inventory } from '../rules.ts'
import { RESUME_PANES_REQUEST, type ResumePanesArgs } from '../sleep-names.ts'
import type { WriteGate } from './guard.ts'
import type { OwnershipStore } from './ownership.ts'
import { capOn } from './verbs/common.ts'

export function agentDesks(store: OwnershipStore, objects: DoorObjects, gate: WriteGate): DoorAgentDesks & { paneOwnerOf(paneId: string): string | undefined } {
  return {
    // The desks given to the agent that is still alive (an effort's desk is given to its owner for real, so it is here too).
    commands: (slotId) => store.ownedDesks().filter(([, o]) => o.owner === slotId && !o.ended).map(([id]) => id),
    // On the slot's pane object: it lives in <home>/objects, so it survives a restart of the tether, and dies with the slot.
    lastUsed: (slotId) => objects.get<string>('pane', slotId, OBJECT_KEYS.lastDesk),
    opened: (slotId, deskId) => { objects.set('pane', slotId, OBJECT_KEYS.lastDesk, deskId).catch(() => {}) },
    mayOpen: (deskId) => capabilityOn('open-close', objects.get<Inventory>('desk', deskId, OBJECT_KEYS.inventory)),
    // The person's typing silence is the gate's rule for a raw write of the door; here only who commands and who has the hand count.
    actOn: (slotId, paneId, act) => gate.check(paneId, slotId, { presence: false }) ?? (act === 'open-close' && !capOn({ store }, slotId, 'open-close', paneId) ? 'off' : 'ok'),
    ownerOf: (deskId) => { const o = store.deskOwnership(deskId); return o && !o.ended ? o.owner : undefined },
    // The pane's own owner, wherever the hand is: what being given a pane lets a being see (src/daemon/door/reach.ts).
    paneOwnerOf: (paneId) => { const { owner } = store.paneFacts(paneId); return owner && !owner.ended ? owner.owner : undefined },
    commanderOf: (paneId) => { const e = store.effectiveOf(paneId); return e.hand === 'owner' && e.via !== 'self' ? e.commander : gate.typistOf(paneId) },
  }
}

/** Only the person asks (the app, or the remote app): an agent resumes panes through its verbs. */
const PERSON = new Set(['app', 'remote'])

/**
 * "Retomar" on an agent desk: each suspended pane of `panes` starts again (`slots.awake`, the same resume any use of the pane
 * does); a pane that is not suspended is left as it is. Answers at once with how many were asked; each resume goes on its own.
 */
export function registerResumePanes(api: Pick<TetherDaemon, 'requests' | 'slots' | 'log'>): IDisposable {
  return api.requests.handle<Partial<ResumePanesArgs>>(RESUME_PANES_REQUEST, (args, ctx) => {
    if (!PERSON.has(ctx.client ?? '')) return { ok: false }
    const panes = Array.isArray(args?.panes) ? args.panes.filter((p): p is string => typeof p === 'string' && p.length > 0) : []
    for (const p of panes) api.slots.awake(p, 'Retomar a mesa').catch((e: unknown) => api.log(`retomar ${p} falhou: ${(e as Error).message}`))
    return { ok: true, panes: panes.length }
  })
}
