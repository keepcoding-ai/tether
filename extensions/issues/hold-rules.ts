// The rules of the impediment (`hold`) of a blocked plan step. A step is blocked only with a reason, a way out and a deadline to
// review it: either the agent solves it and writes the plan, or a question of this issue, for whom the issue is for, is the way.
// One refusal names everything that is missing or does not fit. How it is read is in hold-view.ts.
import { everyWords, holdWords, REVIEW_STAYS } from './hold-view.ts'
import { commit, guardPlan, itemAt, namesOf, openDraft, patchItem, record, setPlanState, type ActResult, type Draft } from './plan-rules.ts'
import { PLAN_STATE_NAME } from './plan-walk.ts'
import { cut, IssueError, longText, quoted, wantLine, type IssueFinder, type Stamp } from './rules.ts'
import type { Hold, HoldArgs, ItemsDoc, PlanState, Question } from './schema.ts'
import { issueNo, issueRef, issueThe } from './words.ts'

const HOUR = 60
const DAY = 24 * HOUR
const REVIEW_MAX = 30 * DAY
const MINUTE_MS = 60_000

/** The interval suggested when no deadline is given, in minutes; a wait for a date has none to suggest. */
const suggestedEvery = (wait: Hold['wait']): number | undefined => (wait.date ? undefined : wait.resource ? 2 * HOUR : DAY)

const MISSING = {
  reason: 'reason (o motivo, em uma linha)',
  plan: 'plan (como você vai resolver; só se dispensa quando wait é uma pergunta desta issue, para quem ela é)',
  wait: 'wait (o que se espera, um só: {"issue":"#64"}, {"question":"q3"}, {"resource":"disk","free":20}, {"resource":"internet"} ou {"date":true})',
  free: 'wait.free (quantos GB livres bastam, como 20)',
  review: 'review (quando rever; obrigatório ao esperar uma data: "2h", "1d" ou 2026-12-30T09:00:00Z)',
} as const

/** What the rules look at besides the arguments: the clock, the issue itself, the others and this issue's questions. */
export interface HoldWorld { at: string; self?: string; find?: IssueFinder; questions: readonly Question[] }

/** What the arguments still owe (`missing`) and what they say that does not fit (`wrong`). */
interface Faults { missing: string[]; wrong: string[] }

/** The value of `read`, or its refusal kept among the faults. */
function kept<T>(faults: Faults, read: () => T): T | undefined {
  try { return read() } catch (e) {
    if (!(e instanceof IssueError)) throw e
    faults.wrong.push(e.message)
    return undefined
  }
}

const KINDS = ['issue', 'question', 'resource', 'date'] as const

function readWait(a: NonNullable<HoldArgs['wait']>, world: HoldWorld, faults: Faults): Hold['wait'] | undefined {
  const wrong = (text: string): undefined => { faults.wrong.push(text); return undefined }
  const given = KINDS.filter((k) => a[k] !== undefined && a[k] !== '')
  if (given.length === 0) { faults.missing.push(MISSING.wait); return undefined }
  if (given.length > 1) return wrong(`wait: vieram ${given.join(' e ')}; espere uma coisa só`)
  if (a.free !== undefined && (a.resource === undefined || a.resource === 'internet')) wrong('wait.free: só vale com resource memory ou disk')
  if (a.issue !== undefined && a.issue !== '') {
    const ref = a.issue
    const errors = faults.wrong.length
    const found = kept(faults, () => world.find?.(ref))
    if (faults.wrong.length > errors) return undefined
    if (!found) return wrong(`wait.issue: não existe a issue ${typeof ref === 'number' ? issueNo(ref) : ref}`)
    if (found.id === world.self) return wrong(`wait.issue: ${issueThe(found)} é esta mesma issue; diga outra`)
    if (found.closed) return wrong(`wait.issue: ${issueThe(found)} já está encerrada, não há o que esperar dela`)
    return { issue: found.id, number: found.number }
  }
  if (a.question !== undefined && a.question !== '') {
    const q = world.questions.find((x) => x.id === a.question)
    if (!q) return wrong(`wait.question: ${a.question} não é uma pergunta desta issue; faça a pergunta antes, com issues_ask`)
    if (q.state !== 'open') return wrong(`wait.question: ${q.id} já foi respondida, não há o que esperar dela`)
    return { question: q.id }
  }
  if (a.resource === undefined) return { date: true }
  if (a.resource === 'internet') return { resource: a.resource }
  if (a.free === undefined) faults.missing.push(MISSING.free)
  else if (!(a.free > 0)) return wrong(`wait.free: veio ${a.free}; diga quantos GB livres bastam, como 20`)
  return a.free === undefined ? undefined : { resource: a.resource, free: a.free }
}

const DURATION_RE = /^(\d+)\s*(m|min|h|d)$/i
const UNIT: Record<string, number> = { m: 1, min: 1, h: HOUR, d: DAY }

