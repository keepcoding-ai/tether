// What a speech's `issue#12` and an issue or item link become in a channel: the token's reading and the quote's words. Pure: no DOM,
// no request (unit-tested in test/unit/ext.issues-quote.test.ts). The live part is speech-quote.ts.
import { derivePlan } from '../plan-walk.ts'
import { parseIssueRef } from '../rules.ts'
import type { IssueDocument } from '../schema.ts'
// One source for the state words: the issue tab's (STATE_WORD), so a quote and the tab say the same word for the same state.
import { DELIVERABLE_STATE_NAME, STAGE_NAME, STATE_WORD } from './view-rules.ts'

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
  try {
    const r = parseIssueRef(token)
    if (r.id === undefined) return undefined
    return { key: r.id, ref: r.id, ...(r.item ? { item: r.item } : {}), fromLink: true }
  } catch { return undefined }
}

/** The quote's words: `head` ("#12"), what is quoted, its state word, and a tip. */
export interface QuoteView { head: string; text: string; state: string; tip: string }

/** The longest quoted text before it is cut (the full text is in the tip). */
export const QUOTE_TEXT_MAX = 90
const cut = (t: string): string => { const one = t.replace(/\s+/g, ' ').trim(); return one.length > QUOTE_TEXT_MAX ? `${one.slice(0, QUOTE_TEXT_MAX - 1)}…` : one }

/** The quote of the issue (no `item`) or of one of its items; `undefined` when the item is not in the issue. */
export function quoteView(doc: IssueDocument, item?: string): QuoteView | undefined {
  const head = `#${doc.summary.number}`
  if (item === undefined) return { head, text: cut(doc.summary.title), state: STAGE_NAME[doc.summary.stage], tip: doc.summary.title }
  const q = doc.questions.find((x) => x.id === item)
  if (q) return { head: `${head} · ${item}`, text: cut(q.text), state: q.state === 'open' ? 'aberta' : 'respondida', tip: q.text }
  const p = doc.plan.find((x) => x.id === item)
  if (p) {
    const walk = derivePlan(doc.plan)
    return { head: `${head} · ${item}`, text: cut(p.text), state: STATE_WORD[walk.nodes[walk.at.get(item)!]?.state ?? p.state], tip: p.text }
  }
  const d = doc.deliverables.find((x) => x.id === item)
  if (d) return { head: `${head} · ${item}`, text: cut(d.text), state: DELIVERABLE_STATE_NAME[d.state], tip: d.text }
  const y = doc.yours.find((x) => x.id === item)
  if (y) return { head: `${head} · ${item}`, text: cut(y.text), state: y.done ? 'feito' : 'a fazer', tip: y.text }
  return undefined
}

export const QUOTE_TEXT = {
  missing: 'não encontrada',
  open: (head: string): string => `Abrir ${head} na issue`,
  gone: (token: string, why: string): string => `${token}: ${why}`,
} as const
