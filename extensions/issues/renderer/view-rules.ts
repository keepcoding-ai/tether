// What the issue's screen shows, as data and words: no DOM, no clock (the moment comes in as an argument), no requests. The shell
// draws what these functions say: whether the issue takes the light form, which sections exist and what goes in each one and in
// what order, the header's line, the properties, the counts and every text, in Portuguese. Delivery 1 only: no channel,
// attachments, workflow or suspension here.
//
// The renderer must not load zod, so nothing here imports schema.ts at run time (types only); the plan's walk is plan-walk.ts,
// the same one the daemon reads.
import { pauseWaits, USER } from '../rules.ts'
import type { HoldBlock, HoldView } from './hold-rows.ts'
import { impededBy, type ImpededTurn } from '../hold-view.ts'
import { derivePlan, milestoneCounts, type PlanView } from '../plan-walk.ts'
import { channelWord, type ChannelInfo } from './channel-rules.ts'
import { andMore, checkCount, DELIVERABLE_STATE_NAME, DELIVERED, IMPEDE, PAUSE_NAME, planStateCount, PROP_LABEL, SECTION_TITLE, STAGE_NAME, STATE_WORD, deliveryState, milestoneCount, WITH_YOU, type SectionKey } from '../words.ts'
import { servesOf, visionOf, withOutside, type ServesView } from './vision-view-rules.ts'
import type { Deliverable, DeliverableState, IssueDocument, PauseKind, PlanCounts, PlanItem, PlanState, Question, Stage, Summary, SummaryPause, Yours } from '../schema.ts'

// ---- words -----------------------------------------------------------------------------------

export const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

// The words the screen shows (stages, states, section heads, property names) come from words.ts, the one table of them, in Portuguese;
// the daemon's own sentences read it too. They are re-exported here for the screen's files.
export { STAGE_NAME, STATE_WORD, DELIVERABLE_STATE_NAME, SECTION_TITLE, type SectionKey }
export const STAGE_TIP: Record<Stage, string> = {
  planning: 'por começar', impeded: 'começou, e agora ninguém está tocando', doing: 'alguém está tocando', presenting: 'tudo entregue, nada pendente', closed: 'acabou',
}

/** How a person is named: the person herself is "você". */
export const nameOf = (id: string | undefined, name: string | undefined): string => (id === USER ? 'você' : name || id || '')

// ---- the light form --------------------------------------------------------------------------

/** The most things (plan + deliverables + yours) a light issue holds. */
export const LIGHT_MAX_ITEMS = 5
/** The most open questions a light issue holds. */
export const LIGHT_MAX_QUESTIONS = 1

/** The most attachments a light issue holds in sight (1 or 2 stay in the light form; 3 or more give it its parts). */
export const LIGHT_MAX_ATTACHMENTS = 2

/** The issue follows a workflow: rules, deviations or a model applied. Such an issue has its parts. */
export function hasWorkflow(doc: IssueDocument): boolean {
  return (doc.workflow?.length ?? 0) > 0 || (doc.dev?.length ?? 0) > 0 || doc.wf !== undefined
}

/**
 * A small issue has a header of one line and its sections in one column at any width; they are drawn as any other issue's. The vision
 * does not count. A workflow (rules or a model applied) or 3 attachments or more take it out of the light form.
 */
export function isLight(doc: IssueDocument): boolean {
  const open = doc.questions.reduce((n, q) => n + (q.state === 'open' ? 1 : 0), 0)
  return open <= LIGHT_MAX_QUESTIONS
    && doc.plan.every((p) => p.parent === undefined)
    && doc.plan.length + doc.deliverables.length + doc.yours.length <= LIGHT_MAX_ITEMS
    && !hasWorkflow(doc)
    && (doc.attachments?.length ?? 0) <= LIGHT_MAX_ATTACHMENTS
}

/**
 * The form the screen shows: the one the document asks for (`isLight`), except while something is open for writing: then the form
 * that was drawn stays (`held`, undefined before the first drawing), so nothing moves under the person's hands. The header and the
 * sections both take this one value.
 */
export function formOf(doc: IssueDocument, held: boolean | undefined, editing: boolean): boolean {
  return editing && held !== undefined ? held : isLight(doc)
}

// ---- header ----------------------------------------------------------------------------------

/** A header part of an open issue: every HeaderPart but the closed one. */
export type OpenPart = Exclude<HeaderPart, { kind: 'closed' }>

export type HeaderPart =
  /** "com você: 2 perguntas, 1 entrega"; `count` is the short form for a narrow tab. */
  | { kind: 'with-you'; text: string; count: number }
  /** "<dono> faz: <agora>", `more` the other leaves being done. */
  | { kind: 'doing'; who: string; whoId?: string; text: string; more: number; title: string }
  /** The issue is for an agent, who has deliveries to check: "Rita confere 2 entregas". */
  | { kind: 'checking'; who: string; whoId: string; text: string }
  | { kind: 'idle'; text: string }
  /** The issue rests: "Parada: ninguém mexe nela até voltar." */
  | { kind: 'paused'; text: string }
  /** "Encerrada por <dono> com o seu aval"; no `who`: the issue had no owner. */
  | { kind: 'closed'; who?: string; whoId?: string; aval: string }

export interface HeaderView {
  title: string
  light: boolean
  hasDescription: boolean
  /** Empty in the light form: there the properties bar is all the header holds besides the title. */
  parts: HeaderPart[]
  /** The issue is impeded: whose turn it is, said beside the state, in both forms. */
  turn?: TurnView
  /** The strip under the header of an issue that is closed or rests, with the act that brings it back. `more`: the pause's reason and age. */
  strip?: StripView
}

