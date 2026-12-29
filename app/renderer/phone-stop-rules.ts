// Stopping agents from the phone (phone-stop.ts), pure: who is listed, what each answer of the house is told as, how "Parar
// todos" is asked for and how far it got. The turn being over is not a stop seen: at the deadline the house sends its key and closes
// the turn itself, so who stopped is told apart from who was only ordered to.
import type { PauseBatch, PauseEntry } from '../../src/daemon/pause.ts'
import type { Reply } from '../../src/daemon/protocol.ts'
import type { PersonInterrupted } from '../../extensions/for-agents/daemon/interrupt-act.ts'
import type { RequestBody } from '../shared/api.ts'
import type { DialogSpec } from '../shared/dialog.ts'
import { canResume, entryLabel, hasBatch, stateTone } from './pause-rules.ts'
import { type AgentFacts, chatItems, type ChatItem, type FunnelFacet, type FunnelLabel } from './phone-funnel-rules.ts'

export type Ask = (body: RequestBody) => Promise<Reply>

// ---------- where it is offered: the narrow window only ----------

/** The rows with `row` closing their first block; the same array in a wide window. */
export function withStopRow<E>(rows: E[], narrow: boolean, isSep: (e: E) => boolean, row: () => E): E[] {
  if (!narrow) return rows
  const at = rows.findIndex(isSep)
  return at < 0 ? [...rows, row()] : [...rows.slice(0, at), row(), ...rows.slice(at)]
}

/** Whether the "⋯" of this slot's tab has "Parar agora". */
export const offersStopNow = (narrow: boolean, slot: { kind: string; turn?: string | undefined }): boolean =>
  narrow && slot.kind !== 'shell' && slot.turn === 'busy'

// ---------- the list ----------

/** The agents mid-turn; one whose process ended has nothing to stop. */
export const busyAgents = <T extends Pick<AgentFacts, 'busy' | 'exited'>>(agents: readonly T[]): T[] => agents.filter(a => a.busy === true && !a.exited)

const LABEL = 'label'
/** The block of who wears no label: without it they would be reached only by the search. */
const NO_LABEL = '-'

export const stopFacets = (labels: readonly FunnelLabel[]): FunnelFacet[] =>
  [{ id: LABEL, title: 'Assunto', options: [...labels.map(l => ({ id: l.id, label: l.name, color: l.color })), { id: NO_LABEL, label: 'Sem assunto' }] }]

/**
 * The agents at work as the funnel's items. `order` is kept by the caller while the drawer is open and filled here: a tap stops at
 * once, so a row never changes place with another because somebody was used meanwhile; who starts later goes to the end.
 */
export function stopItems(agents: readonly AgentFacts[], labels: readonly FunnelLabel[], visited: readonly string[], now: number, order: Map<string, number>, going: ReadonlySet<string>): ChatItem[] {
  const items = chatItems(busyAgents(agents), [], labels, visited, now).map((x): ChatItem => {
    const worn = x.tags[LABEL] ?? []
    // Here nobody is hidden for sleeping or for having no known use: all of them are at work.
    return { id: x.id, kind: x.kind, ref: x.ref, name: x.name, sub: going.has(x.ref) ? 'Parando…' : x.sub, count: 0, tags: { [LABEL]: worn.length > 0 ? worn : [NO_LABEL] } }
  })
  for (const x of items) if (!order.has(x.id)) order.set(x.id, order.size)
  return items.sort((a, b) => order.get(a.id)! - order.get(b.id)!)
}

export const NOBODY_BUSY = 'Ninguém está trabalhando agora.'
export const stopAllLabel = (n: number): string => (n === 1 ? 'Parar o único que está trabalhando' : `Parar todos os ${n}`)

// ---------- one agent ----------

/** What the person is told; `end`: with "Encerrar" beside it. */
export interface Said { text: string; end?: true }

/** `proven` is absent in the answer of an older portal: only an explicit `false` is a stop nobody saw. */
export function interruptSaid(name: string, r: PersonInterrupted | undefined): Said {
  switch (r?.state) {
    case 'stopped': return r.proven === false ? { text: `Mandei ${name} parar, mas a tela dele não confirmou.`, end: true } : { text: `${name} parou.` }
    case 'not-busy': return { text: `${name} já estava parado.` }
    case 'sent': return { text: `Pedi a ${name} que parasse, mas ainda não vi parar.`, end: true }
    case 'refused':
      return r.reason === 'with-user'
        ? { text: `${name} não parou: alguém está digitando nele no computador.` }
        : { text: `Não dá para interromper ${name} daqui.`, end: true }
    default: return { text: `O computador não disse se ${name} parou.` }
  }
}

const LOST = 'O computador não respondeu.'

/** `seen`: whether the stop was seen; absent when the answer tells nothing of it. */
export interface InterruptSaid extends Said { seen?: boolean }