/** The deadline as it was written (a duration, a day or a moment), with the interval it leaves; what does not fit goes to the faults. */
function readReview(raw: string, at: string, faults: Faults): Pick<Hold, 'review' | 'every'> | undefined {
  const wrong = (text: string): undefined => { faults.wrong.push(text); return undefined }
  const text = raw.trim()
  if (text === '') return wrong(REVIEW_STAYS)
  const now = Date.parse(at)
  const span = DURATION_RE.exec(text)
  const due = span ? now + Number(span[1]) * UNIT[span[2]!.toLowerCase()]! * MINUTE_MS : /^\d{4}-\d{2}-\d{2}(T.+)?$/.test(text) ? Date.parse(text) : NaN
  if (Number.isNaN(due)) return wrong(`review: veio ${JSON.stringify(text.slice(0, 40))}; escreva um prazo como "30m", "2h", "1d", 2026-12-30 ou 2026-12-30T09:00:00Z`)
  const minutes = (due - now) / MINUTE_MS
  if (minutes < 0) return wrong('review: esse momento já passou; diga um que venha')
  if (minutes < 1) return wrong('review: o prazo é de menos de 1 minuto; dê ao menos 1 minuto')
  if (minutes > REVIEW_MAX) return wrong(`review: o prazo passa de ${everyWords(REVIEW_MAX)}, que é o máximo; reveja antes e marque outro`)
  return { review: new Date(due).toISOString(), every: Math.round(minutes) }
}

const faultWords = ({ missing, wrong }: Faults): string => [
  ...(missing.length > 0 ? [`Falta: ${missing.join('; ')}.`] : []), ...(wrong.length > 0 ? [`Não serve: ${wrong.join('; ')}.`] : []),
].join(' ')

/** The impediment that `a` leaves over `was` (none: a new one), or everything that is wrong with it. What `a` does not say stays as it was. */
export function makeHold(was: Hold | undefined, a: HoldArgs, by: Pick<Hold, 'by' | 'byName'>, world: HoldWorld): Hold | Faults {
  const faults: Faults = { missing: [], wrong: [] }
  const given = (v: string | undefined): v is string => v !== undefined && v.trim() !== ''
  const reason = a.reason === undefined ? was?.reason : given(a.reason) ? kept(faults, () => wantLine(a.reason!, 'reason')) : undefined
  if (reason === undefined && !given(a.reason)) faults.missing.push(MISSING.reason)
  const plan = a.plan === undefined ? was?.plan : kept(faults, () => longText(a.plan, 'plan'))
  const asks = a.wait === undefined ? was?.wait.question !== undefined : given(a.wait.question)
  if (plan === undefined && !asks && !given(a.plan)) faults.missing.push(MISSING.plan)
  const wait = a.wait === undefined ? was?.wait : readWait(a.wait, world, faults)
  if (a.wait === undefined && wait === undefined) faults.missing.push(MISSING.wait)
  // The deadline already on the record stays, unless it has passed and the wait is now another one: a new wait gets a new suggestion.
  const overdue = was !== undefined && wait !== undefined && Date.parse(was.review) <= Date.parse(world.at) && JSON.stringify(wait) !== JSON.stringify(was.wait)
  let due: Pick<Hold, 'review' | 'every'> | undefined = was && !overdue ? { review: was.review, every: was.every } : undefined
  if (a.review !== undefined) due = readReview(a.review, world.at, faults)
  else if (due === undefined && (wait !== undefined || a.wait?.date)) {
    const every = wait && suggestedEvery(wait)
    if (every === undefined) faults.missing.push(MISSING.review)
    else due = { review: new Date(Date.parse(world.at) + every * MINUTE_MS).toISOString(), every }
  }
  if (faults.missing.length > 0 || faults.wrong.length > 0 || !reason || !wait || !due) return faults
  // A question with no plan of the agent's is the other way out: whom the issue is for solves it.
  return { reason, way: plan === undefined ? 'to' : 'agent', ...(plan === undefined ? {} : { plan }), wait, ...due, by: was?.by ?? by.by, byName: was?.byName ?? by.byName, at: was?.at ?? world.at }
}

const EXAMPLE = { reason: 'falta espaço no disco', plan: 'apago os builds velhos e sigo', wait: { resource: 'disk', free: 20 }, review: '2h' }
/** How blocking is written, for the refusals. */
export const holdExample = (id: string, issue = '#12'): string => `issues_item ${JSON.stringify({ issue, ids: [id], state: 'blocked', hold: EXAMPLE })}`

/** Why a finished step takes no impediment, said the same by `issues_item` and `issues_ask`. */
const DONE_STAYS = 'não segura o que já terminou; diga outro passo'

