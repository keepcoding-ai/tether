// What the issue's screen shows, as data and words: no DOM, no clock (the moment comes in as an argument), no requests. The shell
// draws what these functions say: whether the issue takes the light form, which sections exist and what goes in each one and in
// what order, the header's line, the properties, the counts and every text, in Portuguese. Delivery 1 only: no channel,
// attachments, workflow or suspension here.
//
// The renderer must not load zod, so nothing here imports plan-rules.ts or schema.ts at run time (types only). `derivePlanView`
// is the same walk as the daemon's `derivePlan`, kept equal by a test that runs both on the same plans.
import { USER } from '../rules.ts'
import type { Deliverable, DeliverableState, IssueDocument, PlanCounts, PlanItem, PlanState, Question, Stage, Summary, Yours } from '../schema.ts'

// ---- words -----------------------------------------------------------------------------------

export const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

export const STAGE_NAME: Record<Stage, string> = { planning: 'planejando', doing: 'fazendo', presenting: 'apresentando', closed: 'fechada' }
export const STAGE_TIP: Record<Stage, string> = {
  planning: 'ainda se decide o que fazer', doing: 'tem algo sendo feito', presenting: 'nada sendo feito: está na mão de quem recebe', closed: 'acabou',
}
export const PLAN_STATE_NAME: Record<PlanState, string> = { planned: 'a fazer', doing: 'fazendo', blocked: 'travado', done: 'feito', parked: 'parado' }
export const DELIVERABLE_STATE_NAME: Record<DeliverableState, string> = { planned: 'por entregar', delivered: 'entregue', approved: 'aprovado', returned: 'devolvido', parked: 'parado' }

export const SECTION_TITLE = { needs: 'precisa de você', deliv: 'entregáveis', plan: 'plano', yours: 'seus' } as const
export type SectionKey = keyof typeof SECTION_TITLE

/** How a person is named: the person herself is "você". */
export const nameOf = (id: string | undefined, name: string | undefined): string => (id === USER ? 'você' : name || id || '')

// ---- the plan, walked once -------------------------------------------------------------------

export interface PlanNodeView {
  item: PlanItem
  depth: number
  kids: number
  /** The index after the last item of its branch. */
  end: number
  /** What it shows: `parked` for everything inside a parked branch; a group's state is derived from its children. */
  state: PlanState
}
export interface PlanWalk { nodes: PlanNodeView[]; at: Map<string, number>; counts: PlanCounts }

/** Depth, branch, derived states and counts of the whole plan, in one pass (the daemon's `derivePlan`, without what only it needs). */
export function derivePlanView(plan: readonly PlanItem[]): PlanWalk {
  const nodes: PlanNodeView[] = []
  const inner: PlanState[] = []
  const at = new Map<string, number>()
  const parents: number[] = []
  const tallies: { live: number; done: number; doing: boolean; blocked: boolean }[] = []
  for (const [i, item] of plan.entries()) {
    const p = item.parent === undefined ? -1 : at.get(item.parent) ?? -1
    if (nodes[p]) nodes[p]!.kids++
    nodes.push({ item, depth: nodes[p] ? nodes[p]!.depth + 1 : 1, kids: 0, end: i + 1, state: item.state })
    inner.push(item.state)
    parents.push(p)
    tallies.push({ live: 0, done: 0, doing: false, blocked: false })
    at.set(item.id, i)
  }
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!
    if (node.kids > 0 && node.item.state !== 'parked') {
      const t = tallies[i]!
      inner[i] = t.live === 0 ? 'parked' : t.done === t.live ? 'done' : t.doing ? 'doing' : t.blocked ? 'blocked' : t.done > 0 ? 'doing' : 'planned'
    }
    const parent = nodes[parents[i]!]
    if (!parent) continue
    parent.end = Math.max(parent.end, node.end)
    if (inner[i] === 'parked') continue
    const t = tallies[parents[i]!]!
    t.live++
    if (inner[i] === 'done') t.done++
    else if (inner[i] === 'doing') t.doing = true
    else if (inner[i] === 'blocked') t.blocked = true
  }
  const counts: PlanCounts = { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }
  for (const [i, node] of nodes.entries()) {
    node.state = nodes[parents[i]!]?.state === 'parked' ? 'parked' : inner[i]!
    if (node.kids === 0) counts[node.state]++
  }
  return { nodes, at, counts }
}

// ---- the light form --------------------------------------------------------------------------

/** The most things (plan + deliverables + yours) a light issue holds. */
export const LIGHT_MAX_ITEMS = 5
/** The most open questions a light issue holds. */
export const LIGHT_MAX_QUESTIONS = 1

