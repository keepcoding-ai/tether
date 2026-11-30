// The pure rules of an effort's checklist: two lists of steps kept as data beside EFFORT.md (never as text in the body).
// `agent` is the agent's milestones ("Marcos"); `user` is what is left for the person ("Fica para você"). A step is a tree node:
// a stable id (`s1`, `s2`… never reused, unique across both lists, so a step keeps its id when it moves), one line of text, a
// state, its children (subgroups) and who changed it last and when. The person and the agent may both do anything to any step.
// Every gesture is `applyCheck`: it takes the document and one operation and gives back a new document, the step it touched and
// the Activity entry that tells it (in the person's words). No I/O here: the renderer may import this file.
import type { Who } from './rules.ts'

export const CHECK_LISTS = ['agent', 'user'] as const
export type CheckList = (typeof CHECK_LISTS)[number]
export const CHECK_STATES = ['queued', 'doing', 'done'] as const
export type CheckState = (typeof CHECK_STATES)[number]
export const CHECK_OPS = ['add', 'set', 'rename', 'move', 'remove'] as const
export type CheckOpName = (typeof CHECK_OPS)[number]

/** The names the person reads. */
export const CHECK_LIST_LABEL: Record<CheckList, string> = { agent: 'Marcos', user: 'Fica para você' }
export const CHECK_STATE_LABEL: Record<CheckState, string> = { queued: 'a fazer', doing: 'fazendo', done: 'feito' }

/** How deep a step may sit (1 = the top of a list). The rule promises at least 3; the cap keeps a tree drawable. */
export const CHECK_DEPTH_MAX = 6
/** How many steps an effort keeps, both lists and every level together: the file stays small. */
export const CHECK_ITEMS_MAX = 500
/** The longest text of a step, in characters. */
export const CHECK_TEXT_MAX = 500

export const isCheckList = (v: unknown): v is CheckList => typeof v === 'string' && (CHECK_LISTS as readonly string[]).includes(v)
export const isCheckState = (v: unknown): v is CheckState => typeof v === 'string' && (CHECK_STATES as readonly string[]).includes(v)
export const isCheckOp = (v: unknown): v is CheckOpName => typeof v === 'string' && (CHECK_OPS as readonly string[]).includes(v)

export interface CheckItem {
  id: string
  text: string
  /** A group (a step with `items`) has no state of its own: this is the one its steps give it (`settleGroups`). */
  state: CheckState
  /** Who changed it last (added, renamed, marked or moved it), and when. */
  by: Who
  byName: string
  at: string
  /** The subgroup under it; absent when it has none. */
  items?: CheckItem[]
}

/** What `read` shows: the two lists. */
export interface Checklist { agent: CheckItem[]; user: CheckItem[] }
/** What the file keeps: the lists and the last id given (ids are never reused). */
export interface ChecklistDoc extends Checklist { seq: number }
/** The progress of each list, counting only the leaves (a group is the sum of its steps). */
export interface ChecklistCount { agent: { done: number; total: number }; user: { done: number; total: number } }

export type CheckOp =
  | { op: 'add'; text: string; list?: CheckList; parent?: string; position?: number }
  | { op: 'set'; item: string; state: CheckState }
  | { op: 'rename'; item: string; text: string }
  /** `parent: null` moves it to the top of a list; absent keeps it under the parent it has (or, with `list`, at that list's top). */
  | { op: 'move'; item: string; list?: CheckList; parent?: string | null; position?: number }
  | { op: 'remove'; item: string }

export type ChecklistErrorCode =
  | 'no-item' | 'into-itself' | 'empty-text' | 'long-text' | 'bad-list' | 'bad-state' | 'group-state' | 'bad-position' | 'bad-op' | 'too-deep' | 'too-many'

export class ChecklistError extends Error {
  readonly code: ChecklistErrorCode
  constructor(code: ChecklistErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'ChecklistError'
    this.code = code
  }
}

/** The Activity entry of a gesture (the store adds when and who). `text` is the phrase the person reads after the author's name. */
export interface CheckEntry { kind: 'change'; field: 'checklist'; from?: string; to?: string; text: string }
export interface CheckStamp { by: Who; byName: string; at: string }
export interface CheckResult { doc: ChecklistDoc; item: CheckItem; entry?: CheckEntry }

export const emptyChecklist = (): ChecklistDoc => ({ seq: 0, agent: [], user: [] })

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()
const ID_RE = /^s(\d+)$/
const idNumber = (id: string): number => Number(ID_RE.exec(id)?.[1] ?? 0)
const quoted = (s: string): string => `"${s.length > 60 ? `${s.slice(0, 59)}…` : s}"`

