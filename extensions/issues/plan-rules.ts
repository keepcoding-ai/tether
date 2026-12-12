// The plan's rules. The plan is a flat list in reading order (a parent, then its whole branch); the tree is `parent`. A leaf's
// state is written by who does the work; a group's is derived. `derivePlan` is the one walk that answers depth, branch, states
// and counts for the whole plan: the rules, the summary and the screen all read it, so no one disagrees and no one searches.
// An act opens a draft of the document, changes it and commits: any refusal on the way throws and the given document is as it
// was. Every act costs one pass over the plan, however many items it names.
import { entryOf, ID_LETTER, IssueError, LIMITS, longText, quoted, sectionOf, SECTION_NAME, USER, wantLine, type Act, type Stamp } from './rules.ts'
import { SECTIONS, type ActivityEntry, type ChangedItem, type ItemsDoc, type Move, type PlanCounts, type PlanItem, type PlanState, type Section } from './schema.ts'

export const PLAN_STATE_NAME: Record<PlanState, string> = { planned: 'a fazer', doing: 'fazendo', blocked: 'travado', done: 'feito', parked: 'parado' }

// ---- the walk --------------------------------------------------------------------------------

export interface PlanNode {
  item: PlanItem
  /** 1 at the first level. */
  depth: number
  /** Direct children; a node without any is a leaf. */
  kids: number
  /** The index after the last item of its branch. */
  end: number
  /** The sibling right before it. */
  prev?: string
  /** What it shows: `parked` for everything inside a parked branch. */
  state: PlanState
  /** The same, as if nothing above it were parked: what comes back when the branch does. */
  inner: PlanState
}

export interface PlanView {
  /** One per item, in the plan's order. */
  nodes: PlanNode[]
  /** The index of each id. */
  at: Map<string, number>
  /** Leaves by the state they show. */
  counts: PlanCounts
  /** The first leaf being done. */
  now?: PlanItem
}

/** What a group's children not parked say together. */
interface Tally { live: number; done: number; doing: boolean; blocked: boolean }

function groupState(t: Tally): PlanState {
  if (t.live === 0) return 'parked'
  if (t.done === t.live) return 'done'
  if (t.doing) return 'doing'
  if (t.blocked) return 'blocked'
  return t.done > 0 ? 'doing' : 'planned'
}

/** Depth, branch, prev sibling, states and counts of every item: down the list for what comes from above, back up for what comes from below. */
export function derivePlan(plan: readonly PlanItem[]): PlanView {
  const nodes: PlanNode[] = []
  const at = new Map<string, number>()
  const parents: number[] = []
  const tallies: Tally[] = []
  const lastKid: (string | undefined)[] = []
  let lastTop: string | undefined
  for (const [i, item] of plan.entries()) {
    const p = item.parent === undefined ? -1 : at.get(item.parent) ?? -1
    const parent = nodes[p]
    const prev = parent ? lastKid[p] : lastTop
    if (parent) { parent.kids++; lastKid[p] = item.id } else lastTop = item.id
    nodes.push({ item, depth: parent ? parent.depth + 1 : 1, kids: 0, end: i + 1, ...(prev === undefined ? {} : { prev }), state: item.state, inner: item.state })
    parents.push(p)
    tallies.push({ live: 0, done: 0, doing: false, blocked: false })
    at.set(item.id, i)
  }
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!
    if (node.kids > 0 && node.item.state !== 'parked') node.inner = groupState(tallies[i]!)
    const parent = nodes[parents[i]!]
    if (!parent) continue
    parent.end = Math.max(parent.end, node.end)
    if (node.inner === 'parked') continue
    const t = tallies[parents[i]!]!
    t.live++
    if (node.inner === 'done') t.done++
    else if (node.inner === 'doing') t.doing = true
    else if (node.inner === 'blocked') t.blocked = true
  }
  const counts: PlanCounts = { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }
  let now: PlanItem | undefined
  for (const [i, node] of nodes.entries()) {
    node.state = nodes[parents[i]!]?.state === 'parked' ? 'parked' : node.inner
    if (node.kids > 0) continue
    counts[node.state]++
    if (node.state === 'doing') now ??= node.item
  }
  return { nodes, at, counts, ...(now ? { now } : {}) }
}

// ---- the draft an act works on ---------------------------------------------------------------

/** What an act gives back. An act that changes nothing gives the same document, with nothing changed, removed or recorded. */
export interface ActResult { doc: ItemsDoc; changed: ChangedItem[]; removed: string[]; entries: ActivityEntry[] }

type ItemOf<S extends Section> = ItemsDoc[S][number]