/** A small issue reads like a todo: one column, one line per item, no section heads. */
export function isLight(doc: IssueDocument): boolean {
  const open = doc.questions.reduce((n, q) => n + (q.state === 'open' ? 1 : 0), 0)
  return open <= LIGHT_MAX_QUESTIONS
    && doc.plan.every((p) => p.parent === undefined)
    && doc.plan.length + doc.deliverables.length + doc.yours.length <= LIGHT_MAX_ITEMS
}

// ---- header ----------------------------------------------------------------------------------

export type HeaderPart =
  /** "com você: 2 perguntas, 1 entrega"; `count` is the short form for a narrow tab. */
  | { kind: 'with-you'; text: string; count: number }
  /** "<dono> faz: <agora>", `more` the other leaves being done. */
  | { kind: 'doing'; who: string; text: string; more: number; title: string }
  /** The issue is for an agent, who has deliveries to check: "Rita confere 2 entregas". */
  | { kind: 'checking'; who: string; text: string }
  | { kind: 'idle'; text: string }
  | { kind: 'closed'; text: string; aval: string }

export interface HeaderView {
  title: string
  light: boolean
  hasDescription: boolean
  /** Empty in the light form: there the properties bar is all the header holds besides the title. */
  parts: HeaderPart[]
  /** The strip of a closed issue, with the act that brings it back. */
  strip?: { text: string; act: { id: 'reopen'; label: string } }
}

export function headerOf(doc: IssueDocument): HeaderView {
  const s = doc.summary
  const light = isLight(doc)
  const head: HeaderView = { title: s.title, light, hasDescription: doc.description.trim() !== '', parts: [] }
  if (s.closedAt !== undefined) {
    head.strip = { text: 'Encerrada. Tudo continua aqui.', act: { id: 'reopen', label: 'Reabrir' } }
    if (!light) head.parts.push({ kind: 'closed', text: 'Encerrada', aval: s.to === USER ? 'com o seu aval' : `com o aval de ${nameOf(s.to, s.toName)}` })
    return head
  }
  if (light) return head
  const deliveries = s.to === USER ? s.delivered : 0
  if (s.withYou > 0) {
    const mine = [s.questions > 0 ? plural(s.questions, 'pergunta', 'perguntas') : '', deliveries > 0 ? plural(deliveries, 'entrega', 'entregas') : ''].filter(Boolean)
    head.parts.push({ kind: 'with-you', text: `com você: ${mine.join(', ')}`, count: s.withYou })
  }
  if (s.counts.doing > 0 && s.now !== undefined) {
    const who = s.owner ? nameOf(s.owner, s.ownerName) : ''
    head.parts.push({ kind: 'doing', who, text: s.now, more: s.counts.doing - 1, title: who ? `${who} faz: ${s.now}` : s.now })
  }
  if (s.to !== USER && s.delivered > 0) {
    const who = nameOf(s.to, s.toName)
    head.parts.push({ kind: 'checking', who, text: `${who} confere ${plural(s.delivered, 'entrega', 'entregas')}` })
  }
  if (head.parts.length === 0) head.parts.push({ kind: 'idle', text: 'Nada em curso.' })
  return head
}

// ---- properties ------------------------------------------------------------------------------

export type PropValue =
  | { kind: 'state'; stage: Stage; word: string; tip: string }
  | { kind: 'agent'; id: string; name: string }
  | { kind: 'tags'; tags: string[] }
  | { kind: 'date'; iso: string }

export interface PropView {
  key: 'state' | 'owner' | 'to' | 'openedBy' | 'tags' | 'opened' | 'changed'
  label: string
  tip?: string
  /** On the bar while it is folded; the others only in the table the bar opens. */
  main: boolean
  value: PropValue
}

/** The properties of the issue, in the order the bar and the table show them; one with no value is not there. */
export function propsOf(summary: Summary): PropView[] {
  const out: PropView[] = [{ key: 'state', label: 'estado', main: true, value: { kind: 'state', stage: summary.stage, word: STAGE_NAME[summary.stage], tip: `${STAGE_NAME[summary.stage]}: ${STAGE_TIP[summary.stage]}` } }]
  if (summary.owner) out.push({ key: 'owner', label: 'dono', tip: 'quem dirige', main: true, value: { kind: 'agent', id: summary.owner, name: nameOf(summary.owner, summary.ownerName) } })
  out.push({ key: 'to', label: 'para', tip: 'quem recebe e dá o aval', main: true, value: { kind: 'agent', id: summary.to, name: nameOf(summary.to, summary.toName) } })
  out.push({ key: 'openedBy', label: 'aberta por', main: false, value: { kind: 'agent', id: summary.openedBy, name: nameOf(summary.openedBy, summary.openedByName) } })
  if (summary.tags.length > 0) out.push({ key: 'tags', label: 'etiquetas', main: false, value: { kind: 'tags', tags: summary.tags } })
  out.push({ key: 'opened', label: 'aberta', main: false, value: { kind: 'date', iso: summary.created } })
  out.push({ key: 'changed', label: 'alterada', main: false, value: { kind: 'date', iso: summary.updated } })
  return out
}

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

