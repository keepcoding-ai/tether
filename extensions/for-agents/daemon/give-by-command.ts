// The app's gestures of ownership (`for-agents.give`, `.take`, `.pause`...) run by an agent (a being, or the agent of a pane): the
// person's own are writes of the app to `objects`, signed by her, so the ones an agent makes are asked here. Each is signed by the
// agent, whom the call names (`ExtRequestContext.by`), never the arguments. The gestures on the hand are `makeGesture`, which
// `agents hand` runs too.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { ActAuthor, ExtRequestContext } from '../../../src/daemon/door/types.ts'
import type { OwnerId } from '../rules.ts'
import { GESTURE_REQUEST, GESTURES, GIVE_REQUEST, type GestureArgs, type GiveArgs, type HandGesture } from '../sleep-names.ts'
import { markBeing, ownerIsThere } from './owner.ts'
import { OwnershipRefusal, type ActTarget, type OwnershipStore } from './ownership.ts'

function agentOf(ctx: ExtRequestContext): ActAuthor {
  if (ctx.client !== 'app' || !ctx.by) throw new Error('este pedido é o de um agente que roda o comando no app')
  return ctx.by
}

export function registerGive(api: Pick<TetherDaemon, 'requests' | 'objects' | 'slots' | 'delivery'>, store: OwnershipStore): IDisposable {
  return api.requests.handle<Partial<GiveArgs>>(GIVE_REQUEST, async (args, ctx) => {
    const by = agentOf(ctx)
    const { kind, id, to } = args ?? {}
    if ((kind !== 'pane' && kind !== 'desk') || typeof id !== 'string' || !id || typeof to !== 'string' || !to) throw new Error('o pedido give pede kind, id e to')
    if (!ownerIsThere(api, to)) throw new Error(`não há agente vivo ${JSON.stringify(to)}`)
    // The notices name a being by its mark.
    if (by.being) await markBeing(api, by.id, by.name)
    return { ownership: await (kind === 'desk' ? store.giveDesk(id, to, by.id, 'user') : store.givePane(id, to, by.id, 'user')) }
  })
}

/**
 * A gesture on the hand made by an agent, the one body of the app's request and of `agents hand`: the store says whether it may, and
 * signs it. Whether anything changed: giving back what nobody holds changes nothing. While the person types in a pane it is not given
 * back from under her, whoever asks.
 */
export async function makeGesture(api: Pick<TetherDaemon, 'slots'>, store: OwnershipStore, by: OwnerId, gesture: HandGesture, t: ActTarget, via: string): Promise<boolean> {
  const { kind, id, all } = t
  if (all && (kind === 'desk' || (gesture !== 'pause' && gesture !== 'resume'))) throw new DoorError('bad-request', 'all: só para pausar ou retomar um agente em tudo, pela guia dele')
  if (kind === 'desk' && gesture === 'keep') throw new DoorError('bad-request', 'só uma guia se pega para si')
  const why = store.handRefusal(by, gesture, t)
  if (why) throw why
  if (!store.asPerson(by) && store.usedSinceHeld(t, api.slots)) throw new OwnershipRefusal('with-user', 'a pessoa usou a guia depois que você a segurou: agora ela é dela')
  const target = kind === 'desk' ? { desk: id } : { pane: id }
  if (gesture === 'return' || gesture === 'resume') {
    if (!store.handOn(t)) return false
    if (store.typingIn(store.panesUnder(t), api.slots)) throw new OwnershipRefusal('with-user', 'a pessoa está digitando ali agora; nada foi feito')
  }
  store.traceGesture(gesture, kind, id, by, via)
  switch (gesture) {
    case 'take': await store.take(target, 'taken', 'gesture', by); break
    case 'pause': await (all ? store.freeze(id, by) : store.take(target, 'paused', 'gesture', by)); break
    case 'return': await store.giveBack(target, by); break
    case 'resume': await (all ? store.unfreeze(id, by) : store.giveBack(target, by)); break
    case 'keep': await store.keep(id, by)
  }
  return true
}

export function registerGestures(api: Pick<TetherDaemon, 'requests' | 'objects' | 'slots'>, store: OwnershipStore): IDisposable {
  return api.requests.handle<Partial<GestureArgs>>(GESTURE_REQUEST, async (args, ctx) => {
    const by = agentOf(ctx)
    const { do: gesture, kind, id, all } = args ?? {}
    if (!gesture || !GESTURES.includes(gesture) || (kind !== 'pane' && kind !== 'desk') || typeof id !== 'string' || !id) throw new Error('o pedido gesture pede do, kind e id')
    if (gesture === 'revoke') {
      if (by.being && !store.asPerson(by.id)) throw new Error('só a pessoa, ou um ser com o alcance dela, muda com quem a guia está')
      if (by.being) await markBeing(api, by.id, by.name)
      await (kind === 'desk' ? store.revokeDesk(id, by.id, 'user') : store.revokePane(id, by.id, 'user'))
      return
    }
    if (by.being) await markBeing(api, by.id, by.name)
    await makeGesture(api, store, by.id, gesture, { kind, id, ...(all && (gesture === 'pause' || gesture === 'resume') ? { all } : {}) }, 'comando do app')
  })
}
