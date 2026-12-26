// How the issue reads for an agent, as text. The default read is cheap on purpose (contract 6): the properties, what waits for
// the person, what was returned, the milestones being worked or blocked with the lines still to do, and the rest only counted;
// every cut says how to get what it left out. Whatever the plan's size, the default read is bounded by the constants below.
// Pure: it takes the document as the screen's `read` gives it.
import { oneLine } from '../../../app/shared/records/ids.ts'
import { attachmentName } from '../../../app/shared/tether-url.ts'
import { sizeLabel } from '../../channels/attachments.ts'
import { AWAY, checkState, DELIVERABLE_STATE_NAME, deliveryState, issueNamed, issueNo, planStateCount, STAGE_NAME, usedKind, usedState } from '../words.ts'
import { holdOf, holdWords, reviewedBy, stepsByQuestion, stepsWords, type HoldNames } from '../hold-view.ts'
import { PLAN_STATE_NAME, derivePlan, type PlanNode, type PlanView } from '../plan-walk.ts'
import { backWords, cut, isTopicId, PAUSE_NAME, quoted } from '../rules.ts'
import { outlived } from '../used-rules.ts'
import { bodyOf } from '../vision-acts.ts'
import { visionChangeLines } from '../vision-change.ts'
import { servesLines, topicText, visionLines } from './vision-view.ts'
import type { ActivityRead } from './store.ts'
import type { Deliverable, Deviation, IssueAttachment, IssueDocument, List, PlanState, Question, ReadSection, Stage, Summary, Used, WfRule, Yours } from '../schema.ts'

/** Items of one kind the default read lists before "and N more". */
export const DEFAULT_LISTED = 10
/** Milestones (first-level items in progress or blocked) the default read opens, and the plan lines it shares among them, headers apart. */
export const DEFAULT_MILESTONES = 10
export const DEFAULT_PLAN_LINES = 40
/** Characters of the description the default read shows. */
export const DEFAULT_DESCRIPTION = 400
/** Lines of one section, or of a branch, asked for by name: beyond it `item` takes a branch or `all` takes everything. */
export const SECTION_LINES = 300
/** Entries of the activity a read gives. */
export const ACTIVITY_LINES = 30
const TEXT_MAX = 160

const MARK: Record<PlanState, string> = { done: 'x', doing: '>', blocked: '!', planned: '.', parked: '-' }

/** An agent as `Name (slotId)`; with no name, only the id. Nobody: `ninguém`. */
export const agentText = (id: string | undefined, name: string | undefined): string => !id ? 'ninguém' : name && name !== id ? `${name} (${id})` : id
const elsewhere = (away: true | undefined): string => (away ? `, ${AWAY.agent}` : '')
/** The owner, saying so when it is an agent of another machine: nothing sent from here reaches it. */
export const ownerText = (s: Pick<Summary, 'owner' | 'ownerName' | 'away'>): string => `${agentText(s.owner, s.ownerName)}${elsewhere(s.away?.owner)}`
/** Whom an issue is for: the person by her name, an agent with its id. */
export const toText = (s: Pick<Summary, 'to' | 'toName' | 'away'>): string => s.to === 'user' ? s.toName : `${agentText(s.to, s.toName)}${elsewhere(s.away?.to)}`

/** The plan's marks, one line, from MARK and PLAN_STATE_NAME. */
export const PLAN_LEGEND = `marcas: ${(['done', 'doing', 'blocked', 'planned', 'parked'] as const).map((k) => `${MARK[k]} ${PLAN_STATE_NAME[k]}`).join(', ')}`

/** Whether the text of `read` with these arguments has plan lines (and so wants the legend, once). */
export function hasPlanLines(doc: IssueDocument, item: string | undefined, section: ReadSection | undefined): boolean {
  if (doc.plan.length === 0) return false
  if (section === 'plan') return true
  return item !== undefined && doc.plan.some((p) => p.id === item)
}

