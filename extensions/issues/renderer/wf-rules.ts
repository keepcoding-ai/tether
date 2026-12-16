// The pure rules of the workflow on the issue's tab: the words of the section, of its rows and of the model's line, what the person's text
// says, and what applying a shared workflow asks. No DOM, no clock (`now` comes from the caller), no requests.
import { LIMITS, USER } from '../rules.ts'
import type { Deviation, IssueDocument, WfRule } from '../schema.ts'
import { asList, diffFromBase } from '../wf-origin.ts'
import { plural, whenText } from './view-rules.ts'

/** What of the document the workflow reads. */
export type WfDoc = Pick<IssueDocument, 'workflow' | 'dev' | 'wf' | 'modelGone'>

/** The rules and the deviations a document holds (a document written before workflows has neither). */
export const rulesOf = (doc: Pick<IssueDocument, 'workflow'>): readonly WfRule[] => doc.workflow ?? []
export const devsOf = (doc: Pick<IssueDocument, 'dev'>): readonly Deviation[] => doc.dev ?? []

/** "3 regras, 1 desvio"; the deviations are left out while there are none. */
export function countWords(rules: number, devs: number): string {
  return `${plural(rules, 'regra', 'regras')}${devs > 0 ? `, ${plural(devs, 'desvio', 'desvios')}` : ''}`
}

/** The head's count for the section. */
export const headCount = (doc: WfDoc): string => countWords(rulesOf(doc).length, devsOf(doc).length)

/** The properties row: "workflow: 3 regras, 1 desvio"; none while the issue has neither rules nor deviations. */
export function propText(doc: WfDoc): string | undefined {
  const r = rulesOf(doc).length
  const d = devsOf(doc).length
  return r + d === 0 ? undefined : `workflow: ${countWords(r, d)}`
}

/** The section is drawn when the issue has rules or deviations, or while the person is writing them. */
export const showsWorkflow = (doc: WfDoc, editing: boolean): boolean => editing || rulesOf(doc).length + devsOf(doc).length > 0

export interface RuleLine { kind: 'rule'; id: string; text: string; block: boolean; sig: string }
export interface DevLine { kind: 'dev'; id: string; head: string; text: string; why: string; rule: string | undefined; block: boolean; sig: string }

export function ruleLine(r: WfRule): RuleLine {
  return { kind: 'rule', id: r.id, text: r.text, block: r.block === true, sig: `r|${r.id}|${r.text}|${r.block === true}` }
}

/** "<quem> fez diferente, <quando>" over the text and "Porque: <why>"; `rule` is the rule it departs from, when it names one. */
export function devLine(d: Deviation, now: number): DevLine {
  const head = `${d.byName} fez diferente, ${whenText(d.at, now)}`
  const why = d.why ?? ''
  return { kind: 'dev', id: d.id, head, text: d.text, why, rule: d.rule, block: d.block === true, sig: `d|${d.id}|${head}|${d.text}|${why}|${d.rule ?? ''}|${d.block === true}` }
}

/**
 * Where the rules came from, in words: "modelo X e Y. Mudou aqui: 2 regras a mais, 1 a menos"; nothing changed, only "modelo X" (the drawing says no more). A model that is no shared workflow
 * any more reads "X, já apagado". Undefined for an issue whose rules were written by hand.
 */
export function originWords(doc: WfDoc): string | undefined {
  return originParts(doc)?.map((p) => p.text).join('')
}

/** A piece of the origin line; `workflow` (a shared workflow's id) marks the piece that is the model's name and opens its tab. */
export interface OriginPart { text: string; workflow?: string }

/**
 * The origin line in pieces: the same words as `originWords`, with each model's name carrying the id of the shared workflow it names, so the
 * screen can make it a link. A model that is gone (the one model of the line, flagged by the daemon) stays plain text; with several models
 * the daemon only says that some is gone, so every name links and the tab of the gone one says so. Names without ids (an old document) stay plain.
 */
export function originParts(doc: WfDoc): OriginPart[] | undefined {
  const names = asList(doc.wf?.fromName)
  if (names.length === 0 || doc.wf === undefined) return undefined
  const ids = asList(doc.wf.from)
  const linkable = ids.length === names.length && !(doc.modelGone === true && names.length === 1)
  const { more, less } = diffFromBase(doc.wf.base ?? [], rulesOf(doc).map((r) => r.text))
  const changes = [more > 0 ? `${plural(more, 'regra', 'regras')} a mais` : '', less > 0 ? `${more > 0 ? less : plural(less, 'regra', 'regras')} a menos` : ''].filter(Boolean)
  const out: OriginPart[] = [{ text: 'modelo ' }]
  names.forEach((name, i) => {
    if (i > 0) out.push({ text: i === names.length - 1 ? ' e ' : ', ' })
    out.push(linkable ? { text: name, workflow: ids[i]! } : { text: name })
  })
  out.push({ text: `${doc.modelGone === true ? ', já apagado' : ''}${changes.length > 0 ? `. Mudou aqui: ${changes.join(', ')}` : ''}` })
  return out
}

