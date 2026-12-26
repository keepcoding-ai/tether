// What is done with the boards, once: the screen's requests (requests.ts) and the agents' verbs (verbs.ts) both call these, so
// a board is made, read and changed by one code path whoever asks. Each takes the arguments as they came (`unknown`) and reads
// them with the schema's own `readArgs`; who may ask is decided by the caller of this file, never here.
import type { IssuesDoor } from '../../issues/daemon.ts'
import type { IssueDocument } from '../../issues/schema.ts'
import { stagesOf, type Env, type Stage } from '../filter-rules.ts'
import { base36, defaultRandom } from '../../../app/shared/records/ids.ts'
import type { DeliveryAbout, DoorDelivery } from '../../../src/daemon/door/types.ts'
import { handLine, handSay, keepAway, lateOf, lookOf, mergeHands, noticeOf, planHand, type Hand, type HandLook } from '../hand-rules.ts'
import { ASK_ABOVE } from '../many-rules.ts'
import { fullOrder, orderItems, trimOrder } from '../order-rules.ts'
import { BoardError, readArgs, type BoardRecord } from '../schema.ts'
import { ownerHere } from '../../issues/away-rules.ts'
import type { Summary } from '../../issues/schema.ts'
import { issueNamed, issueNo, STAGE_NAME } from '../../issues/words.ts'
import type { ManyDesks } from '../away-refs.ts'
import type { Focus } from './focus.ts'
import { firstPage, scanSummaries } from './listing.ts'
import { listInSight, type OrderNotices } from './order-notice.ts'
import type { BoardsStore } from './store.ts'
import type { BoardTravel, TravelState } from './travel.ts'
import type { Watches } from './watching.ts'

export type HandDelivery = Pick<DoorDelivery, 'deliver' | 'pending' | 'cancel'>

/** The code the issues' door refuses with while no record is open: it says nothing of the issue asked. */
export const NO_RECORD = 'moving'

export interface BoardsCtx { store: BoardsStore; door: BoardDoor; watches: Watches; now(): number
  /** The daemon's delivery service: the notice of a hand-over goes through it (absent where the tether has none). */
  delivery?: HandDelivery
  /** Where a slot works: the daemon's slots (the `dir` condition and the folders to choose from). */
  env?: Env
  /** The name of a slot id, for the sentence of a filter. */
  names?: (slot: string) => string
  /** The names more than one desk here has. */
  manyDesks?: ManyDesks
  /** An agent by slot id, else by a name only one live agent has (the verbs say "knot"); undefined when there is none. */
  agents?: (ref: string) => { id: string; name: string } | undefined
  /** What the screen told: the board touched last and what is chosen in each list. Memory only. */
  focus?: Focus
  /** The notice of a changed order of a delivered list (2 s after the last move). */
  orders?: OrderNotices
  /** The boards going to her other machines (absent: this tether has no synced folder). */
  travel?: BoardTravel }

