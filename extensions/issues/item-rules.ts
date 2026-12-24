// The rules of what is not the plan (questions, what is the person's, deliverables) and the one act of the verb `item`, which
// edits, moves, adds and removes in every section. A deliverable goes round between who makes it and who approves it: planned →
// delivered → approved, or returned, which puts the rework in the plan in the same act; delivering again finishes the rework
// and starts a new round. A deliverable is delivered only after the piece passed every check of its passlist, one `pass` each. What is wrong in an act refuses it whole: nothing is half done.
import {
  addToPlan, appendItem, commit, guardPlan, itemAt, movePlanItems, openDraft, patchItem, record, removePlanItems, setList, setPlanState, takeId, whereWords,
  type ActResult, type Draft,
} from './plan-rules.ts'
import { holdForQuestion, holdStep, refuseBornBlocked } from './hold-rules.ts'
import { stepsByQuestion, stepsWords } from './hold-view.ts'
import { PLAN_STATE_NAME } from './plan-walk.ts'
import { CHECK_ID_RE, cut, IssueError, isUsedId, LIMITS, listOf, longText, quoted, SECTION_NAME, sectionOf, touched, USER, wantLine, type Stamp } from './rules.ts'
import { linkWhy, whyEdits } from './vision-acts.ts'
import type { Check, Deliverable, DeliverableState, ItemArgs, ItemsDoc, NewItem, PlanState, Section } from './schema.ts'

import { checkCount, DELIVERABLE_STATE_NAME, deliverySays } from './words.ts'
export { DELIVERABLE_STATE_NAME }

const born = (text: string, why: string | undefined, stamp: Stamp) => {
  const reason = longText(why, 'why')
  return { text: wantLine(text, 'text'), ...(reason ? { why: reason } : {}), at: stamp.at, by: stamp.by, byName: stamp.byName, ...touched(stamp) }
}

// ---- questions -------------------------------------------------------------------------------

interface NewQuestion { question: string; why?: string; detail?: string; suggestion?: string; options?: readonly string[] }

function addQuestion(d: Draft, q: NewQuestion): string {
  const base = born(q.question, q.why, d.stamp)
  const detail = longText(q.detail, 'detail')
  const suggestion = longText(q.suggestion, 'suggestion')
  const options = (q.options ?? []).map((o) => wantLine(o, 'options'))
  if (options.length > LIMITS.options) throw new IssueError('too-many', `options: vieram ${options.length} e o máximo é ${LIMITS.options}; junte as parecidas`)
  const id = takeId(d, 'questions')
  appendItem(d, 'questions', {
    id, ...base, ...(detail ? { detail } : {}), ...(suggestion ? { suggestion } : {}), ...(options.length > 0 ? { options } : {}), state: 'open',
  })
  record(d, 'add', `perguntou ${quoted(base.text)}`, id)
  return id
}

/** Asks a question; with `holds`, the step that waits for its answer is blocked in the same act (`reason` and `review`: of its impediment). `self`: the id of the issue. */
export function askQuestion(doc: ItemsDoc, args: NewQuestion & { holds?: string; reason?: string; review?: string }, stamp: Stamp, self?: string): ActResult {
  const { holds, reason, review, ...question } = args
  const stray = Object.entries({ reason, review }).filter(([, v]) => v !== undefined).map(([k]) => k)
  if (holds === undefined && stray.length > 0) {
    throw new IssueError('bad-arg', `ask: ${stray.join(' e ')} só ${stray.length === 1 ? 'vale' : 'valem'} com holds, o passo do plano que a pergunta segura (como p3); diga o passo ou tire ${stray.length === 1 ? 'esse campo' : 'os dois'}. Nada foi gravado.`)
  }
  const d = openDraft(doc, stamp)
  const id = addQuestion(d, question)
  if (holds !== undefined) holdForQuestion(d, holds, itemAt(d, 'questions', id), { reason, review }, self)
  return commit(d)
}

/**
 * Resolves a question, with an answer or without; `reopen` opens a resolved one again (the old answer stays in the activity). `reopen`
 * with an answer is the person's alone: her word takes the place of the answer a question already got, in one act and one entry, so the
 * owner hears of it once.
 */