export interface Act { id: 'resolve' | 'approve' | 'return'; label: string; primary?: boolean }

export type RowView =
  | { kind: 'question'; id: string; text: string; detail?: string; suggestion?: string; options: string[]; open: boolean; answer?: string; acts: Act[] }
  | { kind: 'deliverable'; id: string; text: string; state: DeliverableState | PlanState; word: string; round?: string; how?: string; howLabel: string; note?: string; acts: Act[] }
  | { kind: 'plan'; id: string; text: string; why?: string; state: PlanState; /** Said only when it is not the ordinary run of things. */ word: string }
  | { kind: 'yours'; id: string; text: string; done: boolean }

export function questionRow(q: Question): RowView {
  return {
    kind: 'question', id: q.id, text: q.text, ...(q.detail ? { detail: q.detail } : {}), ...(q.suggestion ? { suggestion: q.suggestion } : {}),
    options: q.options ?? [], open: q.state === 'open',
    ...(q.state === 'resolved' ? { answer: q.answer || 'resolvida' } : {}),
    acts: q.state === 'open' ? [{ id: 'resolve', label: 'Resolver' }] : [],
  }
}

/** A deliverable not delivered yet goes as its milestone goes; a finished milestone is still "fazendo": the delivery is missing. */
function shownState(d: Deliverable, walk: PlanWalk): DeliverableState | PlanState {
  const at = d.state === 'planned' && d.milestone !== undefined ? walk.at.get(d.milestone) : undefined
  if (at === undefined) return d.state
  const state = walk.nodes[at]!.state
  return state === 'done' ? 'doing' : state
}

export function deliverableRow(d: Deliverable, walk: PlanWalk, toPerson: boolean): RowView {
  const state = shownState(d, walk)
  const word = state in PLAN_STATE_NAME && d.state === 'planned' ? PLAN_STATE_NAME[state as PlanState] : DELIVERABLE_STATE_NAME[d.state]
  const waiting = d.state === 'delivered'
  return {
    kind: 'deliverable', id: d.id, text: d.text, state, word,
    ...(d.round > 1 ? { round: `${d.round}ª vez` } : {}),
    ...(d.how ? { how: d.how } : {}), howLabel: 'Como conferir:',
    ...(d.note ? { note: d.state === 'returned' ? `Devolvida: “${d.note}”. Voltou para o plano.` : `Devolvida antes: “${d.note}”` } : {}),
    acts: waiting ? [{ id: 'approve', label: 'Aprovar', primary: toPerson }, { id: 'return', label: 'Devolver' }] : [],
  }
}

/** `shown` is the state the plan draws (derived for a group; the accordion passes it, a flat plan passes the item's own). */
export function planRow(p: PlanItem, shown: PlanState = p.state): RowView {
  return { kind: 'plan', id: p.id, text: p.text, ...(p.why ? { why: p.why } : {}), state: shown, word: shown === 'done' || shown === 'planned' || shown === 'doing' ? '' : PLAN_STATE_NAME[shown] }
}

export const yoursRow = (y: Yours): RowView => ({ kind: 'yours', id: y.id, text: y.text, done: y.done })

// ---- sections --------------------------------------------------------------------------------

/** A run of rows in a section. `folded` ones show only `label` (and `peek`) until the person opens them. */
export interface GroupView { kind: 'open' | 'answered' | 'waiting' | 'coming' | 'returned' | 'approved' | 'items'; ids: string[]; folded?: boolean; label?: string; peek?: string }

export interface SectionView {
  key: SectionKey
  title: string
  groups: GroupView[]
  /** Not in the light form: no counts, no summary line. */
  count?: number
  summary?: string
  /** "2 com Rita": deliveries that wait for somebody else. */
  aside?: string
}

export interface LayoutView {
  light: boolean
  sections: SectionView[]
  /** When no section exists. */
  empty?: string
}

const of = (a: number, b: number, one: string, many: string): string => `${a} de ${b} ${b === 1 ? one : many}`

/**
 * What the screen holds, in order: precisa de você, entregáveis, plano, seus. A section with nothing to say is not there. In the
 * light form the same sections come without `count`, `summary` and `aside` (the shell draws no heads there).
 */
