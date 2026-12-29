// The screen's requests over the extension seam of the pipe: the same operations as the verbs (ops.ts), with the person as the
// author. The arguments carry the verbs' names (`effort`, `request_from`...); an error keeps its code (the store's or a
// check's). Only the person's clients ask (`app`, or `remote` from afar); any other client gets `not-moderator`, as in the
// channels: the requests are hers, the agents have the verbs.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { ExtRequestContext } from '../../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { ErrorCode } from '../../../src/daemon/protocol.ts'
import {
  activityOf, addCode, answerDecision, editDecision, unanswerDecision, askDecision, attachAny, authorOf, closeEffort, codeMany, codeOf, codeProbe, createEffort, detachFile, labelsOf, listEfforts, noteEffort,
  pathOfEffort, readEffort, removeCode, removeLabel, renameAttachment, reopenEffort, saveLabel, setCode, setEffort, setOwner, tagEffort, writeBody, type EffortsCtx,
} from './ops.ts'
import { withChannelInfo } from './channel.ts'
import { checkEffort } from './checklist.ts'
import { checkOpOf } from './verbs/check.ts'
import { editOptionsOf } from './verbs/talk.ts'
import { repoArg } from './verbs/code.ts'
import { clearable, clearableList, optFlag, optInt, optString, optStrings, refuse, wantString } from './verbs/common.ts'
import { USER, type Author } from '../rules.ts'

type Handler = (ctx: EffortsCtx, by: Author, a: Record<string, unknown>) => Promise<unknown>

const defined = <T extends Record<string, unknown>>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>

