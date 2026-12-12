// The screen's requests over the extension seam of the pipe: the person's only (`app`, or `remote` from afar); any other client
// gets `not-moderator`. The boards' records are `create`, `list`, `read`, `set`, `remove`; the board's issues are `issues` and
// `more` (per stage, newest first); `watch` and `unwatch` say which boards a connection is looking at, so the daemon tells
// only about those. The board reads the issues and never writes in them.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { ExtRequestContext } from '../../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { ErrorCode } from '../../../src/daemon/protocol.ts'
import type { IssuesDoor } from '../../issues/daemon.ts'
import { stagesOf, type Env } from '../filter-rules.ts'
import { BoardError, PER_DEFAULT, readArgs, type BoardRecord } from '../schema.ts'
import { firstPage, foldersOf, pageAfter } from './listing.ts'
import type { BoardsStore } from './store.ts'
import type { Watches } from './watching.ts'

export interface BoardsCtx { store: BoardsStore; door: Pick<IssuesDoor, 'list' | 'onChange'>; watches: Watches; now(): number
  /** Where a slot works: the daemon's slots (the `dir` condition and the folders to choose from). */
  env?: Env }

const must = (c: BoardsCtx, id: string): BoardRecord => {
  const b = c.store.get(id)
  if (!b) throw new BoardError('no-board', `não há quadro ${id}; use a lista de quadros para ver os que existem`)
  return b
}
const connOf = (r: ExtRequestContext): number => {
  if (r.conn === undefined) throw new DoorError('bad-request' as ErrorCode, 'conexão sem número')
  return r.conn
}

type Handler = (c: BoardsCtx, args: unknown, rctx: ExtRequestContext) => Promise<unknown> | unknown

export const BOARD_REQUESTS: ReadonlyArray<readonly [string, Handler]> = [
  ['create', async (c, a) => { const x = readArgs('create', a); return { board: await c.store.create(x) } }],
  ['list', (c, a) => { readArgs('list', a); return { boards: c.store.list(), broken: c.store.broken().map((b) => ({ id: b.id, reason: b.reason })) } }],
  ['read', (c, a) => ({ board: must(c, readArgs('read', a).id) })],
  ['set', async (c, a) => { const { id, ...patch } = readArgs('set', a); return { board: await c.store.set(id, patch) } }],
  ['remove', async (c, a) => { const { id } = readArgs('remove', a); await c.store.remove(id); return {} }],
  ['issues', async (c, a) => {
    const { id, per = PER_DEFAULT } = readArgs('issues', a)
    const b = must(c, id)
    const now = c.now()
    // Read after the record: a stage is a read of the issues' memory, so the stages go together.
    const stages = await Promise.all(stagesOf(b.filter).map((s) => firstPage(c.door, b.filter, s, per, now, c.env)))
    return { id, rev: b.rev, stages }
  }],
  ['more', async (c, a) => {
    const { id, stage, after, per = PER_DEFAULT } = readArgs('more', a)
    const b = must(c, id)
    if (!stagesOf(b.filter).includes(stage)) throw new BoardError('bad-arg', `more: o filtro do quadro não deixa entrar o momento ${stage}`)
    return { id, stage, ...(await pageAfter(c.door, b.filter, stage, after, per, c.now(), c.env)) }
  }],
  // The projects to choose from: the folders that really appear among the owners of the issues (read from memory, one scan per gesture).
  ['folders', async (c, a) => { readArgs('folders', a); return { folders: await foldersOf(c.door, c.env) } }],
  ['watch', (c, a, r) => { const { id } = readArgs('watch', a); must(c, id); c.watches.watch(id, connOf(r)); return {} }],
  ['unwatch', (c, a, r) => { c.watches.unwatch(readArgs('unwatch', a).id, connOf(r)); return {} }],
]

/** Registers the requests; each waits for `ready` (the records open once tetherd owns its pipe). */
export function registerBoardRequests(api: Pick<TetherDaemon, 'requests'>, ready: Promise<BoardsCtx>): IDisposable[] {
  const person = (ctx: ExtRequestContext): void => {
    if (ctx.client !== 'app' && ctx.client !== 'remote') throw new DoorError('not-moderator' as ErrorCode, 'só a pessoa (no app ou de longe) faz pedidos de quadros')
  }
  return BOARD_REQUESTS.map(([name, fn]) => api.requests.handle<unknown>(name, async (args, rctx) => {
    person(rctx)
    const c = await ready
    try {
      return await fn(c, args ?? {}, rctx)
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code
      if (e instanceof DoorError || typeof code !== 'string') throw e
      throw new DoorError(code as ErrorCode, (e as Error).message)
    }
  }))
}
