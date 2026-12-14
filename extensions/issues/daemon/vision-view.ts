// How the vision reads for an agent, as text: whole, with the id of every topic, before the description; then which topics still
// have no deliverable and which deliverables are outside it. It informs, it does not push. Pure.
import { oneLine } from '../../../app/shared/records/ids.ts'
import { cut } from '../rules.ts'
import { issueNo } from '../words.ts'
import type { Deliverable, IssueDocument } from '../schema.ts'
import { isBlankVision } from '../vision-acts.ts'
import { coverVision, readVision, readWhy } from '../vision-rules.ts'

/** Deliverables a line of the short read names before "and N more". */
const NAMED = 10
const REASON_MAX = 160

const names = (ids: readonly string[], cap: number): string => `${ids.slice(0, cap).join(', ')}${ids.length > cap ? ` e mais ${ids.length - cap}` : ''}`
const indented = (text: string, pad: string): string[] => text.split('\n').map((l) => (l.trim() === '' ? '' : `${pad}${l}`))
const topicLines = (t: { id: string; text: string }, pad: string): string[] => { const [first = '', ...more] = t.text.split('\n'); return [`${pad}${t.id}: ${first}`, ...more.flatMap((l) => indented(l, `${pad}  `))] }

/** The vision whole and how the deliverables cover it; one line when it is not written. `full`: every deliverable named. */
export function visionLines(doc: Pick<IssueDocument, 'description' | 'deliverables'>, full = false): string[] {
  const vision = readVision(doc.description)
  if (vision === undefined || isBlankVision(vision)) return ['Visão: ainda não está escrita; `issues_set` com `vision` a escreve.']
  const { uncovered, outside } = coverVision(vision, doc.deliverables)
  const live = new Set(vision.topics.map((t) => t.id))
  const lost = live.size === 0 ? [] : doc.deliverables.flatMap((d) => { const gone = readWhy(d.why).topics.filter((id) => !live.has(id)); return gone.length > 0 ? [`${d.id} (${gone.join(', ')})`] : [] })
  const cap = full ? Infinity : NAMED
  return [
    `Visão:${vision.phrase ? ` ${vision.phrase}` : ''}`, ...vision.topics.flatMap((t) => topicLines(t, '  ')), ...vision.rest ? indented(vision.rest, '  ') : [],
    ...uncovered.length > 0 ? [`Tópicos sem entrega: ${uncovered.join(', ')}`] : [],
    ...outside.length > 0 ? [`Entregas fora da visão: ${names(outside, cap)}`] : [],
    ...lost.length > 0 ? [`Entregas que citam um tópico que saiu da visão: ${names(lost, cap)}`] : [],
  ]
}

/** What a deliverable serves and why, under its line. */
export function servesLines(d: Pick<Deliverable, 'why'>, full: boolean): string[] {
  const { topics, reason } = readWhy(d.why)
  const why = full ? reason : cut(oneLine(reason), REASON_MAX)
  return [...topics.length > 0 ? [`    serve a ${topics.join(', ')}`] : [], ...why ? [`    motivo: ${why}`] : []]
}

/** One topic by its id, with the deliverables that serve it (`line` says each). */
export function topicText(doc: Pick<IssueDocument, 'summary' | 'description' | 'deliverables'>, id: string, line: (d: Deliverable) => string[]): string {
  const vision = readVision(doc.description)
  const topic = vision?.topics.find((t) => t.id === id)
  if (!topic) return `${id}: não existe na visão da issue ${issueNo(doc.summary.number)}; ${vision && vision.topics.length > 0 ? `ela tem ${vision.topics.map((t) => t.id).join(', ')}` : 'ela ainda não tem tópicos'}`
  const by = doc.deliverables.filter((d) => readWhy(d.why).topics.includes(id))
  return [...topicLines(topic, ''), ...by.length > 0 ? ['Entregas que servem a ele:', ...by.flatMap(line).map((l) => `  ${l}`)] : ['Ainda sem entregável.']].join('\n')
}
