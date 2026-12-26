// The impediment of a blocked plan step, as it is read: what an item says of it, its words in Portuguese, and the one the summary
// carries. The rules that write it are in hold-rules.ts. The screen may load this: no zod, from the schema types only.
import type { PlanView } from './plan-walk.ts'
import type { Hold, PlanItem, Question, ResourceCheck, Summary } from './schema.ts'
import { issueThe, PAUSE_NAME, toCheckCount } from './words.ts'

/** What a blocked step with no impediment on the record says (a file older than the impediments). */
export const NO_REASON = 'sem motivo registrado'

/** Said when the deadline is asked to go away (by the rules, and by the reading of the arguments). */
export const REVIEW_STAYS = 'review: o prazo se muda, não se tira; diga outro, como "3h" ou "1d"'

/** Why a step is blocked: its impediment, or, in an old item that has none, its `why` as the reason. Undefined: it is not blocked. The one place that knows of the old items. */
export function holdOf(item: Pick<PlanItem, 'state' | 'why' | 'hold'>): { reason: string; hold?: Hold } | undefined {
  if (item.state !== 'blocked') return undefined
  return item.hold ? { reason: item.hold.reason, hold: item.hold } : { reason: item.why ?? NO_REASON }
}

/** The blocked leaves with no impediment on the record (files older than the impediments): nothing on them says when to look again. */
export const bareSteps = (view: PlanView): PlanItem[] => view.nodes.filter((n) => n.kids === 0 && n.state === 'blocked' && n.item.hold === undefined).map((n) => n.item)

/** How the words name what an impediment points to: the number of an issue, the text of a question. */
export interface HoldNames { issue(id: string): number | undefined; question(id: string): string | undefined }

const two = (n: number): string => String(n).padStart(2, '0')
/** "24/12/2026 15:00", in this machine's time. */
export function whenWords(at: string): string {
  const d = new Date(at)
  return `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`
}

const MONTHS = 'jan fev mar abr mai jun jul ago set out nov dez'.split(' ')
/** The hour of a deadline and its day as a person says it ("hoje", "amanhã", "30 dez", with the year when it is another one), in this machine's time. */
function dayAndHour(at: string, now: number): { day: string; hour: string } {
  const d = new Date(at), today = new Date(now)
  const midnight = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const apart = Math.round((midnight(d) - midnight(today)) / 86_400_000)
  const date = `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === today.getFullYear() ? '' : ` ${d.getFullYear()}`}`
  return { day: apart === 0 ? 'hoje' : apart === 1 ? 'amanhã' : apart === -1 ? 'ontem' : date, hour: `${two(d.getHours())}:${two(d.getMinutes())}` }
}

/** A deadline to review, short: "hoje, 18:00", "amanhã, 10:00", "30 dez, 09:00"; once it passed, "venceu às 12:00", "venceu ontem", "venceu em 19 dez". */
export function dueWords(review: string, now: number): { text: string; late: boolean } {
  const { day, hour } = dayAndHour(review, now)
  if (!isPast(review, now)) return { text: `${day}, ${hour}`, late: false }
  return { text: `venceu ${day === 'hoje' ? `às ${hour}` : day === 'ontem' ? day : `em ${day}`}`, late: true }
}
const isPast = (review: string, now: number): boolean => Date.parse(review) <= now

/**
 * The deadline a stopped issue shows: the one of the impediment its summary carries or, with none, when the tether will ask the owner.
 * That one is said only while it is to come: once it passes the tether is about to ask, and nothing is overdue.
 */
export function reviewOf({ hold, ask }: Pick<Summary, 'hold' | 'ask'>, now: number): string | undefined {
  if (hold?.review !== undefined) return hold.review
  return ask && !ask.calls && !isPast(ask.at, now) ? ask.at : undefined
}

/** "O prazo de revisão venceu às 12:00", "… venceu ontem às 12:00". */
function lateReason(review: string, now: number): string {
  const { day, hour } = dayAndHour(review, now)
  return `O prazo de revisão venceu ${day === 'hoje' ? '' : `${day === 'ontem' ? day : `em ${day}`} `}às ${hour}`
}