export function resolveQuestion(doc: ItemsDoc, args: { item: string; answer?: string; reopen?: boolean }, stamp: Stamp): ActResult {
  const d = openDraft(doc, stamp)
  const q = itemAt(d, 'questions', args.item)
  const answer = longText(args.answer, 'answer')
  if (args.reopen) {
    if (args.answer !== undefined && stamp.by !== USER) throw new IssueError('bad-arg', `${q.id}: answer e reopen juntos se contradizem; reabra primeiro e responda depois`)
    if (q.state === 'open') throw new IssueError('bad-state', `${q.id} ${quoted(q.text)} já está em aberto, de ${q.byName}; para respondê-la use \`resolve\` com answer`)
    if (args.answer === undefined) {
      patchItem(d, 'questions', q.id, { state: 'open', answer: undefined, resolvedAt: undefined, resolvedBy: undefined, resolvedByName: undefined })
      record(d, 'reopen-question', `reabriu a pergunta ${quoted(q.text)}`, q.id)
      return commit(d)
    }
    if (!answer) throw new IssueError('empty-text', `answer: está vazio; escreva a resposta que fica no lugar da anterior de ${q.id}`)
  } else if (q.state === 'resolved') {
    throw new IssueError('bad-state', `${q.id} ${quoted(q.text)} já foi resolvida por ${q.resolvedByName ?? 'alguém'}${q.answer ? `: ${quoted(q.answer)}` : ''}; para mudar a resposta use \`resolve\` com reopen e responda de novo`)
  }
  const did = args.reopen
    ? `respondeu de novo a pergunta ${quoted(q.text)}, no lugar da resposta ${q.resolvedBy === stamp.by ? 'anterior' : `de ${q.resolvedByName ?? 'alguém'}`}`
    : `resolveu a pergunta ${quoted(q.text)}`
  patchItem(d, 'questions', q.id, { state: 'resolved', answer, resolvedAt: stamp.at, resolvedBy: stamp.by, resolvedByName: stamp.byName })
  record(d, 'resolve', `${did}${answer ? `: ${answer}` : ''}`, q.id)
  return commit(d)
}

// ---- deliverables ----------------------------------------------------------------------------

interface NewDeliverable { text: string; description?: string; passlist?: readonly string[]; why?: string; milestone?: string; topics?: readonly string[] }

/** A milestone a deliverable may point to: an item of the plan. An empty one is none. */
function wantMilestone(d: Draft, id: string | undefined): string | undefined {
  return id === undefined || id === '' ? undefined : itemAt(d, 'plan', id).id
}

/** The passlist is the agent's: it writes the checks and runs them. */
function guardChecker(stamp: Stamp): void {
  if (stamp.by === USER) throw new IssueError('agent-only', 'a passlist é do agente, que a escreve e a roda sobre a peça; peça a mudança ao dono da issue')
}

/** New checks with their ids, after the `have` a passlist already holds. */
function newChecks(d: Draft, texts: readonly string[], have: number): Check[] {
  if (texts.length === 0) return []
  guardChecker(d.stamp)
  const lines = texts.map((t) => wantLine(t, 'passlist'))
  if (have + lines.length > LIMITS.checks) throw new IssueError('too-many', `passlist: seriam ${checkCount(have + lines.length)} e o máximo é ${LIMITS.checks}; junte as parecidas ou divida o entregável`)
  return lines.map((text) => ({ id: `c${d.doc.next++}`, text }))
}

function addDeliverable(d: Draft, a: NewDeliverable): string {
  const { stamp } = d
  const base = born(a.text, linkWhy(undefined, { topics: a.topics, why: a.why }), stamp)
  const description = longText(a.description, 'description')
  const milestone = wantMilestone(d, a.milestone)
  const id = takeId(d, 'deliverables')
  appendItem(d, 'deliverables', {
    id, ...base, ...(description ? { description } : {}), passlist: newChecks(d, a.passlist ?? [], 0), ...(milestone ? { milestone } : {}), round: 1, state: 'planned',
  })
  return id
}

/** The deliverables an issue is born with. */
export function addDeliverables(doc: ItemsDoc, list: readonly NewDeliverable[], stamp: Stamp): ActResult {
  const d = openDraft(doc, stamp)
  for (const a of list) recordDeliverable(d, addDeliverable(d, a))
  return commit(d)
}
const recordDeliverable = (d: Draft, id: string): void => record(d, 'add', `acrescentou o entregável ${quoted(itemAt(d, 'deliverables', id).text)}`, id)