/** A copy of the document an act may change. The lists are copied; an item is copied the first time it is touched. */
export interface Draft {
  before: ItemsDoc
  doc: ItemsDoc
  /** The plan before the act. */
  view: PlanView
  stamp: Stamp
  at: Map<string, number>
  touched: Set<string>
  removed: string[]
  entries: ActivityEntry[]
}

export function openDraft(before: ItemsDoc, stamp: Stamp): Draft {
  const doc: ItemsDoc = { ...before, questions: [...before.questions], plan: [...before.plan], yours: [...before.yours], deliverables: [...before.deliverables] }
  const at = new Map<string, number>()
  for (const s of SECTIONS) doc[s].forEach((item, i) => at.set(item.id, i))
  return { before, doc, view: derivePlan(before.plan), stamp, at, touched: new Set(), removed: [], entries: [] }
}

export const record = (d: Draft, act: Act, text: string, item?: string): void => { d.entries.push(entryOf(d.stamp, act, text, item)) }

/** The item of an id, in the section its letter says. */
export function itemAt<S extends Section>(d: Draft, section: S, id: string): ItemOf<S> {
  const i = sectionOf(id) === section ? d.at.get(id) : undefined
  if (i === undefined) throw new IssueError('no-item', `${id} não existe ${section === 'plan' ? 'no plano' : `entre ${section === 'yours' ? 'os seus itens' : section === 'questions' ? 'as perguntas' : 'os entregáveis'}`} desta issue; veja os ids com \`read\``)
  return d.doc[section][i] as ItemOf<S>
}

/** Changes an item: `patch` over it, an `undefined` value taking the field away. */
export function patchItem<S extends Section>(d: Draft, section: S, id: string, patch: { [K in keyof ItemOf<S>]?: ItemOf<S>[K] | undefined }): void {
  const merged: Record<string, unknown> = { ...itemAt(d, section, id), ...patch, updated: d.stamp.at }
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key]
  const list = d.doc[section] as ItemOf<S>[]
  list[d.at.get(id)!] = merged as ItemOf<S>
  d.touched.add(id)
}

/** The id of the next item: one counter for the whole issue, so an id is never used twice. */
export const takeId = (d: Draft, section: Section): string => `${ID_LETTER[section]}${d.doc.next++}`

/** Adds an item at the end of a list other than the plan. */
export function appendItem<S extends Exclude<Section, 'plan'>>(d: Draft, section: S, item: ItemOf<S>): void {
  const list = d.doc[section] as ItemOf<S>[]
  if (list.length >= LIMITS.list) throw new IssueError('too-many', `${SECTION_NAME[section]}: já são ${list.length} e o máximo é ${LIMITS.list}; remova os que não servem mais`)
  d.at.set(item.id, list.length)
  list.push(item)
  d.touched.add(item.id)
}

/** Puts a whole new list in a section: what is not in it any more is out of the document. */
export function setList<S extends Section>(d: Draft, section: S, list: ItemsDoc[S]): void {
  for (const item of d.doc[section]) d.at.delete(item.id)
  d.doc[section] = list
  list.forEach((item, i) => d.at.set(item.id, i))
}

export function commit(d: Draft): ActResult {
  if (d.touched.size === 0 && d.removed.length === 0) return { doc: d.before, changed: [], removed: [], entries: [] }
  d.doc.rev++
  d.doc.updated = d.stamp.at
  d.doc.updatedBy = d.stamp.by
  d.doc.updatedByName = d.stamp.byName
  const changed: ChangedItem[] = []
  for (const s of SECTIONS) {
    if (s === 'plan') {
      for (const { item, prev } of derivePlan(d.doc.plan).nodes) if (d.touched.has(item.id)) changed.push({ ...item, ...(prev ? { prev } : {}) })
    } else for (const item of d.doc[s]) if (d.touched.has(item.id)) changed.push(item)
  }
  return { doc: d.doc, changed, removed: d.removed, entries: d.entries }
}

/** The plan is the agent's: the person talks about an item, she does not change it. */
export function guardPlan(stamp: Stamp): void {
  if (stamp.by === USER) throw new IssueError('agent-only', 'o plano é do agente; discuta o item com ele')
}

// ---- the acts --------------------------------------------------------------------------------

/** Replaces the plan of a draft whose structure changed, and gives a state of its own to whoever stopped or started being a group. */
function replacePlan(d: Draft, plan: PlanItem[], leftParents: Iterable<string>, newParent: string | undefined): void {
  setList(d, 'plan', plan)
  // A leaf that got children: what it had done or was doing is now its children's to say; parked stays, it parks the branch.
  if (newParent !== undefined) {
    const item = itemAt(d, 'plan', newParent)
    if (item.state !== 'planned' && item.state !== 'parked') patchItem(d, 'plan', newParent, { state: 'planned' })
  }
  const withKids = new Set(plan.map((i) => i.parent))
  // A group that lost its last child is a leaf again, with the state it showed.
  for (const id of new Set(leftParents)) {
    const was = d.view.at.get(id)
    if (was === undefined || withKids.has(id) || !d.at.has(id)) continue
    const { inner } = d.view.nodes[was]!
    if (itemAt(d, 'plan', id).state !== inner) patchItem(d, 'plan', id, { state: inner })
  }
}