/** Interrupts one agent; whatever happens there is something to say. */
export async function interruptAgent(ask: Ask, id: string, name: string): Promise<InterruptSaid> {
  try {
    const r = await ask({ t: 'ext-request', ext: 'for-agents', name: 'direct.interrupt', args: { slot: id } })
    if (r.t === 'error') return { text: `${name}: ${r.message}` }
    const result = (r as { result?: PersonInterrupted }).result
    const seen = result?.state === 'stopped' ? result.proven !== false : result === undefined || (result.state === 'sent' && result.proven === false) ? false : undefined
    return { ...interruptSaid(name, result), ...(seen !== undefined ? { seen } : {}) }
  } catch { return { text: `${LOST} Não sei se ${name} parou.`, seen: false } } // the key may have gone
}

/** Ends the agent's process; the conversation stays. */
export async function endAgent(ask: Ask, id: string, name: string): Promise<Said> {
  try {
    const r = await ask({ t: 'stop', slotId: id })
    return { text: r.t === 'error' ? `${name} não foi encerrado: ${r.message}` : `Pedi para encerrar ${name}. A conversa fica.` }
  } catch { return { text: `${LOST} Não sei se ${name} foi encerrado.` } }
}

// ---------- all of them ----------

export function stopAllDialog(n: number): DialogSpec {
  return {
    situation: 'phone-stop-all', tone: 'danger', icon: 'stop-circle',
    title: n === 1 ? 'Parar o agente que está trabalhando?' : `Parar os ${n} agentes que estão trabalhando?`,
    choices: [
      { id: 'now', icon: 'stop-circle', label: 'Parar agora', consequence: 'Interrompe cada um no meio do que faz. As conversas ficam, e dá para retomar.', tone: 'neutral' },
      { id: 'gently', icon: 'pause-circle', label: 'Pedir que parem', consequence: 'Cada um termina o passo e deixa uma nota. Quem não parar em 5 minutos é interrompido.', tone: 'neutral' },
    ],
    defaultChoice: 'now', // neutral, not destructive: the work can be resumed
    cancelLabel: 'Cancelar',
  }
}

/** The pause's shortest useful deadline: its own tick interrupts who is still working. */
const NOW_DEADLINE_MS = 1000

/** `softened`: asked to stop now, the house only took the request with its own deadline. `already`: a pause holds them all. */
export type Started = { state: 'sent'; softened: boolean } | { state: 'already' } | { state: 'failed'; text: string }

export async function startStop(ask: Ask, now: boolean): Promise<Started> {
  try {
    let r = await ask(now ? { t: 'pause-start', deadlineMs: NOW_DEADLINE_MS } : { t: 'pause-start' })
    const softened = now && r.t === 'error' && (r.code as string) === 'not-implemented' // the portal's code, not tetherd's
    if (softened) r = await ask({ t: 'pause-start' })
    if (r.t !== 'error') return { state: 'sent', softened }
    return r.code === 'pause-active' ? { state: 'already' } : { state: 'failed', text: r.message }
  } catch { return { state: 'failed', text: `${LOST} Não sei se o pedido chegou.` } }
}

/** Hurries the pause that is on: one request for all of who did not stop, `n` of them. `ok`: the house took it. */
export async function hastenStop(ask: Ask, n: number): Promise<{ ok: boolean; text: string }> {
  try {
    const r = await ask({ t: 'pause-start', deadlineMs: NOW_DEADLINE_MS })
    if (r.t !== 'error') return { ok: true, text: n === 1 ? 'Pedi que ele pare agora.' : `Pedi que os ${n} parem agora.` }
    const code = r.code as string // 'not-implemented' is the portal's
    return { ok: false, text: code === 'pause-active' || code === 'not-implemented' ? CANNOT_HASTEN : r.message }
  } catch { return { ok: false, text: `${LOST} Não sei se o pedido chegou.` } }
}

const CANNOT_HASTEN = 'Não deu para apressar os que faltam de uma vez. Toque em Parar já em cada um.'
export const hastenLabel = (n: number): string => (n === 1 ? 'Parar já o que falta' : `Parar já os ${n} que faltam`)

// ---------- how far it got ----------

/** How many of who did not stop are shown, and how many "Mostrar mais" adds. */
export const LATE_STEP = 5
/** How many names each of the other two sections shows. */
const NAMES_SHOWN = 5

export const REQUEST_SENT = 'Pedido enviado, esperando o computador…'
export const SOFTENED = 'O computador só aceitou o pedido com prazo: quem não parar em 5 minutos é interrompido.'
export const NOT_CLOSED = 'Retomar todos aparece quando o computador fechar a parada.'

export const ORDERED_NOTE = 'O computador mandou parar, mas não viu a confirmação. Quem voltar a trabalhar aparece em Ainda não pararam.'