/** A step as it may sit in the file: undefined when it is not one (the reader is lenient and drops it, children and all). */
function normalizeItem(x: unknown, seen: Set<string>, depth: number): CheckItem | undefined {
  if (x === null || typeof x !== 'object' || depth > CHECK_DEPTH_MAX) return undefined
  const o = x as Record<string, unknown>
  if (typeof o.id !== 'string' || !ID_RE.test(o.id) || seen.has(o.id)) return undefined
  const text = typeof o.text === 'string' ? oneLine(o.text) : ''
  if (text === '') return undefined
  seen.add(o.id)
  const item: CheckItem = {
    id: o.id, text, state: isCheckState(o.state) ? o.state : 'queued',
    by: typeof o.by === 'string' ? o.by : '', byName: typeof o.byName === 'string' ? o.byName : '', at: typeof o.at === 'string' ? o.at : '',
  }
  const kids = Array.isArray(o.items) ? o.items.map((k) => normalizeItem(k, seen, depth + 1)).filter((k): k is CheckItem => k !== undefined) : []
  if (kids.length > 0) item.items = kids
  return item
}

/** A group is a step with steps under it. */
export const isGroup = (i: CheckItem): boolean => i.items !== undefined && i.items.length > 0

/**
 * Gives every group the state of its leaves, in place: all done is `done`, all queued is `queued`, anything else is `doing`.
 * The state is kept in the item, so a group that loses its last step is a leaf with the state it showed.
 */
function settleGroups(items: readonly CheckItem[]): void {
  for (const i of items) {
    const kids = i.items ?? []
    if (kids.length === 0) continue
    settleGroups(kids)
    // The states of the direct steps are enough: a subgroup is done (or queued) only when all its leaves are.
    const first = kids[0]!.state
    i.state = kids.every((k) => k.state === first) ? first : 'doing'
  }
}

/** The document from what the file holds (anything, even nothing): broken steps are dropped, groups take the state of their leaves, `seq` never falls behind an id in use. */
export function normalizeChecklist(raw: unknown): ChecklistDoc {
  const o = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const seen = new Set<string>()
  const list = (v: unknown): CheckItem[] => (Array.isArray(v) ? v.map((x) => normalizeItem(x, seen, 1)).filter((x): x is CheckItem => x !== undefined) : [])
  const agent = list(o.agent)
  const user = list(o.user)
  settleGroups(agent)
  settleGroups(user)
  const top = [...seen].reduce((m, id) => Math.max(m, idNumber(id)), 0)
  const seq = typeof o.seq === 'number' && Number.isInteger(o.seq) && o.seq > top ? o.seq : top
  return { seq, agent, user }
}

/** The two lists, without the bookkeeping. */
export const checklistOf = (doc: ChecklistDoc): Checklist => ({ agent: doc.agent, user: doc.user })

const clone = (doc: ChecklistDoc): ChecklistDoc => JSON.parse(JSON.stringify(doc)) as ChecklistDoc

function eachItem(items: readonly CheckItem[], fn: (i: CheckItem) => void): void {
  for (const i of items) { fn(i); if (i.items) eachItem(i.items, fn) }
}
const sizeOf = (items: readonly CheckItem[]): number => { let n = 0; eachItem(items, () => { n++ }); return n }
/** Levels of a subtree: 1 for a leaf. */
const heightOf = (i: CheckItem): number => 1 + Math.max(0, ...(i.items ?? []).map(heightOf))

/** Where a step sits: its list, its parent (undefined at the top), the siblings array, its index and its depth (1 at the top). */
interface Place { list: CheckList; parent?: CheckItem; siblings: CheckItem[]; index: number; depth: number; item: CheckItem }

export function findItem(doc: Checklist, id: string): Place | undefined {
  const walk = (list: CheckList, items: CheckItem[], parent: CheckItem | undefined, depth: number): Place | undefined => {
    for (let index = 0; index < items.length; index++) {
      const item = items[index]!
      if (item.id === id) return { list, ...(parent ? { parent } : {}), siblings: items, index, depth, item }
      const deeper = item.items ? walk(list, item.items, item, depth + 1) : undefined
      if (deeper) return deeper
    }
    return undefined
  }
  return walk('agent', doc.agent, undefined, 1) ?? walk('user', doc.user, undefined, 1)
}

const isInside = (root: CheckItem, id: string): boolean => {
  let hit = false
  eachItem(root.items ?? [], (i) => { if (i.id === id) hit = true })
  return hit
}