/** A place in the plan: the parent (none: first level) and the index the items go in at. */
interface Place { parent?: string; index: number; depth: number }

/** Where `under`, `before` and `after` point in `view`. */
function placeOf(view: PlanView, where: Move): Place {
  const node = (id: string, field: string): { node: PlanNode; index: number } => {
    const index = view.at.get(id)
    if (index === undefined) throw new IssueError('no-item', `${field}: ${id} não existe no plano desta issue; veja os ids com \`read\``)
    return { node: view.nodes[index]!, index }
  }
  if (where.before !== undefined && where.after !== undefined) throw new IssueError('bad-arg', `before (${where.before}) e after (${where.after}) juntos não dizem um lugar só; use um dos dois`)
  const under = where.under === undefined || where.under === '' ? undefined : node(where.under, 'under')
  const side = where.before !== undefined ? 'before' : 'after'
  const beside = where[side]
  if (beside !== undefined) {
    const s = node(beside, side)
    const parent = s.node.item.parent
    if (where.under !== undefined && parent !== under?.node.item.id) throw new IssueError('bad-arg', `${side}: ${beside} não está ${under ? `logo abaixo de ${where.under}` : 'no primeiro nível'}; tire o under ou escolha um item que esteja lá`)
    return { ...(parent ? { parent } : {}), index: side === 'before' ? s.index : s.node.end, depth: s.node.depth }
  }
  return under ? { parent: under.node.item.id, index: under.node.end, depth: under.node.depth + 1 } : { index: view.nodes.length, depth: 1 }
}

/** A plan item to be born. `level` is its depth below the place they all go in (0 = right there); each deeper one hangs from the last one above it. */
export interface PlanDraftItem { level: number; text: string; why?: string; state?: PlanState; redo?: string }

/** Adds items, in order, at one place (one structural change per draft: places are read in the plan as it was). Gives the ids back. `beyondLimit`: the rework of a returned deliverable is never refused for a full plan. */
export function addToPlan(d: Draft, items: readonly PlanDraftItem[], where: Move, beyondLimit = false): string[] {
  const total = d.doc.plan.length + items.length
  if (!beyondLimit && total > LIMITS.plan) throw new IssueError('too-many', `o plano ficaria com ${total} itens e o máximo é ${LIMITS.plan}; junte itens pequenos num só ou remova os que não servem mais`)
  const place = placeOf(d.view, where)
  const branch: string[] = []
  const born = items.map((draft): PlanItem => {
    const text = wantLine(draft.text, 'text')
    const why = longText(draft.why, 'why')
    if (place.depth + draft.level > LIMITS.depth) throw new IssueError('too-deep', `${quoted(text)} ficaria no nível ${place.depth + draft.level} do plano e o máximo é ${LIMITS.depth}; suba o item um nível`)
    const parent = draft.level === 0 ? place.parent : branch[draft.level - 1]
    const id = takeId(d, 'plan')
    branch.length = draft.level
    branch.push(id)
    d.touched.add(id)
    return {
      id, text, ...(why ? { why } : {}), at: d.stamp.at, by: d.stamp.by, byName: d.stamp.byName, updated: d.stamp.at,
      ...(parent ? { parent } : {}), state: draft.state ?? 'planned', ...(draft.redo ? { redo: draft.redo } : {}),
    }
  })
  const { plan } = d.doc
  replacePlan(d, [...plan.slice(0, place.index), ...born, ...plan.slice(place.index)], [], place.parent)
  return born.map((i) => i.id)
}

export const whereWords = (d: Draft, parent: string | undefined): string => (parent ? `em ${quoted(itemAt(d, 'plan', parent).text)}` : 'no primeiro nível do plano')

/** Writes the state of a leaf, parks a group, or brings a parked group back (`planned`) with its children as they were. */
export function setPlanState(d: Draft, id: string, state: PlanState): void {
  const item = itemAt(d, 'plan', id)
  const { kids, inner } = d.view.nodes[d.view.at.get(id)!]!
  if (kids > 0) {
    const parked = item.state === 'parked'
    if ((state !== 'parked' && state !== 'planned') || (state === 'planned' && !parked && inner !== 'planned')) {
      throw new IssueError('group-state', `${id} ${quoted(item.text)} é um grupo: está ${PLAN_STATE_NAME[inner]} ${parked ? 'porque foi parado; volte com ele usando state planned e então mude' : 'pelo que dizem os itens dentro dele; mude'} o estado desses itens`)
    }
    if (parked === (state === 'parked')) return
  } else if (item.state === state) return
  patchItem(d, 'plan', id, { state })
  record(d, 'state', kids === 0 ? `marcou ${quoted(item.text)} como ${PLAN_STATE_NAME[state]}` : state === 'parked' ? `parou ${quoted(item.text)} e tudo dentro dele` : `voltou com ${quoted(item.text)} e o que há dentro dele`, id)
}

