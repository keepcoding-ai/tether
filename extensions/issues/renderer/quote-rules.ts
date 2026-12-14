// What a speech's `issue#12` and an issue or item link become in a channel: the token's reading and the quote's words. Pure: no DOM,
// no request (unit-tested in test/unit/ext.issues-quote.test.ts). The live part is speech-quote.ts.
import { attachmentName, parseTetherUrl } from '../../../app/shared/tether-url.ts'
import { derivePlan } from '../plan-walk.ts'
import { isTopicId, ITEM_ID_RE, listOf } from '../rules.ts'
import type { IssueDocument, List, PlanState } from '../schema.ts'
// One source for the state words (words.ts), so a quote, the tab and the daemon say the same word for the same state.
import { DELIVERABLE_STATE_NAME, issueNo, QUESTION_STATE, SECTION_TITLE, STAGE_NAME, STATE_WORD, topicDeliveries, YOURS_STATE } from '../words.ts'
import { coverVision } from '../vision-rules.ts'
import { visionOf } from './vision-view-rules.ts'

/** `issue#12` as a word of its own: not glued to a letter, digit or `_` before, nor to a digit or letter after. */
const TOKEN = /(?<![\p{L}\p{N}_])issue#(\d+)(?![\p{L}\p{N}_])/giu

/** The ranges of the `issue#N` tokens in a plain text. */
export function findIssueTokens(text: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = []
  for (const m of text.matchAll(TOKEN)) out.push({ start: m.index, end: m.index + m[0].length })
  return out
}

/** What a token or link names: the issue (by number or id), the item when a link names one, and the key that caches it. */
export interface QuoteRef { key: string; ref: string | number; item?: string; fromLink: boolean }

