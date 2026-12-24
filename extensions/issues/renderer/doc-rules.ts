// The screen's document of one issue, kept up to date by the daemon's event `issue`. Pure (no DOM, no clock, no requests): it takes
// the document and the event and answers the new document, which ids changed and whether the document must be read again.
//
// Why the event can be applied without reading again: an act that writes items.json moves `rev` by exactly 1 and the event
// carries every item it touched, whole. An act on ISSUE.md only (set, close, reopen) writes no items, so `rev` does not move: those
// are told apart by `summary.updated`, never by `rev`. So, against a document at `rev` R:
//   - items with rev <= R     already seen (repeated or late): the items are left out; the summary still counts by `updated`;
//   - items with rev == R + 1 the next write: applied, then the summary of the event (it is the state after that write);
//   - rev > R + 1, or rev > R without items: a write was missed (a gap): read again, nothing is applied from this event;
//   - description: true       the body is not in the event: read again, but only when the event is newer than the document.
// Objects of the items an event did not touch keep their identity, and so do the lists it did not touch; so whoever draws can
// tell what changed by `===`, and the ids the answer names are the only rows to redo.
import { isUsedId, ITEM_ID_RE } from '../rules.ts'
import type { ChangedItem, IssueDocument, IssueEvent, PlanItem, Section, Summary, Used } from '../schema.ts'

/** What applying one event did. `ids` are the items replaced, added or removed; `summary`: the summary was replaced. */
export interface Applied {
  doc: IssueDocument
  ids: string[]
  summary: boolean
  /** The event cannot be applied whole (a gap, the description, an item that does not fit): the document must be read again. */
  reread: boolean
  /** The issue is gone (an event without summary). */
  gone: boolean
}

const SECTION_OF_LETTER: Record<string, Section> = { q: 'questions', p: 'plan', y: 'yours', d: 'deliverables' }

/** The section an item id belongs to; undefined when the text is no item id. */
export function sectionOfId(id: string): Section | undefined {
  const m = ITEM_ID_RE.exec(id)
  return m ? SECTION_OF_LETTER[m[1]!] : undefined
}

/** `a` is a later moment than `b` (ISO dates with an offset are compared as moments, not as text). */
export const isLater = (a: string, b: string): boolean => Date.parse(a) > Date.parse(b)

const keep = (doc: IssueDocument): Applied => ({ doc, ids: [], summary: false, reread: false, gone: false })
const again = (doc: IssueDocument): Applied => ({ doc, ids: [], summary: false, reread: true, gone: false })

/** Applies the daemon's event `issue` to the document of that issue (the caller picks the document by `e.id`). */
export function applyEvent(doc: IssueDocument, e: IssueEvent): Applied {
  if (e.summary === undefined) return { ...keep(doc), gone: true }
  const carries = (e.items?.length ?? 0) + (e.removed?.length ?? 0) > 0
  if (e.rev > doc.rev + 1 || (e.rev > doc.rev && !carries)) return again(doc)

  let next = doc
  let ids: string[] = []
  const advanced = e.rev === doc.rev + 1
  if (advanced) {
    const done = applyItems(doc, e.items ?? [], e.removed ?? [])
    if (!done) return again(doc)
    next = { ...done.doc, rev: e.rev }
    ids = done.ids
  }
  // After an items write the event's summary is the state after it; otherwise it only counts when it is newer than ours.
  const takes = advanced ? !isLater(doc.summary.updated, e.summary.updated) : isLater(e.summary.updated, doc.summary.updated)
  if (takes) next = { ...next, summary: e.summary }
  const reread = (e.description === true || e.attachments === true) && isLater(e.summary.updated, doc.summary.updated)
  return { doc: next, ids, summary: takes, reread, gone: false }
}

interface ItemsApplied { doc: IssueDocument; ids: string[] }

/** The items of one event put into the document; undefined when one does not fit (a parent or sibling this document lacks). */
function applyItems(doc: IssueDocument, items: readonly ChangedItem[], removed: readonly string[]): ItemsApplied | undefined {
  // Each list is copied the first time an item of it changes; the others stay the same array.
  const lists: { [S in Section]?: IssueDocument[S] } = {}
  const list = <S extends Section>(section: S): IssueDocument[S] => {
    const own = (lists[section] ??= [...doc[section]] as never) as IssueDocument[S]
    return own
  }
  // What the issue uses on the machine is in no section: a list of its own, absent while empty.
  let used: Used[] | undefined
  const ownUsed = (): Used[] => (used ??= [...doc.used ?? []])
  const ids: string[] = []
  for (const id of removed) {
    if (isUsedId(id)) {
      const at = (used ?? doc.used ?? []).findIndex((u) => u.id === id)
      if (at >= 0) { ownUsed().splice(at, 1); ids.push(id) }
      continue
    }
    const section = sectionOfId(id)
    if (section === undefined) return undefined
    const at = doc[section].findIndex((item) => item.id === id)
    if (at < 0) continue
    // A group is never removed with its children left behind: a plan that says so is not this document's.
    if (section === 'plan' && list('plan').some((p) => p.parent === id)) return undefined
    const own = list(section) as { id: string }[]
    own.splice(own.findIndex((item) => item.id === id), 1)
    ids.push(id)
  }
  for (const changed of items) {
    if (isUsedId(changed.id)) {
      const own = ownUsed()
      const at = own.findIndex((u) => u.id === changed.id)
      if (at < 0) own.push(changed as Used)
      else own[at] = changed as Used
      ids.push(changed.id)
      continue
    }
    const section = sectionOfId(changed.id)
    if (section === undefined) return undefined
    if (section === 'plan') {
      const { prev, ...item } = changed as PlanItem & { prev?: string }
      if (!placePlan(list('plan'), item, prev)) return undefined
    } else {
      const own = list(section) as { id: string }[]
      const at = own.findIndex((item) => item.id === changed.id)
      if (at < 0) own.push(changed) // ids are never reused and come in the order they were born
      else own[at] = changed
    }
    ids.push(changed.id)
  }
  return { doc: { ...doc, ...lists, ...(used ? { used } : {}) }, ids }
}