export interface StripView { icon: 'check-circle' | 'pause-circle' | 'moon'; text: string; more?: string; act: { id: 'reopen' | 'resume'; label: string } }

const PAUSED_LINE: Record<PauseKind, string> = { suspended: 'Parada: ninguém mexe nela até voltar.', hibernated: 'Dormindo: ninguém mexe nela até voltar.' }
const PAUSED_STRIP: Record<PauseKind, string> = { suspended: 'Suspensa. O dono parou onde estava.', hibernated: 'Hibernada. Fica na lista de hibernadas até você chamar.' }

/** The check icon: what it waited for was answered, and the owner has only to read it. `silent`: it is the person's because the owner does not answer, so the way is to what impedes the issue. */
export interface TurnView { icon: 'you' | 'question' | 'flag' | 'memory' | 'pause' | 'alarm' | 'check'; words: string; issue?: { id: string; number: number }; tip: string; silent?: true }

const TURN_ICON: Readonly<Record<ImpededTurn, TurnView['icon']>> = { you: 'you', to: 'question', owner: 'question', issue: 'flag', machine: 'memory', paused: 'pause' }

/** Whose turn it is in an impeded issue; undefined in any other moment. */
export function turnOf(doc: IssueDocument, now: number): TurnView | undefined {
  const by = impededBy(doc.summary, now)
  if (!by) return undefined
  const wait = by.from === 'hold' ? doc.summary.hold?.question : undefined
  const answered = by.turn === 'owner' && wait !== undefined && doc.questions.some((q) => q.id === wait && q.state !== 'open')
  return { icon: by.late ? 'alarm' : answered ? 'check' : TURN_ICON[by.turn], words: by.words, ...(by.issue ? { issue: by.issue } : {}), tip: answered ? 'A pergunta já foi respondida' : by.reason, ...(by.from === 'silence' ? { silent: true as const } : {}) }
}

/** The first thing that waits for the person, as "com você" names it: the question that impedes the issue, the oldest open one, else the first delivery she has to check. */
export function firstWaiting(doc: IssueDocument): string | undefined {
  const { hold } = doc.summary
  if (hold?.turn === 'you' && hold.question !== undefined && doc.questions.some((q) => q.id === hold.question && q.state === 'open')) return hold.question
  return doc.questions.find((q) => q.state === 'open')?.id ?? (doc.summary.to === USER ? doc.deliverables.find((d) => d.state === 'delivered')?.id : undefined)
}

/** What the issue is doing now, as its tab says it ("<dono> faz: <agora>", `more` the other leaves being done); undefined when nothing is. */
export function nowOf(s: Summary): { who: string; text: string; more: number } | undefined {
  if (s.counts.doing <= 0 || s.now === undefined) return undefined
  return { who: s.owner ? nameOf(s.owner, s.ownerName) : '', text: s.now, more: s.counts.doing - 1 }
}

/** The parts of an open issue's header, from its Summary alone ("com você", what is done or the pause, who checks, or "Nada em curso."); the header and the channel strip both say this. */
export function openPartsOf(s: Summary): OpenPart[] {
  const parts: OpenPart[] = []
  const deliveries = s.to === USER ? s.delivered : 0
  if (s.withYou > 0) {
    const mine = [s.questions > 0 ? plural(s.questions, 'pergunta', 'perguntas') : '', deliveries > 0 ? plural(deliveries, 'entrega', 'entregas') : '', waitingPause(s) ?? ''].filter(Boolean)
    parts.push({ kind: 'with-you', text: `com você: ${mine.join(', ')}`, count: s.withYou })
  }
  if (s.pause) { parts.push({ kind: 'paused', text: PAUSED_LINE[s.pause.kind] }); return parts }
  const doing = nowOf(s)
  if (doing) parts.push({ kind: 'doing', who: doing.who, ...(s.owner ? { whoId: s.owner } : {}), text: doing.text, more: doing.more, title: doing.who ? `${doing.who} faz: ${doing.text}` : doing.text })
  if (s.to !== USER && s.delivered > 0) {
    const who = nameOf(s.to, s.toName)
    parts.push({ kind: 'checking', who, whoId: s.to, text: `${who} confere ${plural(s.delivered, 'entrega', 'entregas')}` })
  }
  if (parts.length === 0) parts.push({ kind: 'idle', text: 'Nada em curso.' })
  return parts
}

/** Who closed it and with whose approval: the issue's header and the channel strip both say this, after `closedLead`. No `who`: the issue had no owner. */
export function closedPartOf(s: Summary): Extract<HeaderPart, { kind: 'closed' }> {
  return { kind: 'closed', ...(s.owner ? { who: nameOf(s.owner, s.ownerName), whoId: s.owner } : {}), aval: s.to === USER ? 'com o seu aval' : `com o aval de ${nameOf(s.to, s.toName)}` }
}
export const closedLead = (who: string | undefined): string => (who === undefined ? 'Encerrada' : 'Encerrada por')