/** A deliverable's state and who put it there, for a refusal. */
function stateWords(d: Deliverable): string {
  const who = d.state === 'delivered' ? d.deliveredByName : d.state === 'approved' || d.state === 'returned' ? d.decidedByName : undefined
  return `${d.id} ${quoted(d.text)} ${deliverySays(d.state)}${who ? `, por ${who}` : ''}`
}

/** The verb that fits a deliverable in each state. */
const NEXT_VERB: Record<DeliverableState, string> = {
  planned: 'entregue com `deliver`',
  returned: 'refaça e entregue de novo com `deliver`',
  delivered: 'ele espera `approve` ou `return`',
  approved: 'para pedir outra rodada use `return`',
  parked: 'volte com ele usando `item` com state planned',
}
const wrongState = (d: Deliverable): IssueError => new IssueError('bad-state', `${stateWords(d)}; ${NEXT_VERB[d.state]}`)

/** Finishes the rework of a deliverable: the item, or every leaf of it not parked when it became a group. */
function finishRework(d: Draft, deliverable: string): void {
  let end = 0
  for (const [i, node] of d.view.nodes.entries()) {
    const isRework = node.item.redo === deliverable
    if (isRework) end = Math.max(end, node.end)
    if (i >= end || node.kids > 0 || node.item.state === 'done') continue
    if (!isRework && node.state === 'parked') continue
    // The delivery speaks for the finished steps; one that was held says so, or its impediment would be gone without a word.
    if (node.item.state === 'blocked') setPlanState(d, node.item.id, 'done')
    else patchItem(d, 'plan', node.item.id, { state: 'done' })
  }
}

/** Nothing is delivered without a passlist, nor with a check the piece did not pass: each one missing is named. */
function wantPassed(d: Deliverable): void {
  const what = `deliver: ${d.id} ${quoted(d.text)}`
  if (d.passlist.length === 0) throw new IssueError('bad-state', `${what} não tem passlist; defina as verificações com \`item\` (add {section: "passlist", under: "${d.id}", text}), rode cada uma sobre a peça pronta e registre com \`pass\``)
  const left = d.passlist.filter((c) => !c.passed)
  if (left.length > 0) throw new IssueError('bad-state', `${what} tem ${checkCount(left.length)} por passar: ${left.map((c) => `${c.id} ${quoted(c.text)}`).join('; ')}. Rode cada uma sobre a peça pronta e registre com \`pass\``)
}

/** Delivers what was planned or returned. `file`: the name of an attachment the store found in the issue; "" takes it out. */
export function deliver(doc: ItemsDoc, args: { item: string; file?: string; milestone?: string; topics?: readonly string[] }, stamp: Stamp): ActResult {
  if (stamp.by === USER) throw new IssueError('agent-only', 'quem entrega é o agente; para pedir algo, acrescente o entregável com `item` ou fale com o dono da issue')
  const d = openDraft(doc, stamp)
  const was = itemAt(d, 'deliverables', args.item)
  const { id } = was
  if (was.state !== 'planned' && was.state !== 'returned') throw wrongState(was)
  wantPassed(was)
  patchItem(d, 'deliverables', id, {
    ...(args.file === undefined ? {} : { file: args.file || undefined }),
    ...(args.milestone === undefined ? {} : { milestone: wantMilestone(d, args.milestone) }),
    ...(args.topics === undefined ? {} : { why: longText(linkWhy(was.why, { topics: args.topics }), 'why') }),
    state: 'delivered', round: was.state === 'returned' ? was.round + 1 : was.round,
    deliveredAt: stamp.at, deliveredBy: stamp.by, deliveredByName: stamp.byName,
    // A returned one keeps who asked and what (note, decidedBy*) for the redelivery to quote; only the date starts again.
    decidedAt: undefined,
    ...(was.state === 'returned' ? {} : { note: undefined, decidedBy: undefined, decidedByName: undefined }),
  })
  if (was.state === 'returned') finishRework(d, id)
  const now = itemAt(d, 'deliverables', id)
  record(d, 'deliver', `entregou ${quoted(now.text)}${now.round > 1 ? `, rodada ${now.round}` : ''}. Passou em ${checkCount(now.passlist.length)}`, id)
  return commit(d)
}

// ---- the passlist ----------------------------------------------------------------------------