/** The reference a token (`issue#12`) or a link (`tether://issue/<id>?item=<item>`) names; undefined when it is neither. */
export function quoteRef(token: string): QuoteRef | undefined {
  const n = /^issue#(\d+)$/i.exec(token)
  if (n) { const number = Number(n[1]); return Number.isSafeInteger(number) && number > 0 ? { key: `#${number}`, ref: number, fromLink: false } : undefined }
  if (!/^tether:\/\/issue\//i.test(token)) return undefined
  const r = parseTetherUrl(token)
  return r?.kind === 'issue' ? { key: r.id, ref: r.id, ...(r.item ? { item: r.item } : {}), fromLink: true } : undefined
}

// ---- what an item is, for a quote --------------------------------------------------------------

/** What can be quoted: the issue, an item of one of its lists, a topic of its vision, or an attachment (which the document keeps by name). */
export type ItemKind = 'issue' | List | 'topic' | 'attachment'
/** The kind a key names: no key is the issue, `file:<name>` an attachment, an id its list. Undefined: not a key of an item. */
export function kindOf(item: string | undefined): ItemKind | undefined {
  if (item === undefined) return 'issue'
  if (attachmentName(item) !== undefined) return 'attachment'
  if (isTopicId(item)) return 'topic'
  return ITEM_ID_RE.test(item) ? listOf(item) : undefined
}

/** An item as its citation shows it: the part of the issue it is in ('' for the issue itself), its words, and its state in Portuguese. */
export interface ItemFacts { kind: ItemKind; part: string; text: string; state: string; tone?: 'good' | 'warn' }

const PLAN_TONE: Partial<Record<PlanState, 'good' | 'warn'>> = { doing: 'good', blocked: 'warn' }

type Facts = Omit<ItemFacts, 'kind'>
const find = <T extends { id: string }>(list: readonly T[] | undefined, id: string, facts: (x: T) => Facts): Facts | undefined => { const x = list?.find((y) => y.id === id); return x && facts(x) }
/** One reader per kind: a list the schema gains has no place here until it says its words (the table's type asks for it). */
const FACTS: Record<ItemKind, (doc: IssueDocument, item: string) => Facts | undefined> = {
  issue: (doc) => ({ part: '', text: doc.summary.title, state: STAGE_NAME[doc.summary.stage], ...(doc.summary.stage === 'doing' ? { tone: 'good' } : {}) }),
  questions: (doc, id) => find(doc.questions, id, (q) => ({ part: SECTION_TITLE.needs, text: q.text, state: q.state === 'open' ? QUESTION_STATE.open : QUESTION_STATE.answered })),
  plan: (doc, id) => find(doc.plan, id, (p) => {
    const walk = derivePlan(doc.plan)
    const state = walk.nodes[walk.at.get(id)!]?.state ?? p.state
    return { part: SECTION_TITLE.plan, text: p.text, state: STATE_WORD[state], ...(PLAN_TONE[state] ? { tone: PLAN_TONE[state] } : {}) }
  }),
  yours: (doc, id) => find(doc.yours, id, (y) => ({ part: SECTION_TITLE.yours, text: y.text, state: y.done ? YOURS_STATE.done : YOURS_STATE.todo })),
  deliverables: (doc, id) => find(doc.deliverables, id, (d) => ({ part: SECTION_TITLE.deliv, text: d.text, state: DELIVERABLE_STATE_NAME[d.state] })),
  workflow: (doc, id) => find(doc.workflow, id, (r) => ({ part: SECTION_TITLE.workflow, text: r.text, state: 'regra' })),
  dev: (doc, id) => find(doc.dev, id, (d) => ({ part: SECTION_TITLE.workflow, text: d.text, state: 'desvio' })),
  topic: (doc, id) => {
    const { vision, topics } = visionOf(doc.description)
    const topic = topics.get(id)
    const served = coverVision(vision, doc.deliverables).topics.find((t) => t.id === id)?.deliverables.length ?? 0
    return topic && { part: SECTION_TITLE.vision, text: topic.text, state: topicDeliveries(served) }
  },
  attachment: (doc, item) => {
    const name = attachmentName(item)
    return doc.attachments?.some((a) => a.name === name) ? { part: SECTION_TITLE.attachments, text: name!, state: 'anexo' } : undefined
  },
}

/** The item as the document has it now; undefined when it is not (or no longer) in the issue. */
export function itemFacts(doc: IssueDocument, item?: string): ItemFacts | undefined {
  const kind = kindOf(item)
  const facts = kind && FACTS[kind](doc, item ?? '')
  return facts && { kind: kind!, ...facts }
}

/** The quote's words: `head` ("#12"), what is quoted, its state word, and a tip. */
export interface QuoteView { head: string; text: string; state: string; tip: string }

/** The longest quoted text before it is cut (the full text is in the tip). */
export const QUOTE_TEXT_MAX = 90
const cut = (t: string): string => { const one = t.replace(/\s+/g, ' ').trim(); return one.length > QUOTE_TEXT_MAX ? `${one.slice(0, QUOTE_TEXT_MAX - 1)}…` : one }

/** The quote of the issue (no `item`) or of one of its items; `undefined` when the item is not in the issue. */
export function quoteView(doc: IssueDocument, item?: string): QuoteView | undefined {
  const head = issueNo(doc.summary.number)
  if (item === undefined) return { head, text: cut(doc.summary.title), state: STAGE_NAME[doc.summary.stage], tip: doc.summary.title }
  const q = doc.questions.find((x) => x.id === item)
  if (q) return { head: `${head} · ${item}`, text: cut(q.text), state: q.state === 'open' ? 'aberta' : QUESTION_STATE.answered, tip: q.text }
  const p = doc.plan.find((x) => x.id === item)
  if (p) {
    const walk = derivePlan(doc.plan)
    return { head: `${head} · ${item}`, text: cut(p.text), state: STATE_WORD[walk.nodes[walk.at.get(item)!]?.state ?? p.state], tip: p.text }
  }
  const d = doc.deliverables.find((x) => x.id === item)
  if (d) return { head: `${head} · ${item}`, text: cut(d.text), state: DELIVERABLE_STATE_NAME[d.state], tip: d.text }
  const y = doc.yours.find((x) => x.id === item)
  if (y) return { head: `${head} · ${item}`, text: cut(y.text), state: y.done ? YOURS_STATE.done : YOURS_STATE.todo, tip: y.text }
  // The rest of what a citation carries: a rule or a deviation of the workflow, an attachment (its name is the words: no id to show).
  const f = itemFacts(doc, item)
  return f && { head: f.kind === 'attachment' ? head : `${head} · ${item}`, text: cut(f.text), state: f.state, tip: f.text }
}

export const QUOTE_TEXT = {
  missing: 'não encontrada',
  open: (head: string): string => `Abrir ${head} na issue`,
  resolve: 'Marcar como resolvida',
  resolved: (answer: string | undefined): string => (answer ? `resolvida: ${answer}` : 'resolvida'),
  gone: (token: string, why: string): string => `${token}: ${why}`,
} as const