function wantText(raw: unknown): string {
  const text = typeof raw === 'string' ? oneLine(raw) : ''
  if (text === '') throw new ChecklistError('empty-text', 'o passo precisa de um texto')
  if (text.length > CHECK_TEXT_MAX) throw new ChecklistError('long-text', `o texto do passo tem no máximo ${CHECK_TEXT_MAX} caracteres`)
  return text
}
function wantPlace(doc: Checklist, id: unknown, what = 'o passo'): Place {
  const p = typeof id === 'string' ? findItem(doc, id) : undefined
  if (!p) throw new ChecklistError('no-item', `${what} ${JSON.stringify(id ?? '')} não existe nesta frente`)
  return p
}
/** A position among `len` siblings: absent is the end; past the end is the end; negative or not whole is refused. */
function slot(position: number | undefined, len: number): number {
  if (position === undefined) return len
  if (!Number.isInteger(position) || position < 0) throw new ChecklistError('bad-position', 'a posição é um inteiro a partir de 0')
  return Math.min(position, len)
}
const where = (list: CheckList, parent: CheckItem | undefined): string => (parent ? `${list} › ${parent.id}` : list)
const whereWords = (list: CheckList, parent: CheckItem | undefined): string => (parent ? `dentro de ${quoted(parent.text)}` : `em ${CHECK_LIST_LABEL[list]}`)
const touch = (i: CheckItem, s: CheckStamp): void => { i.by = s.by; i.byName = s.byName; i.at = s.at }

/** One gesture on the checklist. The given document is left as it was; a gesture that changes nothing has no `entry`. */
export function applyCheck(doc: ChecklistDoc, op: CheckOp, stamp: CheckStamp): CheckResult {
  const next = clone(doc)
  const r = gesture(next, op, stamp)
  settleGroups(next.agent)
  settleGroups(next.user)
  return r
}

