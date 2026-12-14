// What the acts do with the vision: the text given as the whole vision becomes the block of the description, a new description
// keeps the block it did not bring, and a deliverable says the topics it serves at the start of its `why`. Pure, over
// vision-rules.ts, which owns how the text reads. A refusal throws and the description is as it was.
import { cut, IssueError, longText } from './rules.ts'
import { readVision, readWhy, swapDescription, swapVisionText, visionText, withoutVision, writeVision, writeWhy, type Vision, type VisionTopic } from './vision-rules.ts'

const bad = (why: string): IssueError => new IssueError('bad-arg', `${why}. Nada foi gravado.`)
const numberOf = (id: string): number => Number(id.slice(1))
/** The same text whatever its line ends, the blank ones after it and how many blank lines part it. */
export const same = (a: string, b: string): boolean => { const plain = (t: string): string => t.replace(/\r\n/g, '\n').replace(/\n(?:[ \t]*\n)+/g, '\n\n').trim(); return plain(a) === plain(b) }

/** Nothing of a vision is written: no block, or only its title. */
export const isBlankVision = (v: Vision | undefined): boolean => v === undefined || (v.phrase === '' && v.topics.length === 0 && v.rest === '')

/** The description apart from the vision, without the title the block needs to stand above it. */
export const bodyOf = (description: string): string => withoutVision(description).replace(/^\s*## Descrição[ \t]*(?:\r?\n|$)/, '').replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd()

// ---- writing the vision ----------------------------------------------------------------------

/** The ids of the topics given: the label written; without one, the id of the topic with the same text; else a new one, above every id in sight. */
function idsFor(given: readonly VisionTopic[], was: readonly VisionTopic[], used: readonly string[]): string[] {
  const taken = new Set(given.filter((t) => !t.implicit).map((t) => t.id))
  let top = Math.max(0, ...[...taken, ...was.map((t) => t.id), ...used].map(numberOf))
  return given.map((t) => {
    if (!t.implicit) return t.id
    const id = was.find((o) => o.text === t.text && !taken.has(o.id))?.id ?? `v${++top}`
    taken.add(id)
    return id
  })
}

/** New topics are written under numbers nobody uses and then get the id they were given, which `writeVision` alone would choose. */
const PLACEHOLDER = 'v900000'

/** `writeVision` with the id of every topic said, new ones included. `has`: the ids whose labels are already in `text`. */
function writeTopics(text: string, phrase: string, topics: readonly { id: string; text: string }[], has: ReadonlySet<string>): string {
  let out = writeVision(text, { phrase, topics: topics.map((t) => (has.has(t.id) ? t : { text: t.text })) }, [PLACEHOLDER])
  const written = readVision(out)?.topics ?? []
  topics.forEach((t, i) => {
    const temp = written[i]?.id
    if (!has.has(t.id) && temp !== undefined) out = out.replace(new RegExp(`^([ \\t]*[-*+][ \\t]+)${temp}:`, 'm'), `$1${t.id}:`)
  })
  const now = readVision(out)?.topics ?? []
  if (now.length !== topics.length || topics.some((t, i) => now[i]!.id !== t.id || now[i]!.text !== t.text)) throw bad(`vision: os tópicos não seriam lidos de volta como foram escritos (${topics.map((t) => t.id).join(', ')}); escreva cada um numa linha "- "`)
  return out
}

/** The text given as a vision, read: with its `## Visão` or without. */
function readGiven(raw: string): { block: string; given: Vision } {
  const text = raw.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd()
  const block = readVision(text) === undefined ? `## Visão\n\n${text}` : text
  const given = readVision(block)!
  if (withoutVision(block).trim() !== '') throw bad('vision: traz texto fora da visão, antes do título "## Visão" ou depois de outro título "#" ou "##"; mande só a visão e deixe o resto em description')
  if (isBlankVision(given)) throw bad('vision: traz só o título; escreva a frase e os tópicos em linhas "- ", ou mande "" para tirar a visão')
  return { block, given }
}

/**
 * The description with `raw` as its whole vision; "" takes the vision away. `used`: the topics the deliverables name, whose numbers
 * no new topic takes. `kept`: the paragraphs the old vision had besides the phrase and the topics stayed, for `raw` brought none.
 * The phrase is of whom asked: a text without one keeps it, unless it is the person who wrote it so (`own`).
 */
export function putVision(description: string, raw: string, used: readonly string[] = [], own = false): { description: string; kept: boolean } {
  if (raw.trim() === '') return { description: withoutVision(description), kept: false }
  const { block, given } = readGiven(raw)
  const was = readVision(description)
  const phrase = given.phrase || (own ? '' : was?.phrase ?? '')
  const ids = idsFor(given.topics, was?.topics ?? [], used)
  const topics = given.topics.map((t, i) => ({ id: ids[i]!, text: t.text }))
  if (was && given.rest === '') return { description: writeTopics(description, phrase, topics, new Set(was.topics.map((t) => t.id))), kept: was.rest !== '' }
  const alike = was !== undefined && was.phrase === phrase && same(was.rest, given.rest) && was.topics.length === topics.length && was.topics.every((t, i) => t.id === topics[i]!.id && t.text === topics[i]!.text)
  if (alike) return { description, kept: false }
  return { description: swapVisionText(description, writeTopics(block, phrase, topics, new Set(given.topics.filter((t) => !t.implicit).map((t) => t.id)))), kept: false }
}

/** Swaps the description; without a vision in it the old one stays, and the same words under it change nothing. */
const swapBody = (before: string, next: string): string =>
  (visionText(before) !== undefined && visionText(next) === undefined && same(bodyOf(before), bodyOf(next)) ? before : swapDescription(before, next))

/** The description an issue is born with. Topics without a label are numbered from v1: the deliverables that come along already name them so. */
export function bornDescription(description: string | undefined, vision: string | undefined): string {
  const text = description ?? ''
  return vision === undefined || vision.trim() === '' ? text : putVision(withoutVision(text), vision).description
}

/** Does a vision that takes the place of `was` come without its phrase? A blank one is no vision. */
const lacksPhrase = (was: Vision | undefined, given: Vision | undefined): boolean => Boolean(was?.phrase) && given?.phrase === '' && !isBlankVision(given)

type Serving = readonly { id: string; why?: string | undefined }[]

/** What `set` does to the description. `words`: what the activity says of it, absent when nothing changed. `notes`: what who asked must know. */
export interface BodyChange { description: string; words?: string; notes: string[] }

/** `own`: the person herself asks; a vision she gives without the phrase has none, while an agent's most likely forgot it. */
export function changeBody(before: string, a: { description?: string; vision?: string; why?: string }, deliverables: Serving, own = false): BodyChange {
  const notes: string[] = []
  const used = deliverables.flatMap((d) => readWhy(d.why).topics)
  const was = readVision(before)
  let phraseKept = false
  let after = before
  // A description that brings only the title `## Visão` brings no vision: it is a description without the block.
  const description = a.description !== undefined && isBlankVision(readVision(a.description)) ? withoutVision(a.description) : a.description
  if (description !== undefined) {
    // With both, the vision given is the one that counts: a block in the description is left out.
    after = swapBody(before, a.vision === undefined ? description : withoutVision(description))
    if (a.vision === undefined && visionText(before) !== undefined && visionText(description) === undefined) notes.push('A visão foi mantida, porque a descrição nova veio sem ela; para mudá-la use `vision`.')
  }
  if (a.vision === undefined && lacksPhrase(was, readVision(after))) { after = writeVision(after, { phrase: was!.phrase }); phraseKept = true }
  let kept = false
  if (a.vision !== undefined) ({ description: after, kept } = a.description !== undefined && a.vision.trim() === '' ? { description: withoutVision(a.description), kept } : putVision(after, a.vision, used, own))

  if (!own && a.vision !== undefined && a.vision.trim() !== '' && lacksPhrase(was, readGiven(a.vision).given)) phraseKept = true
  if (phraseKept) notes.push('A frase da visão foi mantida, porque o texto veio sem ela; para tirá-la, tire a visão com `vision: ""` e escreva-a de novo sem a frase.')

  const moved = !same(visionText(before) ?? '', visionText(after) ?? '')
  const why = longText(a.why, 'why')
  if (why !== undefined && a.vision === undefined && !moved) throw bad('set: why é o motivo de a visão mudar; mande-o com vision, ou com uma description que mude a visão')
  if (after === before) return { description: before, notes }
  const bodyMoved = a.description !== undefined && !same(bodyOf(before), bodyOf(after))
  const now = readVision(after)
  if (moved) notes.push(...movedNotes(was, now, deliverables, kept))
  const did = now === undefined ? (bodyMoved ? 'tirou a visão e mudou a descrição' : 'tirou a visão') : bodyMoved ? 'mudou a visão e a descrição' : 'mudou a visão'
  const words = !moved ? 'mudou a descrição' : `${did}${why ? `: ${why}` : ''}`
  return { description: after, words, notes }
}

/** What a change of the vision leaves: its topics, what went out and which deliverables served it. */
function movedNotes(was: Vision | undefined, now: Vision | undefined, deliverables: Serving, kept: boolean): string[] {
  const live = new Set(now?.topics.map((t) => t.id))
  const gone = (was?.topics ?? []).filter((t) => !live.has(t.id)).map(({ id }) => {
    const by = deliverables.filter((d) => readWhy(d.why).topics.includes(id)).map((d) => d.id)
    return `${id}${by.length > 0 ? ` (${by.join(', ')} ${by.length === 1 ? 'servia' : 'serviam'} a ele)` : ''}`
  })
  return [
    ...now === undefined ? ['A issue ficou sem visão.'] : live.size > 0 ? [`Tópicos da visão: ${[...live].join(', ')}.`] : [],
    ...gone.length > 0 ? [`Saíram da visão: ${gone.join(', ')}.`] : [],
    ...kept ? ['Os outros parágrafos da visão ficaram como estavam, porque o texto novo não trouxe nenhum.'] : [],
  ]
}

// ---- the topics of a deliverable -------------------------------------------------------------

/** Refuses a topic the vision of `description` does not have, saying which there are. */
export function wantTopics(description: string, topics: readonly string[] | undefined): void {
  if (topics === undefined || topics.length === 0) return
  const have = new Set(readVision(description)?.topics.map((t) => t.id))
  const missing = [...new Set(topics)].filter((id) => !have.has(id))
  if (missing.length === 0) return
  throw bad(have.size === 0
    ? `topics: a visão desta issue ainda não tem tópicos, e veio ${missing.join(', ')}; escreva-a com \`set\` e \`vision\`, ou deixe topics de fora`
    : `topics: a visão desta issue não tem ${missing.join(', ')}; ela tem ${[...have].join(', ')}`)
}

/**
 * The `why` of a deliverable after an act. `topics` replaces the topics and keeps the reason; a `why` that names no topic keeps the
 * ones it had; one that names them counts as it came.
 */
export function linkWhy(was: string | undefined, a: { topics?: readonly string[]; why?: string }): string | undefined {
  if (a.topics === undefined && a.why === undefined) return was
  const old = readWhy(was)
  const given = a.why === undefined ? old : readWhy(a.why)
  if (a.topics !== undefined) return writeWhy({ topics: [...new Set(a.topics)], reason: given.reason }) || undefined
  return given.topics.length > 0 || old.topics.length === 0 ? a.why : writeWhy({ topics: old.topics, reason: given.reason })
}

/** What changed in the `why` of a deliverable, in the words of the activity. */
export function whyEdits(was: string | undefined, now: string | undefined, name: string): string[] {
  const [a, b] = [readWhy(was), readWhy(now)]
  return [
    ...a.topics.join() === b.topics.join() ? [] : [b.topics.length > 0 ? `ligou ${name} a ${b.topics.join(', ')} da visão` : `tirou ${name} dos tópicos da visão`],
    ...a.reason === b.reason ? [] : [`${b.reason ? 'mudou' : 'tirou'} o porquê de ${name}`],
  ]
}
