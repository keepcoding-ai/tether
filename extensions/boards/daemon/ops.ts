// What is done with the boards, once: the screen's requests (requests.ts) and the agents' verbs (verbs.ts) both call these, so
// a board is made, read and changed by one code path whoever asks. Each takes the arguments as they came (`unknown`) and reads
// them with the schema's own `readArgs`; who may ask is decided by the caller of this file, never here.
import type { IssuesDoor } from '../../issues/daemon.ts'
import type { IssueDocument } from '../../issues/schema.ts'
import { stagesOf, type Env, type Stage } from '../filter-rules.ts'
import { base36, defaultRandom } from '../../../app/shared/records/ids.ts'
import type { DoorDelivery } from '../../../src/daemon/door/types.ts'
import { HAND_MAX, mergeHands, noticeOf, type Hand } from '../hand-rules.ts'
import { BoardError, readArgs, type BoardRecord } from '../schema.ts'
import { firstPage } from './listing.ts'
import type { BoardsStore } from './store.ts'
import type { Watches } from './watching.ts'

export type HandDelivery = Pick<DoorDelivery, 'deliver' | 'pending' | 'cancel'>

export interface BoardsCtx { store: BoardsStore; door: BoardDoor; watches: Watches; now(): number
  /** The daemon's delivery service: the notice of a hand-over goes through it (absent where the tether has none). */
  delivery?: HandDelivery
  /** Where a slot works: the daemon's slots (the `dir` condition and the folders to choose from). */
  env?: Env
  /** The name of a slot id, for the sentence of a filter. */
  names?: (slot: string) => string }

/** What the boards need of the issues' door: the reads, and (when the door has them) the person's acts. */
export type BoardDoor = Pick<IssuesDoor, 'list' | 'onChange'> & Partial<Pick<IssuesDoor, 'read' | 'resolve' | 'approve' | 'returnItem' | 'set' | 'close' | 'reopen' | 'desk' | 'suspend' | 'resume'>>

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

const noActs = (): never => { throw new BoardError('bad-arg', 'a porta das issues não traz os atos da pessoa; atualize o tetherd') }

/** The issue whole, with its requests: one read, for the one the person opens (the summaries carry no request). */
export async function peekIssue(c: Pick<BoardsCtx, 'door'>, raw: unknown): Promise<IssueDocument> {
  const { issue } = readArgs('peek', raw)
  const d = c.door.read ?? noActs
  return d(issue)
}

/**
 * The person's act on an issue, the issues' own operation under her name (the tether line to the owner goes from there, once).
 * The board decides nothing: this runs only for a gesture of hers, and a stage changes only as the issue's rules say of the act
 * (a close she asked for, and the reopen that takes it back). One request is one act on one issue.
 */
export async function actOnIssue(c: Pick<BoardsCtx, 'door'>, raw: unknown): Promise<{ stage: string; withYou: number }> {
  const a = readArgs('act', raw)
  const d = c.door
  if (a.do === 'desk') {
    if (!d.desk) return noActs()
    if (a.desk === undefined) throw new BoardError('bad-arg', 'act desk: diga a mesa (o id dela; vazio tira a issue de toda mesa)')
    const r = await d.desk(a.issue, a.desk)
    return { stage: r.summary.stage, withYou: r.summary.withYou }
  }
  if (a.do === 'suspend' || a.do === 'resume') {
    if (!d.suspend || !d.resume) return noActs()
    // One issue per request: the filter of the issues cannot name chosen ids, so a batch of the person's choice is one act on each.
    const r = a.do === 'suspend' ? await d.suspend({ issue: a.issue, ...(a.text?.trim() ? { reason: a.text } : {}) }) : await d.resume({ issue: a.issue })
    const o = r.outcomes[0]
    if (!o) throw new BoardError('bad-arg', `act ${a.do}: a issue não foi achada`)
    return { stage: o.summary.stage, withYou: o.summary.withYou }
  }
  if (a.do === 'tags' || a.do === 'owner' || a.do === 'close' || a.do === 'reopen') {
    if (!d.set || !d.close || !d.reopen) return noActs()
    if (a.do === 'tags' && a.tags === undefined) throw new BoardError('bad-arg', 'act tags: diga as tags que a issue deve ficar tendo')
    if (a.do === 'owner' && a.owner === undefined) throw new BoardError('bad-arg', 'act owner: diga quem dirige (o id do painel do agente)')
    const r = a.do === 'tags' ? await d.set({ issue: a.issue, tags: a.tags ?? [] })
      : a.do === 'owner' ? await d.set({ issue: a.issue, owner: a.owner ?? '' })
        : a.do === 'close' ? await d.close({ issue: a.issue })
          : await d.reopen({ issue: a.issue })
    return { stage: r.summary.stage, withYou: r.summary.withYou }
  }
  if (!d.resolve || !d.approve || !d.returnItem) return noActs()
  if (a.item === undefined) throw new BoardError('bad-arg', `act ${a.do}: diga o item (o pedido da issue) a que o ato se refere`)
  const r = a.do === 'answer' ? await d.resolve({ issue: a.issue, item: a.item, ...(a.text ? { answer: a.text } : {}) })
    : a.do === 'unanswer' ? await d.resolve({ issue: a.issue, item: a.item, reopen: true })
      : a.do === 'approve' ? await d.approve({ issue: a.issue, items: [a.item] })
        : await d.returnItem({ issue: a.issue, item: a.item, ...(a.text ? { note: a.text } : {}) })
  return { stage: r.summary.stage, withYou: r.summary.withYou }
}

