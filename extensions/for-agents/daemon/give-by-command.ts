// The app's `for-agents.give` run by an agent (a being, or the agent of a pane): the person's own gift is a write of the app
// to `objects`, signed by her, so the one an agent makes is asked here. It is allowed as hers and signed by the agent, whom the
// call under way names (`ExtRequestContext.by`), never the arguments.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import { GIVE_REQUEST, type GiveArgs } from '../sleep-names.ts'
import { markBeing, ownerIsThere } from './owner.ts'
import type { OwnershipStore } from './ownership.ts'

export function registerGive(api: Pick<TetherDaemon, 'requests' | 'objects' | 'slots' | 'delivery'>, store: OwnershipStore): IDisposable {
  return api.requests.handle<Partial<GiveArgs>>(GIVE_REQUEST, async (args, ctx) => {
    if (ctx.client !== 'app' || !ctx.by) throw new Error('este pedido é o de um agente que roda o comando no app')
    const { kind, id, to } = args ?? {}
    if ((kind !== 'pane' && kind !== 'desk') || typeof id !== 'string' || !id || typeof to !== 'string' || !to) throw new Error('o pedido give pede kind, id e to')
    if (!ownerIsThere(api, to)) throw new Error(`não há agente vivo ${JSON.stringify(to)}`)
    // The notices name a being by its mark.
    if (ctx.by.being) await markBeing(api, ctx.by.id, ctx.by.name)
    return { ownership: await (kind === 'desk' ? store.giveDesk(id, to, ctx.by.id, 'user') : store.givePane(id, to, ctx.by.id, 'user')) }
  })
}
