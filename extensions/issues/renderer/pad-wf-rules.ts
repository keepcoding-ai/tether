// The pure rules of the pad's "workflows" side: what a search finds in the shared workflows, the words of a row and of a use, who
// changed a copy, and when "Trazer para o modelo" may act. No DOM, no clock, no requests: the callers hand in the data and draw what
// these say (unit-tested in test/unit/ext.issues-pad-wf-rules.test.ts).
import { fold, plural } from './pad-rules.ts'

/** The part of a shared workflow the search reads; the rules come apart (they are asked from the daemon only when a search is typed). */
export interface WfCard { id: string; name: string; line: string; rules: number; uses?: number }

export interface WfHit {
  id: string
  /** 0: every word is in the name (those first); 1: the words are spread over name, line and rules. */
  rank: 0 | 1
  /** The first rule that holds a word the name and the line do not: shown as "regra: …" under the row. Empty: no rule was needed. */
  rule: string
}

/**
 * What a search finds among `cards` (in the order given: by name). A word must be somewhere in the name, the line or a rule; a hit
 * inside a rule names that rule. `rulesOf` gives the texts of a workflow, or undefined while they are not read (then only name and
 * line count, and the card is kept: the rules are on their way and the screen asks again).
 */
export function wfHits(cards: readonly WfCard[], q: string, rulesOf: (id: string) => readonly string[] | undefined): WfHit[] {
  const words = fold(q.trim()).split(/\s+/).filter((w) => w !== '')
  if (words.length === 0) return cards.map((c) => ({ id: c.id, rank: 1 as const, rule: '' }))
  const hits: WfHit[] = []
  for (const c of cards) {
    const name = fold(c.name), line = fold(c.line)
    const rules = rulesOf(c.id)
    const all = fold([c.name, c.line, ...(rules ?? [])].join(' '))
    if (!words.every((w) => all.includes(w))) continue
    const outs = words.filter((w) => !name.includes(w) && !line.includes(w))
    const rule = outs.length > 0 ? (rules ?? []).find((r) => fold(r).includes(outs[0]!)) ?? '' : ''
    hits.push({ id: c.id, rank: words.every((w) => name.includes(w)) ? 0 : 1, rule })
  }
  return hits.map((h, i) => ({ h, i })).sort((a, b) => a.h.rank - b.h.rank || a.i - b.i).map((x) => x.h)
}

/** The count over the search: "2 à vista, 3 de fora". */
export const foundWords = (shown: number, total: number): string => `${shown} à vista, ${Math.max(0, total - shown)} de fora`

/** The line under a row's name: "3 regras, em 2 issues abertas", or ", sem uso agora". */
export function useLine(rules: number, uses: number | undefined): string {
  const r = rules > 0 ? plural(rules, 'regra', 'regras') : 'sem regras ainda'
  const n = uses ?? 0
  return `${r}${n > 0 ? `, em ${plural(n, 'issue aberta', 'issues abertas')}` : ', sem uso agora'}`
}

export const NO_LINE = 'sem dizer para que serve'

/** One open issue that follows the workflow, as the daemon's `uses` says it. */
export interface UseView { id: string; owner?: string; ownerName?: string; add: readonly string[]; cut: readonly string[]; froms: number; by?: string }

const QUOTE_MAX = 64
/** A rule in curly quotes, cut to a line. */
export const quoteRule = (s: string): string => `“${s.length > QUOTE_MAX ? `${s.slice(0, QUOTE_MAX - 2).trim()}…` : s}”`

/** The copy changed: it has a rule the model does not, or lacks one the model has. */
export const changed = (u: Pick<UseView, 'add' | 'cut'>): boolean => u.add.length + u.cut.length > 0

/** "Trazer para o modelo" acts on an open issue that follows exactly one model and has changed it (the daemon refuses anything else). */
export const canBring = (u: Pick<UseView, 'add' | 'cut' | 'froms'>): boolean => u.froms === 1 && changed(u)

/** Who is said to have changed the copy: its owner by name, the person as "Você", and "o dono" when the daemon does not say. */
export function whoWords(u: Pick<UseView, 'owner' | 'ownerName' | 'by'>): string {
  if (u.by === undefined || u.by === u.owner) return u.ownerName ? u.ownerName : 'o dono'
  return u.by === 'user' ? 'Você' : 'o dono'
}

/** "<who> mudou a cópia: pôs “…”; tirou “…”". Empty when the copy is as the model is. */
export function changeSay(u: UseView): string {
  if (!changed(u)) return ''
  const parts = [u.add.length > 0 && `pôs ${u.add.map(quoteRule).join(', ')}`, u.cut.length > 0 && `tirou ${u.cut.map(quoteRule).join(', ')}`].filter((x): x is string => x !== false)
  return `${whoWords(u)} mudou a cópia: ${parts.join('; ')}`
}

/** The order the uses open with: the ones with a change first, the daemon's order (newest first) inside each. */
export const useOrder = <T extends Pick<UseView, 'add' | 'cut'>>(open: readonly T[]): T[] =>
  open.map((u, i) => ({ u, i })).sort((a, b) => Number(changed(b.u)) - Number(changed(a.u)) || a.i - b.i).map((x) => x.u)

/** The state of an open issue in a word, as the pad's groups name it. */
export const stageWord = (stage: string): string => (stage === 'doing' ? 'andando' : stage === 'presenting' ? 'apresentando' : stage === 'planning' ? 'planejando' : stage)

/** The head of "Em uso": "2 issues abertas", or none. */
export const useHead = (open: number): string => (open === 0 ? 'Nenhuma issue aberta usa este.' : plural(open, 'issue aberta', 'issues abertas'))

/** The link to the closed ones that followed it: "e 3 fechadas", or, when no open one uses it, "3 fechadas usaram". */
export function closedLink(open: number, closed: number): string {
  if (closed === 0) return ''
  return open > 0 ? `e ${plural(closed, 'fechada', 'fechadas')}` : plural(closed, 'fechada usou', 'fechadas usaram')
}

/** The chip over the closed view: "com o workflow X". */
export const closedChip = (name: string): string => `com o workflow ${name}`

/** Whether a closed summary followed the workflow (the list has no such filter: the view keeps the ones that did). */
export const followed = (s: { wfFrom?: readonly string[] }, workflow: string): boolean => s.wfFrom?.includes(workflow) === true

/** A name that cannot be sent: empty after trimming. The daemon says the rest (a name taken) in its own words. */
export const nameOk = (name: string): boolean => name.trim() !== ''