/** The deliverable whose passlist holds the check, and the check. */
function checkAt(d: Draft, id: string): { of: Deliverable; check: Check } {
  for (const of of d.doc.deliverables) {
    const check = of.passlist.find((c) => c.id === id)
    if (check) return { of, check }
  }
  throw new IssueError('no-item', `${id} não existe na passlist de nenhum entregável desta issue; veja os ids com \`read\``)
}

/** The state a parked deliverable goes back to: the facts of its round say which. */
const stateBefore = (of: Deliverable): DeliverableState => (of.decidedAt !== undefined ? 'returned' : of.deliveredAt !== undefined ? 'delivered' : 'planned')

/** The checks change only while the piece is still to be delivered (or set aside before that, or after a return), and by an agent. */
function guardPasslist(d: Draft, of: Deliverable): void {
  guardChecker(d.stamp)
  // Parked after its delivery, it would come back delivered without having passed the new list.
  if (of.state === 'parked' && stateBefore(of) === 'delivered') throw new IssueError('bad-state', `${stateWords(of)} e volta a entregue; a passlist só muda com o entregável por entregar ou devolvido (volte com ele usando \`item\` com state planned e o devolva com \`return\`)`)
  if (of.state === 'delivered' || of.state === 'approved') throw new IssueError('bad-state', `${stateWords(of)}; a passlist só muda com o entregável por entregar, devolvido ou deixado de lado (\`return\` o devolve)`)
}

/** The agent ran one check on the finished piece: it held (`passed`, the default), or the mark comes off. */
export function passCheck(doc: ItemsDoc, args: { check: string; passed?: boolean }, stamp: Stamp): ActResult {
  if (stamp.by === USER) throw new IssueError('agent-only', 'quem passa as verificações é o agente; para recusar o que foi entregue use `return`')
  const d = openDraft(doc, stamp)
  const { of, check } = checkAt(d, args.check)
  if (of.state !== 'planned' && of.state !== 'returned') throw wrongState(of)
  const passed = args.passed ?? true
  if (passed === (check.passed !== undefined)) return commit(d)
  const { passed: _was, ...bare } = check
  const next: Check = passed ? { ...bare, passed: { at: stamp.at, by: stamp.by, byName: stamp.byName } } : bare
  patchItem(d, 'deliverables', of.id, { passlist: of.passlist.map((c) => (c.id === check.id ? next : c)) })
  record(d, 'pass', `${passed ? 'passou' : 'tirou a marca de'} ${check.id} ${quoted(check.text)} em ${quoted(of.text)}`, of.id)
  return commit(d)
}

/** `item` over checks alone: remove them, or give one a new text (which takes its mark off). The others stay as they are. */
function changeChecks(d: Draft, ids: readonly string[], text: string | undefined, remove: boolean): void {
  for (const id of ids) {
    const { of, check } = checkAt(d, id)
    guardPasslist(d, of)
    if (remove) {
      patchItem(d, 'deliverables', of.id, { passlist: of.passlist.filter((c) => c.id !== id) })
      record(d, 'edit', `tirou da passlist de ${quoted(of.text)} a verificação ${id} ${quoted(check.text)}`, of.id)
      continue
    }
    const line = wantLine(text!, 'text')
    if (line === check.text) continue
    patchItem(d, 'deliverables', of.id, { passlist: of.passlist.map((c) => (c.id === id ? { id, text: line } : c)) })
    record(d, 'edit', `mudou a verificação ${id} de ${quoted(of.text)}: ${quoted(check.text)} para ${quoted(line)}`, of.id)
  }
}

/** One more check for the deliverable `under`. */
function addCheck(d: Draft, { section: _section, text, under, ...rest }: NewItem): void {
  const extra = Object.entries(rest).filter(([, v]) => v !== undefined).map(([k]) => k)
  if (extra.length > 0) throw new IssueError('bad-arg', `add (passlist) não aceita ${extra.join(', ')}; aceita under (o entregável) e text`)
  if (!under) throw new IssueError('bad-arg', 'add (passlist): falta under, o entregável da verificação, como d1')
  const of = itemAt(d, 'deliverables', under)
  guardPasslist(d, of)
  const check = newChecks(d, [text], of.passlist.length)[0]!
  patchItem(d, 'deliverables', of.id, { passlist: [...of.passlist, check] })
  record(d, 'edit', `acrescentou à passlist de ${quoted(of.text)} a verificação ${check.id} ${quoted(check.text)}`, of.id)
}

