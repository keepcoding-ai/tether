// The app's gestures of ownership (`for-agents.give`, `.take`, `.pause`...) run by an agent (a being, or the agent of a pane): the
// person's own are writes of the app to `objects`, signed by her, so the ones an agent makes are asked here. Each is allowed as
// hers and signed by the agent, whom the call names (`ExtRequestContext.by`), never the arguments.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { ActAuthor, ExtRequestContext } from '../../../src/daemon/door/types.ts'
import { GESTURE_REQUEST, GESTURES, GIVE_REQUEST, type Gesture, type GestureArgs, type GiveArgs } from '../sleep-names.ts'
import { markBeing, ownerIsThere } from './owner.ts'
import type { OwnershipStore } from './ownership.ts'

/** The gestures that change who commands a pane as the person does: a being makes them only while it has her power. */
const HERS: ReadonlySet<Gesture> = new Set(['take', 'return', 'revoke', 'keep'])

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

export function registerGestures(api: Pick<TetherDaemon, 'requests' | 'objects'>, store: OwnershipStore): IDisposable {
  return api.requests.handle<Partial<GestureArgs>>(GESTURE_REQUEST, async (args, ctx) => {
    const by = agentOf(ctx)
    const { do: gesture, kind, id, all } = args ?? {}
    if (!gesture || !GESTURES.includes(gesture) || (kind !== 'pane' && kind !== 'desk') || typeof id !== 'string' || !id) throw new Error('o pedido gesture pede do, kind e id')
    if (by.being && !store.asPerson(by.id)) {
      // What the person took comes back by `return`, which is hers: to resume is only for what is paused.
      const back = gesture === 'resume' && (kind === 'desk' ? store.deskFacts(id) : store.paneFacts(id)).hand?.why === 'taken'
      if (back || HERS.has(gesture)) throw new Error('só a pessoa, ou um ser com o alcance dela, muda com quem a guia está')
    }
    if (by.being) await markBeing(api, by.id, by.name)
    const target = kind === 'desk' ? { desk: id } : { pane: id }
    if (gesture !== 'revoke') store.traceGesture(gesture, kind, id, by.id)
    switch (gesture) {
      case 'take': await store.take(target, 'taken', 'gesture', by.id); return
      case 'pause': await (all ? store.freeze(id, by.id) : store.take(target, 'paused', 'gesture', by.id)); return
      case 'return': await store.giveBack(target); return
      case 'resume': await (all ? store.unfreeze(id) : store.giveBack(target)); return
      case 'revoke': await (kind === 'desk' ? store.revokeDesk(id, by.id, 'user') : store.revokePane(id, by.id, 'user')); return
      case 'keep':
        if (kind === 'desk') throw new Error('só uma guia se pega para si')
        await store.keep(id, by.id)
    }
  })
}
