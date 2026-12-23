// What the writing of the vision on the tab decides, as data and words: whether something changed, the text that goes to the daemon (read
// back before it goes, so a mark at the start of a field never becomes something else), the number a new topic will have, and the words of
// a vision somebody else changed meanwhile. No DOM, no clock. How the text reads is vision-rules.ts.
import { isTopicId, USER } from '../rules.ts'
import { readVision, readWhy, withoutVision, type Vision } from '../vision-rules.ts'
import { topicLabel } from '../words.ts'
import type { Deliverable } from '../schema.ts'

/** A topic being written; without an `id` it is new. */
export interface DraftTopic { id?: string | undefined; text: string }
export interface VisionDraft { phrase: string; topics: readonly DraftTopic[] }

const oneLine = (t: string): string => t.replace(/\s+/g, ' ').trim()
/** A topic keeps its lines (a list inside it), without what trails. */
const tidy = (t: string): string => t.split(/\r?\n/).map((l) => l.trimEnd()).join('\n').trim()

/** What the fields say: the phrase in one line, the topics with a text. */
export function cleanDraft(d: VisionDraft): VisionDraft {
  return { phrase: oneLine(d.phrase), topics: d.topics.map((t) => ({ ...(t.id === undefined ? {} : { id: t.id }), text: tidy(t.text) })).filter((t) => t.text !== '') }
}
export const draftOf = (v: Vision | undefined): VisionDraft => cleanDraft({ phrase: v?.phrase ?? '', topics: (v?.topics ?? []).map(({ id, text }) => ({ id, text })) })
export const isBlankDraft = (d: VisionDraft): boolean => d.phrase === '' && d.topics.length === 0

/** The same phrase and the same topics, in the same order. A topic written again is the same text without its old number. */
export function sameDraft(a: VisionDraft, b: VisionDraft): boolean {
  return a.phrase === b.phrase && a.topics.length === b.topics.length && a.topics.every((t, i) => t.id === b.topics[i]!.id && t.text === b.topics[i]!.text)
}

const lineOf = (t: DraftTopic): string => `- ${t.id === undefined ? '' : `${t.id}: `}${t.text.split('\n').map((l, i) => (i === 0 || l === '' ? l : `  ${l}`)).join('\n')}`
const textOf = (d: VisionDraft): string => [d.phrase, d.topics.map(lineOf).join('\n')].filter(Boolean).join('\n\n')

/** Would this be read as it was written? */
function readsBack(d: VisionDraft): boolean {
  const block = `## Visão\n\n${textOf(d)}`
  const read = readVision(block)
  return read !== undefined && withoutVision(block).trim() === '' && read.rest === '' && oneLine(read.phrase) === d.phrase && read.topics.length === d.topics.length
    && read.topics.every((t, i) => oneLine(t.text) === oneLine(d.topics[i]!.text) && (d.topics[i]!.id === undefined ? t.implicit : t.id === d.topics[i]!.id))
}

/** The text of `set` for a clean draft; or the field that would be read as something else: the phrase, or a topic by its place among `topics`. */
export function writeDraft(d: VisionDraft): { text: string } | { wrong: 'phrase' | number } {
  if (d.phrase !== '' && !readsBack({ phrase: d.phrase, topics: [] })) return { wrong: 'phrase' }
  const topic = d.topics.findIndex((t) => !readsBack({ phrase: '', topics: [t] }))
  if (topic >= 0) return { wrong: topic }
  return isBlankDraft(d) || readsBack(d) ? { text: textOf(d) } : { wrong: d.phrase === '' ? 0 : 'phrase' }
}

/** The number of each topic: its own, and for a new one the number it gets when saved (above every one the text and the deliverables name). */
export function topicNumbers(topics: readonly Pick<DraftTopic, 'id'>[], was: readonly { id: string }[], deliverables: readonly Pick<Deliverable, 'why'>[]): string[] {
  const named = [...topics.flatMap((t) => t.id ?? []), ...was.map((t) => t.id), ...deliverables.flatMap((d) => readWhy(d.why).topics)]
  let top = Math.max(0, ...named.filter(isTopicId).map((id) => Number(id.slice(1))))
  return topics.map((t) => (t.id === undefined ? String(++top) : t.id.slice(1)))
}

// ---- words -----------------------------------------------------------------------------------

/** What is asked of whom the vision belongs to: the person, or the agent the issue is for. */
export const wantLine = (to: string, name: string): string => `O que ${to === USER ? 'você' : name} quer ver quando isto estiver pronto?`

/** The example in an empty topic. */
export const topicHint = (to: string, name: string): string => `Uma coisa que ${to === USER ? 'você' : name} quer ver`

/** The request a draft is asked with: it goes to the conversation's box, and the person sends it. */
export const askDraftText = (to: string, name: string): string =>
  `Escreva um rascunho da visão desta issue, do que você já sabe dela: uma frase com o que ${to === USER ? 'eu quero' : `${name} quer`} ver quando estiver pronta, e os tópicos. Depois eu leio e mudo o que precisar.`

export interface Taker { by: string; byName: string }
/** What somebody did to the vision while the person wrote, and which text wins on save. No `who`: not known yet. Not the words of an answered question (`takenOf`). */
export function takenLine(was: VisionDraft, now: VisionDraft, who: Taker | 'nobody' | undefined): string {
  const did = isBlankDraft(now) ? 'tirou' : isBlankDraft(was) ? 'escreveu' : 'mudou'
  if (who === undefined) return `A visão foi ${isBlankDraft(now) ? 'tirada' : isBlankDraft(was) ? 'escrita' : 'mudada'} enquanto você escrevia. Se você salvar, vale a sua.`
  if (who !== 'nobody' && who.by === USER) return `Você ${did} a visão noutra guia. Se salvar aqui, vale esta.`
  return `${(who !== 'nobody' && who.byName) || 'Alguém'} ${did} a visão enquanto você escrevia. Se você salvar, vale a sua.`
}

/** The newest change of the vision in the activity: who did it. */
export const takerOf = (lines: readonly (Taker & { act: string; text: string })[]): Taker | undefined => lines.find((l) => l.act === 'describe' && /vis[ãa]o/i.test(l.text))

/** What becomes of a topic taken out, until it is saved. */
export function leavingLine(served: number): string {
  return ` sai quando você salvar.${served === 0 ? '' : served === 1 ? ' A entrega dele fica sem este tópico.' : ` As ${served} entregas dele ficam sem este tópico.`}`
}

/** A field whose start would be read as something else. `n`: the topic's number; undefined is the phrase. */
export const wrongLine = (n: string | undefined): string =>
  `${n === undefined ? 'A frase' : `O ${topicLabel(n).toLowerCase()}`} tem uma marca que a visão leria como outra coisa. Tire do texto marcas como "#", "- ", ">", "1." ou "v2:" e salve de novo. O seu texto continua aqui.`