const say = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`
const day = (at: string): string => at.slice(0, 10)
/** The mark of an item that has a markdown block: the flag is enough, the text is read with `read` and the item. */
const blk = (i: { block?: true }): string => (i.block ? ' [bloco]' : '')

// ---- one item as one line --------------------------------------------------------------------

type HeldSteps = ReturnType<typeof stepsByQuestion>

/** A question, and under it the steps it holds: the other end of what the step's own line says. */
const questionLine = (q: Question, full: boolean, held: HeldSteps): string[] => {
  const steps = held.get(q.id)
  const head = `${q.id}${blk(q)} [${q.state === 'open' ? 'em aberto' : 'respondida'}] ${full ? q.text : cut(q.text, TEXT_MAX)}${q.why ? ` | ${full ? q.why : cut(oneLine(q.why), TEXT_MAX)}` : ''}`
  const extra = !full ? [] : [
    ...q.detail ? [`    detalhe: ${q.detail}`] : [], ...q.suggestion ? [`    sugestão: ${q.suggestion}`] : [],
    ...q.options ? [`    opções: ${q.options.join(' | ')}`] : [],
    ...q.answer ? [`    resposta de ${q.resolvedByName ?? q.resolvedBy ?? '?'}: ${q.answer}`] : [],
  ]
  return [head, ...extra, ...!full && q.answer ? [`    resposta: ${cut(oneLine(q.answer), TEXT_MAX)}`] : [], ...steps ? [`    segura ${stepsWords(steps)}`] : []]
}

/** The person's item always whole: it is hers to do, and a cut text would hide what she asked for. */
const yoursLine = (y: Yours): string => `${y.id}${blk(y)} [${y.done ? 'feita' : 'por fazer'}] ${y.text}${y.why ? ` | ${y.why}` : ''}`

const deliverableLine = (d: Deliverable, full: boolean): string[] => {
  const bits = [d.state === 'planned' ? DELIVERABLE_STATE_NAME.planned : `${DELIVERABLE_STATE_NAME[d.state]}, rodada ${d.round}`, ...d.milestone ? [`marco ${d.milestone}`] : []]
  const text = full ? d.text : cut(d.text, TEXT_MAX)
  const description = d.description ? [`    descrição: ${full ? d.description : cut(oneLine(d.description), TEXT_MAX)}`] : []
  const checks = d.passlist.map((c) => `    ${c.id} [${checkState(c.passed !== undefined)}] ${full ? c.text : cut(c.text, TEXT_MAX)}`)
  const note = d.note ? [`    devolvida: ${full ? d.note : cut(oneLine(d.note), TEXT_MAX)}`] : []
  const decided = full && d.decidedAt ? [`    decidido por ${d.decidedByName ?? d.decidedBy ?? '?'} em ${day(d.decidedAt)}`] : []
  return [`${d.id}${blk(d)} [${bits.join(', ')}] ${text}${d.file ? ` · ver ${d.file}` : ''}`, ...servesLines(d, full), ...description, ...checks, ...note, ...decided]
}

const ruleLine = (r: WfRule): string => `${r.id}${blk(r)} ${r.text}`
const devLine = (v: Deviation): string => `${v.id}${blk(v)}${v.rule ? ` (de ${v.rule})` : ''} fez diferente: ${v.text} | porque: ${v.why}`

/** Rules the default read lists before "and N more": they are what the owner follows, so many are shown. */
export const DEFAULT_RULES = 30

/** The workflow in a read: the rules (the model they came from and what changed here), and the deviations counted; all of both with `full`. */
export function workflowLines(doc: IssueDocument, extras: ReadExtras = {}, full = false): string[] {
  const rules = doc.workflow ?? []
  const devs = doc.dev ?? []
  if (rules.length === 0 && devs.length === 0 && !extras.model) return []
  const shown = full ? rules : rules.slice(0, DEFAULT_RULES)
  return [
    `Workflow: ${say(rules.length, 'regra', 'regras')}, ${say(devs.length, 'desvio', 'desvios')}${extras.model ? ` · ${extras.model}` : ''}`,
    ...shown.map((r) => `  ${ruleLine(r)}`),
    ...rules.length > shown.length ? [`  … e mais ${rules.length - shown.length}; \`read\` com \`section\` workflow`] : [],
    ...full ? devs.map((v) => `  ${devLine(v)}`) : devs.length > 0 ? ['  Desvios: `read` com `section` dev'] : [],
  ]
}

/** Until when it serves: the plan item by its id and text, or the words. */
function untilText(doc: IssueDocument, { milestone, words }: Used['until']): string {
  if (milestone === undefined) return words ?? ''
  const item = doc.plan.find((p) => p.id === milestone)
  return item ? `${milestone} ${quoted(item.text)}` : `${milestone} (não está mais no plano)`
}

