// What is done with the boards, once: the screen's requests (requests.ts) and the agents' verbs (verbs.ts) both call these, so
// a board is made, read and changed by one code path whoever asks. Each takes the arguments as they came (`unknown`) and reads
// them with the schema's own `readArgs`; who may ask is decided by the caller of this file, never here.
import type { IssuesDoor } from '../../issues/daemon.ts'
import { stagesOf, type Env, type Stage } from '../filter-rules.ts'
import { BoardError, readArgs, type BoardRecord } from '../schema.ts'
import { firstPage } from './listing.ts'
import type { BoardsStore } from './store.ts'
import type { Watches } from './watching.ts'

export interface BoardsCtx { store: BoardsStore; door: Pick<IssuesDoor, 'list' | 'onChange'>; watches: Watches; now(): number
  /** Where a slot works: the daemon's slots (the `dir` condition and the folders to choose from). */
  env?: Env
  /** The name of a slot id, for the sentence of a filter. */
  names?: (slot: string) => string }

export function mustBoard(c: Pick<BoardsCtx, 'store'>, id: string): BoardRecord {
  const b = c.store.get(id)
  if (!b) throw new BoardError('no-board', `não há quadro ${id}; use a lista de quadros para ver os que existem`)
  return b
}

export const createBoard = async (c: Pick<BoardsCtx, 'store'>, raw: unknown): Promise<BoardRecord> => c.store.create(readArgs('create', raw))
export const listBoards = (c: Pick<BoardsCtx, 'store'>, raw: unknown): { boards: BoardRecord[]; broken: { id: string; reason: string }[] } => {
  readArgs('list', raw)
  return { boards: c.store.list(), broken: c.store.broken().map((b) => ({ id: b.id, reason: b.reason })) }
}
export const readBoardRecord = (c: Pick<BoardsCtx, 'store'>, raw: unknown): BoardRecord => mustBoard(c, readArgs('read', raw).id)
export async function setBoard(c: Pick<BoardsCtx, 'store'>, raw: unknown): Promise<BoardRecord> {
  const { id, ...patch } = readArgs('set', raw)
  return c.store.set(id, patch)
}
export async function removeBoard(c: Pick<BoardsCtx, 'store'>, raw: unknown): Promise<void> {
  await c.store.remove(readArgs('remove', raw).id)
}

/** How many issues each column of the board holds (the first page of each, which says its total): from memory, no dump. */
export async function countsOf(c: BoardsCtx, b: BoardRecord): Promise<Partial<Record<Stage, number>>> {
  const now = c.now()
  const pages = await Promise.all(stagesOf(b.filter).map((s) => firstPage(c.door, b.filter, s, 1, now, c.env)))
  return Object.fromEntries(pages.map((p) => [p.stage, p.total]))
}
