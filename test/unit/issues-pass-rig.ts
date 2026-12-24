// What a delivery takes before it happens, for the daemon tests: a deliverable with a passlist, every check of it passed, through
// the daemon's own operations.
import * as ops from '../../extensions/issues/daemon/ops.ts'
import type { Who } from '../../extensions/issues/rules.ts'
import type { ArgsOf } from '../../extensions/issues/schema.ts'

type Ref = number | string

/** Leaves `item` ready to be delivered: one check is added to a bare passlist, and each check not yet passed is passed. */
export async function ready(ctx: ops.IssuesCtx, by: Who, issue: Ref, item: string): Promise<void> {
  const at = async () => (await ops.readDocument(ctx, issue)).deliverables.find((d) => d.id === item)!
  if ((await at()).passlist.length === 0) await ops.changeItems(ctx, by, { issue, add: { section: 'passlist', under: item, text: 'confira' } })
  for (const c of (await at()).passlist) if (!c.passed) await ops.passItem(ctx, by, { issue, check: c.id })
}

/** A new deliverable, added, passed and delivered. */
export async function addAndDeliver(ctx: ops.IssuesCtx, by: Who, issue: Ref, { text, milestone, file }: { text: string; milestone?: string; file?: string }): Promise<string> {
  const item = (await ops.changeItems(ctx, by, { issue, add: { section: 'deliverables', text, ...milestone ? { milestone } : {} } })).items[0]!.id
  await ready(ctx, by, issue, item)
  await ops.deliverItem(ctx, by, { issue, item, ...file === undefined ? {} : { file } } as ArgsOf<'deliver'>)
  return item
}