const usedLine = (doc: IssueDocument, u: Used, full: boolean, over: boolean): string[] => {
  const head = `${u.id} [${usedKind(u.kind)}${full ? `, ${usedState(u.state)}` : ''}] ${full ? u.text : cut(u.text, TEXT_MAX)} · ${u.where}${over ? ' · o marco terminou' : ''}`
  if (!full) return [head]
  const undo = u.undo ?? 'o tether sabe desfazer'
  return [
    `${head}${u.why ? ` | ${u.why}` : ''}`, `    serve até: ${untilText(doc, u.until)}`, `    como se desfaz: ${undo}`,
    ...u.endedAt ? [`    encerrado por ${u.endedByName ?? u.endedBy ?? '?'} em ${day(u.endedAt)}${u.left ? `: ${u.left}` : ''}${u.file ? ` · anexo ${u.file}` : ''}`] : [],
  ]
}

/** Who gives the machine back clean. */
const cleanerLine = (doc: IssueDocument): string => `Quem limpa: ${doc.summary.owner ? `${ownerText(doc.summary)}, dono da issue` : 'o dono da issue, que está sem dono agora'}`

/** What is in use out of this machine's reach: nothing here cleans it, so no address and no gesture. */
const usedAwayLines = (doc: IssueDocument, cap: number): string[] => {
  const all = doc.usedAway ?? []
  const other = all.filter((u) => !u.lost), lost = all.filter((u) => u.lost)
  const block = (title: string, list: typeof all): string[] => (list.length === 0 ? [] : [
    `${title} (${list.length}):`, ...list.slice(0, cap).map((u) => `  ${u.id} [${usedKind(u.kind)}] ${cut(u.text, TEXT_MAX)}`), ...list.length > cap ? [`  … e mais ${list.length - cap}`] : [],
  ])
  return [...block(`${AWAY.used[0]!.toUpperCase()}${AWAY.used.slice(1)}, e só lá se limpa`, other), ...block(`${AWAY.lost[0]!.toUpperCase()}${AWAY.lost.slice(1)}`, lost)]
}

/** What is in use, short; nothing when the issue never linked anything. */
function usedLines(doc: IssueDocument): string[] {
  return [...usedHere(doc), ...usedAwayLines(doc, DEFAULT_LISTED)]
}

function usedHere(doc: IssueDocument): string[] {
  const all = doc.used ?? []
  if (all.length === 0) return []
  const now = all.filter((u) => u.state === 'in-use')
  if (now.length === 0) return ['Em uso na máquina: nada agora (`read` com `section` used mostra o que já foi)']
  const shown = now.slice(0, DEFAULT_LISTED)
  const view = derivePlan(doc.plan)
  return [
    `Em uso na máquina (${now.length}). ${cleanerLine(doc)}`, ...shown.flatMap((u) => usedLine(doc, u, false, outlived(u, view))).map((l) => `  ${l}`),
    ...now.length > shown.length ? [`  … e mais ${now.length - shown.length} (\`read\` com \`section\` used)`] : [],
  ]
}

/** `    p3 > text | why`, indented by depth from `base` (the depth of the first line shown). */
const planLine = (n: PlanNode, base: number, full: boolean): string => {
  const { item } = n
  const text = full ? item.text : cut(item.text, TEXT_MAX)
  const why = item.why ? ` | ${full ? item.why : cut(oneLine(item.why), TEXT_MAX)}` : ''
  return `${'  '.repeat(n.depth - base)}${item.id}${blk(item)} ${MARK[n.state]} ${text}${why}${item.redo ? ` (refaz ${item.redo})` : ''}`
}

/** A plan item, and under a blocked step its impediment: the reason, what it waits for and the deadline; the way out; what makes it be reviewed. An old one shows its `why` on the item's own line. */
function planLines(doc: IssueDocument, n: PlanNode, base: number, full: boolean, { numberOf }: ReadExtras): string[] {
  const line = planLine(n, base, full)
  const held = n.kids === 0 && n.state === 'blocked' ? holdOf(n.item) : undefined
  if (held === undefined) return [line]
  const pad = '  '.repeat(n.depth - base + 2)
  if (held.hold === undefined) return [line, ...n.item.why ? [] : [`${pad}${held.reason}`]]
  const { hold } = held
  const names: HoldNames = { issue: (id) => numberOf?.(id), question: (id) => doc.questions.find((q) => q.id === id)?.text }
  const plan = hold.plan === undefined ? `quem resolve é ${toText(doc.summary)}, com a resposta de ${hold.wait.question}` : `o agente resolve: ${full ? hold.plan : cut(oneLine(hold.plan), TEXT_MAX)}`
  return [line, `${pad}motivo: ${holdWords(full ? hold : { ...hold, reason: cut(hold.reason, TEXT_MAX) }, names)}`, `${pad}saída: ${plan}`, `${pad}revisão: ${reviewedBy(hold, names, doc.checks?.find((c) => c.resource === hold.wait.resource))}`]
}