/** The attachment `name` left the issue: no deliverable points to it any more. The one entry says the attachment was taken out. Nothing changes when none did. */
export function dropDeliveryFile(doc: ItemsDoc, name: string, stamp: Stamp, said: string): ActResult {
  const d = openDraft(doc, stamp)
  for (const { id, file } of doc.deliverables) if (file === name) patchItem(d, 'deliverables', id, { file: undefined })
  record(d, 'detach', said)
  return commit(d)
}

/** Who may approve or return: the person, the agent the issue is for, and another agent that says who decided and where. Gives those words back. */
function wantDecider(stamp: Stamp, to: string, said: string | undefined, verb: string): string {
  const words = longText(said, 'said')
  if (stamp.by !== USER && stamp.by !== to && !words) {
    throw new IssueError('not-to', `${verb}: quem decide é para quem a issue é, e não é você; se alguém já decidiu, diga em said quem foi e onde`)
  }
  return words ? ` (${words})` : ''
}

/** Approves what was delivered. `to`: who the issue is for. */
export function approve(doc: ItemsDoc, args: { items: readonly string[]; said?: string }, stamp: Stamp, to: string): ActResult {
  const said = wantDecider(stamp, to, args.said, 'approve')
  const d = openDraft(doc, stamp)
  for (const id of new Set(args.items)) {
    const was = itemAt(d, 'deliverables', id)
    if (was.state !== 'delivered') throw wrongState(was)
    patchItem(d, 'deliverables', id, { state: 'approved', note: undefined, decidedAt: stamp.at, decidedBy: stamp.by, decidedByName: stamp.byName })
    record(d, 'approve', `aprovou ${quoted(was.text)}${said}`, id)
  }
  return commit(d)
}

const REDO = 'Refazer: '

/** Gives back what was delivered (or approved before): the rework goes into the plan, being done, under the deliverable's milestone. */
export function returnDeliverable(doc: ItemsDoc, args: { item: string; note?: string; said?: string }, stamp: Stamp, to: string): ActResult {
  const said = wantDecider(stamp, to, args.said, 'return')
  const note = longText(args.note, 'note')
  if (stamp.by !== USER && !note) throw new IssueError('no-note', `return: falta note; diga o que precisa mudar em ${args.item} para ser aceito`)
  const d = openDraft(doc, stamp)
  const was = itemAt(d, 'deliverables', args.item)
  if (was.state !== 'delivered' && was.state !== 'approved') throw wrongState(was)
  // The piece will change: every check is to be passed again.
  const passlist = was.passlist.map(({ passed: _passed, ...check }) => check)
  patchItem(d, 'deliverables', was.id, { state: 'returned', passlist, note, decidedAt: stamp.at, decidedBy: stamp.by, decidedByName: stamp.byName })
  const at = was.milestone === undefined ? undefined : d.view.at.get(was.milestone)
  // A milestone at the last level holds nothing under it: the rework goes to the first level, as with no milestone.
  const under = at !== undefined && d.view.nodes[at]!.depth < LIMITS.depth ? was.milestone : undefined
  // First of the act's entries: the line in the channel is made from it.
  record(d, 'return', `devolveu ${quoted(was.text)}${note ? `: ${note}` : ''}${said}`, was.id)
  addToPlan(d, [{ level: 0, text: cut(`${REDO}${was.text}`, LIMITS.text), ...(note ? { why: note } : {}), state: 'doing', redo: was.id }], { under }, true)
  return commit(d)
}

/** Parks a deliverable, or brings a parked one back to where it was: the facts of its round say where. */
function setDeliverableState(d: Draft, id: string, state: PlanState): void {
  const was = itemAt(d, 'deliverables', id)
  if (state !== 'planned' && state !== 'parked') throw new IssueError('bad-state', `um entregável não fica ${PLAN_STATE_NAME[state]}: ${stateWords(was)}; ${NEXT_VERB[was.state]}`)
  if (was.state === state) return
  if (was.state === 'approved' || (state === 'planned' && was.state !== 'parked')) throw wrongState(was)
  const back = stateBefore(was)
  patchItem(d, 'deliverables', id, { state: state === 'parked' ? 'parked' : back })
  record(d, 'state', state === 'parked' ? `parou ${quoted(was.text)}` : `voltou com ${quoted(was.text)}, ${DELIVERABLE_STATE_NAME[back]}`, id)
}