/** `now`: the moment, for the age of a pause (it comes from the caller). */
export function headerOf(doc: IssueDocument, now: number, light: boolean = isLight(doc)): HeaderView {
  const s = doc.summary
  const head: HeaderView = { title: s.title, light, hasDescription: visionOf(doc.description).body.trim() !== '', parts: [] }
  if (s.closedAt !== undefined) {
    head.strip = { icon: 'check-circle', text: 'Encerrada. Tudo continua aqui.', act: { id: 'reopen', label: 'Reabrir' } }
    if (!light) head.parts.push(closedPartOf(s))
    return head
  }
  const pause = s.pause
  if (pause) {
    head.strip = {
      icon: pause.kind === 'suspended' ? 'pause-circle' : 'moon', text: PAUSED_STRIP[pause.kind],
      more: [...(pause.reason ? [pause.reason] : []), ageWords(pause.at, now)].join(' · '), act: { id: 'resume', label: 'Retomar' },
    }
  }
  const turn = turnOf(doc, now)
  if (turn) head.turn = turn
  if (light) return head
  // The turn already says who must act and that nothing goes on: beside it only what it leaves out.
  const by = impededBy(s, now)
  head.parts.push(...openPartsOf(s).filter((p) => !by || (p.kind === 'with-you' && (by.words !== 'espera você' || by.from === 'silence')) || (p.kind === 'checking' && by.from !== 'delivery')))
  return head
}

// ---- properties ------------------------------------------------------------------------------

export type PropValue =
  | { kind: 'state'; stage: Stage; word: string; tip: string }
  | { kind: 'agent'; id: string; name: string }
  | { kind: 'tags'; tags: string[] }
  | { kind: 'date'; iso: string }
  /** The channel the issue is tied to: `word` is `#name` or `#name (fechado)`; no `id`: tied to none (the bar offers to tie one). */
  | { kind: 'channel'; id?: string; word: string }
  /** The desk the issue lives in: `word` is its name or "mesa removida" (the id no longer exists). */
  | { kind: 'desk'; id: string; word: string }
  /** The issue's rules, counted ("3 regras, 1 desvio"). */
  | { kind: 'workflow'; text: string }

export interface PropView {
  key: 'state' | 'owner' | 'to' | 'channel' | 'desk' | 'openedBy' | 'tags' | 'opened' | 'changed' | 'workflow'
  /** The name the table gives it (words.ts). */
  label: string
  tip?: string
  /** On the bar while it is folded; the others only in the table the bar opens. */
  main: boolean
  value: PropValue
}

/** The word of the channel property when the issue is tied to none: the bar's way to tie one. */
export const NO_CHANNEL_WORD = 'associar ou criar canal'

/** The bar's value for the issue's desk: its name, "sem mesa" when it has none, "mesa removida" when its id is no desk any more. */
export function deskWord(id: string | undefined, name: string | undefined): string {
  return id === undefined ? 'sem mesa' : name ?? 'mesa removida'
}

/**
 * The properties of the issue, in the order the table shows them (the drawing's: state, owner, to, channel, opened-by, tags, opened,
 * changed, workflow, desk); one with no value is not there (an issue in no desk has no desk row), except the channel, which offers to tie one. The folded bar shows the
 * `main` ones: state, owner, to, channel. `workflow` is the counted rules of the document, when it has any.
 */
export function propsOf(summary: Summary, channelOf?: (id: string) => ChannelInfo | undefined, deskNameOf?: (id: string) => string | undefined, workflow?: string): PropView[] {
  const out: PropView[] = [{ key: 'state', label: PROP_LABEL.state, /* impeded, the line under the title says it, with the turn; the bar keeps the pause */ main: summary.stage !== 'impeded' || summary.pause !== undefined, value: { kind: 'state', stage: summary.stage, word: STAGE_NAME[summary.stage], tip: `${STAGE_NAME[summary.stage]}: ${STAGE_TIP[summary.stage]}` } }]
  if (summary.owner) out.push({ key: 'owner', label: PROP_LABEL.owner, tip: 'quem dirige', main: true, value: { kind: 'agent', id: summary.owner, name: nameOf(summary.owner, summary.ownerName) } })
  out.push({ key: 'to', label: PROP_LABEL.to, tip: 'quem recebe e dá o aval', main: true, value: { kind: 'agent', id: summary.to, name: nameOf(summary.to, summary.toName) } })
  out.push(summary.channel
    ? { key: 'channel', label: PROP_LABEL.channel, tip: 'o canal em que se conversa sobre a issue', main: true, value: { kind: 'channel', id: summary.channel, word: channelWord(summary.channel, channelOf?.(summary.channel)) } }
    : { key: 'channel', label: PROP_LABEL.channel, tip: 'a issue não está em nenhum canal', main: true, value: { kind: 'channel', word: NO_CHANNEL_WORD } })
  out.push({ key: 'openedBy', label: PROP_LABEL.openedBy, main: false, value: { kind: 'agent', id: summary.openedBy, name: nameOf(summary.openedBy, summary.openedByName) } })
  if (summary.tags.length > 0) out.push({ key: 'tags', label: PROP_LABEL.tags, main: false, value: { kind: 'tags', tags: summary.tags } })
  out.push({ key: 'opened', label: PROP_LABEL.opened, main: false, value: { kind: 'date', iso: summary.created } })
  out.push({ key: 'changed', label: PROP_LABEL.changed, main: false, value: { kind: 'date', iso: summary.updated } })
  if (workflow) out.push({ key: 'workflow', label: PROP_LABEL.workflow, tip: 'as regras de como esta issue deve ser feita', main: false, value: { kind: 'workflow', text: workflow } })
  if (summary.desk) out.push({ key: 'desk', label: PROP_LABEL.desk, tip: 'a mesa em que a issue vive', main: false, value: { kind: 'desk', id: summary.desk, word: deskWord(summary.desk, deskNameOf?.(summary.desk)) } })
  return out
}

/**
 * How many of the folded bar's values fit, whole, in `room` px: they leave from the last to the first, and while any is left out the
 * "+N" (`more` px wide) takes its place at the end. The first `keep` values always stay (the last of them is the one that may be cut).
 * `gap` is the bar's.
 */
