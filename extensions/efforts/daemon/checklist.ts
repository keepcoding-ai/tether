// The operation on an effort's checklist that the verb (verbs/check.ts) and the screen's request (requests.ts) both call, as the
// operations of ops.ts are shared: the effort by id or channel, then the store's gesture, which records who did it in Activity.
import type { CheckOp } from '../checklist-rules.ts'
import type { Author } from '../rules.ts'
import { effortIdOf, type EffortsCtx } from './ops.ts'
import type { CheckOutcome } from './store.ts'

export async function checkEffort(ctx: EffortsCtx, by: Author, ref: string, op: CheckOp): Promise<CheckOutcome & { effort: string }> {
  const id = await effortIdOf(ctx, ref)
  return { effort: id, ...(await ctx.store.check(id, op, by)) }
}