/** Takes items, each with its branch, to one place, in the order they are named. */
export function movePlanItems(d: Draft, ids: readonly string[], where: Move): void {
  if (where.under === undefined && where.before === undefined && where.after === undefined) throw new IssueError('bad-arg', 'move: não diz para onde; use under (o item que vai contê-lo, ou "" para o primeiro nível), before ou after')
  const { view } = d
  const moving = new Map<number, string>()
  for (const id of ids) moving.set(view.at.get(itemAt(d, 'plan', id).id)!, id)
  // Who goes along with whom: an item inside a branch that moves must not be named too, nor be the place.
  const carried = new Map<string, string>()
  let root: { id: string; end: number } | undefined
  for (const [i, node] of view.nodes.entries()) {
    if (root && i >= root.end) root = undefined
    const id = moving.get(i)
    if (root && id !== undefined) throw new IssueError('bad-arg', `${id} está dentro de ${root.id}, que também vai; tire ${id} dos ids`)
    if (!root && id !== undefined) root = { id, end: node.end }
    if (root) carried.set(node.item.id, root.id)
  }
  for (const field of ['under', 'before', 'after'] as const) {
    const id = where[field]
    const inside = id === undefined ? undefined : carried.get(id)
    if (inside !== undefined) throw new IssueError('into-itself', `${field}: ${id} ${id === inside ? 'é um dos itens que vão' : `está dentro de ${inside}, que é um dos itens que vão`}; escolha um lugar fora deles`)
  }
  const place = placeOf(view, where)
  const branches = ids.map((id) => {
    const start = view.at.get(id)!
    const { end, depth } = view.nodes[start]!
    let deepest = depth
    for (let i = start; i < end; i++) deepest = Math.max(deepest, view.nodes[i]!.depth)
    if (place.depth + deepest - depth > LIMITS.depth) throw new IssueError('too-deep', `${id} iria até o nível ${place.depth + deepest - depth} do plano e o máximo é ${LIMITS.depth}; escolha um lugar mais alto`)
    return d.doc.plan.slice(start, end)
  })
  const stays = (i: PlanItem): boolean => !carried.has(i.id)
  const next = [...d.doc.plan.slice(0, place.index).filter(stays), ...branches.flat(), ...d.doc.plan.slice(place.index).filter(stays)]
  const oldParents = ids.map((id) => view.nodes[view.at.get(id)!]!.item.parent)
  if (oldParents.every((p) => p === place.parent) && next.every((item, i) => item.id === d.doc.plan[i]!.id)) return
  for (const id of ids) patchItem(d, 'plan', id, { parent: place.parent })
  replacePlan(d, next.map((i) => itemAt(d, 'plan', i.id)), oldParents.filter((p) => p !== undefined && p !== place.parent) as string[], place.parent)
  for (const id of ids) {
    record(d, 'move', `moveu ${quoted(itemAt(d, 'plan', id).text)} para ${place.parent ? `dentro de ${quoted(itemAt(d, 'plan', place.parent).text)}` : 'o primeiro nível do plano'}`, id)
  }
}

/** Takes items out. A group goes only when everything in it is named too. */
export function removePlanItems(d: Draft, ids: ReadonlySet<string>): void {
  const { view } = d
  const parents: string[] = []
  for (const node of view.nodes) {
    const { id, parent, text } = node.item
    if (parent !== undefined && ids.has(parent) && !ids.has(id)) throw new IssueError('has-children', `${parent} não sai porque ${id} ${quoted(text)} está dentro dele; remova ou mova antes o que ele contém`)
    if (!ids.has(id)) continue
    if (parent !== undefined) parents.push(parent)
    d.removed.push(id)
    record(d, 'remove', `removeu ${quoted(text)} do plano`, id)
  }
  replacePlan(d, d.doc.plan.filter((i) => !ids.has(i.id)), parents, undefined)
  for (const { id, text, milestone } of d.doc.deliverables) {
    if (milestone === undefined || !ids.has(milestone)) continue
    patchItem(d, 'deliverables', id, { milestone: undefined })
    record(d, 'edit', `deixou ${quoted(text)} sem marco, porque ${milestone} saiu do plano`, id)
  }
}