/** The gesture itself, on a document it may change; its groups come settled from the reader and `applyCheck` settles them after it. */
function gesture(next: ChecklistDoc, op: CheckOp, stamp: CheckStamp): CheckResult {
  switch (op.op) {
    case 'add': {
      const text = wantText(op.text)
      if (op.list !== undefined && !isCheckList(op.list)) throw new ChecklistError('bad-list', 'a lista é agent (Marcos) ou user (Fica para você)')
      let list: CheckList = op.list ?? 'agent'
      let parent: CheckItem | undefined
      let depth = 1
      if (op.parent !== undefined) {
        const p = wantPlace(next, op.parent, 'o passo-pai')
        if (op.list !== undefined && op.list !== p.list) throw new ChecklistError('bad-list', `o passo-pai ${p.item.id} está em ${CHECK_LIST_LABEL[p.list]}`)
        list = p.list
        parent = p.item
        depth = p.depth + 1
      }
      if (depth > CHECK_DEPTH_MAX) throw new ChecklistError('too-deep', `no máximo ${CHECK_DEPTH_MAX} níveis`)
      if (sizeOf(next.agent) + sizeOf(next.user) >= CHECK_ITEMS_MAX) throw new ChecklistError('too-many', `no máximo ${CHECK_ITEMS_MAX} passos por frente`)
      const siblings = parent ? (parent.items ??= []) : next[list]
      const at = slot(op.position, siblings.length)
      next.seq += 1
      const item: CheckItem = { id: `s${next.seq}`, text, state: 'queued', by: stamp.by, byName: stamp.byName, at: stamp.at }
      siblings.splice(at, 0, item)
      return { doc: next, item, entry: { kind: 'change', field: 'checklist', to: `${item.id}: ${text}`, text: `acrescentou o passo ${quoted(text)} ${whereWords(list, parent)}` } }
    }
    case 'set': {
      if (!isCheckState(op.state)) throw new ChecklistError('bad-state', 'o estado é queued (a fazer), doing (fazendo) ou done (feito)')
      const p = wantPlace(next, op.item)
      if (isGroup(p.item)) throw new ChecklistError('group-state', `${p.item.id} ${quoted(p.item.text)} é um grupo: o estado dele vem dos passos dentro dele; marque esses passos`)
      if (p.item.state === op.state) return { doc: next, item: p.item }
      const was = p.item.state
      p.item.state = op.state
      touch(p.item, stamp)
      return { doc: next, item: p.item, entry: { kind: 'change', field: 'checklist', from: `${p.item.id}: ${was}`, to: `${p.item.id}: ${op.state}`, text: `marcou o passo ${quoted(p.item.text)} como ${CHECK_STATE_LABEL[op.state]}` } }
    }
    case 'rename': {
      const p = wantPlace(next, op.item)
      const text = wantText(op.text)
      if (p.item.text === text) return { doc: next, item: p.item }
      const was = p.item.text
      p.item.text = text
      touch(p.item, stamp)
      return { doc: next, item: p.item, entry: { kind: 'change', field: 'checklist', from: `${p.item.id}: ${was}`, to: `${p.item.id}: ${text}`, text: `renomeou o passo ${quoted(was)} → ${quoted(text)}` } }
    }
    case 'move': {
      const p = wantPlace(next, op.item)
      if (op.list !== undefined && !isCheckList(op.list)) throw new ChecklistError('bad-list', 'a lista é agent (Marcos) ou user (Fica para você)')
      let list: CheckList
      let parent: CheckItem | undefined
      let depth: number
      if (op.parent === undefined && op.list === undefined) { list = p.list; parent = p.parent; depth = p.depth - 1 }
      else if (op.parent === undefined || op.parent === null) { list = op.list ?? p.list; parent = undefined; depth = 0 }
      else {
        if (op.parent === p.item.id || isInside(p.item, op.parent)) throw new ChecklistError('into-itself', 'um passo não vai para dentro de si mesmo')
        const q = wantPlace(next, op.parent, 'o passo-pai')
        if (op.list !== undefined && op.list !== q.list) throw new ChecklistError('bad-list', `o passo-pai ${q.item.id} está em ${CHECK_LIST_LABEL[q.list]}`)
        list = q.list; parent = q.item; depth = q.depth
      }
      if (depth + heightOf(p.item) > CHECK_DEPTH_MAX) throw new ChecklistError('too-deep', `no máximo ${CHECK_DEPTH_MAX} níveis`)
      const target = parent ? (parent.items ??= []) : next[list]
      // The position counts the siblings after the step left its place (where it lands in the final order).
      const fromWhere = where(p.list, p.parent)
      const fromIndex = p.index
      p.siblings.splice(p.index, 1)
      const at = slot(op.position, target.length)
      target.splice(at, 0, p.item)
      if (p.parent && p.parent.items?.length === 0) delete p.parent.items
      if (target === p.siblings && at === fromIndex) return { doc: next, item: p.item }
      touch(p.item, stamp)
      const toWhere = where(list, parent)
      const words = fromWhere === toWhere ? `mudou a ordem do passo ${quoted(p.item.text)}` : `moveu o passo ${quoted(p.item.text)} para ${whereWords(list, parent).replace(/^em /, '')}`
      return { doc: next, item: p.item, entry: { kind: 'change', field: 'checklist', from: `${p.item.id}: ${fromWhere}/${fromIndex}`, to: `${p.item.id}: ${toWhere}/${at}`, text: words } }
    }
    case 'remove': {
      const p = wantPlace(next, op.item)
      p.siblings.splice(p.index, 1)
      if (p.parent && p.parent.items?.length === 0) delete p.parent.items
      const inside = sizeOf(p.item.items ?? [])
      return { doc: next, item: p.item, entry: { kind: 'change', field: 'checklist', from: `${p.item.id}: ${p.item.text}`, text: `tirou o passo ${quoted(p.item.text)}${inside > 0 ? ` e ${inside === 1 ? 'o passo' : `os ${inside} passos`} dentro dele` : ''}` } }
    }
    default:
      throw new ChecklistError('bad-op', 'a operação é add, set, rename, move ou remove')
  }
}

/** The progress of each list: only leaves count (a group with steps under it is not a step itself). */
export function countChecklist(doc: Checklist): ChecklistCount {
  const tally = (items: readonly CheckItem[]): { done: number; total: number } => {
    let done = 0
    let total = 0
    eachItem(items, (i) => { if (!isGroup(i)) { total++; if (i.state === 'done') done++ } })
    return { done, total }
  }
  return { agent: tally(doc.agent), user: tally(doc.user) }
}

/** The checklist in lines for a terminal: `[x] s3 texto`, two spaces per level, one header per list that has steps. */
export function checklistLines(doc: Checklist): string[] {
  const mark: Record<CheckState, string> = { queued: '[ ]', doing: '[~]', done: '[x]' }
  const count = countChecklist(doc)
  const out: string[] = []
  for (const list of CHECK_LISTS) {
    if (doc[list].length === 0) continue
    out.push(`${CHECK_LIST_LABEL[list]} (${count[list].done}/${count[list].total}):`)
    const walk = (items: readonly CheckItem[], depth: number): void => {
      for (const i of items) { out.push(`${'  '.repeat(depth)}${mark[i.state]} ${i.id} ${i.text}`); if (i.items) walk(i.items, depth + 1) }
    }
    walk(doc[list], 1)
  }
  return out
}