export function valuesThatFit(widths: readonly number[], room: number, gap: number, more: number, keep = 1): number {
  const total = (n: number): number => widths.slice(0, n).reduce((a, w) => a + w, 0) + Math.max(0, n - 1) * gap
  if (total(widths.length) <= room) return widths.length
  let n = widths.length - 1
  while (n > keep && total(n) + gap + more > room) n--
  return Math.min(widths.length, Math.max(keep, n))
}

/** A question's suggestion as its row shows it: labelled once, even when whoever asked wrote the label already. */
export const suggestionText = (suggestion: string): string => (/^\s*sugestão\s*:/i.test(suggestion) ? suggestion : `Sugestão: ${suggestion}`)

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
const two = (n: number): string => String(n).padStart(2, '0')

/** "hoje, 14:10", "ontem, 11:15", "11 dez, 12:31" (another year adds it), in the clock of the machine. `now` comes from the caller. */
export function whenText(iso: string, now: number): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  const today = new Date(now)
  const day = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const apart = Math.round((day(today) - day(at)) / 864e5)
  const hour = `${two(at.getHours())}:${two(at.getMinutes())}`
  if (apart === 0) return `hoje, ${hour}`
  if (apart === 1) return `ontem, ${hour}`
  return `${at.getDate()} ${MONTHS[at.getMonth()]}${at.getFullYear() === today.getFullYear() ? '' : ` ${at.getFullYear()}`}, ${hour}`
}

// ---- rows ------------------------------------------------------------------------------------

export interface Act { id: 'resolve' | 'approve' | 'return' | 'talk' | 'undo'; label: string; primary?: boolean }

/** A row; `block`: the item has a markdown block (the sign shows, the text is read only when it is opened). */
export type RowView = RowBody & { block?: true }
type RowBody =
  | { kind: 'question'; id: string; text: string; why?: string; detail?: string; suggestion?: string; options: string[]; open: boolean; answer?: string; /** Answered while the person still has her own text in the field. */ taken?: TakenView; /** Answered and still drawn in "O que impede": the words before the answer. */ said?: string; acts: Act[] }
  | { kind: 'deliverable'; id: string; text: string; state: DeliverableState | PlanState; word: string; round?: string; description?: string; passlist?: PasslistView; note?: string; /** The topics of the vision it serves; absent when the vision has none. */ serves?: ServesView; /** The attachment to look at before approving: a waiting delivery's, while it is still an attachment of the issue. */ file?: string; /** Delivered, and hers to decide. */ mine?: true; acts: Act[] }
  | { kind: 'plan'; id: string; text: string; why?: string; state: PlanState; /** Said only when it is not the ordinary run of things. */ word: string }
  | { kind: 'yours'; id: string; text: string; why?: string; done: boolean }

/** `pass`: the agent ran it and it held; `wait`: still to pass; `none`: delivered before there were passlists, so nobody knows. */
export type CheckMark = 'pass' | 'wait' | 'none'
/** The passlist of a deliverable. `of`: how many passed, absent when no mark was ever kept; `hint`: why there is none. */
export interface PasslistView { count: string; of?: { passed: number; all: number }; hint?: string; checks: { id: string; text: string; mark: CheckMark }[] }

/** What an open answer field says of a question somebody answered while the person wrote: who, and the answer it got (none: resolved without one). */
export interface TakenView { line: string; answer?: string }

/**
 * A resolved question that stays where it was, among the open ones, because the person's field is open on it. No `taken`: the answer on
 * its way is her own, and the row reads as it did until the request is done.
 */
export interface HeldView { taken?: TakenView }

export function takenOf(q: Pick<Question, 'answer' | 'resolvedBy' | 'resolvedByName'>): TakenView {
  const did = q.answer ? 'respondida' : 'resolvida'
  return {
    line: q.resolvedBy === USER ? `${did} por você noutra guia` : `${did} por ${q.resolvedByName || 'alguém'} enquanto você escrevia`,
    ...(q.answer ? { answer: q.answer } : {}),
  }
}

/** An answered question that still holds a step: who said what, and the way to take her own answer back. */
export function answeredRow(view: RowView, q: Question): RowView {
  if (view.kind !== 'question' || view.open) return view
  const mine = q.resolvedBy === USER
  const { answer: _, ...rest } = view
  const said = `${mine ? 'Você' : nameOf(q.resolvedBy, q.resolvedByName) || 'Alguém'} ${q.answer ? 'respondeu:' : 'marcou como resolvida'}`
  return { ...rest, said, ...(q.answer ? { answer: q.answer } : {}), acts: mine ? [{ id: 'undo', label: IMPEDE.undo }] : [] }
}

/** The row of a held question. */
export function heldRow(view: RowView, held: HeldView): RowView {
  if (view.kind !== 'question') return view
  const { answer: _, ...rest } = view
  return { ...rest, open: true, acts: [], ...(held.taken ? { taken: held.taken } : {}) }
}

/** An answer that gets a block of its own, folded when three lines do not hold it; a shorter one follows the question in its line. */
export const LONG_ANSWER = 120
export const isLongAnswer = (text: string): boolean => text.length > LONG_ANSWER || text.split('\n').length > 3

export function questionRow(q: Question): RowView {
  return {
    kind: 'question', id: q.id, text: q.text, ...(q.why ? { why: q.why } : {}), ...(q.detail ? { detail: q.detail } : {}), ...(q.suggestion ? { suggestion: q.suggestion } : {}),
    options: q.options ?? [], open: q.state === 'open',
    ...(q.state === 'resolved' ? { answer: q.answer || 'resolvida' } : {}),
    acts: q.state === 'open' ? [{ id: 'resolve', label: 'Resolver' }, { id: 'talk', label: 'Conversar' }] : [],
  }
}

