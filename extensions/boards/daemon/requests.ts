// The screen's requests over the extension seam of the pipe: the person's only (`app`, or `remote` from afar); any other client
// gets `not-moderator` (agents have the verbs of verbs.ts, over the same operations of ops.ts). The boards' records are `create`, `list`, `read`, `set`, `remove`; the board's issues are `issues` and
// `more` (per stage, newest first); `watch` and `unwatch` say which boards a connection is looking at, so the daemon tells
// only about those. The board reads the issues and never writes in them.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { ExtRequestContext } from '../../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { ErrorCode } from '../../../src/daemon/protocol.ts'
import { stagesOf } from '../filter-rules.ts'
import { BoardError, PER_DEFAULT, readArgs } from '../schema.ts'
import { firstPage, foldersOf, pageAfter } from './listing.ts'
import { actOnIssue, createBoard, setChoice, handOver, handState, setHands, listBoards, mustBoard as must, peekIssue, readBoardRecord, removeBoard, setBoard, travelAllow, travelRestore, travelSeen, travelState, type BoardsCtx } from './ops.ts'

export type { BoardsCtx }

const connOf = (r: ExtRequestContext): number => {
  if (r.conn === undefined) throw new DoorError('bad-request' as ErrorCode, 'conexão sem número')
  return r.conn
}

type Handler = (c: BoardsCtx, args: unknown, rctx: ExtRequestContext) => Promise<unknown> | unknown

export const BOARD_REQUESTS: ReadonlyArray<readonly [string, Handler]> = [
  ['create', async (c, a) => ({ board: await createBoard(c, a) })],
  ['list', (c, a) => listBoards(c, a)],
  ['read', (c, a) => ({ board: readBoardRecord(c, a) })],
  ['set', async (c, a) => ({ board: await setBoard(c, a) })],
  ['remove', async (c, a) => { await removeBoard(c, a); return {} }],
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
  ['peek', async (c, a) => ({ doc: await peekIssue(c, a) })],
  ['act', async (c, a) => actOnIssue(c, a)],
  ['hand', async (c, a) => handOver(c, a)],
  ['hands', async (c, a) => setHands(c, a)],
  ['handstate', async (c, a) => handState(c, a)],
  ['travel', (c, a) => travelState(c, a)],
  ['travel-restore', (c, a) => travelRestore(c, a)],
  ['travel-allow', (c, a) => travelAllow(c, a)],
  ['travel-seen', (c, a) => travelSeen(c, a)],
  // What she has chosen now: said at a change of the choice only; the verbs read it as "essas".
  ['choice', (c, a, r) => setChoice(c, a, r.conn)],
]

/** The requests that name a board and are a gesture of the person's on it: the one touched last is the one a verb means when it names none. */
const TOUCHING = new Set(['watch', 'set', 'hand', 'hands', 'choice'])

/**
 * The acts a device from afar (`remote`) may do on an issue of a board: what changes its stage as the issue's rules say (close,
 * reopen, an answer, an approval, a return) and its tags. Taking an answer back, the desk, who owns it and the pauses are of the
 * person at the machine.
 */
export const REMOTE_ACTS: readonly string[] = ['close', 'reopen', 'answer', 'approve', 'return', 'tags']

/** Registers the requests; each waits for `ready` (the records open once tetherd owns its pipe). */
export function registerBoardRequests(api: Pick<TetherDaemon, 'requests'>, ready: Promise<BoardsCtx>): IDisposable[] {
  const person = (ctx: ExtRequestContext): void => {
    if (ctx.client !== 'app' && ctx.client !== 'remote') throw new DoorError('not-moderator' as ErrorCode, 'só a pessoa (no app ou de longe) faz pedidos de quadros')
  }
  return BOARD_REQUESTS.map(([name, fn]) => api.requests.handle<unknown>(name, async (args, rctx) => {
    person(rctx)
    if (name === 'act' && rctx.client === 'remote') {
      const act = (args as { do?: unknown } | null | undefined)?.do
      if (typeof act !== 'string' || !REMOTE_ACTS.includes(act)) throw new DoorError('bad-arg' as ErrorCode, `act: de longe só ${REMOTE_ACTS.join(', ')}; ${typeof act === 'string' ? `"${act}"` : 'esse ato'} só na máquina`)
    }
    const c = await ready
    try {
      const out = await fn(c, args ?? {}, rctx)
      const id = TOUCHING.has(name) ? (args as { id?: unknown } | null | undefined)?.id : undefined
      if (typeof id === 'string') c.focus?.touch(id)
      return out
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code
      if (e instanceof DoorError || typeof code !== 'string') throw e
      throw new DoorError(code as ErrorCode, (e as Error).message)
    }
  }))
}