/** What the boards need of the issues' door: the reads, and (when the door has them) the person's acts and the word that its record opened. */
export type BoardDoor = Pick<IssuesDoor, 'list' | 'onChange'> & Partial<Pick<IssuesDoor, 'read' | 'resolve' | 'approve' | 'returnItem' | 'set' | 'close' | 'reopen' | 'desk' | 'suspend' | 'resume' | 'onOpen'>>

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
export async function setBoard(c: Pick<BoardsCtx, 'store' | 'orders'>, raw: unknown): Promise<BoardRecord> {
  const { id, ...patch } = readArgs('set', raw)
  const before = c.store.get(id)
  const after = await c.store.set(id, patch)
  c.orders?.touch(before, after)
  return after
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

/** How the boards travel, for the screen. The question also starts them when she has just said they may (the daemon hears no change of a setting). */
export async function travelState(c: Pick<BoardsCtx, 'travel'>, raw: unknown): Promise<TravelState | { kind: 'off' }> {
  readArgs('travel', raw)
  return c.travel ? c.travel.look() : { kind: 'off' }
}
const mustTravel = (c: Pick<BoardsCtx, 'travel'>): BoardTravel => {
  if (c.travel?.kind() !== 'on') throw new BoardError('bad-arg', 'os quadros não viajam nesta máquina')
  return c.travel
}
export const travelRestore = (c: Pick<BoardsCtx, 'travel'>, raw: unknown): Promise<TravelState> => { const { ids } = readArgs('travel-restore', raw); return mustTravel(c).restore(ids) }
export const travelAllow = (c: Pick<BoardsCtx, 'travel'>, raw: unknown): Promise<TravelState> => { const { id, finding } = readArgs('travel-allow', raw); return mustTravel(c).allow(id, finding) }
export const travelSeen = (c: Pick<BoardsCtx, 'travel'>, raw: unknown): Promise<TravelState> => { const { id, beside } = readArgs('travel-seen', raw); return mustTravel(c).seen(id, beside) }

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
    if (a.do === 'tags' && a.tags === undefined) throw new BoardError('bad-arg', 'act tags: diga as etiquetas que a issue deve ficar tendo')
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
/** What a notice of a board is about, and the verb that reads it. */
export const aboutBoard = (id: string): DeliveryAbout => ({ kind: 'board', id, open: { ns: 'boards', verb: 'read', args: { board: id } } })

export async function handOver(c: Pick<BoardsCtx, 'store' | 'now' | 'delivery' | 'orders'> & Partial<Pick<BoardsCtx, 'door' | 'env'>>, raw: unknown): Promise<HandAnswer> {
  const a = readArgs('hand', raw)
  const b = mustBoard(c, a.id)
  c.orders?.forget(a.id, a.agent) // the hand-over's own notice carries the whole list: an order notice still due would only repeat it
  const was = b.hands ?? []
  const ids = a.items.map((x) => x.id)
  const hand: Hand = { id: `h_${base36(defaultRandom, 7)}`, agent: a.agent, name: a.name, ids, had: [...new Set([...a.had, ...ids])], at: new Date(c.now()).toISOString(), moved: a.moved.filter((m) => ids.includes(m.id)) }
  const hands = keepAway(was, mergeHands(was, hand))
  const board = await c.store.setHands(a.id, hands)
  let told: HandAnswer['told'] = 'none'
  if (c.delivery) {
    try {
      // Which numbers two issues have is asked now: the screen may have read its list before the other one came.
      const twins = new Set(c.door ? (await scanSummaries(c.door, b.filter, c.now(), c.env).catch(() => [])).flatMap((s) => (s.twin ? [s.id] : [])) : [])
      const items = a.items.map((x) => (twins.has(x.id) ? { ...x, twin: true as const } : x))
      const r = await c.delivery.deliver(a.agent, { kind: 'notice', from: { name: 'tether', id: 'tether', role: 'system' }, body: noticeOf(b.name, items), about: aboutBoard(a.id) })
      told = r.state === 'queued' ? 'queued' : r.state === 'dropped' ? 'dropped' : 'sent'
      if (r.state === 'queued') remember(hand.id, a.agent, r.id)
    } catch { told = 'dropped' }
  }
  return { hand: hands.find((h) => h.agent === a.agent) ?? hand, was: [...was], board, told }
}

/** The board's deliveries as given (ending one, including the new ones, the undo of a hand-over); `cancel` takes back a notice still waiting. */
export async function setHands(c: Pick<BoardsCtx, 'store' | 'delivery' | 'orders'>, raw: unknown): Promise<{ board: BoardRecord }> {
  const a = readArgs('hands', raw)
  const before = mustBoard(c, a.id)
  const board = await c.store.setHands(a.id, keepAway(before.hands, a.hands))
  // A delivery that ended takes its order notice with it; one whose issues changed (the late ones come in) tells the new order, once.
  for (const h of before.hands ?? []) if (!a.hands.some((x) => x.agent === h.agent)) c.orders?.forget(a.id, h.agent)
  c.orders?.touch(before, board)
  const w = a.cancel ? waiting.get(a.cancel) : undefined
  if (w && c.delivery) {
    waiting.delete(a.cancel!)
    try { if (c.delivery.pending(w.slot).some((r) => r.id === w.receipt)) c.delivery.cancel(w.receipt) } catch { /* the notice already went: nothing to take back */ }
  }
  return { board }
}

/** What the delivered issues that left the cut are now (the closed ones are not in the cut): one read of each, for the person's own list. */
export async function handState(c: Pick<BoardsCtx, 'door'>, raw: unknown): Promise<{ issues: { id: string; number: number; title: string; stage: string; owner?: string; withYou: number; paused: boolean }[] }> {
  const { ids } = readArgs('handstate', raw)
  const d = c.door.read ?? noActs
  const out = await Promise.all(ids.map(async (id) => {
    try {
      const s = (await d(id)).summary
      return [{ id, number: s.number, title: s.title, stage: s.stage, ...(ownerHere(s) ? { owner: s.owner! } : {}), withYou: s.withYou, paused: s.pause !== undefined }]
    } catch (e) {
      if ((e as { code?: unknown } | null)?.code === NO_RECORD) throw e
      return []
    }
  }))
  return { issues: out.flat() }
}

// ---- what the screen told, and the verbs of the list (slice Q6, step 3) ---------------------------------------

/** The screen's choice in a board's list, at a change of it (a count, and the ids while they are few). */
export function setChoice(c: Pick<BoardsCtx, 'store' | 'focus'>, raw: unknown, conn: number | undefined): Record<string, never> {
  const a = readArgs('choice', raw)
  mustBoard(c, a.id)
  c.focus?.choose(a.id, conn, a.ids, a.n)
  return {}
}

/** The board a verb means when it names none: the one the person touched last on her screen (and the answer says which). */
export function lastBoardId(c: Pick<BoardsCtx, 'focus'>): string {
  const last = c.focus?.last
  if (!last) throw new BoardError('bad-arg', 'qual quadro? A pessoa ainda não tocou em nenhum quadro na tela: diga o quadro (`boards_list` mostra os que há)')
  return last
}

/** "#12", "12", "issue#12" or the id, among the list's rows. A number that two of them have is refused: which one is for whoever asks to say. */
function rowOf(rows: readonly Summary[], ref: string): Summary | undefined {
  const t = ref.trim()
  const byId = rows.find((s) => s.id === t)
  if (byId) return byId
  const n = Number(/^(?:issue)?#?(\d+)$/i.exec(t)?.[1] ?? 0)
  const found = n > 0 ? rows.filter((s) => s.number === n) : []
  if (found.length > 1) throw new BoardError('ambiguous', `${issueNo(n)} é o número de ${found.length} issues desta lista: ${found.map((s) => `${s.id} "${s.title}" (${STAGE_NAME[s.stage]}, criada em ${s.created.slice(0, 10)})`).join('; ')}. Repita com o id da que você quer`)
  return found[0]
}

export interface OrderAnswer { board: BoardRecord; changed: boolean; placed: Summary[]; missing: string[] }

/** The board's list in the order given: those named first in that order, the rest after in the order they had; the same code as a drag, over `set`. */
export async function orderList(c: BoardsCtx, b: BoardRecord, refs: readonly string[]): Promise<OrderAnswer> {
  const rows = orderItems(b.order, (await scanSummaries(c.door, b.filter, c.now(), c.env)))
  const placed: Summary[] = []
  const missing: string[] = []
  for (const r of refs) { const s = rowOf(rows, r); if (!s) missing.push(r); else if (!placed.includes(s)) placed.push(s) }
  if (placed.length === 0) return { board: b, changed: false, placed, missing }
  const full = fullOrder(b.order, rows.map((s) => s.id))
  const named = new Set(placed.map((s) => s.id))
  const next = trimOrder([...placed.map((s) => s.id), ...full.filter((id) => !named.has(id))], new Set(rows.map((s) => s.id)))
  const same = next.length === full.length && next.every((x, i) => x === full[i])
  if (same) return { board: b, changed: false, placed, missing }
  return { board: await setBoard(c, { id: b.id, order: next }), changed: true, placed, missing }
}

export interface HandVerbAnswer { board: BoardRecord; said: string; handed: number; failed: number; told: HandAnswer['told']; agent: { id: string; name: string } }

/** What "essas" means for a verb: the issues the person has chosen in this list, in the order of the list; the refusal says what to ask. */
function chosenRows(c: Pick<BoardsCtx, 'focus'>, b: BoardRecord, list: readonly Summary[]): Summary[] {
  const ch = c.focus?.chosenIn(b.id)
  if (!ch) throw new BoardError('bad-arg', `nada está escolhido na tela no quadro “${b.name}” (${b.id}): pergunte à pessoa quais issues, ou, se for a lista toda, use all`)
  if (ch.n > ASK_ABOVE) throw new BoardError('bad-arg', `a pessoa escolheu ${ch.n} issues no quadro “${b.name}”, mais de ${ASK_ABOVE}: pergunte se é isso mesmo e, se for, entregue a lista toda com all`)
  const set = new Set(ch.ids)
  return list.filter((s) => set.has(s.id))
}

/**
 * The screen's own "Entregar a…": the owner rule (no owner, or planning, passes; started with another stays, and is in the delivery
 * all the same), one owner change for each that passes, the record in the board and the one notice. The list is as in sight.
 */
export async function handByVerb(c: BoardsCtx, b: BoardRecord, a: { agent: string; ids?: readonly string[]; all?: boolean }): Promise<HandVerbAnswer> {
  const who = c.agents ? c.agents(a.agent) : { id: a.agent, name: c.names?.(a.agent) ?? a.agent }
  if (!who) throw new BoardError('bad-arg', `nenhum agente vivo se chama "${a.agent}" nem tem esse id de painel; confira o nome na guia dele`)
  const list = await listInSight(c, b)
  let picked: Summary[]
  if (a.all) picked = list
  else if (a.ids) {
    if (a.ids.length > ASK_ABOVE) throw new BoardError('bad-arg', `são ${a.ids.length} issues, mais de ${ASK_ABOVE}: pergunte à pessoa se é isso mesmo e, se for, entregue a lista toda com all`)
    const want = new Set<string>()
    const lost: string[] = []
    for (const r of a.ids) { const s = rowOf(list, r); if (s) want.add(s.id); else lost.push(r) }
    if (want.size === 0) throw new BoardError('bad-arg', `nenhuma dessas está na lista aberta do quadro “${b.name}”: ${lost.join(', ')}`)
    picked = list.filter((s) => want.has(s.id))
  } else picked = chosenRows(c, b, list)
  const plan = planHand(picked, who.id, who.name, false)
  if (!plan) throw new BoardError('bad-arg', `não há issue aberta para entregar no quadro “${b.name}”`)
  const moved: { id: string; from?: string }[] = []
  let failed = 0
  for (let i = 0; i < plan.plan.steps.length; i += 4) {
    await Promise.all(plan.plan.steps.slice(i, i + 4).map(async (st) => {
      try { await actOnIssue(c, st.fwd); moved.push({ id: st.issue, ...(st.back.owner ? { from: st.back.owner } : {}) }) } catch { failed++ }
    }))
  }
  const r = await handOver(c, { id: b.id, agent: who.id, name: who.name, items: plan.items, had: list.map((s) => s.id), moved })
  const said = handSay(plan.split, who.name, (slot) => c.names?.(slot) ?? slot)
  return { board: r.board, said, handed: plan.items.length, failed, told: r.told, agent: who }
}

/** Where the delivery stands, in the screen's own words ("Com knot: 2 de 7 já foram"); undefined when nothing was handed over. One read of the cut, and one of each delivered issue that left it. */
export async function handCount(c: BoardsCtx, b: BoardRecord): Promise<{ text: string; dim: string; late: number } | undefined> {
  const hands = b.hands ?? []
  if (hands.length === 0) return undefined
  const cut = await scanSummaries(c.door, b.filter, c.now(), c.env)
  const looks = new Map<string, HandLook>(cut.map((s) => [s.id, lookOf(s)]))
  const away = [...new Set(hands.flatMap((h) => h.ids).filter((id) => !looks.has(id)))]
  for (let i = 0; i < away.length; i += 200) for (const x of (await handState(c, { ids: away.slice(i, i + 200) })).issues) looks.set(x.id, { number: x.number, title: x.title, stage: x.stage as Summary['stage'], ...(x.owner ? { owner: x.owner } : {}), withYou: x.withYou, paused: x.paused })
  const say = handLine(hands, (id) => looks.get(id), lateOf(hands, cut).length, (slot) => c.names?.(slot) ?? slot)
  return say ? { text: say.text, dim: say.dim, late: say.late } : undefined
}

/** The chosen issues as an agent names them ("#12, #7"), in the order of the list: one read of each (20 at most). */
export async function chosenNumbers(c: Pick<BoardsCtx, 'door'>, ids: readonly string[]): Promise<string> {
  const d = c.door.read
  const out = await Promise.all(ids.map(async (id) => { try { return d ? issueNamed((await d(id)).summary) : id } catch { return id } }))
  return out.join(', ')
}