export interface LateRow { id: string; name: string; why: string }
export interface StopProgress {
  /** "X de N confirmaram que pararam", or what there is to say in its place. */
  title: string
  note?: string
  /** The most important first. */
  late: LateRow[]
  /** How many more did not stop. */
  more: number
  lateCount: number
  /** Who did not stop can be hurried, all at once. */
  hasten: boolean
  /** Ordered to stop, the turn over, and nobody saw the stop: how many, and the last ones, the newest first. */
  orderedCount: number
  ordered: string[]
  /** Who is known to have stopped, the same way. */
  confirmedCount: number
  confirmed: string[]
  resume: boolean
}

type Busy = ReadonlyMap<string, { name: string; since?: number }>

export interface ProgressFacts {
  batch: PauseBatch | null
  /** The request went, and the batch it makes was not told yet. */
  waiting: boolean
  /** Of this batch: Started.softened. */
  softened: boolean
  /** Who is mid-turn, by slot, with the time the turn began (epoch ms; absent: not known). */
  busy: Busy
  /** StopMemory.confirmed, brought up to date with these same facts. */
  confirmed: ReadonlySet<string>
  nameOf(id: string): string
  going: ReadonlySet<string>
  now: number
  limit: number
}

const OUT = new Set<PauseEntry['state']>(['removed', 'resumed', 'resume-skipped'])
/** What tetherd saw on the agent's screen after its last order. Absent: not looked at yet, never ordered, or an older house. */
type Seen = 'stopped' | 'working' | 'unread'
const seenOf = (e: PauseEntry & { seen?: Seen }): Seen | undefined => e.seen
const saysStopped = (e: PauseEntry): boolean => e.state === 'stopped' || e.state === 'stopped-silent'

/** The order of who did not stop: the lower, the more it asks of the person. */
const RANK = { ignored: 0, again: 1, unasked: 2, needs: 3, awaited: 4, ending: 5 } as const
interface Late extends LateRow { rank: number; since: number }

/** Why this entry's agent did not stop. */
function lateWhy(e: PauseEntry, since: number | undefined, now: number): { rank: number; why: string } {
  if (seenOf(e) === 'working') return { rank: RANK.ignored, why: 'Não obedeceu à ordem de parar' }
  if (!saysStopped(e)) return { rank: e.withUser || e.more ? RANK.needs : RANK.awaited, why: entryLabel(e, now) }
  // Who says it is done says so inside its last turn, which still has to end: that is not going back to work.
  return e.state === 'stopped' && since !== undefined && since <= Date.parse(e.since)
    ? { rank: RANK.ending, why: 'Terminando a resposta' }
    : { rank: RANK.again, why: 'Voltou a trabalhar' }
}

/** By importance, then the longest turn (unknown last), then the name. An interrupt on its way does not count: the row stays put. */
const byImportance = (a: Late, b: Late): number =>
  a.rank - b.rank || (a.since === b.since ? 0 : a.since - b.since) || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1)

// ---------- who is known to have stopped ----------

/** What is known of one batch's stops, dropped with it. */
export interface StopMemory {
  batch: string
  confirmed: Set<string>
  /** Whose turn was closed by a key and no stop was seen: when that turn began (epoch ms; undefined: not known). */
  unseen: Map<string, number | undefined>
  /** What tetherd had seen of each one when this was last brought up to date: only a change is newer than an interrupt's answer. */
  told: Map<string, Seen | undefined>
}

/** The memory of this batch: the one there is, or a new one; none without a batch. */
export const memoryFor = (memory: StopMemory | undefined, batch: PauseBatch | null): StopMemory | undefined =>
  !hasBatch(batch) ? undefined : memory?.batch === batch.id ? memory : { batch: batch.id, confirmed: new Set(), unseen: new Map(), told: new Map() }

/** What an individual interrupt told of a turn that began at `since`; the memory is up to date (rememberStops) before it. */
export function noteInterrupt(m: StopMemory, id: string, seen: boolean, since: number | undefined): void {
  if (seen) { m.confirmed.add(id); m.unseen.delete(id) } else { m.confirmed.delete(id); m.unseen.set(id, since) }
}

/**
 * At the deadline the turn is over some seconds before the entry says who closed it. The deadline is by the house's clock and
 * `now` by the phone's: this near to it, a turn that ended is not taken as having ended on its own.
 */
const DEADLINE_SLACK_MS = 5000

/** What tetherd saw changed. 'unread' is no evidence: it undoes nothing the phone knows by itself. */
function noteSeen(m: StopMemory, id: string, seen: Seen | undefined): void {
  const before = m.told.get(id)
  if (seen === before) return
  m.told.set(id, seen)
  if (before === 'stopped' || seen === 'working') m.confirmed.delete(id)
  if (seen === 'stopped') m.unseen.delete(id)
  // Forgotten by a new order, whose stop nobody saw yet.
  else if (seen === undefined && !m.confirmed.has(id) && !m.unseen.has(id)) m.unseen.set(id, undefined)
}