const asLines = (lines: string[][]): string[] => lines.flat()

// ---- sections --------------------------------------------------------------------------------

/** The lines of a plan branch, or all of it; `cap` items and a pointer to the rest. */
function planBranch(doc: IssueDocument, view: PlanView, from: number, to: number, base: number, cap: number, extras: ReadExtras): string[] {
  const shown = view.nodes.slice(from, Math.min(to, from + cap))
  const left = to - from - shown.length
  return [...shown.flatMap((n) => planLines(doc, n, base, true, extras)), ...left > 0 ? [`… e mais ${say(left, 'linha', 'linhas')}; peça um item pelo id (\`item\`) para ver o ramo dele, ou \`all\``] : []]
}

/** The items of a section up to `cap`, and a line saying how many were left out and how to read them. */
function capped<T>(items: readonly T[], cap: number, line: (i: T) => string[], what: string): string {
  const shown = items.slice(0, cap)
  const left = items.length - shown.length
  return [...shown.flatMap(line), ...left > 0 ? [`… e mais ${left} ${what}; peça um item pelo id (\`item\`) para ver o resto, ou \`all\``] : []].join('\n')
}

/** One section whole (up to SECTION_LINES lines, none with `all`). */
export function sectionText(doc: IssueDocument, section: ReadSection, all = false, extras: ReadExtras = {}): string {
  const cap = all ? Infinity : SECTION_LINES
  const none = (what: string): string => `(sem ${what})`
  switch (section) {
    case 'questions': {
      const held = stepsByQuestion(doc.plan)
      return doc.questions.length === 0 ? none('perguntas') : capped(doc.questions, cap, (q) => questionLine(q, true, held), 'perguntas')
    }
    case 'yours': return doc.yours.length === 0 ? none('itens da pessoa') : capped(doc.yours, cap, (y) => [yoursLine(y)], 'itens da pessoa')
    case 'deliverables': return doc.deliverables.length === 0 ? none('entregáveis') : capped(doc.deliverables, cap, (d) => deliverableLine(d, true), 'entregáveis')
    case 'workflow': return (doc.workflow ?? []).length === 0 ? none('regras de workflow') : capped(doc.workflow ?? [], cap, (r) => [ruleLine(r)], 'regras')
    case 'dev': return (doc.dev ?? []).length === 0 ? none('desvios do workflow') : capped(doc.dev ?? [], cap, (v) => [devLine(v)], 'desvios')
    case 'used': {
      const list = doc.used ?? []
      const there = usedAwayLines(doc, cap)
      if (list.length === 0) return there.length > 0 ? there.join('\n') : '(nada vinculado na máquina)'
      const view = derivePlan(doc.plan)
      return [cleanerLine(doc), ...list.slice(0, cap).flatMap((u) => usedLine(doc, u, true, outlived(u, view))), ...list.length > cap ? [`… e mais ${list.length - cap}; \`all\` traz a lista inteira`] : [], ...there].join('\n')
    }
    case 'plan': {
      if (doc.plan.length === 0) return none('plano')
      const view = derivePlan(doc.plan)
      return planBranch(doc, view, 0, view.nodes.length, 1, cap, extras).join('\n')
    }
  }
}