/** A deliverable not delivered yet goes as its milestone goes; a finished milestone is still "fazendo": the delivery is missing. */
function shownState(d: Deliverable, walk: PlanView): DeliverableState | PlanState {
  const at = d.state === 'planned' && d.milestone !== undefined ? walk.at.get(d.milestone) : undefined
  if (at === undefined) return d.state
  const state = walk.nodes[at]!.state
  return state === 'done' ? 'doing' : state
}

/** The state of a deliverable and its word, always said (a row leaves the word out where the rest of it says the state). */
export function deliverableState(d: Deliverable, walk: PlanView): { state: DeliverableState | PlanState; word: string } {
  const state = shownState(d, walk)
  return { state, word: d.state === 'planned' ? STATE_WORD[state as PlanState] : DELIVERABLE_STATE_NAME[d.state] }
}

/**
 * Undefined when there is no check. A piece delivered or approved with NO mark comes from before the passlist (the reading of the old
 * file made its checks out of a text): it is said so, for "0 de 3" there would read as a failure. One mark is enough to count again.
 */
export function passlistOf(d: Pick<Deliverable, 'passlist' | 'state'>): PasslistView | undefined {
  const all = d.passlist.length
  if (all === 0) return undefined
  const passed = d.passlist.filter((c) => c.passed).length
  const old = passed === 0 && (d.state === 'delivered' || d.state === 'approved')
  const checks = d.passlist.map((c) => ({ id: c.id, text: c.text, mark: old ? 'none' as const : c.passed ? 'pass' as const : 'wait' as const }))
  if (!old) return { count: `${passed} de ${all}`, of: { passed, all }, checks }
  const from = all === 1 ? 'A verificação veio' : 'As verificações vieram'
  return { count: checkCount(all), hint: `Entregue antes de a passlist existir. ${from} do texto antigo, sem registro de passagem.`, checks }
}

/** `files`: the names of the issue's attachments; a `file` not among them was taken out, and the row shows no button for it. */
export function deliverableRow(d: Deliverable, walk: PlanView, toPerson: boolean, serves?: ServesView, files?: readonly { name: string }[]): RowView {
  const { state, word: said } = deliverableState(d, walk)
  const waiting = d.state === 'delivered'
  // What waits says its state by its buttons, and a returned one by its note: neither has the word.
  const word = waiting || d.state === 'returned' ? '' : said
  const passlist = passlistOf(d)
  const stop = (t: string): string => (/[.!?…]$/.test(t) ? '' : '.')
  return {
    kind: 'deliverable', id: d.id, text: d.text, state, word, ...(waiting && toPerson ? { mine: true as const } : {}), ...(serves ? { serves } : {}),
    ...(waiting && d.file !== undefined && files?.some((f) => f.name === d.file) ? { file: d.file } : {}),
    ...(d.round > 1 ? { round: `${d.round}ª vez` } : {}),
    ...(d.description ? { description: d.description } : {}), ...(passlist ? { passlist } : {}),
    ...(d.note ? { note: d.state === 'returned' ? `Devolvida: “${d.note}”${stop(d.note)} Voltou para o plano.` : `${d.decidedBy !== undefined && d.decidedBy !== USER ? d.decidedByName || d.decidedBy : 'Você'} pediu: ${d.note}` } : {}),
    acts: waiting ? [{ id: 'approve', label: 'Aprovar', primary: toPerson }, { id: 'return', label: 'Devolver' }, { id: 'talk', label: 'Conversar' }] : [],
  }
}

/** `shown` is the state the plan draws (derived for a group; the accordion passes it, a flat plan passes the item's own). */
export function planRow(p: PlanItem, shown: PlanState = p.state): Extract<RowView, { kind: 'plan' }> {
  return { kind: 'plan', id: p.id, text: p.text, ...(p.why ? { why: p.why } : {}), state: shown, word: shown === 'done' || shown === 'planned' || shown === 'doing' ? '' : STATE_WORD[shown] }
}

export const yoursRow = (y: Yours): RowView => ({ kind: 'yours', id: y.id, text: y.text, ...(y.why ? { why: y.why } : {}), done: y.done })

// ---- the end of a line, and the line of a folded section ------------------------------------------

export type Tone = 'doing' | 'blocked' | 'returned' | 'you'
/** What stands at the right of an item's line. `count`: how much of its passlist passed; `you`: it waits for the person, with what is only heard before it. */
export interface LineEnd { due?: { text: string; tone: Tone }; count?: { text: string; full: boolean }; you?: { heard: string }; word?: { text: string; tone?: Tone; tip?: string } }

/** The deadline of a block as its folded line says it: the day alone ("até 5 jan"), with the hour when it is today or tomorrow; undefined when there is none on the record. */
export function dueEnd(b: HoldBlock): { text: string; tone: Tone } | undefined {
  const due = b.lines.find((l) => l.key === 'due')
  if (due?.key !== 'due' || due.review === undefined) return undefined
  const near = /hoje|amanhã/.test(due.text)
  const words = near ? due.text : due.text.split(',')[0]!
  return { text: due.late ? words : `até ${words}`, tone: b.mine ? 'you' : 'blocked' }
}

