// What changed in a vision since its owner last saw it, as data and words: the block kept in the mark against the one there is now, topic
// by topic by their ids. No DOM, no clock. How the text reads is vision-rules.ts; the mark itself is vision-change.ts, on the daemon's side.
import { isBlankVision, same } from '../vision-acts.ts'
import { readVision, type Vision } from '../vision-rules.ts'

/** What a topic there now says of before: it is new, or the text it had. */
export type TopicWas = { isNew: true } | { was: string }

export interface VisionDiff {
  /** The phrase as it was, when it is another one now; absent too when there was none. */
  phrase?: string
  /** Only the topics that changed, by id. */
  topics: ReadonlyMap<string, TopicWas>
  /** The topics that left, in the order they had. */
  gone: readonly { id: string; text: string }[]
  /** What is only told, each in one line: the order, the rest of the text, a phrase where there was none. */
  told: readonly string[]
}

const BLANK: Vision = { phrase: '', topics: [], rest: '' }

/** `before`: the block of the mark. `now`: undefined when there is no vision. */
export function visionDiff(before: string, now: Vision | undefined): VisionDiff {
  const was = readVision(before) ?? BLANK
  const is = now ?? BLANK
  const old = new Map(was.topics.map((t) => [t.id, t.text]))
  const ids = new Set(is.topics.map((t) => t.id))
  const topics = new Map<string, TopicWas>()
  for (const t of is.topics) {
    const text = old.get(t.id)
    if (text === undefined) topics.set(t.id, { isNew: true })
    else if (!same(text, t.text)) topics.set(t.id, { was: text })
  }
  const order = (list: readonly { id: string }[], has: { has(id: string): boolean }): string => list.filter((t) => has.has(t.id)).map((t) => t.id).join()
  const told: string[] = []
  if (was.phrase === '' && is.phrase !== '') told.push('A frase é nova.')
  if (order(was.topics, ids) !== order(is.topics, old)) told.push('A ordem dos tópicos mudou.')
  if (!same(was.rest, is.rest)) told.push(is.rest === '' ? 'O resto do texto saiu.' : was.rest === '' ? 'O resto do texto é novo.' : 'O resto do texto mudou.')
  return {
    ...(was.phrase !== '' && was.phrase !== is.phrase ? { phrase: was.phrase } : {}),
    topics, gone: was.topics.filter((t) => !ids.has(t.id)).map(({ id, text }) => ({ id, text })), told,
  }
}

/** What was done to the vision, after the name of who did it. */
export const didLine = (now: Vision | undefined): string => (isBlankVision(now) ? 'tirou a visão' : 'mudou a visão')