/** One item, whole; a plan item that has a branch brings it. */
export function itemText(doc: IssueDocument, id: string, extras: ReadExtras = {}): string {
  const file = attachmentName(id)
  if (file !== undefined) {
    const a = doc.attachments?.find((x) => x.name === file)
    return a ? `Anexo ${attachmentLine(a)}` : `${id}: não há anexo com esse nome na issue ${issueNamed(doc.summary)}; veja os nomes com \`read\``
  }
  if (isTopicId(id)) return topicText(doc, id, (d) => deliverableLine(d, true))
  const q = doc.questions.find((i) => i.id === id)
  if (q) return questionLine(q, true, stepsByQuestion(doc.plan)).join('\n')
  const y = doc.yours.find((i) => i.id === id)
  if (y) return `${yoursLine(y)}\npor ${y.byName} em ${day(y.at)}`
  const d = doc.deliverables.find((i) => i.id === id)
  if (d) return deliverableLine(d, true).join('\n')
  const r = doc.workflow?.find((i) => i.id === id)
  if (r) return `${ruleLine(r)}\nregra do workflow, por ${r.byName} em ${day(r.at)}`
  const v = doc.dev?.find((i) => i.id === id)
  if (v) return `${devLine(v)}\npor ${v.byName} em ${day(v.at)}`
  const view = derivePlan(doc.plan)
  const at = view.at.get(id)
  if (at === undefined) return `${id}: não existe na issue ${issueNamed(doc.summary)}; veja os ids com \`read\``
  const n = view.nodes[at]!
  const where = n.item.parent ? ` · dentro de ${n.item.parent}` : ''
  return `${planBranch(doc, view, at, n.end, n.depth, SECTION_LINES, extras).join('\n')}\n(${PLAN_STATE_NAME[n.state]}${where}; por ${n.item.byName} em ${day(n.item.at)})`
}

export function activityText(entries: readonly ActivityRead[]): string {
  if (entries.length === 0) return '(sem atividade)'
  const lines = entries.map((e) => `${e.at.slice(0, 16).replace('T', ' ')} ${e.byName}${e.item ? ` ${e.item}` : ''}: ${cut(oneLine(e.text), 300)}`)
  return [...lines, ...entries.length >= ACTIVITY_LINES ? [`(só as ${ACTIVITY_LINES} mais novas; pode haver mais antigas, que \`read\` não traz)`] : []].join('\n')
}

// ---- pause and desk ----------------------------------------------------------------------------

/** What the read says besides the document: the desk by its name (the id is the machine's), and the pause in words. Both come from the daemon's side. */
export interface ReadExtras { /** The number of the issue an impediment waits for. */ numberOf?: (id: string) => number | undefined; desk?: string; pause?: string; /** "modelo X. Mudou aqui: …", when the rules came from a shared workflow. */ model?: string }

const DAY_MS = 86_400_000

/** "suspensa por Ana há 3 dias: motivo; volta quando #5 fechar; pode voltar". `backIssue` is how the issue it waits for is named (its number). */
export function pauseLine(pause: NonNullable<Summary['pause']>, backIssue: string | undefined, now: number): string {
  const days = Math.max(0, Math.floor((now - Date.parse(pause.at)) / DAY_MS))
  const ago = days === 0 ? 'hoje' : `há ${say(days, 'dia', 'dias')}`
  const back = backWords({ ...(pause.back?.issue !== undefined && backIssue !== undefined ? { issue: backIssue } : {}), ...(pause.back?.date === undefined ? {} : { date: pause.back.date }), ...(pause.back?.phrase === undefined ? {} : { phrase: pause.back.phrase }) })
  return [`${PAUSE_NAME[pause.kind]} por ${pause.byName} ${ago}${pause.reason ? `: ${pause.reason}` : ''}`, ...back ? [back] : [], ...pause.canReturn ? ['pode voltar'] : []].join('; ')
}

// ---- the default read ------------------------------------------------------------------------

function header(doc: IssueDocument, extras: ReadExtras = {}): string[] {
  const s = doc.summary
  const lines = [
    `${issueNo(s.number)} ${quoted(s.title)} (${s.id}) · ${STAGE_NAME[s.stage]} · rev ${doc.rev}`,
    `dono: ${ownerText(s)} · para: ${toText(s)} · aberta por ${s.openedByName} em ${day(s.created)}${s.tags.length > 0 ? ` · etiquetas: ${s.tags.join(', ')}` : ''}${extras.desk ? ` · mesa: ${extras.desk}` : s.desk ? ` · mesa: ${s.desk}` : ''}${s.closedAt ? ` · encerrada em ${day(s.closedAt)}` : ''}${s.pause ? ` · ${PAUSE_NAME[s.pause.kind]}` : ''}`,
    ...extras.pause ? [`Pausa: ${extras.pause}`] : [],
  ]
  lines.push(...visionLines(doc), ...visionChangeLines(doc.visionChange, s.toName))
  const text = bodyOf(doc.description).trim()
  if (text !== '') lines.push(`Descrição: ${text.length > DEFAULT_DESCRIPTION ? `${text.slice(0, DEFAULT_DESCRIPTION).trimEnd()}… (${text.length} caracteres; \`read\` com \`all\` traz inteira)` : text}`)
  return lines
}

/** The channel's line goes right after the properties' two lines, before the description. */
const withChannel = (head: string[], channel: string | undefined): string[] => (channel === undefined ? head : [...head.slice(0, 2), channel, ...head.slice(2)])

/** A titled list of items, `DEFAULT_LISTED` at most. */
function listed<T>(title: string, items: readonly T[], line: (i: T) => string[]): string[] {
  if (items.length === 0) return []
  return [`${title}:`, ...asLines(items.slice(0, DEFAULT_LISTED).map(line)).map((l) => `  ${l}`), ...items.length > DEFAULT_LISTED ? [`  … e mais ${items.length - DEFAULT_LISTED} (\`read\` com \`section\`)`] : []]
}