/** The requests, by name: each one the verb of the same name does. */
export const EFFORT_REQUESTS: ReadonlyArray<readonly [string, Handler]> = [
  ['list', async (c, _by, a) => {
    const page = await listEfforts(c, defined({ status: optString(a, 'status'), owner: optString(a, 'owner'), desk: optString(a, 'desk'), labels: optStrings(a, 'labels'), limit: optInt(a, 'limit'), cursor: optString(a, 'cursor') }))
    // Only the screen's: the verb's list does not carry it.
    return { ...page, efforts: page.efforts.map((s) => withChannelInfo(c.store, s)) }
  }],
  ['read', (c, _by, a) => readEffort(c, wantString(a, 'effort'))],
  ['create', (c, by, a) => createEffort(c, by, {
    title: wantString(a, 'title'),
    ...defined({ owner: optString(a, 'owner'), desk: optString(a, 'desk'), labels: optStrings(a, 'labels'), now: optString(a, 'now'), next: optString(a, 'next'), link: optString(a, 'link'), request: optString(a, 'request'), requestFrom: optString(a, 'request_from'), body: optString(a, 'body') }),
  })],
  ['set', (c, by, a) => setEffort(c, by, wantString(a, 'effort'), defined({
    title: clearable(a, 'title'), status: clearable(a, 'status'), now: clearable(a, 'now'), next: clearable(a, 'next'), link: clearable(a, 'link'),
    desk: clearable(a, 'desk'), labels: clearableList(a, 'labels'), request: clearable(a, 'request'), requestFrom: clearable(a, 'request_from'),
    // Only the screen's request carries this (the verbs of the agents do not read it).
    deskCreated: a.deskCreated === true ? true : undefined,
  }))],
  ['write', (c, by, a) => {
    if (typeof a.body !== 'string') refuse('bad-request', 'body: texto obrigatório (pode ser vazio)')
    return writeBody(c, by, wantString(a, 'effort'), a.body)
  }],
  ['owner', (c, by, a) => setOwner(c, by, wantString(a, 'effort'), wantString(a, 'agent'))],
  ['close', (c, by, a) => closeEffort(c, by, wantString(a, 'effort'))],
  ['reopen', (c, by, a) => reopenEffort(c, by, wantString(a, 'effort'))],
  ['tag', (c, by, a) => tagEffort(c, by, wantString(a, 'effort'), optStrings(a, 'add') ?? [], optStrings(a, 'remove') ?? [])],
  ['ask', (c, by, a) => askDecision(c, by, wantString(a, 'effort'), wantString(a, 'question'), optStrings(a, 'options'))],
  ['answer', (c, by, a) => answerDecision(c, by, wantString(a, 'effort'), wantString(a, 'decision'), defined({ answer: optString(a, 'answer'), choice: optInt(a, 'choice'), rev: optInt(a, 'rev') }))],
  ['edit_decision', (c, by, a) => editDecision(c, by, wantString(a, 'effort'), wantString(a, 'decision'), defined({ question: optString(a, 'question'), options: editOptionsOf(a), rev: optInt(a, 'rev') }))],
  ['unanswer', (c, by, a) => unanswerDecision(c, by, wantString(a, 'effort'), wantString(a, 'decision'))],
  ['note', (c, by, a) => noteEffort(c, by, wantString(a, 'effort'), wantString(a, 'text'))],
  ['activity', (c, _by, a) => activityOf(c, wantString(a, 'effort'), defined({ limit: optInt(a, 'limit'), before: optInt(a, 'before') }))],
  ['labels', (c) => labelsOf(c)],
  ['label', (c, by, a) => saveLabel(c, by, {
    text: wantString(a, 'text'), fg: wantString(a, 'fg'), bg: wantString(a, 'bg'),
    ...defined({ id: optString(a, 'id'), icon: optString(a, 'icon') }), ...(optFlag(a, 'pinned') ? { pinned: true } : {}),
  })],
  ['unlabel', (c, by, a) => removeLabel(c, by, wantString(a, 'id'))],
  ['attach', (c, by, a) => attachAny(c, by, wantString(a, 'effort'), defined({ path: optString(a, 'path'), name: optString(a, 'name'), content: optString(a, 'content') }))],
  ['rename_attachment', (c, by, a) => renameAttachment(c, by, wantString(a, 'effort'), wantString(a, 'from'), wantString(a, 'to'))],
  ['path', (c, _by, a) => pathOfEffort(c, wantString(a, 'effort'), optString(a, 'attachment'))],
  ['detach', async (c, by, a) => { await detachFile(c, by, wantString(a, 'effort'), wantString(a, 'name')); return { ok: true } }],
  ['code_add', (c, by, a) => addCode(c, by, wantString(a, 'effort'), { repo: repoArg(a), branch: wantString(a, 'branch'), ...defined({ delivery: optString(a, 'delivery'), pr: optString(a, 'pr') }) })],
  ['code_set', (c, by, a) => setCode(c, by, wantString(a, 'effort'), { repo: repoArg(a), ...defined({ branch: optString(a, 'branch'), delivery: clearable(a, 'delivery'), pr: clearable(a, 'pr') }) })],
  ['code_remove', (c, by, a) => removeCode(c, by, wantString(a, 'effort'), repoArg(a))],
  ['code', (c, _by, a) => codeOf(c, wantString(a, 'effort'), optFlag(a, 'fresh'))],
  ['code_probe', (c, _by, a) => codeProbe(c, wantString(a, 'path'))],
  ['code_many', (c, _by, a) => codeMany(c, optStrings(a, 'efforts') ?? [], optFlag(a, 'fresh'))],
  ['check', (c, by, a) => checkEffort(c, by, wantString(a, 'effort'), checkOpOf(a))],
]

const asRecord = (args: unknown): Record<string, unknown> => {
  if (args === undefined || args === null) return {}
  if (typeof args !== 'object' || Array.isArray(args)) throw new DoorError('bad-request', 'os argumentos do pedido são um objeto')
  return args as Record<string, unknown>
}

/** Registers the requests; each waits for `ready` (the record opens once tetherd owns its pipe). */
export function registerEffortRequests(api: Pick<TetherDaemon, 'requests'>, ready: Promise<EffortsCtx>): IDisposable[] {
  const person = (ctx: ExtRequestContext): void => {
    if (ctx.client !== 'app' && ctx.client !== 'remote') throw new DoorError('not-moderator' as ErrorCode, 'só a pessoa (no app ou de longe) faz pedidos de frentes')
  }
  return EFFORT_REQUESTS.map(([name, fn]) => api.requests.handle<unknown>(name, async (args, rctx) => {
    person(rctx)
    const c = await ready
    try {
      const a = asRecord(args)
      // From afar the cache answers: `fresh` runs git in every repository asked.
      return await fn(c, await authorOf(c, USER), rctx.client === 'remote' && 'fresh' in a ? { ...a, fresh: undefined } : a)
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code
      if (e instanceof DoorError || typeof code !== 'string') throw e
      throw new DoorError(code as ErrorCode, (e as Error).message)
    }
  }))
}
