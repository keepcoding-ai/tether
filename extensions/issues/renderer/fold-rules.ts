// What folds on the issue's tab, under which key, and how it stands while the person has not chosen: pure, read from the document in one
// pass, so the state of "fold all" never asks a row to be drawn. A fold is kept as true = folded, false = open; absent = the default here.
// The plan's items keep their own map (plan-rows.ts).
import { coverVision } from '../vision-rules.ts'
import type { Deliverable, IssueDocument, Question, Yours } from '../schema.ts'
import type { HoldBlock } from './hold-rows.ts'
import type { LayoutView, SectionKey } from './view-rules.ts'
import { visionOf } from './vision-view-rules.ts'

/** `s:<section>`, `g:<section>.<group>`, `i:<item>`, `i:hold:<block>` and `p:<deliverable>` (its passlist): true = folded, false = open; absent = the default. */
export type SectionFolds = Record<string, boolean>

export const sectionKey = (section: string): string => `s:${section}`
export const groupKey = (section: string, group: string): string => `g:${section}.${group}`
export const itemKey = (id: string): string => `i:${id}`
export const passKey = (deliverable: string): string => `p:${deliverable}`
/** The head of a question is the head of the block it is drawn in, so both fold under one key. */
export const holdKey = (b: Pick<HoldBlock, 'key' | 'question'>): string => itemKey(b.question ?? `hold:${b.key}`)

/** A line that folds. `shut`: its default. `id`: the item it is the line of. `block`: it holds nothing but the item's markdown block. */
export interface FoldLine { key: string; shut: boolean; id?: string; block?: true; kids?: FoldLine[] }

/** `pinned`: something of the item is being written or answered; it keeps the line open, unless the person folded it. */
export const isShut = (line: FoldLine, folds: SectionFolds, pinned = false): boolean => folds[line.key] ?? (line.shut && !pinned)

export const questionFold = (q: Pick<Question, 'id'>): FoldLine => ({ key: itemKey(q.id), id: q.id, shut: false })

/** `topics`: the vision has topics, so every deliverable says which ones it serves. `blocks`: a markdown block alone is something to open. */
export function deliverableFold(d: Deliverable, topics: boolean, blocks: boolean): FoldLine | undefined {
  const all = d.passlist.length
  const says = topics || all > 0 || d.state === 'delivered' || Boolean(d.description) || Boolean(d.note)
  if (!says && !(d.block && blocks)) return undefined
  return {
    key: itemKey(d.id), id: d.id, shut: d.state !== 'delivered', ...(says ? {} : { block: true as const }),
    ...(all > 0 ? { kids: [{ key: passKey(d.id), shut: d.passlist.every((c) => c.passed) }] } : {}),
  }
}

export function yoursFold(y: Yours, blocks: boolean): FoldLine | undefined {
  if (y.why) return { key: itemKey(y.id), id: y.id, shut: y.done }
  return y.block && blocks ? { key: itemKey(y.id), id: y.id, shut: true, block: true } : undefined
}

/** The lines that fold in each section but the plan. A section with none has an empty list. */
export function foldTree(doc: IssueDocument, layout: LayoutView, blocks: boolean): Map<SectionKey, FoldLine[]> {
  const { vision, topics } = visionOf(doc.description)
  const out = new Map<SectionKey, FoldLine[]>()
  if (vision) out.set('vision', coverVision(vision, doc.deliverables).topics.flatMap((t, i) => (t.deliverables.length === 0 ? [] : [{ key: itemKey(vision.topics[i]!.id), id: vision.topics[i]!.id, shut: true }])))
  const items = new Map<string, FoldLine>()
  const put = (line: FoldLine | undefined): void => { if (line) items.set(line.id!, line) }
  for (const q of doc.questions) put(questionFold(q))
  for (const d of doc.deliverables) put(deliverableFold(d, topics.size > 0, blocks))
  for (const y of doc.yours) put(yoursFold(y, blocks))
  for (const s of layout.sections) {
    if (s.key === 'plan') continue
    if (s.key === 'hold') { out.set('hold', (layout.hold?.blocks ?? []).map((b) => ({ key: holdKey(b), shut: false, ...(b.question === undefined ? {} : { id: b.question }) }))); continue }
    out.set(s.key, s.groups.flatMap((g) => {
      const lines = g.ids.flatMap((id) => items.get(id) ?? [])
      return g.folded ? [{ key: groupKey(s.key, g.kind), shut: true, kids: lines }] : lines
    }))
  }
  return out
}

/** Every line at once, the ones inside others too. */
export function setAll(lines: readonly FoldLine[], open: boolean, folds: SectionFolds): void {
  for (const l of lines) { folds[l.key] = !open; if (l.kids) setAll(l.kids, open, folds) }
}

/** The lines by their key, the ones inside others too. */
export function byKey(lines: Iterable<readonly FoldLine[]>, into = new Map<string, FoldLine>()): Map<string, FoldLine> {
  for (const list of lines) for (const l of list) { into.set(l.key, l); if (l.kids) byKey([l.kids], into) }
  return into
}