/** `shut`: the line is folded. `block`: the one of "O que impede" the question is the head of. */
export function endOf(view: RowView, shut: boolean, block?: HoldBlock): LineEnd {
  if (view.kind === 'question') {
    const due = shut && block ? dueEnd(block) : undefined
    return { ...(due ? { due } : {}), ...(view.open && !view.taken ? { you: { heard: '' } } : {}) }
  }
  if (view.kind !== 'deliverable') return {}
  const { passlist, state } = view
  const count = shut && passlist ? { count: { text: passlist.count, full: passlist.of !== undefined && passlist.of.passed === passlist.of.all } } : {}
  if (state === 'delivered') return { ...count, ...(view.mine ? { you: { heard: `${DELIVERED}, ` } } : { word: { text: DELIVERED } }) }
  if (state === 'returned') return { ...count, word: { text: DELIVERABLE_STATE_NAME.returned, tone: 'returned' } }
  return {
    ...count,
    word: { text: view.word, ...(state === 'doing' || state === 'blocked' ? { tone: state } : {}), ...(state === 'approved' ? {} : { tip: `${view.word}: ainda vai ser entregue` }) },
  }
}

/** A piece of what a folded section still says, in one line. */
export interface LinePart { kind: 'you' | 'warn' | 'text' | 'more'; text: string }

/** What a folded section still says; nothing when its head already says all. `section`: with the questions its groups hold now. */
export function shutLine(section: SectionView, doc: IssueDocument, walk: PlanView, hold: HoldView | undefined): LinePart[] {
  const first = (texts: readonly string[]): LinePart[] => (texts.length === 0 ? [] : [{ kind: 'text', text: texts[0]! }, ...(texts.length > 1 ? [{ kind: 'more' as const, text: andMore(texts.length - 1) }] : [])])
  switch (section.key) {
    case 'hold': {
      const blocks = hold?.blocks ?? []
      const due = blocks[0] && dueEnd(blocks[0])
      return [...(due ? [{ kind: due.tone === 'you' ? 'you' as const : 'warn' as const, text: due.text }] : []), ...first(blocks.map((b) => b.title))]
    }
    case 'vision': { const phrase = visionOf(doc.description).vision?.phrase; return phrase ? [{ kind: 'text', text: phrase }] : [] }
    case 'needs': {
      const open = new Set(section.groups.find((g) => g.kind === 'open')?.ids)
      return first(doc.questions.filter((q) => open.has(q.id)).map((q) => q.text))
    }
    case 'deliv': {
      const d = doc.deliverables.find((x) => x.state === 'delivered') ?? doc.deliverables.find((x) => x.state === 'returned') ?? doc.deliverables[0]
      if (!d) return []
      const count = passlistOf(d)?.count
      return [...(d.state === 'delivered' && doc.summary.to === USER ? [{ kind: 'you' as const, text: WITH_YOU }] : []), { kind: 'text', text: d.text }, ...(count ? [{ kind: 'more' as const, text: count }] : [])]
    }
    case 'plan': {
      const step = stuckSteps(walk)[0]
      return step ? [{ kind: 'warn', text: `${STATE_WORD.blocked}:` }, { kind: 'text', text: step.item.text }] : []
    }
    case 'yours': return first(doc.yours.filter((y) => !y.done).map((y) => y.text))
  }
}

/** What is really stuck: the deepest blocked items, a milestone with none inside being one. */
function stuckSteps(walk: PlanView): PlanView['nodes'] {
  const holds = new Set(walk.nodes.filter((n) => n.state === 'blocked').map((n) => n.item.parent))
  return walk.nodes.filter((n) => n.state === 'blocked' && !holds.has(n.item.id))
}

// ---- sections --------------------------------------------------------------------------------

/** A run of rows in a section. `folded` ones show only `label` (and `peek`) until the person opens them. */
export interface GroupView { kind: 'open' | 'answered' | 'waiting' | 'coming' | 'returned' | 'approved' | 'items'; ids: string[]; folded?: boolean; label?: string; peek?: string; /** What closes the peek, in the text's own colour: the answer. */ answer?: string }

export interface SectionView {
  key: SectionKey
  title: string
  groups: GroupView[]
  count?: number
  summary?: string
  /** The plan's head: the milestones as a bar (done, doing, blocked, of all). */
  bar?: { done: number; doing: number; blocked: number; all: number }
  /** "2 com Rita": deliveries that wait for somebody else. */
  aside?: { text: string; id: string; name: string }
}

export interface LayoutView {
  light: boolean
  /** What the section `hold` draws (hold-blocks.ts). */
  hold?: HoldView
  sections: SectionView[]
  /** When no section exists. */
  empty?: EmptyView
}

/**
 * The screen of an issue with nothing in it yet: the line it says and the gestures it holds. `choose`: she can name who runs it;
 * `owner`: who runs it now. What she wants is asked by the vision's own section.
 */
export interface EmptyView { line: string; choose: boolean; owner?: string }

/** The questions that wait (and the ones held among them, in their own places), then the answered, folded in one line. */
function questionGroups(questions: readonly Question[], held: ReadonlyMap<string, HeldView>): GroupView[] {
  const waits = (q: Question): boolean => q.state === 'open' || held.has(q.id)
  const open = questions.filter(waits)
  const answered = questions.filter((q) => !waits(q))
  const groups: GroupView[] = []
  if (open.length > 0) groups.push({ kind: 'open', ids: open.map((q) => q.id) })
  if (answered.length > 0) {
    const last = answered[answered.length - 1]!
    groups.push({ kind: 'answered', ids: answered.map((q) => q.id), folded: true, label: plural(answered.length, 'respondida', 'respondidas'), peek: `a última: ${last.text}`, answer: last.answer || 'resolvida' })
  }
  return groups
}

const NONE_HELD: ReadonlyMap<string, HeldView> = new Map()

/**
 * The layout with "O que impede" first. The questions drawn in its blocks leave "Precisa de você" (which goes when it had no other), and
 * the line of an empty issue gives way.
 */