/** The index after the last item of the branch that starts at `from` (a branch is the items right after it that hang from it). */
function branchEnd(plan: readonly PlanItem[], from: number): number {
  const inside = new Set([plan[from]!.id])
  let end = from + 1
  while (end < plan.length && plan[end]!.parent !== undefined && inside.has(plan[end]!.parent!)) { inside.add(plan[end]!.id); end++ }
  return end
}

/**
 * Puts `item` where the event says: after its sibling `prev` (and that one's branch), or right under its parent when it has none
 * before it, or first of the plan. An item the plan already has leaves with its own branch and goes in again, so its children
 * follow it; at the same place it is only replaced. False when the parent or the sibling is not in the plan.
 */
function placePlan(plan: PlanItem[], item: PlanItem, prev: string | undefined): boolean {
  const target = (): number => {
    if (prev !== undefined) { const s = plan.findIndex((p) => p.id === prev); return s < 0 ? -1 : branchEnd(plan, s) }
    if (item.parent !== undefined) { const p = plan.findIndex((x) => x.id === item.parent); return p < 0 ? -1 : p + 1 }
    return 0
  }
  const at = plan.findIndex((p) => p.id === item.id)
  if (at < 0) {
    const to = target()
    if (to < 0) return false
    plan.splice(to, 0, item)
    return true
  }
  const to = target()
  if (to < 0) return false
  if (to === at) { plan[at] = item; return true }
  const branch = plan.splice(at, branchEnd(plan, at) - at)
  branch[0] = item
  const after = target()
  if (after < 0) { plan.splice(at, 0, ...branch); return false }
  plan.splice(after, 0, ...branch)
  return true
}

// ---- reading again ---------------------------------------------------------------------------

/** What the reading changed, item by item. */
export interface Reconciled { doc: IssueDocument; ids: string[]; summary: boolean }

/** Plain data (what the daemon sends) equal in every field. */
export function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => sameData(x, (b as unknown[])[i]))
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => k in b && sameData((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

/**
 * The document just read, with the objects of what did not change taken from the one on screen, so a reading redoes only the rows
 * that really differ. A plan item counts as changed too when what comes right before it in the plan is not what came before.
 */
export function reconcile(old: IssueDocument, fresh: IssueDocument): Reconciled {
  const ids: string[] = []
  const lists: { [S in Section]?: IssueDocument[S] } = {}
  for (const section of ['questions', 'plan', 'yours', 'deliverables'] as const) {
    const before = old[section] as { id: string }[]
    const byId = new Map(before.map((item, i) => [item.id, i]))
    const incoming = fresh[section] as { id: string }[]
    const inIds = new Set(incoming.map((item) => item.id))
    let identical = before.length === incoming.length
    const out = incoming.map((item, i) => {
      const was = byId.get(item.id)
      const prevNow = incoming[i - 1]?.id
      const moved = section === 'plan' && was !== undefined && before[was - 1]?.id !== prevNow
      if (was !== undefined && !moved && sameData(before[was], item)) {
        if (was !== i) identical = false
        return before[was]!
      }
      identical = false
      ids.push(item.id)
      return item
    })
    for (const gone of before) if (!inIds.has(gone.id)) { ids.push(gone.id); identical = false }
    lists[section] = (identical ? old[section] : out) as never
  }
  // What the issue uses on the machine (u1…) and the workflow's rules and deviations (r1…, dev1…) are lists of their own: an event
  // that names a rule or a deviation is always read again, so this is where those change. Where they came from (`wf`, `modelGone`) is the section's and moves with them: a change marks `wf`.
  const flow: Pick<IssueDocument, 'used' | 'workflow' | 'dev' | 'wf' | 'modelGone'> = {}
  for (const key of ['used', 'workflow', 'dev'] as const) {
    const before = (old[key] ?? []) as { id: string }[]
    const incoming = (fresh[key] ?? []) as { id: string }[]
    const byId = new Map(before.map((item, i) => [item.id, i]))
    let identical = before.length === incoming.length
    const out = incoming.map((item, i) => {
      const was = byId.get(item.id)
      if (was !== undefined && sameData(before[was], item)) { if (was !== i) identical = false; return before[was]! }
      identical = false
      ids.push(item.id)
      return item
    })
    const inIds = new Set(incoming.map((item) => item.id))
    for (const gone of before) if (!inIds.has(gone.id)) { ids.push(gone.id); identical = false }
    if (identical) { if (old[key] !== undefined) flow[key] = old[key] as never } else flow[key] = out as never
  }
  const origin = sameData(old.wf, fresh.wf) && old.modelGone === fresh.modelGone
  if (!origin) ids.push('wf')
  if (origin ? old.wf !== undefined : fresh.wf !== undefined) flow.wf = origin ? old.wf! : fresh.wf!
  if (origin ? old.modelGone === true : fresh.modelGone === true) flow.modelGone = true
  const summary = !sameData(old.summary, fresh.summary)
  const { used: _u, workflow: _w, dev: _d, wf: _f, modelGone: _g, ...rest } = fresh
  const doc: IssueDocument = { ...rest, ...lists, ...flow, summary: summary ? fresh.summary : old.summary }
  return { doc, ids, summary }
}

/** A summary no older than the one held (what an event or a list brings against what the cache has). */
export const newerSummary = (held: Summary | undefined, got: Summary): boolean => held === undefined || !isLater(held.updated, got.updated)
