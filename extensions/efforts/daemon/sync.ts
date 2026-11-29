// The sync's door into the record: `sync-apply` carries what an import merged (see core/sync/codecs/efforts.ts) and the store
// writes it through the queue of each effort, keeps the index and tells the screen. The ones that ask are the person's own
// clients: the app, a device of hers, and the `tether sync` CLI (the efforts' other requests refuse the CLI).
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { ExtRequestContext } from '../../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { ErrorCode } from '../../../src/daemon/protocol.ts'
import type { PlannedEffort } from '../../../src/core/sync/codecs/efforts.ts'
import type { Label } from '../rules.ts'
import type { EffortsCtx } from './ops.ts'

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)

/** The plan as it came over the pipe; anything that is not shaped like one is refused whole. */
export function parsePlan(args: unknown): { efforts: Record<string, PlannedEffort>; labels?: Label[] } {
  if (!isObject(args) || !isObject(args.efforts)) throw new DoorError('bad-request', 'sync-apply: efforts precisa ser um mapa')
  const efforts: Record<string, PlannedEffort> = {}
  for (const [id, w] of Object.entries(args.efforts)) {
    if (!isObject(w) || !isObject(w.effort) || w.effort.id !== id || typeof w.body !== 'string' || !Array.isArray(w.decisions) || !Array.isArray(w.activity)) {
      throw new DoorError('bad-request', `sync-apply: o effort ${id} não tem a forma esperada`)
    }
    efforts[id] = w as unknown as PlannedEffort
  }
  if (args.labels !== undefined && !Array.isArray(args.labels)) throw new DoorError('bad-request', 'sync-apply: labels precisa ser uma lista')
  return { efforts, ...(Array.isArray(args.labels) ? { labels: args.labels as Label[] } : {}) }
}

export function registerEffortSync(api: Pick<TetherDaemon, 'requests'>, ready: Promise<EffortsCtx>): IDisposable[] {
  return [api.requests.handle<unknown>('sync-apply', async (args, rctx: ExtRequestContext) => {
    if (rctx.client !== 'app' && rctx.client !== 'remote' && rctx.client !== 'cli') throw new DoorError('not-moderator' as ErrorCode, 'só a pessoa (app, aparelho ou CLI) aplica a sincronização dos efforts')
    const plan = parsePlan(args)
    const c = await ready
    return await c.store.applySync(plan)
  })]
}