const BULLET = /^(?:[-*+]|\d+[.)])\s+/

/** The rules of the person's text: one per line, a bullet or a number before it dropped, empty lines gone (the daemon reads it the same way). */
export function ruleLines(text: string): string[] {
  return text.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim().replace(BULLET, '')).filter((l) => l !== '')
}

/** The text the editor starts with: the rules, one per line. */
export const editText = (doc: Pick<IssueDocument, 'workflow'>): string => rulesOf(doc).map((r) => r.text).join('\n')

/** What saving the editor does: nothing to say (no rules written), nothing to change, or write. */
export function saveKind(text: string, doc: Pick<IssueDocument, 'workflow'>): 'empty' | 'same' | 'write' {
  const lines = ruleLines(text)
  if (lines.length === 0) return 'empty'
  const have = rulesOf(doc).map((r) => r.text)
  return lines.length === have.length && lines.every((l, i) => l === have[i]) ? 'same' : 'write'
}

/** A shared workflow as the picker lists it: by name, with how many rules it has. */
export interface SharedInfo { id: string; name: string; line: string; rules: number; /** Open issues that follow it (the daemon's list says it; absent where it was not asked). */ uses?: number }
export const sharedDetail = (w: Pick<SharedInfo, 'rules'>): string => plural(w.rules, 'regra', 'regras')

/** What applying a model to the issue asks. `have`: the issue's rules now. */
export type ApplyAsk =
  | { kind: 'apply' }
  | { kind: 'same' }
  | { kind: 'ask'; have: number; take: number; missing: number; merge: boolean }

/** An issue with no rules takes the model at once; the same rules need no act; otherwise the person chooses (Juntar only when something is missing). */
export function applyAsk(have: readonly string[], model: readonly string[]): ApplyAsk {
  if (have.length === 0) return { kind: 'apply' }
  const missing = [...new Set(model)].filter((r) => !have.includes(r)).length
  if (missing === 0 && have.length === model.length) return { kind: 'same' }
  return { kind: 'ask', have: have.length, take: model.length, missing, merge: missing > 0 }
}

/** The words of the question that appears when the issue already has rules. */
export const askTitle = (have: number): string => `A issue já tem ${plural(have, 'regra', 'regras')}`
export const SAME_NOTE = 'A issue já tem essas regras.'
export const replaceHint = (take: number, name: string): string => `ficam só as ${take} de ${name}`
export const mergeHint = (missing: number, have: number): string => `soma ${missing} às ${have}`

/** The name a shared workflow starts with when it is saved from an issue: the issue's title. */
export const saveName = (title: string): string => {
  const one = title.replace(/\s+/g, ' ').trim()
  return one.length > LIMITS.title ? one.slice(0, LIMITS.title).trim() : one
}

// ---- the rules changed by somebody else while the person writes ------------------------------------------------------------------

/** Who changed something: the agent or the person (`by` is USER). */
export interface WfTaker { by: string; byName: string }

/** Two texts say the same rules (the way the daemon reads them: one per line, bullets and blank lines dropped). */
export const sameRules = (a: string, b: string): boolean => {
  const x = ruleLines(a)
  const y = ruleLines(b)
  return x.length === y.length && x.every((l, i) => l === y[i])
}

/**
 * The rules the issue has now (`now`) differ from what the field started with (`base`) and from what she wrote (`draft`): somebody changed
 * them meanwhile. When the new rules are her base (it went back) or her draft (they say what she wrote), there is nothing to tell.
 */
export const rulesTaken = (base: string, draft: string, now: string): boolean => !sameRules(now, base) && !sameRules(now, draft)

/** What somebody did to the rules while the person wrote, and which text wins on save. No `who`: not known yet. The same choices as the vision's `takenLine`. */
export function wfTakenLine(was: string, now: string, who: WfTaker | 'nobody' | undefined): string {
  const gone = ruleLines(now).length === 0
  const fresh = ruleLines(was).length === 0
  const did = gone ? 'tirou' : fresh ? 'escreveu' : 'mudou'
  if (who === undefined) return `As regras foram ${gone ? 'tiradas' : fresh ? 'escritas' : 'mudadas'} enquanto você escrevia. Se você salvar, vale a sua.`
  if (who !== 'nobody' && who.by === USER) return `Você ${did} as regras noutra guia. Se salvar aqui, vale esta.`
  return `${(who !== 'nobody' && who.byName) || 'Alguém'} ${did} as regras enquanto você escrevia. Se você salvar, vale a sua.`
}

/** The newest change of the rules in the activity (newest first): who did it. */
export const wfTakerOf = (lines: readonly (WfTaker & { act: string })[]): WfTaker | undefined => {
  const l = lines.find((x) => x.act === 'workflow')
  return l === undefined ? undefined : { by: l.by, byName: l.byName }
}
