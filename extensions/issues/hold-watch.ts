// When an impediment must be reviewed, and what is written and said when that moment comes. Pure: the clock that asks
// (daemon/hold-clock.ts) brings the moment, what the machine has and who can be called. `watchOf` takes from an issue the little the
// clock needs; `dueCalls` says what is to be called now and `nextCallAt` when to look again; `writeCalls` puts the calls on the
// record, before anybody is told; `ownerLine` and `toLine` are what the agents read. A call never changes the state of a step.
import { againEvery, bareSteps, gb, hearsEvent, whenWords } from './hold-view.ts'
import { holdExample } from './hold-rules.ts'
import { commit, itemAt, openDraft, record, type ActResult } from './plan-rules.ts'
import { derivePlan, type PlanView } from './plan-walk.ts'
import { quoted, stageOf, USER, type Stamp } from './rules.ts'
import type { Hold, Issue, ItemsDoc, PlanItem, Resource, Watch, Woke } from './schema.ts'
import { issueRef, issueThe } from './words.ts'

const MINUTE_MS = 60_000
export const DAY_MS = 24 * 60 * MINUTE_MS
const DAY_MINUTES = 24 * 60

/** The call that also tells whom the issue is for: the owner did not answer the one before it. */
export const TELL_TO_AT = 2

export type WatchedHold = Watch['holds'][number]

/**
 * What of an open issue the clock follows. Stopped with nothing on the record: a step blocked with no impediment (an old file), or an
 * issue that started where no step is being done or blocked, no question is open and no delivery waits. The pause is not looked at
 * here: the clock skips a paused issue, and what is overdue fires when it comes back.
 */
export function watchOf(issue: Pick<Issue, 'closedAt' | 'started'>, doc: ItemsDoc, view: PlanView): Watch | undefined {
  if (issue.closedAt !== undefined) return undefined
  const holds: WatchedHold[] = []
  if (view.counts.blocked > 0) {
    for (const { item, kids, state } of view.nodes) {
      if (kids > 0 || state !== 'blocked' || !item.hold) continue
      const { wait, review, every, at, woke } = item.hold
      holds.push({ id: item.id, wait, review, every, at, since: item.updated, ...(woke ? { woke } : {}) })
    }
  }
  const bare = view.counts.blocked > 0 ? bareSteps(view) : []
  const nothing = view.counts.blocked === 0 && stageOf({ started: issue.started }, doc, view) === 'impeded'
    && !doc.questions.some((q) => q.state === 'open') && !doc.deliverables.some((d) => d.state === 'delivered')
  if (bare.length === 0 && !nothing) return { holds }
  const since = nothing ? doc.updated : bare.reduce((min, i) => (i.updated < min ? i.updated : min), bare[0]!.updated)
  return { holds, stopped: { since, ...(doc.stopped ? { woke: doc.stopped } : {}) } }
}

/** What the rules look at besides the watch. */
export interface CallWorld {
  now: number
  /** When this clock first ran in this home: what stopped before it counts its day from here. */
  born: number
  /** When an issue closed; undefined while it is open, or when there is none. */
  closedAt(id: string): string | undefined
  /** Whether there is an owner to call. With none, a call is written once and not repeated. */
  reachable: boolean
}

/** One call to write. No `id`: the issue as a whole, stopped with nothing on the record. `again`: nothing new happened, the last call had no answer. `free`: GB found, when a resource fits. */
export interface Call { id?: string; why: Woke['why']; again?: true; free?: number }

/** The awaited issue closed after the step last changed: an owner who left the wait as it is, once called, is not called again for the same closing. */
const issueClosed = (h: WatchedHold, w: CallWorld): boolean => {
  const closed = h.wait.issue === undefined || !hearsEvent(h) ? undefined : w.closedAt(h.wait.issue)
  return closed !== undefined && Date.parse(closed) >= Date.parse(h.since)
}

/** When a call that had no answer is made again. One dated further ahead than its own interval was written by a clock since set back: it is due. */
function againAt(woke: Woke, everyMs: number, now: number): number {
  const at = Date.parse(woke.at)
  return at - now > everyMs ? now : at + everyMs
}

/** When the hold is next to be called for, `now` or earlier when it already is; undefined: never, as things are. The first call is at the deadline as it was written; the ones after it are spaced by `againEvery`. */
function holdAt(h: WatchedHold, w: CallWorld): number | undefined {
  if (issueClosed(h, w)) return w.now
  if (!h.woke) return Date.parse(h.review)
  return w.reachable ? againAt(h.woke, againEvery(h.every) * MINUTE_MS, w.now) : undefined
}