/** Brings the memory up to date with how the batch stands. */
export function rememberStops(m: StopMemory, f: { batch: PauseBatch; busy: Busy; going: ReadonlySet<string>; now: number }): void {
  for (const e of f.batch.entries) {
    const id = e.slotId
    const busy = f.busy.get(id)
    const seen = seenOf(e)
    noteSeen(m, id, seen)
    if (busy || OUT.has(e.state)) {
      m.confirmed.delete(id)
      if (!busy || busy.since !== m.unseen.get(id)) m.unseen.delete(id)
      // The house interrupts, unseen, who goes back to work after it stopped.
      if (busy && seen === undefined && e.state === 'stopped' && lateWhy(e, busy.since, f.now).rank === RANK.again) m.unseen.set(id, busy.since)
      continue
    }
    // An interrupt on its way tells by itself whether the stop was seen.
    if (m.confirmed.has(id) || m.unseen.has(id) || f.going.has(id)) continue
    const own = seen !== undefined ? seen === 'stopped'
      : e.state === 'stopped' ? !e.rewoken
      : stateTone(e.state) === 'progress' && !(e.deadlineAt !== undefined && Date.parse(e.deadlineAt) - DEADLINE_SLACK_MS <= f.now)
    if (own) m.confirmed.add(id)
  }
}

function farTitle(confirmed: number, total: number): string {
  if (total === 0) return 'Ninguém na parada.'
  if (confirmed === total) return total === 1 ? 'O agente parou' : `Todos os ${total} pararam`
  return `${confirmed} de ${total} ${confirmed === 1 || total === 1 ? 'confirmou que parou' : 'confirmaram que pararam'}`
}

export function stopProgress(f: ProgressFacts): StopProgress {
  const none: StopProgress = { title: '', late: [], more: 0, lateCount: 0, hasten: false, orderedCount: 0, ordered: [], confirmedCount: 0, confirmed: [], resume: false }
  if (f.waiting) return { ...none, title: REQUEST_SENT }
  const { batch } = f
  if (!hasBatch(batch)) return { ...none, title: 'Nenhuma parada em andamento.' }
  const late: Late[] = []
  /** The turn over, seen to stop or not. */
  const stopped: PauseEntry[] = []
  const known = new Set<string>()
  const add = (id: string, name: string, since: number | undefined, x: { rank: number; why: string }): void => {
    late.push({ id, name, why: f.going.has(id) ? 'Parando…' : x.why, rank: x.rank, since: since ?? Infinity })
  }
  for (const e of batch.entries) {
    known.add(e.slotId)
    if (OUT.has(e.state)) continue
    const busy = f.busy.get(e.slotId)
    // An entry goes live only over an agent mid-turn, so a live one with no turn had it end. One still in line was not asked yet.
    // One seen working after the order goes on, its turn told or not, until an interrupt is seen to stop it.
    if (!busy && e.state !== 'queued' && (seenOf(e) !== 'working' || f.confirmed.has(e.slotId))) stopped.push(e)
    else add(e.slotId, f.nameOf(e.slotId), busy?.since, lateWhy(e, busy?.since, f.now))
  }
  // A pause of everybody holds who has no entry too, and it has not stopped them.
  if (batch.scope === 'all') for (const [id, b] of f.busy) if (!known.has(id)) add(id, b.name, b.since, { rank: RANK.unasked, why: 'Ainda trabalhando' })
  const confirmed = stopped.filter(e => f.confirmed.has(e.slotId))
  const ordered = stopped.filter(e => !f.confirmed.has(e.slotId))
  const names = (of: PauseEntry[]): string[] => of.sort((a, b) => Date.parse(b.since) - Date.parse(a.since)).slice(0, NAMES_SHOWN).map(e => f.nameOf(e.slotId))
  const resume = canResume(batch)
  const resuming = batch.state === 'resuming'
  const note = late.length > 0 ? (f.softened ? SOFTENED : undefined)
    : !resume && !resuming && stopped.some(e => stateTone(e.state) === 'progress') ? NOT_CLOSED : undefined
  return {
    title: resuming ? 'Retomando os agentes…' : farTitle(confirmed.length, stopped.length + late.length),
    ...(note !== undefined ? { note } : {}),
    late: late.sort(byImportance).slice(0, f.limit).map(({ id, name, why }) => ({ id, name, why })), more: Math.max(0, late.length - f.limit), lateCount: late.length,
    hasten: late.length > 0 && !resuming,
    orderedCount: ordered.length, ordered: names(ordered),
    confirmedCount: confirmed.length, confirmed: names(confirmed),
    resume,
  }
}