/** The first-level items being worked or blocked, each with what is still to do inside it: every one has its header, and the lines share the budget. */
function planNow(doc: IssueDocument, extras: ReadExtras): string[] {
  const view = derivePlan(doc.plan)
  if (view.nodes.length === 0) return ['Plano: (vazio)']
  const tops = view.nodes.map((n, i) => ({ n, i })).filter(({ n }) => n.depth === 1)
  const live = tops.filter(({ n }) => n.state === 'doing' || n.state === 'blocked')
  const shownTops = live.slice(0, DEFAULT_MILESTONES)
  let budget = DEFAULT_PLAN_LINES
  const hidden = live.length - shownTops.length
  const out: string[] = []
  for (const [k, { n, i }] of shownTops.entries()) {
    const todo: number[] = []
    let done = 0
    let total = 0
    for (let at = i + 1; at < n.end; at++) {
      const m = view.nodes[at]!
      if (m.state !== 'done' && m.state !== 'parked') todo.push(at)
      if (m.kids > 0 || m.state === 'parked') continue
      total++
      if (m.state === 'done') done++
    }
    // What is moving comes before what waits, then the plan's own order.
    const moving = (at: number): boolean => view.nodes[at]!.state === 'doing' || view.nodes[at]!.state === 'blocked'
    const quota = Math.floor(budget / (shownTops.length - k))
    const take = [...todo.filter(moving), ...todo.filter((at) => !moving(at))].slice(0, quota).sort((x, y) => x - y)
    budget -= take.length
    const [top, ...held] = planLines(doc, n, 1, false, extras)
    out.push(`  ${top}${total > 0 ? ` (${done} de ${total} feitos)` : ''}`, ...[...held, ...take.flatMap((at) => planLines(doc, view.nodes[at]!, 1, false, extras))].map((l) => `  ${l}`))
    const left = todo.length - take.length
    if (left > 0) out.push(`    … e mais ${say(left, 'linha', 'linhas')} aqui; \`read\` com \`item\` ${n.item.id} mostra o ramo`)
  }
  if (hidden > 0) out.push(`  … e mais ${say(hidden, 'marco em andamento', 'marcos em andamento')}; \`read\` com \`section\` plan`)
  const others = tops.filter(({ n }) => n.state !== 'doing' && n.state !== 'blocked')
  const byState = (['done', 'planned', 'parked'] as const).map((s) => [s, others.filter(({ n }) => n.state === s).length] as const).filter(([, n]) => n > 0)
  const c = view.counts
  return [
    `Plano: ${planStateCount('doing', c.doing)}, ${planStateCount('blocked', c.blocked)}, ${planStateCount('planned', c.planned)}, ${planStateCount('done', c.done)}, ${planStateCount('parked', c.parked)} (itens sem filhos)`,
    ...out,
    ...byState.length > 0 ? [`  Outros no primeiro nível: ${byState.map(([s, n]) => planStateCount(s, n)).join(', ')}`] : [],
    ...out.length > 0 ? [PLAN_LEGEND] : [],
  ]
}

