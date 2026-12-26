// The screen's requests over the extension seam of the pipe: the same operations as the verbs (ops.ts), with the person as the
// author, plus what only the screen needs: `read` answers the whole document and `activity` the history, newest first. The
// arguments carry the verbs' names and are read by `readArgs`, so a request refuses what a verb refuses. Only the person's clients
// ask (`app`, or `remote` from afar); any other gets `not-moderator`: the requests are hers, the agents have the verbs.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { ExtRequestContext } from '../../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { ErrorCode } from '../../../src/daemon/protocol.ts'
import { IssueError, USER, type Who } from '../rules.ts'
import { readArgs, type ArgsName } from '../schema.ts'
import { cleanMachine } from './clean.ts'
import * as ops from './ops.ts'
import { tellAgent } from './talk.ts'

type Handler = (ctx: ops.IssuesCtx, by: Who, args: unknown) => Promise<unknown>

/** The requests, by name: the verbs' operations and the two reads of the screen. */
export const ISSUE_REQUESTS: ReadonlyArray<readonly [ArgsName | 'desk-rehome', Handler]> = [
  ['create', (c, by, a) => ops.createIssue(c, by, readArgs('create', a))],
  ['list', (c, _by, a) => {
    // `open_only` (the search box) and `number` (which issues a `#16` is) are the app's alone: taken out before the verb's schema, which the agents' tool shows, reads the rest.
    const { open_only, number, ...rest } = (a ?? {}) as Record<string, unknown>
    return ops.listIssues(c, { ...readArgs('list', rest), ...(open_only === true ? { open_only } : {}), ...(typeof number === 'number' ? { number } : {}) })
  }],
  ['read', async (c, _by, a) => {
    const r = readArgs('read', a)
    const doc = await ops.readDocument(c, r.issue)
    const block = await ops.blockOf(c, doc, r.item ?? doc.item)
    return block === undefined ? doc : { ...doc, block }
  }],
  ['activity', (c, _by, a) => ops.readActivity(c, readArgs('activity', a))],
  ['set', (c, by, a) => ops.setProperties(c, by, readArgs('set', a))],
  ['channel', (c, by, a) => ops.linkChannel(c, by, readArgs('channel', a))],
  ['desk', (c, by, a) => ops.linkDesk(c, by, readArgs('desk', a))],
  ['desk-rehome', (c, by, a) => {
    const { from, to } = (a ?? {}) as { from?: unknown; to?: unknown }
    if (typeof from !== 'string' || typeof to !== 'string' || to === '') throw new IssueError('bad-filter', 'desk-rehome pede {from, to}')
    return ops.rehomeDesk(c, by, from, to)
  }],
  ['plan', (c, by, a) => ops.addPlan(c, by, readArgs('plan', a))],
  ['item', (c, by, a) => ops.changeItems(c, by, readArgs('item', a))],
  ['ask', (c, by, a) => ops.ask(c, by, readArgs('ask', a))],
  ['resolve', (c, by, a) => ops.resolve(c, by, readArgs('resolve', a))],
  ['deliver', (c, by, a) => ops.deliverItem(c, by, readArgs('deliver', a))],
  ['approve', (c, by, a) => ops.approveItems(c, by, readArgs('approve', a))],
  ['return', (c, by, a) => ops.returnItem(c, by, readArgs('return', a))],
  ['close', (c, by, a) => ops.close(c, by, readArgs('close', a))],
  ['reopen', (c, by, a) => ops.reopen(c, by, readArgs('reopen', a))],
  ['suspend', (c, by, a) => ops.pauseIssues(c, by, 'suspended', readArgs('suspend', a))],
  ['hibernate', (c, by, a) => ops.pauseIssues(c, by, 'hibernated', readArgs('hibernate', a))],
  ['resume', (c, by, a) => ops.resumeIssues(c, by, readArgs('resume', a))],
  ['seen', (c, by, a) => ops.seePauseOf(c, by, readArgs('seen', a))],
  ['vision-seen', (c, by, a) => ops.seeVisionOf(c, by, readArgs('vision-seen', a))],
  ['vision-restore', (c, by, a) => ops.restoreVisionOf(c, by, readArgs('vision-restore', a))],
  // Of an issue, or of a shared workflow when `issue` is the id of one.
  ['conflicts', (c, _by, a) => { const r = readArgs('conflicts', a); const w = ops.workflowRef(r.issue); return w === undefined ? ops.conflictsOf(c, r) : ops.workflowConflicts(c, w) }],
  ['choose', (c, by, a) => { const r = readArgs('choose', a); const w = ops.workflowRef(r.issue); return w === undefined ? ops.chooseVersion(c, by, r) : ops.chooseWorkflow(c, by, w, r) }],
  ['discuss', (c, by, a) => tellAgent(c, by, readArgs('discuss', a))],
  ['link', (c, _by, a) => ops.linkTo(c, readArgs('link', a))],
  ['block', (c, by, a) => ops.setBlock(c, by, readArgs('block', a))],
  ['workflow', (c, by, a) => ops.workflowOp(c, by, readArgs('workflow', a))],
  // Always refused to the person, in words: what the issue uses is its owner's to say.
  ['resource', (c, by, a) => ops.useOnMachine(c, by, readArgs('resource', a))],
  ['clean', (c, by, a) => cleanMachine(c, by, readArgs('clean', a))],
  ['attach', (c, by, a) => ops.attachAny(c, by, readArgs('attach', a))],
  ['detach', (c, by, a) => ops.detachFile(c, by, readArgs('detach', a))],
  ['path', (c, _by, a) => ops.attachmentPath(c, readArgs('path', a))],
]

/** Registers the requests; each waits for `ready` (the record opens once tetherd owns its pipe). */
export function registerIssueRequests(api: Pick<TetherDaemon, 'requests'>, ready: Promise<ops.IssuesCtx> | ops.RecordUse): IDisposable[] {
  const use = ops.useOf(ready)
  const person = (ctx: ExtRequestContext): void => {
    if (ctx.client !== 'app' && ctx.client !== 'remote') throw new DoorError('not-moderator' as ErrorCode, 'só a pessoa (no app ou de longe) faz pedidos de issues; os agentes usam as ferramentas issues_*')
  }
  return ISSUE_REQUESTS.map(([name, fn]) => api.requests.handle<unknown>(name, async (args, rctx) => {
    person(rctx)
    try {
      return await use(async (c) => {
        c.refuse?.(name, args)
        return fn(c, await ops.authorOf(c, USER), args ?? {})
      })
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code
      if (e instanceof DoorError || typeof code !== 'string') throw e
      throw new DoorError(code as ErrorCode, (e as Error).message)
    }
  }))
}
