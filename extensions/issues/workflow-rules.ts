// The rules of the workflow of an issue (items r1, r2… of items.json) and of the text that writes one (a shared workflow is a
// name, a line that says what it is for, and rules). An issue holds a COPY of the rules: changing a shared workflow never
// touches an issue, and changing the issue's rules never touches the shared one. `wf` says where the copy came from and the
// model's rules at the time (`base`), so a read can say what changed here. Deviations (dev1…) are the owner's record of having done
// differently, always with why. Pure: the shared files are daemon/workflows.ts's.
import { appendItem, commit, openDraft, record, setList, takeId, type ActResult } from './plan-rules.ts'
import { cut, IssueError, LIMITS, longText, quoted, wantLine, type Stamp } from './rules.ts'
import type { ItemsDoc, Wf, WfRule } from './schema.ts'

/** A rule's text may be a little longer than an item's line: it is what the agent follows. */
const RULE_MAX = LIMITS.text

const BULLET = /^(?:[-*+]|\d+[.)])\s+/
const HEADING = /^#+\s+/

const linesOf = (text: string): string[] => text.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).filter((l) => l !== '')

/** The rules of a plain text, one per line (a bullet or a number before it is dropped; a `# title` line is not a rule). */
export function parseRules(text: string): string[] {
  return linesOf(text).filter((l) => !HEADING.test(l)).map((l) => wantLine(l.replace(BULLET, ''), 'regra', RULE_MAX))
}

/** A shared workflow as written: `# name`, plain lines (what it is for) and `- ` lines (the rules). */
export interface WfText { name: string; line: string; rules: string[] }

export function parseWf(text: string): WfText {
  const lines = linesOf(text)
  const heading = lines.find((l) => HEADING.test(l))
  const name = heading === undefined ? '' : wantLine(heading.replace(HEADING, ''), 'nome do workflow', LIMITS.title)
  if (name === '') throw new IssueError('bad-workflow', 'o texto do workflow não tem nome; a primeira linha é "# nome", depois uma linha dizendo para que serve e as regras em linhas "- regra"')
  const rules = lines.filter((l) => BULLET.test(l)).map((l) => wantLine(l.replace(BULLET, ''), 'regra', RULE_MAX))
  if (rules.length === 0) throw new IssueError('bad-workflow', `o workflow "${name}" não tem regras; escreva cada regra numa linha começando com "- "`)
  const line = longText(lines.filter((l) => !HEADING.test(l) && !BULLET.test(l)).join(' '), 'para que serve') ?? ''
  return { name, line, rules }
}

/** The text form of a shared workflow: what `parseWf` reads back. */
export const wfText = (w: WfText): string => [`# ${w.name}`, ...w.line === '' ? [] : [w.line], ...w.rules.map((r) => `- ${r}`)].join('\n')

/** How the issue's rules differ from the model's at the time: rules it has that the model had not, and rules of the model it no longer has. */
export function diffFromBase(base: readonly string[], now: readonly string[]): { more: number; less: number } {
  const left = new Map<string, number>()
  for (const r of base) left.set(r, (left.get(r) ?? 0) + 1)
  let more = 0
  for (const r of now) {
    const n = left.get(r) ?? 0
    if (n > 0) left.set(r, n - 1)
    else more++
  }
  let less = 0
  for (const n of left.values()) less += n
  return { more, less }
}