/** Blocks a leaf with its impediment, or changes the one it has. `blocking`: the act says `state: blocked`. `self`: the id of the issue. `example`: how the act is written, for a refusal. */
export function holdStep(d: Draft, id: string, args: HoldArgs | undefined, blocking: boolean, self?: string, example = holdExample): void {
  const item = itemAt(d, 'plan', id)
  if (d.view.nodes[d.view.at.get(id)!]!.kids > 0) {
    if (blocking) return setPlanState(d, id, 'blocked')
    throw new IssueError('group-state', `${id} ${quoted(item.text)} é um grupo e não tem impedimento próprio; mande o passo de dentro dele que está impedido`)
  }
  if (blocking && item.state === 'done') throw new IssueError('bad-state', `${id} ${quoted(item.text)} está ${PLAN_STATE_NAME.done}, e um impedimento ${DONE_STAYS}. Nada foi gravado.`)
  const held = item.state === 'blocked'
  if (!blocking && !held) throw new IssueError('bad-state', `${id} ${quoted(item.text)} está ${PLAN_STATE_NAME[item.state]}, sem impedimento a mudar; para impedi-lo mande também state blocked`)
  const was = held ? item.hold : undefined
  if (was && args === undefined) return
  const { stamp } = d
  const hold = makeHold(was, args ?? {}, stamp, { at: stamp.at, questions: d.doc.questions, ...(self ? { self } : {}), ...(stamp.find ? { find: stamp.find } : {}) })
  if ('missing' in hold) {
    const number = self === undefined ? undefined : stamp.find?.(self)?.number
    const head = was ? `o impedimento de ${id} ${quoted(item.text)} não mudou.` : `${id} ${quoted(item.text)} não foi impedido: impedir um passo pede motivo, saída e prazo para rever.`
    throw new IssueError('bad-hold', `${head} ${faultWords(hold)} Exemplo: ${example(id, number === undefined ? undefined : issueRef({ number, ...(self === undefined ? {} : { id: self }) }))}. Nada foi gravado.`)
  }
  const changed = was === undefined ? [] : [
    ...(hold.reason === was.reason ? [] : ['motivo']), ...(hold.plan === was.plan ? [] : ['saída']),
    ...(JSON.stringify(hold.wait) === JSON.stringify(was.wait) ? [] : ['espera']), ...(hold.review === was.review ? [] : ['prazo']),
  ]
  if (was && changed.length === 0) return
  patchItem(d, 'plan', id, { state: 'blocked', hold })
  const words = holdWords(hold, namesOf(d))
  if (was) record(d, 'edit', `mudou o impedimento de ${quoted(item.text)} (${changed.join(', ')}): ${words}`, id)
  else record(d, 'state', `marcou ${quoted(item.text)} como ${PLAN_STATE_NAME.blocked}: ${words}`, id)
  const { question } = hold.wait
  // A question is waited for only while open (readWait), so a new wait for one is always for an answer still to come.
  if (question !== undefined && question !== was?.wait.question) d.entries.at(-1)!.waits = question
}

/** Leaves the step `id` waiting for the question `q`, just asked, for whom the issue is for to answer: blocks it, or changes the impediment it has. */
export function holdForQuestion(d: Draft, id: string, q: Pick<Question, 'id' | 'text'>, a: Pick<HoldArgs, 'reason' | 'review'>, self?: string): void {
  guardPlan(d.stamp)
  const item = itemAt(d, 'plan', id)
  if (item.state === 'done') throw new IssueError('bad-state', `holds: ${id} ${quoted(item.text)} está ${PLAN_STATE_NAME.done}, e uma pergunta ${DONE_STAYS} ou pergunte sem holds. Nada foi gravado.`)
  const example = (step: string, issue = '#12'): string => `issues_ask ${JSON.stringify({ issue, question: cut(q.text, 80), holds: step, reason: 'este passo depende da resposta', review: '1d' })}`
  // An empty plan takes away the one the agent had: the way out is now the answer.
  holdStep(d, id, { reason: a.reason ?? q.text, plan: '', wait: { question: q.id }, ...(a.review === undefined ? {} : { review: a.review }) }, true, self, example)
}

/** Ends every impediment of the plan: each blocked step goes back to planned, and its entry says what held it. The questions stay as they are. */
export function endHolds(doc: ItemsDoc, stamp: Stamp): ActResult {
  const d = openDraft(doc, stamp)
  for (const { item, kids } of d.view.nodes) if (kids === 0 && item.state === 'blocked') setPlanState(d, item.id, 'planned')
  return commit(d)
}

/** A step is not born blocked: the refusal of `add`. */
export function refuseBornBlocked(state: PlanState | undefined): void {
  if (state === 'blocked') throw new IssueError('bad-hold', `add: um passo não nasce impedido, porque impedir pede motivo, saída e prazo para rever. Acrescente-o sem state e depois impeça-o com o id que ele ganhar: ${holdExample('p3')}. Nada foi gravado.`)
}