/** When the owner is next to be asked about what stopped: a day after it did, and then daily. */
export function stoppedAt(s: NonNullable<Watch['stopped']>, w: CallWorld): number | undefined {
  if (!s.woke) return Math.max(Date.parse(s.since), w.born) + DAY_MS
  return w.reachable ? againAt(s.woke, DAY_MS, w.now) : undefined
}

/** The nearest moment something of the issue is to be called for; a resource that fits is not foreseen, the clock looks for it. */
export function nextCallAt(watch: Watch, w: CallWorld): number | undefined {
  const times = [...watch.holds.map((h) => holdAt(h, w)), ...(watch.stopped ? [stoppedAt(watch.stopped, w)] : [])]
  return times.reduce<number | undefined>((min, t) => (t !== undefined && (min === undefined || t < min) ? t : min), undefined)
}

/** What is to be called for now. `fits`: the holds whose resource was just found, with the GB free. */
export function dueCalls(watch: Watch, w: CallWorld, fits: ReadonlyMap<string, number | undefined> = new Map()): Call[] {
  const out: Call[] = []
  const due = (at: number | undefined): boolean => at !== undefined && at <= w.now
  for (const h of watch.holds) {
    if (issueClosed(h, w)) out.push({ id: h.id, why: 'issue' })
    else if (fits.has(h.id) && h.wait.resource !== undefined && hearsEvent(h)) out.push({ id: h.id, why: 'resource', ...(fits.get(h.id) === undefined ? {} : { free: fits.get(h.id)! }) })
    // The reason of the first call stays, so an event already told is not told again.
    else if (due(holdAt(h, w))) out.push(h.woke ? { id: h.id, why: h.woke.why, again: true } : { id: h.id, why: 'due' })
  }
  if (watch.stopped && due(stoppedAt(watch.stopped, w))) out.push({ why: 'due', ...(watch.stopped.woke ? { again: true as const } : {}) })
  return out
}

/** A call as it was written: what the lines are made of. */
export interface MadeCall extends Call { n: number; /** The issue the step waits for has a number that another one has too. */ waitTwin?: true; /** The step with its impediment. */ step?: PlanItem & { hold: Hold }; /** Of a stopped issue: a step to put to go or to explain, and whether it is blocked. */ first?: { id: string; text: string; bare: boolean } }

/** Who the calls are for. `owner`: only when there is one to call. */
export interface CallPeople { owner?: string; to: Pick<Issue, 'to' | 'toName'> }

/** Whether whom the issue is for is told of this call too: the owner did not answer the last one, or there is no owner to call. */
export const tellsTo = (made: Pick<MadeCall, 'n'>, hasOwner: boolean): boolean => (hasOwner ? made.n === TELL_TO_AT : made.n === 1)

const RESOURCE_NAME: Readonly<Record<Exclude<Resource, 'internet'>, string>> = { memory: 'a memória livre', disk: 'o espaço livre no disco' }

/** What happened, in a clause. */
function factWords(m: MadeCall): string {
  if (m.step === undefined) return m.again ? 'a issue continua parada, sem nada registrado que a faça voltar' : 'a issue está parada há um dia ou mais, sem nada registrado que a faça voltar'
  if (m.again) return 'o impedimento continua como estava desde a última chamada'
  const { wait, review } = m.step.hold
  if (m.why === 'issue') return `a ${issueThe({ number: wait.number!, ...(wait.issue === undefined ? {} : { id: wait.issue }), twin: m.waitTwin })}, que este passo esperava, fechou`
  if (m.why === 'resource') return wait.resource === 'internet' ? 'a internet voltou' : `${RESOURCE_NAME[wait.resource as 'memory' | 'disk']} chegou a ${gb(m.free ?? 0)} GB, e este passo esperava ${wait.free}`
  return `o prazo para rever venceu em ${whenWords(review)}`
}