// ---- handing the list to an agent (slice Q6) -------------------------------------------------------------

/** The notices still waiting, by delivery id: what `cancel` needs to take one back. Memory only, the last NOTICES kept. */
const NOTICES = 200
const waiting = new Map<string, { slot: string; receipt: string }>()
const remember = (hand: string, slot: string, receipt: string): void => {
  waiting.set(hand, { slot, receipt })
  while (waiting.size > NOTICES) waiting.delete(waiting.keys().next().value as string)
}

export interface HandAnswer { hand: Hand; was: Hand[]; board: BoardRecord; told: 'queued' | 'sent' | 'dropped' | 'none' }

/**
 * The delivery is kept in the board and the agent is told ONCE, with the ordered list. The owners changed before, by `act`, one
 * by one; this only records which and from what. Telling never fails the record: a notice that did not go is said in `told`.
 */
export async function handOver(c: Pick<BoardsCtx, 'store' | 'now' | 'delivery'>, raw: unknown): Promise<HandAnswer> {
  const a = readArgs('hand', raw)
  const b = mustBoard(c, a.id)
  const was = b.hands ?? []
  const ids = a.items.map((x) => x.id)
  const hand: Hand = { id: `h_${base36(defaultRandom, 7)}`, agent: a.agent, name: a.name, ids, had: [...new Set([...a.had, ...ids])], at: new Date(c.now()).toISOString(), moved: a.moved.filter((m) => ids.includes(m.id)) }
  const hands = mergeHands(was, hand).slice(-HAND_MAX)
  const board = await c.store.setHands(a.id, hands)
  let told: HandAnswer['told'] = 'none'
  if (c.delivery) {
    try {
      const r = await c.delivery.deliver(a.agent, { kind: 'notice', from: { name: 'tether', id: 'tether', role: 'system' }, body: noticeOf(b.name, a.items) })
      told = r.state === 'queued' ? 'queued' : r.state === 'dropped' ? 'dropped' : 'sent'
      if (r.state === 'queued') remember(hand.id, a.agent, r.id)
    } catch { told = 'dropped' }
  }
  return { hand: hands.find((h) => h.agent === a.agent) ?? hand, was: [...was], board, told }
}

/** The board's deliveries as given (ending one, including the new ones, the undo of a hand-over); `cancel` takes back a notice still waiting. */
export async function setHands(c: Pick<BoardsCtx, 'store' | 'delivery'>, raw: unknown): Promise<{ board: BoardRecord }> {
  const a = readArgs('hands', raw)
  mustBoard(c, a.id)
  const board = await c.store.setHands(a.id, a.hands)
  const w = a.cancel ? waiting.get(a.cancel) : undefined
  if (w && c.delivery) {
    waiting.delete(a.cancel!)
    try { if (c.delivery.pending(w.slot).some((r) => r.id === w.receipt)) c.delivery.cancel(w.receipt) } catch { /* the notice already went: nothing to take back */ }
  }
  return { board }
}

/** What the delivered issues that left the cut are now (the closed ones are not in the cut): one read of each, for the person's own list. */
export async function handState(c: Pick<BoardsCtx, 'door'>, raw: unknown): Promise<{ issues: { id: string; title: string; stage: string; owner?: string; withYou: number; paused: boolean }[] }> {
  const { ids } = readArgs('handstate', raw)
  const d = c.door.read ?? noActs
  const out = await Promise.all(ids.map(async (id) => {
    try {
      const s = (await d(id)).summary
      return [{ id, title: s.title, stage: s.stage, ...(s.owner ? { owner: s.owner } : {}), withYou: s.withYou, paused: s.pause !== undefined }]
    } catch { return [] }
  }))
  return { issues: out.flat() }
}