// ---- the verb `item` -------------------------------------------------------------------------

type ItemFields = Omit<ItemArgs, 'ids' | 'add' | 'remove'>

/** The fields each section's items take from `item`; `text` and `why` are everybody's. */
const FIELDS: Record<Section, readonly string[]> = { questions: [], plan: ['state', 'hold', 'move'], yours: ['done'], deliverables: ['state', 'description', 'milestone', 'topics'] }
/** The same when adding. */
const ADD_FIELDS: Record<Section, readonly string[]> = {
  questions: ['detail', 'suggestion', 'options'], plan: ['state', 'under', 'before', 'after'], yours: [], deliverables: ['description', 'passlist', 'milestone', 'topics'],
}
/** Where a field that does not fit has its equivalent. */
const INSTEAD: Partial<Record<`${Section}.${string}`, string>> = {
  'questions.state': 'use `resolve` (com reopen para reabrir)', 'plan.done': 'use state done ou planned', 'yours.state': 'use done true ou false',
}

function guardFields(args: object, section: Section, allowed: readonly string[], what: string): void {
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || allowed.includes(key)) continue
    throw new IssueError('bad-arg', `${what} (${SECTION_NAME[section]}) não aceita ${key}; ${INSTEAD[`${section}.${key}`] ?? `aceita ${allowed.join(', ')}`}`)
  }
}

/**
 * The one thing of the plan the person changes herself: the deadline of an impediment on the record, of one step, and nothing else in
 * the call. It moves and never goes away (hold-rules.ts refuses an empty one); an old blocked step has no deadline to move.
 */
function movesDeadline(d: Draft, named: ReadonlySet<string>, f: ItemFields, given: readonly string[], remove: true | undefined): boolean {
  if (remove || named.size !== 1 || given.length !== 1 || !f.hold) return false
  const said = Object.entries(f.hold).filter(([, v]) => v !== undefined)
  return said.length === 1 && said[0]![0] === 'review' && itemAt(d, 'plan', [...named][0]!).hold !== undefined
}

/** One call of the verb `item`: add one, remove some, or edit some. Whole or nothing. `self`: the id of the issue, which an impediment cannot wait for. */
export function applyItem(doc: ItemsDoc, args: ItemArgs, stamp: Stamp, self?: string): ActResult {
  const { add, remove, ids, ...fields } = args
  const given = Object.entries(fields).filter(([, v]) => v !== undefined).map(([k]) => k)
  const d = openDraft(doc, stamp)
  if (add) {
    if (ids || remove || given.length > 0) throw new IssueError('bad-arg', `item: add vem sozinho; tire ${[...(ids ? ['ids'] : []), ...(remove ? ['remove'] : []), ...given].join(', ')}`)
    addItem(d, add)
    return commit(d)
  }
  if (!ids || ids.length === 0) throw new IssueError('bad-arg', 'item: faltam ids (os itens a mudar, como ["p3"]) ou add (um item novo)')
  const named = new Set(ids)
  const checks = [...named].filter((id) => CHECK_ID_RE.test(id))
  if (checks.length > 0) {
    if (checks.length < named.size) throw new IssueError('bad-arg', `item: mande as verificações (${checks.join(', ')}) sem outros itens`)
    const extra = given.filter((k) => remove || k !== 'text')
    if (extra.length > 0) throw new IssueError('bad-arg', `item: uma verificação só muda por text ou sai por remove; tire ${extra.join(', ')}`)
    if (!remove && fields.text === undefined) throw new IssueError('bad-arg', 'item: diga text (a verificação nova) ou remove')
    if (!remove && named.size > 1) throw new IssueError('bad-arg', `item: o mesmo text para ${named.size} verificações as deixaria iguais; mande uma por vez`)
    changeChecks(d, checks, fields.text, remove === true)
    return commit(d)
  }
  if ([...named].some((id) => sectionOf(id) === 'plan') && !movesDeadline(d, named, fields, given, remove)) guardPlan(stamp)
  if (remove) {
    if (given.length > 0) throw new IssueError('bad-arg', `item: remove vem só com ids; tire ${given.join(', ')}`)
    removeItems(d, named)
    return commit(d)
  }
  if (given.length === 0) throw new IssueError('bad-arg', 'item: ids vieram sem nada a mudar; diga state, hold, text, why, description, milestone, done, move ou remove')
  if (named.size > 1 && fields.text !== undefined) throw new IssueError('bad-arg', `item: o mesmo text para ${named.size} itens os deixaria iguais; mande um item por vez`)
  if (named.size > 1 && (fields.hold !== undefined || fields.state === 'blocked')) throw new IssueError('bad-hold', `item: vieram ${named.size} itens e cada passo é impedido com o seu próprio motivo, saída e prazo; mande um por vez. Nada foi gravado.`)
  if (fields.hold !== undefined && fields.state !== undefined && fields.state !== 'blocked') throw new IssueError('bad-arg', `item: hold é o impedimento de um passo blocked e não vai com state ${fields.state}; tire um dos dois`)
  for (const id of named) editItem(d, id, fields, self)
  if (fields.move) movePlanItems(d, [...named], fields.move)
  return commit(d)
}