/** The cheap read. Its size does not grow with the plan: see the constants above. */
export function defaultRead(doc: IssueDocument, channel?: string, extras: ReadExtras = {}): string {
  const open = doc.questions.filter((q) => q.state === 'open')
  const held = stepsByQuestion(doc.plan)
  const delivered = doc.deliverables.filter((d) => d.state === 'delivered')
  const returned = doc.deliverables.filter((d) => d.state === 'returned')
  const done = doc.questions.length - open.length
  const yoursOpen = doc.yours.filter((y) => !y.done)
  const approved = doc.deliverables.filter((d) => d.state === 'approved').length
  const waiting = doc.deliverables.filter((d) => d.state === 'planned' || d.state === 'parked').length
  const out = [
    ...withChannel(header(doc, extras), channel),
    ...choiceLines(doc.summary),
    ...listed('Espera pela pessoa (perguntas)', open, (q) => questionLine(q, false, held)),
    ...listed(`Entregues, ${doc.summary.to === 'user' ? 'esperando a conferência dela' : 'esperando quem recebe'}`, delivered, (d) => deliverableLine(d, false)),
    ...listed('Devolvidos (refazer)', returned, (d) => deliverableLine(d, false)),
    ...workflowLines(doc, extras),
    ...planNow(doc, extras),
    `Resto: ${say(done, 'pergunta respondida', 'perguntas respondidas')}; ${say(doc.yours.length, 'item da pessoa', 'itens da pessoa')} (${yoursOpen.length} por fazer); ${say(doc.deliverables.length, 'entregável', 'entregáveis')} (${approved} ${deliveryState('approved', approved)}, ${delivered.length} ${deliveryState('delivered', delivered.length)}, ${returned.length} ${deliveryState('returned', returned.length)}, ${waiting} por entregar ou deixadas de lado)`,
    ...usedLines(doc),
    ...attachmentLines(doc.attachments),
    'Ver mais com `read`: item (um id), section (questions, plan, yours, deliverables), activity, all (a issue inteira).',
  ]
  return out.join('\n')
}

/** What only the person can settle between two machines: the agent knows of it, and goes on. */
const choiceLines = ({ choices = 0 }: Summary): string[] => (choices === 0 ? [] : [
  `Espera a escolha da pessoa: ${say(choices, 'versão escrita nesta máquina perdeu', 'versões escritas nesta máquina perderam')} para a de outra máquina. Só ela escolhe, na tela da issue; até lá vale o que está aqui, e o trabalho segue.`,
])

/** The whole document as text (`all`). */
export function fullRead(doc: IssueDocument, channel?: string, extras: ReadExtras = {}): string {
  const s = doc.summary
  const text = bodyOf(doc.description).trim()
  const part = (title: string, section: List): string => `${title}:\n${sectionText(doc, section, true, extras)}`
  return [
    ...withChannel(header(doc, extras).slice(0, extras.pause ? 3 : 2), channel), ...choiceLines(s), ...visionLines(doc, true), ...visionChangeLines(doc.visionChange, s.toName, true), ...text !== '' ? [`Descrição:\n${text}`] : [],
    part(`Perguntas (${doc.questions.length})`, 'questions'), part(`Plano (${doc.plan.length})`, 'plan'),
    part(`Itens da pessoa (${doc.yours.length})`, 'yours'), part(`Entregáveis (${doc.deliverables.length})`, 'deliverables'),
    ...workflowLines(doc, extras, true),
    ...doc.plan.length > 0 ? [PLAN_LEGEND] : [],
    ...(doc.used ?? []).length > 0 || doc.usedAway ? [`Usado na máquina (${doc.used?.length ?? 0}):\n${sectionText(doc, 'used', true)}`] : [],
    ...attachmentLines(doc.attachments),
    `(${issueNamed(s)}, rev ${doc.rev})`,
  ].join('\n')
}

// ---- attachments -------------------------------------------------------------------------------

const ATTACHMENTS_SHOWN = 10

/** One attachment: name, short mark, `[bloco]` when it has one, size, who put it and when. */
const attachmentLine = (a: IssueAttachment): string => `${a.name}${a.mark ? ` · ${a.mark}` : ''}${a.block ? ' [bloco]' : ''} (${sizeLabel(a.size)}${a.byName ? `, por ${a.byName}` : ''}, ${day(a.at)})`

/** The attachments in a line (`read` lists them from the folder; the whole list is in the data). */
export function attachmentLines(list: IssueDocument['attachments']): string[] {
  if (!list || list.length === 0) return []
  const shown = list.slice(0, ATTACHMENTS_SHOWN).map(attachmentLine)
  return [`Anexos (${list.length}): ${shown.join('; ')}${list.length > shown.length ? `; e mais ${list.length - shown.length}` : ''}`]
}