/** "modelo X. Mudou aqui: 2 a mais, 1 a menos" (or "igual ao modelo"); `gone`: the shared file does not exist any more. */
export function modelWords(wf: Wf, now: readonly string[], gone: boolean): string | undefined {
  const names = asList(wf.fromName)
  if (names.length === 0) return undefined
  const { more, less } = diffFromBase(wf.base ?? [], now)
  const changed = more + less === 0 ? 'igual ao modelo' : `Mudou aqui: ${more} a mais, ${less} a menos`
  const named = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`
  return `modelo ${named}${gone ? ', já apagado' : ''}. ${changed}`
}

/** `wf.from` / `wf.fromName` are a list; a file written before "Juntar" holds one string, read as a one-item list. */
export const asList = (v: string | readonly string[] | undefined): string[] => v === undefined ? [] : typeof v === 'string' ? [v] : [...v]

/** The origin after a "Juntar": the previous origins and the new one (no repeats), `base` the union of the rules the models gave. */
export function joinWf(prev: Wf | undefined, next: { id: string; name: string; rules: readonly string[] }, by: string, at: string): Wf {
  const uniq = (xs: string[]): string[] => [...new Set(xs)]
  return {
    from: uniq([...asList(prev?.from), next.id]), fromName: uniq([...asList(prev?.fromName), next.name]),
    base: uniq([...prev?.base ?? [], ...next.rules]), by, at,
  }
}

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i])

/**
 * Puts these rules in the issue, in this order. A rule whose text is already there keeps its id (and its block, and the links to it);
 * the others get new ids from the issue's counter, and an id is never used twice. `wf` (an apply or a save) says where the copy came from.
 * `said` begins the activity line; the owner is told by it (the act `workflow`).
 */
export function setRules(doc: ItemsDoc, texts: readonly string[], stamp: Stamp, opts: { wf?: Wf; said: string }): ActResult {
  const d = openDraft(doc, stamp)
  if (texts.length > LIMITS.list) throw new IssueError('too-many', `workflow: vieram ${texts.length} regras e o máximo é ${LIMITS.list}; junte as parecidas`)
  const free = new Map<string, WfRule[]>()
  for (const r of doc.workflow) free.set(r.text, [...free.get(r.text) ?? [], r])
  const kept = new Set<string>()
  const next: WfRule[] = texts.map((text) => {
    const old = free.get(text)?.shift()
    if (old) { kept.add(old.id); return old }
    const id = takeId(d, 'workflow')
    d.touched.add(id)
    return { id, text, at: stamp.at, by: stamp.by, byName: stamp.byName, updated: stamp.at }
  })
  const gone = doc.workflow.filter((r) => !kept.has(r.id))
  const added = next.filter((r) => d.touched.has(r.id)).length
  const order = same(doc.workflow.map((r) => r.id), next.map((r) => r.id))
  setList(d, 'workflow', next)
  for (const r of gone) d.removed.push(r.id)
  if (!order) for (const r of next) d.touched.add(r.id)
  if (opts.wf !== undefined && JSON.stringify(opts.wf) !== JSON.stringify(doc.wf)) { d.doc.wf = opts.wf; d.touched.add('wf') }
  if (d.touched.size === 0 && d.removed.length === 0) return commit(d)
  record(d, 'workflow', `${opts.said}: ${next.length} ${next.length === 1 ? 'regra' : 'regras'}${added + gone.length > 0 ? ` (${added} novas, ${gone.length} tiradas)` : ''}`)
  return commit(d)
}

/** The owner did it differently: what, and why (always), optionally against which rule. Only the issue's owner writes one. */
export function deviate(doc: ItemsDoc, args: { rule?: string; text: string; why: string }, stamp: Stamp, owner: { id?: string; name?: string }): ActResult {
  if (owner.id === undefined || stamp.by !== owner.id) {
    throw new IssueError('not-owner', `quem registra o desvio é o dono da issue (${owner.id === undefined ? 'a issue está sem dono' : owner.name ?? owner.id}); ${stamp.byName} diz isso ao dono ou passa a issue a ele com \`set\``)
  }
  const d = openDraft(doc, stamp)
  if (args.rule !== undefined && !doc.workflow.some((r) => r.id === args.rule)) {
    throw new IssueError('no-item', `${args.rule} não é uma regra do workflow desta issue (${doc.workflow.map((r) => r.id).join(', ') || 'sem regras'}); diga uma delas ou deixe rule de fora`)
  }
  const text = wantLine(args.text, 'text')
  const why = longText(args.why, 'why')
  if (!why) throw new IssueError('empty-text', 'why: um desvio diz sempre por que; repita com why (o motivo de ter feito diferente)')
  const id = takeId(d, 'dev')
  appendItem(d, 'dev', { id, ...args.rule === undefined ? {} : { rule: args.rule }, text, why, at: stamp.at, by: stamp.by, byName: stamp.byName, updated: stamp.at })
  record(d, 'deviate', `fez diferente${args.rule ? ` de ${args.rule}` : ''}: ${quoted(text)}, porque: ${cut(why, 200)}`, id)
  return commit(d)
}