export function withHolds(layout: LayoutView, doc: IssueDocument, holds: HoldView | undefined): LayoutView {
  if (!holds) return layout
  const { empty: _empty, ...rest } = layout
  const here = new Set(holds.questions)
  const others = doc.questions.filter((q) => !here.has(q.id))
  const open = others.filter((q) => q.state === 'open').length
  const sections = here.size === 0 ? layout.sections : layout.sections.flatMap((s): SectionView[] => {
    if (s.key !== 'needs') return [s]
    if (others.length === 0) return []
    return [{ ...s, groups: questionGroups(others, NONE_HELD), ...(s.count ? { count: open } : {}), ...(s.summary === undefined ? {} : { summary: open > 0 ? '' : 'tudo respondido' }) }]
  })
  return { ...rest, hold: holds, sections: [{ key: 'hold', title: SECTION_TITLE.hold, groups: here.size > 0 ? [{ kind: 'open', ids: holds.questions }] : [], count: holds.mine, summary: holds.since }, ...sections] }
}

/** The layout with the held questions among the open ones. The count stays the daemon's: what waits for the person there. `except`: the questions "O que impede" draws. */
export function withHeld(layout: LayoutView, questions: readonly Question[], held: ReadonlyMap<string, HeldView>, except: readonly string[] = []): LayoutView {
  if (held.size === 0) return layout
  if (except.length > 0) questions = questions.filter((q) => !except.includes(q.id))
  return { ...layout, sections: layout.sections.map((s) => (s.key === 'needs' ? { ...s, groups: questionGroups(questions, held), ...(s.summary === undefined ? {} : { summary: '' }) } : s)) }
}

/**
 * What the screen holds, in order: precisa de você, entregáveis, plano, seus. A section with nothing to say is not there. The form
 * (`light`) changes none of them: it only goes with them, for the columns.
 */
export function layoutOf(doc: IssueDocument, walk: PlanView = derivePlan(doc.plan), light: boolean = isLight(doc)): LayoutView {
  const s = doc.summary
  const closed = s.closedAt !== undefined
  const quiet = closed || s.pause !== undefined // closed or paused: no counts beside the titles, as in the drawing
  const sections: SectionView[] = []
  const add = (section: SectionView): void => { sections.push(section) }

  if (doc.questions.length > 0) {
    const open = doc.questions.filter((q) => q.state === 'open').length
    add({ key: 'needs', title: SECTION_TITLE.needs, groups: questionGroups(doc.questions, NONE_HELD), count: quiet ? 0 : open, summary: open > 0 ? '' : 'tudo respondido' })
  }

  if (doc.deliverables.length > 0) {
    const by = (state: DeliverableState): string[] => doc.deliverables.filter((d) => d.state === state).map((d) => d.id)
    const waiting = by('delivered')
    const coming = doc.deliverables.filter((d) => d.state === 'planned' || d.state === 'parked').map((d) => d.id)
    const returned = by('returned')
    const approved = doc.deliverables.filter((d) => d.state === 'approved')
    const groups: GroupView[] = []
    if (waiting.length > 0) groups.push({ kind: 'waiting', ids: waiting })
    if (coming.length > 0) groups.push({ kind: 'coming', ids: coming })
    if (returned.length > 0) groups.push({ kind: 'returned', ids: returned })
    if (approved.length > 0) groups.push({ kind: 'approved', ids: approved.map((d) => d.id), folded: true, label: plural(approved.length, 'aprovada', 'aprovadas'), peek: approved.map((d) => d.text).join(', ') })
    const mine = s.to === USER
    add({
      key: 'deliv', title: SECTION_TITLE.deliv, groups,
      count: mine && !quiet ? waiting.length : 0,
      summary: withOutside(s.deliverables > 0 ? `${s.approved} de ${s.deliverables} ${deliveryState('approved', s.deliverables)}` : '', visionOf(doc.description), doc.deliverables),
      ...(!mine && waiting.length > 0 ? { aside: { text: `${waiting.length} com`, id: s.to, name: nameOf(s.to, s.toName) } } : {}),
    })
  }

  if (doc.plan.length > 0) {
    const bar: SectionView['bar'] = milestoneCounts(walk)
    let summary: string
    if (bar) {
      const { done, all } = bar
      // The words count what is really stuck; the bar counts milestones.
      const stuck = stuckSteps(walk).length
      summary = `${done} de ${milestoneCount(all)} ${done === 1 && all === 1 ? 'feito' : 'feitos'}${stuck > 0 ? `, ${planStateCount('blocked', stuck)}` : ''}`
    } else {
      const c = walk.counts
      const live = c.planned + c.doing + c.blocked + c.done
      summary = `${c.done} de ${live} ${live === 1 ? 'feito' : 'feitos'}${c.blocked > 0 ? `, ${planStateCount('blocked', c.blocked)}` : ''}${c.parked > 0 ? `, ${planStateCount('parked', c.parked)}` : ''}`
    }
    add({ key: 'plan', title: SECTION_TITLE.plan, groups: [{ kind: 'items', ids: doc.plan.map((p) => p.id) }], summary, ...(bar ? { bar } : {}) })
  }

  if (doc.yours.length > 0) {
    const left = doc.yours.filter((y) => !y.done).length
    add({ key: 'yours', title: SECTION_TITLE.yours, groups: [{ kind: 'items', ids: doc.yours.map((y) => y.id) }], summary: left > 0 ? `${left} por fazer` : 'tudo feito' })
  }

  return { light, sections, ...(sections.length === 0 ? { empty: emptyOf(s) } : {}) }
}