function editItem(d: Draft, id: string, f: ItemFields, self: string | undefined): void {
  const section = sectionOf(id)
  const was = itemAt(d, section, id)
  guardFields(f, section, ['text', 'why', ...FIELDS[section]], id)
  const edits: string[] = []
  if (f.text !== undefined) {
    const text = wantLine(f.text, 'text')
    if (text !== was.text) { patchItem(d, section, id, { text }); edits.push(`mudou ${quoted(was.text)} para ${quoted(text)}`) }
  }
  if (section === 'deliverables' && (f.why !== undefined || f.topics !== undefined)) {
    const why = longText(linkWhy(was.why, { topics: f.topics, why: f.why }), 'why')
    const said = whyEdits(was.why, why, quoted(itemAt(d, section, id).text))
    if (said.length > 0) { patchItem(d, section, id, { why }); edits.push(...said) }
  } else if (f.why !== undefined) {
    const why = longText(f.why, 'why')
    if (why !== was.why) { patchItem(d, section, id, { why }); edits.push(`${why ? 'mudou' : 'tirou'} o porquê de ${quoted(itemAt(d, section, id).text)}`) }
  }
  if (section === 'deliverables') edits.push(...editDeliverable(d, id, f))
  if (edits.length > 0) record(d, 'edit', edits.join('; '), id)

  if (section === 'plan' && (f.state === 'blocked' || f.hold !== undefined)) holdStep(d, id, f.hold, f.state === 'blocked', self)
  else if (f.state !== undefined) {
    if (section === 'plan') setPlanState(d, id, f.state)
    else setDeliverableState(d, id, f.state)
  }
  if (f.done !== undefined && itemAt(d, 'yours', id).done !== f.done) {
    patchItem(d, 'yours', id, { done: f.done })
    record(d, 'state', `marcou ${quoted(itemAt(d, 'yours', id).text)} como ${f.done ? 'feita' : 'por fazer'}`, id)
  }
}

/** The description and the milestone; gives back what changed, in words. */
function editDeliverable(d: Draft, id: string, f: ItemFields): string[] {
  const was = itemAt(d, 'deliverables', id)
  const edits: string[] = []
  if (f.description !== undefined) {
    const description = longText(f.description, 'description')
    if (description !== was.description) { patchItem(d, 'deliverables', id, { description }); edits.push(`${description ? 'mudou' : 'tirou'} a descrição de ${quoted(was.text)}`) }
  }
  if (f.milestone !== undefined) {
    const milestone = wantMilestone(d, f.milestone)
    if (milestone !== was.milestone) {
      patchItem(d, 'deliverables', id, { milestone })
      edits.push(milestone ? `ligou ${quoted(was.text)} ao marco ${quoted(itemAt(d, 'plan', milestone).text)}` : `tirou ${quoted(was.text)} do marco`)
    }
  }
  return edits
}

function addItem(d: Draft, a: NewItem): void {
  const { section, text, why, ...rest } = a
  if (section === 'passlist') return addCheck(d, a)
  if (section === 'plan') guardPlan(d.stamp)
  guardFields(rest, section, ADD_FIELDS[section], 'add')
  switch (section) {
    case 'questions': addQuestion(d, { question: text, why, detail: a.detail, suggestion: a.suggestion, options: a.options }); return
    case 'plan': {
      refuseBornBlocked(a.state)
      const id = addToPlan(d, [{ level: 0, text, why, state: a.state }], { under: a.under, before: a.before, after: a.after })[0]!
      const item = itemAt(d, 'plan', id)
      return record(d, 'add', `acrescentou ${quoted(item.text)} ${whereWords(d, item.parent)}`, id)
    }
    case 'yours': {
      const base = born(text, why, d.stamp)
      const id = takeId(d, 'yours')
      appendItem(d, 'yours', { id, ...base, done: false })
      return record(d, 'add', `acrescentou ${quoted(base.text)} em ${SECTION_NAME.yours}`, id)
    }
    case 'deliverables': return recordDeliverable(d, addDeliverable(d, a))
  }
}