/** Writes the calls on the record, one entry of the activity each. The last change of the issue and of its steps stays as it was: a call is no work on them. */
export function writeCalls(doc: ItemsDoc, calls: readonly Call[], people: CallPeople, stamp: Stamp): { result: ActResult; made: MadeCall[] } {
  if (calls.length === 0) return { result: { doc, changed: [], removed: [], entries: [] }, made: [] }
  const d = openDraft(doc, stamp)
  const hasOwner = people.owner !== undefined
  const made: MadeCall[] = []
  for (const call of calls) {
    const step = call.id === undefined ? undefined : itemAt(d, 'plan', call.id)
    const last = step ? step.hold?.woke : doc.stopped
    const n = (last?.n ?? 0) + 1
    const free = call.free ?? (call.again ? last?.free : undefined)
    const woke: Woke = { why: call.why, at: stamp.at, n, ...(free === undefined ? {} : { free }), ...(hasOwner ? {} : { nobody: true as const }) }
    const m: MadeCall = { ...call, n }
    if (step?.hold) {
      d.doc.plan[d.at.get(step.id)!] = { ...step, hold: { ...step.hold, woke } }
      d.touched.add(step.id)
      // The number the wait keeps is of when it was written: the other issue may have got its own since.
      const { wait } = step.hold
      const awaited = wait.issue === undefined ? undefined : stamp.find?.(wait.issue)
      const number = awaited?.number
      if (awaited?.twin) m.waitTwin = true
      m.step = { ...step, hold: number === undefined ? step.hold : { ...step.hold, wait: { ...wait, number } } }
    } else {
      d.doc.stopped = woke
      const bare = bareSteps(d.view)[0]
      const first = bare ?? d.view.nodes.find((x) => x.kids === 0 && x.state === 'planned')?.item
      if (first) m.first = { id: first.id, text: first.text, bare: bare !== undefined }
    }
    made.push(m)
    const what = step ? `rever o impedimento de ${quoted(step.text)}` : 'pôr a issue para andar'
    const told = tellsTo(m, hasOwner)
    const who = hasOwner ? `chamou ${people.owner} para ${what}` : `não achou dono a chamar para ${what}`
    const tail = !told ? '' : hasOwner ? `; ${people.owner} não respondeu à chamada anterior` : ''
    record(d, 'call', `${who}: ${factWords(m)}${n > 1 ? ` (chamada ${n})` : ''}${tail}`, step?.id)
    // The person has no pane to be called in: the entry is marked for her.
    if (told && people.to.to === USER) d.entries.at(-1)!.forPerson = true
  }
  return { result: commit(d, true), made }
}

type Named = Pick<Issue, 'number' | 'title' | 'twin'> & { id?: string }
const headOf = (issue: Named, m: MadeCall): string => `${issueThe(issue)} ${quoted(issue.title)}${m.step ? ` ${m.step.id}` : ''}: `
const asClause = (s: string): string => s.replace(/[.;\s]+$/, '')

/** An interval as `review` takes it. */
const spanArg = (minutes: number): string => (minutes % DAY_MINUTES === 0 ? `${minutes / DAY_MINUTES}d` : minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`)

/** What the owner reads: the issue and the step, what happened, why the step is blocked, and the call that puts it to go or changes the impediment. */
export function ownerLine(issue: Named, m: MadeCall): string {
  const no = issueRef(issue)
  const act = (args: object): string => `issues_item ${JSON.stringify({ issue: no, ...args })}`
  const head = `${headOf(issue, m)}${m.n > 1 ? `chamada ${m.n}: ` : ''}${factWords(m)}.`
  if (m.step) {
    const { id, text, hold } = m.step
    return `${head} O passo ${quoted(text)} está impedido por este motivo: ${asClause(hold.reason)}. Para pô-lo para andar: ${act({ ids: [id], state: 'doing' })}. Se ainda não dá, mude o impedimento: ${act({ ids: [id], hold: { review: spanArg(hold.every) } })} (cabem também reason, plan e wait).`
  }
  if (!m.first) return `${head} Não há passo do plano por fazer: entregue o que falta com issues_deliver, acrescente o próximo passo com issues_plan ou, se acabou, feche com issues_close. → issues_read ${JSON.stringify({ issue: no })}`
  const { id, text, bare } = m.first
  return `${head} ${bare ? `O passo ${id} ${quoted(text)} está impedido, sem o impedimento escrito` : `O próximo passo é ${id} ${quoted(text)}`}. Para andar: ${act({ ids: [id], state: 'doing' })}. Se algo o impede, escreva o impedimento: ${holdExample(id, no)}.`
}

/** What the agent the issue is for reads, when the owner did not answer or there is none. */
export function toLine(issue: Named, m: MadeCall, owner: string | undefined): string {
  const why = m.step ? ` O passo ${quoted(m.step.text)} está impedido por este motivo: ${asClause(m.step.hold.reason)}.` : ''
  const who = owner === undefined ? 'a issue não tem dono que o tether possa chamar' : `${owner}, o dono, não respondeu à chamada anterior e foi chamado de novo`
  return `${headOf(issue, m)}${factWords(m)}, e ${who}.${why} A issue é para você: decida com quem a toca. → issues_read ${JSON.stringify({ issue: issueRef(issue), ...(m.step ? { item: m.step.id } : {}) })}`
}