/** The line over an issue with nothing in it yet. What the person wants is asked by the vision's own section, above it. */
export function emptyOf(s: Pick<Summary, 'owner' | 'ownerName' | 'closedAt'>): EmptyView {
  if (s.closedAt !== undefined) return { line: 'Issue encerrada, sem perguntas, plano nem entregas.', choose: false }
  if (!s.owner) return { line: 'Acabou de nascer. Escolha quem vai dirigir.', choose: true }
  const who = nameOf(s.owner, s.ownerName)
  return { line: `${who} dirige. Perguntas, plano e entregas aparecem aqui assim que chegarem.`, choose: false, owner: who }
}

/** The row of one item, as the sections draw it. Plan rows show the item's own state: the accordion passes the derived one to `planRow`. */
export function rowOf(doc: IssueDocument, id: string, walk?: PlanView): RowView | undefined {
  const row = bodyOf(doc, id, walk)
  return row && hasBlock(doc, id) ? { ...row, block: true } : row
}

/** Whether the item carries the flag of a markdown block. */
export function hasBlock(doc: Pick<IssueDocument, 'questions' | 'plan' | 'yours' | 'deliverables'> & Partial<Pick<IssueDocument, 'workflow' | 'dev'>>, id: string): boolean {
  // A deviation is `dev3` and a deliverable `d3`: the letters alone do not tell them apart.
  const list = id.startsWith('dev') ? doc.dev ?? [] : id[0] === 'r' ? doc.workflow ?? []
    : id[0] === 'q' ? doc.questions : id[0] === 'p' ? doc.plan : id[0] === 'y' ? doc.yours : id[0] === 'd' ? doc.deliverables : []
  return (list as { id: string; block?: true }[]).find((x) => x.id === id)?.block === true
}

function bodyOf(doc: IssueDocument, id: string, walk?: PlanView): RowBody | undefined {
  switch (id[0]) {
    case 'q': { const q = doc.questions.find((x) => x.id === id); return q && questionRow(q) }
    case 'p': { const p = doc.plan.find((x) => x.id === id); return p && planRow(p) }
    case 'y': { const y = doc.yours.find((x) => x.id === id); return y && yoursRow(y) }
    case 'd': {
      const d = doc.deliverables.find((x) => x.id === id)
      // Only a deliverable still to be made reads the plan, and only through its milestone.
      return d && deliverableRow(d, walk ?? (d.state === 'planned' && d.milestone !== undefined ? derivePlan(doc.plan) : EMPTY_WALK), doc.summary.to === USER, servesOf(visionOf(doc.description), d.why), doc.attachments)
    }
    default: return undefined
  }
}

const EMPTY_WALK: PlanView = { nodes: [], at: new Map(), counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 } }

/** The seal of the tab: what waits for the person. */
export const tabCount = (summary: Pick<Summary, 'withYou'>): number => summary.withYou

// ---- pauses ----------------------------------------------------------------------------------

export const PAUSE_WORD = PAUSE_NAME
const PAUSE_DID: Record<PauseKind, string> = { suspended: 'suspendeu', hibernated: 'hibernou' }

/** "hoje" or "há 3 dias": whole days since `at`; `now` comes from the caller. */
export function ageWords(at: string, now: number): string {
  const days = Math.max(0, Math.floor((now - Date.parse(at)) / 864e5))
  return days === 0 ? 'hoje' : `há ${plural(days, 'dia', 'dias')}`
}

/** What an agent's pause tells the person: "<agente> suspendeu: <motivo>". */
export const pauseNotice = (p: Pick<SummaryPause, 'kind' | 'byName' | 'reason'>): string => `${p.byName} ${PAUSE_DID[p.kind]}${p.reason ? `: ${p.reason}` : ''}`

/** The agent's pause the person has not seen yet (it counts as waiting for her): its words, else undefined. */
export const waitingPause = (s: Pick<Summary, 'pause'>): string | undefined => (pauseWaits(s.pause) ? pauseNotice(s.pause!) : undefined)

/** When the pause says it comes back, as sentences; `issueWords` names the issue it waits for ("a issue ligada" when not known). */
export function backParts(back: NonNullable<SummaryPause['back']> | undefined, issueWords = 'a issue ligada'): string[] {
  if (!back) return []
  return [
    ...(back.issue === undefined ? [] : [`quando ${issueWords} fechar`]),
    ...(back.date === undefined ? [] : [`a partir de ${back.date.slice(0, 10)}`]),
    ...(back.phrase === undefined ? [] : [back.phrase]),
  ]
}

export interface PauseView {
  kind: PauseKind
  /** "suspensa · <motivo> · há 3 dias" (no reason: "suspensa · há 3 dias"). */
  text: string
  tip: string
  /** Shown as "pode voltar" beside the text. */
  canReturn: boolean
  /** The "volta ..." sentence, empty when the pause says nothing of it. */
  back: string
}

export function pauseView(p: SummaryPause, now: number): PauseView {
  const back = backParts(p.back)
  return {
    kind: p.kind, text: [PAUSE_WORD[p.kind], ...(p.reason ? [p.reason] : []), ageWords(p.at, now)].join(' · '), canReturn: p.canReturn === true,
    back: back.length === 0 ? '' : `volta ${back.join('; ')}`,
    tip: `${PAUSE_WORD[p.kind]} por ${p.byName} ${ageWords(p.at, now)}${p.reason ? `: ${p.reason}` : ''}${back.length > 0 ? `; volta ${back.join('; ')}` : ''}${p.canReturn ? '; pode voltar' : ''}`,
  }
}