/** Removes items of any section. What was settled stays: a resolved question and an approved deliverable are the issue's memory. So does an open question that holds a step, unless the step goes too. */
function removeItems(d: Draft, ids: ReadonlySet<string>): void {
  const held = stepsByQuestion(d.doc.plan)
  const inPlan = new Set<string>()
  const others = new Map<Exclude<Section, 'plan'>, Set<string>>()
  for (const id of ids) {
    const section = sectionOf(id)
    const item = itemAt(d, section, id)
    if (section === 'plan') { inPlan.add(id); continue }
    if ('state' in item && (item.state === 'resolved' || item.state === 'approved')) {
      throw new IssueError('settled', `${id} ${quoted(item.text)} já foi ${item.state === 'resolved' ? 'resolvida e fica; para mudá-la use `resolve` com reopen' : 'aprovada e fica; para pedir outra rodada use `return`'}`)
    }
    const steps = (held.get(id) ?? []).filter((s) => !ids.has(s.id))
    if (steps.length > 0) {
      const [its, those] = steps.length === 1 ? ['o impedimento desse passo', 'esse passo'] : ['o impedimento desses passos', 'esses passos']
      throw new IssueError('bad-hold', `${id} ${quoted(item.text)} não sai, porque segura ${stepsWords(steps)}; mude antes ${its} com \`item\` e hold (outra espera), ou ponha ${those} em planned ou doing. Nada foi gravado.`)
    }
    const gone = others.get(section) ?? new Set()
    others.set(section, gone.add(id))
    d.removed.push(id)
    record(d, 'remove', `removeu ${quoted(item.text)} de ${SECTION_NAME[section]}`, id)
  }
  const without = <T extends { id: string }>(list: T[], gone: ReadonlySet<string> | undefined): T[] => list.filter((i) => !gone?.has(i.id))
  if (others.has('questions')) setList(d, 'questions', without(d.doc.questions, others.get('questions')))
  if (others.has('yours')) setList(d, 'yours', without(d.doc.yours, others.get('yours')))
  const gone = others.get('deliverables')
  if (gone) {
    setList(d, 'deliverables', without(d.doc.deliverables, gone))
    // The rework of a deliverable that is gone is an ordinary item of the plan.
    for (const { id, redo } of d.doc.plan) if (redo !== undefined && gone.has(redo)) patchItem(d, 'plan', id, { redo: undefined })
  }
  if (inPlan.size > 0) removePlanItems(d, inPlan)
}

// ---- the markdown block of an item -----------------------------------------------------------

/** The most characters a block takes: it is for what does not fit in the item's text, not for a book. */
export const BLOCK_MAX = 200_000

/**
 * Sets (`on`) or clears the flag that says the item has a block (blocks/<id>.md, which the store writes in the same act). A change of
 * the text of a block that is already there still counts as an act: the item is marked changed and one entry is written. Taking out
 * a block the item never had changes nothing.
 */
export function applyBlock(doc: ItemsDoc, args: { item: string; on: boolean; text?: string }, stamp: Stamp): ActResult {
  if (isUsedId(args.item)) throw new IssueError('bad-arg', `block: ${args.item} é algo que a issue usa na máquina e não tem trecho; o que ele é, o dono diz com \`issues_resource\``)
  const d = openDraft(doc, stamp)
  const section = listOf(args.item)
  const item = itemAt(d, section, args.item)
  if (!args.on && item.block !== true) return commit(d)
  const had = item.block === true
  patchItem(d, section as 'plan', args.item, { block: args.on ? true : undefined })
  const text = quoted(item.text)
  record(d, 'block', args.on ? `${had ? 'trocou' : 'escreveu'} o bloco de ${args.item} ${text} (${args.text?.length ?? 0} caracteres)` : `tirou o bloco de ${args.item} ${text}`, args.item)
  return commit(d)
}