export function layoutOf(doc: IssueDocument, walk: PlanWalk = derivePlanView(doc.plan)): LayoutView {
  const s = doc.summary
  const light = isLight(doc)
  const closed = s.closedAt !== undefined
  const sections: SectionView[] = []
  const add = (section: SectionView): void => {
    if (light) { delete section.count; delete section.summary; delete section.aside }
    sections.push(section)
  }

  if (doc.questions.length > 0) {
    const open = doc.questions.filter((q) => q.state === 'open')
    const answered = doc.questions.filter((q) => q.state === 'resolved')
    const groups: GroupView[] = []
    if (open.length > 0) groups.push({ kind: 'open', ids: open.map((q) => q.id) })
    if (answered.length > 0) {
      const last = answered[answered.length - 1]!
      groups.push({ kind: 'answered', ids: answered.map((q) => q.id), folded: true, label: plural(answered.length, 'respondida', 'respondidas'), peek: `a última: ${last.text} ${last.answer || 'resolvida'}` })
    }
    add({ key: 'needs', title: SECTION_TITLE.needs, groups, count: closed ? 0 : open.length, summary: open.length > 0 ? '' : 'tudo respondido' })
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
      count: mine && !closed ? waiting.length : 0,
      summary: s.deliverables > 0 ? of(s.approved, s.deliverables, 'aprovada', 'aprovadas') : '',
      ...(!mine && waiting.length > 0 ? { aside: `${waiting.length} com ${nameOf(s.to, s.toName)}` } : {}),
    })
  }

  if (doc.plan.length > 0) {
    const top = walk.nodes.filter((n) => n.depth === 1 && n.state !== 'parked')
    const milestones = walk.nodes.some((n) => n.depth === 1 && n.kids > 0)
    let summary: string
    if (milestones) {
      const done = top.filter((n) => n.state === 'done').length
      const blocked = top.filter((n) => n.state === 'blocked').length
      summary = `${of(done, top.length, 'marco feito', 'marcos feitos')}${blocked > 0 ? `, ${plural(blocked, 'travado', 'travados')}` : ''}`
    } else {
      const c = walk.counts
      const live = c.planned + c.doing + c.blocked + c.done
      summary = `${of(c.done, live, 'feito', 'feitos')}${c.blocked > 0 ? `, ${plural(c.blocked, 'travado', 'travados')}` : ''}${c.parked > 0 ? `, ${plural(c.parked, 'parado', 'parados')}` : ''}`
    }
    add({ key: 'plan', title: SECTION_TITLE.plan, groups: [{ kind: 'items', ids: doc.plan.map((p) => p.id) }], summary })
  }

  if (doc.yours.length > 0) {
    const left = doc.yours.filter((y) => !y.done).length
    add({ key: 'yours', title: SECTION_TITLE.yours, groups: [{ kind: 'items', ids: doc.yours.map((y) => y.id) }], summary: left > 0 ? `${left} por fazer` : 'tudo feito' })
  }

  return { light, sections, ...(sections.length === 0 ? { empty: emptyText(s) } : {}) }
}

export function emptyText(s: Pick<Summary, 'owner' | 'ownerName'>): string {
  return s.owner
    ? `Acabou de nascer. Conte a ${nameOf(s.owner, s.ownerName)} o que você quer, e o plano aparece aqui.`
    : 'Acabou de nascer. Escolha um dono para ela no menu ⋯ e conte o que você quer.'
}

/** The row of one item, as the sections draw it. Plan rows show the item's own state: the accordion passes the derived one to `planRow`. */
export function rowOf(doc: IssueDocument, id: string, walk?: PlanWalk): RowView | undefined {
  switch (id[0]) {
    case 'q': { const q = doc.questions.find((x) => x.id === id); return q && questionRow(q) }
    case 'p': { const p = doc.plan.find((x) => x.id === id); return p && planRow(p) }
    case 'y': { const y = doc.yours.find((x) => x.id === id); return y && yoursRow(y) }
    case 'd': {
      const d = doc.deliverables.find((x) => x.id === id)
      // Only a deliverable still to be made reads the plan, and only through its milestone.
      return d && deliverableRow(d, walk ?? (d.state === 'planned' && d.milestone !== undefined ? derivePlanView(doc.plan) : EMPTY_WALK), doc.summary.to === USER)
    }
    default: return undefined
  }
}

const EMPTY_WALK: PlanWalk = { nodes: [], at: new Map(), counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 } }

/** The seal of the tab: what waits for the person. */
export const tabCount = (summary: Pick<Summary, 'withYou'>): number => summary.withYou