/** "1 dia", "3 horas", "90 minutos": an interval in minutes. */
export function everyWords(minutes: number): string {
  const say = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`
  if (minutes % 1440 === 0) return say(minutes / 1440, 'dia')
  return minutes % 60 === 0 ? say(minutes / 60, 'hora') : say(minutes, 'minuto')
}

/** How often the tether looks at a resource something waits for, in minutes. */
export const CHECK_MINUTES = 2
const AGAIN_MINUTES = 30
/** The minutes between two calls that had no answer: the interval of the deadline, and never under half an hour. */
export const againEvery = (every: number): number => Math.max(every, AGAIN_MINUTES)

/** Whether an impediment still waits to hear of its event: a call for the deadline does not take the place of the one for the event. */
export const hearsEvent = (h: Pick<Hold, 'woke'>): boolean => h.woke === undefined || h.woke.why === 'due'

/** A text inside a phrase, cut and between quotes. */
const said = (text: string): string => `"${text.length > 80 ? `${text.slice(0, 79).trimEnd()}…` : text}"`

type HeldStep = Pick<PlanItem, 'id' | 'text'>

/** The steps each question holds, by the question's id: the blocked steps whose impediment waits for it, answered or not. Read from the plan, the only place that keeps the tie; a question that holds none is not in it. */
export function stepsByQuestion(plan: readonly PlanItem[]): ReadonlyMap<string, readonly HeldStep[]> {
  const out = new Map<string, HeldStep[]>()
  for (const item of plan) {
    const question = holdOf(item)?.hold?.wait.question
    if (question !== undefined) out.set(question, [...out.get(question) ?? [], item])
  }
  return out
}

const STEPS_NAMED = 5
/** `o passo p3 "a"`, `os passos p3 "a" e p4 "b"`: the steps by id and text, the first ones named. */
export function stepsWords(steps: readonly HeldStep[]): string {
  const named = steps.slice(0, STEPS_NAMED).map((s) => `${s.id} ${said(s.text)}`)
  if (steps.length > STEPS_NAMED) named.push(`mais ${steps.length - STEPS_NAMED}`)
  return `${steps.length === 1 ? 'o passo' : 'os passos'} ${named.length === 1 ? named[0] : `${named.slice(0, -1).join(', ')} e ${named.at(-1)}`}`
}

/** What it waits for, after "espera". */
export function waitWords(wait: Hold['wait'], names: HoldNames): string {
  if (wait.issue !== undefined) {
    const n = names.issue(wait.issue)
    return `a ${n === undefined ? wait.issue : issueThe({ number: n, id: wait.issue })} fechar`
  }
  if (wait.question !== undefined) {
    const text = names.question(wait.question)
    return `a resposta de ${wait.question}${text === undefined ? '' : ` ${said(text)}`}`
  }
  if (wait.resource === 'internet') return 'a internet voltar'
  if (wait.resource !== undefined) return `${wait.free} GB livres ${wait.resource === 'disk' ? 'no disco' : 'de memória'}`
  return 'a data marcada'
}

/** GB as the person reads them, one decimal at most, never rounded up: "31,2". */
export const gb = (n: number): string => (Math.floor(n * 10) / 10).toLocaleString('pt-BR')

/** What makes the impediment be reviewed, in one line: the tether calls the owner, who does not wait in a loop. `check`: the last look at the resource it waits for. */
export function reviewedBy(hold: Hold, names: HoldNames, check?: ResourceCheck): string {
  const { wait, woke } = hold
  const seen = check === undefined ? '' : ` (última checagem ${whenWords(check.at)}: ${check.resource === 'internet' ? (check.up ? 'com internet' : 'sem internet') : `${gb(check.free ?? 0)} GB livres`})`
  const when = wait.date ? 'no prazo'
    : wait.resource !== undefined ? `quando ${wait.resource === 'internet' ? 'a internet voltar' : `houver ${wait.free} GB livres`}, que ele mesmo checa a cada ${CHECK_MINUTES} minutos${seen}, ou no prazo`
    : wait.question !== undefined ? `quando ${wait.question} for respondida, ou no prazo`
    : `quando ${waitWords(wait, names)}, ou no prazo`
  const called = woke === undefined || woke.nobody ? '' : `; já chamou ${woke.n === 1 ? 'uma vez' : `${woke.n} vezes, a última`} em ${whenWords(woke.at)}, e chama de novo a cada ${everyWords(againEvery(hold.every))}`
  return `o tether chama o dono ${when}${called}`
}

/** The impediment in one sentence: the reason, what it waits for and the deadline. */
export const holdWords = (hold: Hold, names: HoldNames): string =>
  `${hold.reason.replace(/[.;\s]+$/, '')}; espera ${waitWords(hold.wait, names)}; rever até ${whenWords(hold.review)}`

type SummaryHold = NonNullable<Summary['hold']>
/** Whose turn it is, from who must act first to who acts alone: the order the summary picks by. */
const TURNS: readonly SummaryHold['turn'][] = ['you', 'to', 'owner', 'issue', 'machine']

/** From this call with no answer on, the turn is no longer the owner's: it passes to whom the issue is for. */
export const SILENT_AT = 2
/** The turn the calls gave an impediment, in place of its own: whom the issue is for once the owner let two pass, the owner once called or once what it waits for came. What the person still has to answer stays hers. */
function calledTurn({ turn, calls = 0, came }: Pick<SummaryHold, 'turn' | 'calls' | 'came'>, toPerson: boolean): SummaryHold['turn'] {
  if (turn === 'you' || (calls === 0 && !came)) return turn
  return calls < SILENT_AT ? 'owner' : toPerson ? 'you' : 'to'
}

// ---- why the issue is impeded ----------------------------------------------------------------

/** `paused`: nobody's turn until it is resumed; `who` is the one who paused it. */
export type ImpededTurn = SummaryHold['turn'] | 'paused'

export interface Impeded {
  turn: ImpededTurn
  /** What says so: the impediment of a step, an open question, a deliverable waiting to be checked, the pause, nothing on the record, or an owner who was called twice and did not answer. */
  from: 'hold' | 'question' | 'delivery' | 'pause' | 'nothing' | 'silence'
  /** The slot whose turn it is, or who paused it; absent for the person, another issue, the machine, and an issue with no owner. */
  who?: string
  /** The issue it waits for. */
  issue?: { id: string; number: number }
  /** "espera você", "espera a #64", "espera a máquina", "espera Nilo", "suspensa por Nilo". */
  words: string
  /** Why: the impediment's reason, what the machine lacks, the question, the deliveries, the pause's reason, the deadline that passed, or `NO_REASON_SHORT`. */
  reason: string
  /** The same for a place with one line, when it is shorter. */
  short?: string
  /** The deadline to review passed, and that is why it is the owner's turn. */
  late?: true
}

export const NO_REASON_SHORT = 'Sem motivo'
export const LATE_SHORT = 'Prazo vencido'
const LACKS: Readonly<Record<NonNullable<SummaryHold['resource']>, string>> = { memory: 'Sem memória', disk: 'Sem espaço no disco', internet: 'Sem internet' }
/** The person's id, as `USER` of rules.ts, which loads this file. */
const PERSON = 'user'

/**
 * Whose turn it is in an issue of the moment `impeded`, and why, from the summary alone; undefined in any other moment. In this order:
 * the pause (nothing else moves the issue until it is resumed), the impediment the summary carries, an open question, a deliverable
 * waiting to be checked, nothing registered (the owner's turn). Once the deadline of the impediment passes (`now`), or the owner was
 * called because what it waits for came, the turn is the owner's, who must review it; from the second call with no answer on
 * (`SILENT_AT`) it is of whom the issue is for. None of it takes from the person what she still has to answer.
 */
export function impededBy(s: Summary, now: number): Impeded | undefined {
  if (s.stage !== 'impeded') return undefined
  if (s.pause) {
    const { kind, by, byName, reason } = s.pause
    return { turn: 'paused', from: 'pause', words: `${PAUSE_NAME[kind]} por ${by === PERSON ? 'você' : byName || by}`, ...(by === PERSON ? {} : { who: by }), reason: reason ?? NO_REASON_SHORT }
  }
  const agent = (id: string | undefined, name: string | undefined, none: string): Pick<Impeded, 'words' | 'who'> =>
    (id === PERSON ? { words: 'espera você' } : id === undefined ? { words: `espera ${none}` } : { words: `espera ${name || id}`, who: id })
  const turnWords = (turn: Exclude<SummaryHold['turn'], 'issue'>): Pick<Impeded, 'words' | 'who'> => {
    if (turn === 'you') return { words: 'espera você' }
    if (turn === 'machine') return { words: 'espera a máquina' }
    return turn === 'to' ? agent(s.to, s.toName, s.to) : agent(s.owner, s.ownerName, 'um dono')
  }
  const whoFor = s.to === PERSON ? 'you' : 'to'
  /** The owner's name, when it is an agent: only an agent is called. */
  const name = s.owner === undefined || s.owner === PERSON ? undefined : s.ownerName || s.owner
  /** Nobody wrote why: what the tether does about it, which is to ask the owner. */
  const noReason = (): Pick<Impeded, 'reason' | 'short'> => {
    const calls = s.stopped?.calls
    if (name === undefined || calls === 0) return { reason: NO_REASON_SHORT }
    return { reason: `${NO_REASON_SHORT}: o tether ${calls === undefined ? 'vai perguntar' : 'já perguntou'}`, short: NO_REASON_SHORT }
  }
  /** The owner, an agent, let this many calls pass: undefined while it is still its turn. */
  const silence = (calls = 0): Impeded | undefined => {
    if (calls < SILENT_AT || name === undefined) return undefined
    return { turn: whoFor, from: 'silence', ...turnWords(whoFor), reason: `${name} não respondeu a ${calls} chamadas`, short: `${name} não respondeu` }
  }
  if (s.hold) {
    const { turn, issue, number, resource, review } = s.hold
    const silent = turn === 'you' ? undefined : silence(s.hold.calls)
    if (silent) return silent
    if (s.hold.came) return { turn: 'owner', from: 'hold', ...turnWords('owner'), reason: cameWords(s.hold) }
    if (isLate(s.hold, now)) {
      return { turn: 'owner', from: 'hold', ...turnWords('owner'), reason: lateReason(review!, now), short: LATE_SHORT, late: true }
    }
    if (turn === 'machine' && resource) return { turn, from: 'hold', ...turnWords(turn), reason: `${LACKS[resource]}: confere a cada ${CHECK_MINUTES} min`, short: LACKS[resource] }
    const { reason } = s.hold
    if (turn !== 'issue') return { turn, from: 'hold', ...turnWords(turn), ...(reason === NO_REASON ? noReason() : { reason }) }
    return { turn, from: 'hold', ...(issue === undefined || number === undefined ? { words: 'espera outra issue' } : { words: `espera a ${issueThe({ number })}`, issue: { id: issue, number } }), reason }
  }
  if (s.questions > 0) return { turn: whoFor, from: 'question', ...turnWords(whoFor), reason: s.question ?? 'uma pergunta em aberto' }
  if (s.delivered > 0) return { turn: whoFor, from: 'delivery', ...turnWords(whoFor), reason: toCheckCount(s.delivered) }
  return silence(s.stopped?.calls) ?? { turn: 'owner', from: 'nothing', ...turnWords('owner'), ...noReason() }
}

/** What an impediment waited for came: "A #64 fechou", "Coube: 7 GB livres", "A internet voltou". */
export function cameWords(h: Pick<SummaryHold, 'number' | 'resource' | 'free'>): string {
  if (h.resource === 'internet') return 'A internet voltou'
  if (h.resource !== undefined) return h.free === undefined ? 'Coube' : `Coube: ${gb(h.free)} GB livres`
  return h.number === undefined ? 'A outra issue fechou' : `A ${issueThe({ number: h.number })} fechou`
}

// ---- the impediment the summary carries ------------------------------------------------------

/** An answered question gives the turn back to the owner, who reviews; so does one that left the issue. */
function turnOf(wait: Hold['wait'] | undefined, open: ReadonlySet<string>, toPerson: boolean): SummaryHold['turn'] {
  if (wait?.question !== undefined && open.has(wait.question)) return toPerson ? 'you' : 'to'
  if (wait?.issue !== undefined) return 'issue'
  return wait?.resource !== undefined ? 'machine' : 'owner'
}

/** Every impediment of the plan: by whose turn it is, the calls counted, then the nearest deadline (none comes last), then the plan's order. `asked`: the calls about what has no impediment on the record, which the old steps share. */
export function holdsOf(view: PlanView, questions: readonly Question[], toPerson: boolean, asked = 0): SummaryHold[] {
  if (view.counts.blocked === 0) return []
  const open = new Set(questions.filter((q) => q.state === 'open').map((q) => q.id))
  const out: SummaryHold[] = []
  for (const { item, kids, state } of view.nodes) {
    const held = kids === 0 && state === 'blocked' ? holdOf(item) : undefined
    if (!held) continue
    const { issue, number, question, resource } = held.hold?.wait ?? {}
    const woke = held.hold?.woke, calls = !held.hold ? asked : woke?.nobody ? 0 : woke?.n
    out.push({
      item: item.id, text: item.text, reason: held.reason, turn: turnOf(held.hold?.wait, open, toPerson),
      ...(issue && number !== undefined ? { issue, number } : {}), ...(question ? { question } : {}), ...(resource ? { resource } : {}), ...(held.hold ? { review: held.hold.review } : {}),
      ...(calls ? { calls } : {}), ...(woke && woke.why !== 'due' ? { came: true as const } : {}), ...(woke?.free === undefined ? {} : { free: woke.free }),
    })
  }
  const rank = (h: SummaryHold): number => TURNS.indexOf(calledTurn(h, toPerson))
  const due = (h: SummaryHold): number => (h.review ? Date.parse(h.review) : Number.MAX_VALUE)
  return out.sort((a, b) => rank(a) - rank(b) || due(a) - due(b))
}

/** The impediment the issue shows first. */
export const firstHold = (...of: Parameters<typeof holdsOf>): SummaryHold | undefined => holdsOf(...of)[0]

/** The deadline of an impediment passed and the turn is the owner's; what the person still owes stays hers. */
export const isLate = (h: Pick<SummaryHold, 'turn' | 'review'>, now: number): boolean => h.review !== undefined && h.turn !== 'you' && isPast(h.review, now)
