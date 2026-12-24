// The plan as an indented outline: how an agent writes many lines in one act, and how a plan is written back as text.
//   two spaces per level; an optional mark and a space; the text; ` | ` and the why
//   x done   > doing   . planned   - parked   (no mark: planned)
//   ! blocked: only written back; as input it is refused, a step is blocked with its impediment (hold-rules.ts)
// So `- text` is a PARKED item, never a markdown bullet. A text that starts like a mark is written with its mark (`. x marks`),
// and a bar that stands alone inside a text is written `\|`. One bad line refuses the whole outline, naming the line.
import { addToPlan, commit, guardPlan, openDraft, record, whereWords, type ActResult, type PlanDraftItem } from './plan-rules.ts'
import { holdExample } from './hold-rules.ts'
import { cut, IssueError, longText, quoted, wantLine, type Stamp } from './rules.ts'
import type { ItemsDoc, PlanItem, PlanState } from './schema.ts'

const STATE_OF: Record<string, PlanState> = { 'x': 'done', '>': 'doing', '.': 'planned', '-': 'parked' }
const MARK_OF: Record<PlanState, string> = { done: 'x', doing: '>', blocked: '!', planned: '.', parked: '-' }
/** The bar that starts the why, and how one that belongs to the text is written. */
const WHY_RE = /(?:^| )\| /
const escapeBars = (text: string): string => text.replace(/(^| )\|(?= |$)/g, '$1\\|')
const unescapeBars = (text: string): string => text.replace(/(^| )\\\|(?= |$)/g, '$1|')
const MARKED_RE = /^([x>!.-])(?:\s+(.*))?$/

/** The grammar, for the description of the verbs that take an outline. */
export const OUTLINE_HELP = 'one item per line, 2 spaces per level; optional mark before the text: `x` done, `>` doing, `.` planned, `-` parked (so `- text` is a parked item, not a bullet); no mark is planned (a step is blocked later, with `issues_item`); ` | why` after the text'

/** The items of an outline, in order, each with its level (0 = the first). Blank lines are skipped. */
export function parseOutline(outline: string): PlanDraftItem[] {
  const items: PlanDraftItem[] = []
  for (const [i, raw] of outline.split(/\r?\n/).entries()) {
    if (raw.trim() === '') continue
    const bad = (why: string, next: string): IssueError => new IssueError('bad-line', `linha ${i + 1} do plano ("${cut(raw.trim(), 60)}"): ${why}; ${next}. Nada foi gravado.`)
    const indent = /^\s*/.exec(raw)![0]
    if (indent.includes('\t')) throw bad('recuo com tab', 'use 2 espaços por nível')
    if (indent.length % 2 !== 0) throw bad(`recuo de ${indent.length} espaço(s)`, 'use 2 espaços por nível')
    const level = indent.length / 2
    const deepest = items.length === 0 ? 0 : items.at(-1)!.level + 1
    if (level > deepest) throw bad(`está no nível ${level + 1} e o máximo aqui é o ${deepest + 1}`, items.length === 0 ? 'comece a primeira linha sem recuo' : 'desça um nível por vez')
    const line = raw.trim()
    const marked = MARKED_RE.exec(line)
    if (marked?.[1] === '!') throw bad('um passo não nasce impedido, porque impedir pede motivo, saída e prazo para rever', `escreva a linha sem a marca "!" e depois impeça o passo com o id que ele ganhar: ${holdExample('p3')}; se o texto começa mesmo com "!", escreva ". ! …"`)
    const body = marked ? marked[2] ?? '' : line
    const bar = WHY_RE.exec(body)
    const text = unescapeBars(bar ? body.slice(0, bar.index) : body)
    const parent = items.at(-1)
    if (parent && level > parent.level && parent.state !== undefined && parent.state !== 'planned' && parent.state !== 'parked') {
      throw bad(`${quoted(parent.text)}, acima dela, tem a marca "${MARK_OF[parent.state]}", e o estado de um grupo vem dos itens dentro dele`, 'tire a marca do grupo (só "-" vale nele) e marque os itens')
    }
    try {
      const why = longText(bar ? body.slice(bar.index + bar[0].length) : undefined, 'o porquê')
      items.push({ level, text: wantLine(text, 'o texto'), ...(why ? { why } : {}), ...(marked ? { state: STATE_OF[marked[1]!]! } : {}) })
    } catch (e) {
      if (e instanceof IssueError) throw bad(e.message, 'corrija a linha')
      throw e
    }
  }
  if (items.length === 0) throw new IssueError('bad-line', 'o plano veio sem nenhuma linha de texto; escreva um item por linha')
  return items
}

/** The plan as an outline that `parseOutline` reads back (but for the `!` of a blocked step): marks, whys (in one line) and levels. A group carries a mark only when it is parked. */
export function formatOutline(plan: readonly PlanItem[]): string {
  const depth = new Map<string, number>()
  const groups = new Set(plan.map((i) => i.parent))
  return plan.map((item) => {
    const level = item.parent === undefined ? 0 : (depth.get(item.parent) ?? -1) + 1
    depth.set(item.id, level)
    const state = groups.has(item.id) && item.state !== 'parked' ? 'planned' : item.state
    const mark = state === 'planned' && !MARKED_RE.test(item.text) ? '' : `${MARK_OF[state]} `
    const why = item.why ? ` | ${item.why.replace(/\s+/g, ' ')}` : ''
    return `${'  '.repeat(level)}${mark}${escapeBars(item.text)}${why}`
  }).join('\n')
}

/** Adds the lines of an outline at the end of the plan, or of what `under` holds. One act, whole or nothing. */
export function applyOutline(doc: ItemsDoc, args: { outline: string; under?: string }, stamp: Stamp): ActResult {
  guardPlan(stamp)
  const d = openDraft(doc, stamp)
  const items = parseOutline(args.outline)
  const parent = args.under || undefined
  const ids = addToPlan(d, items, { under: parent })
  const one = items.length === 1
  record(d, 'add', `acrescentou ${one ? quoted(items[0]!.text) : `${items.length} itens`} ${whereWords(d, parent)}`, one ? ids[0] : parent)
  return commit(d)
}
