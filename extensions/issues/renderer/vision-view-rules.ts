// What the screen shows of the issue's vision, as data and words: the topics with the deliverables that serve each one, the counts,
// what a deliverable says of the topics it serves, and the description without the block. No DOM, no clock. How the text is read and
// tied to the deliverables is vision-rules.ts; here it is only put in the order and the words of the screen.
import { coverVision, readVision, readWhy, withoutVision, type Vision } from '../vision-rules.ts'
import { isTopicId } from '../rules.ts'
import { outsideCount, topicCount, topicDeliveries, withoutDelivery } from '../words.ts'
import type { Deliverable, DeliverableState, PlanState } from '../schema.ts'

/** A topic as a deliverable names it. `n` is the number of its id: the topics after one that left keep theirs. */
export interface TopicRef { id: string; n: string; text: string }

/** A description as the screen reads it. */
export interface VisionRead {
  /** Undefined: no block, or one with nothing in it. */
  vision: Vision | undefined
  /** The description without the block: what the panel shows and the editor writes. */
  body: string
  topics: ReadonlyMap<string, TopicRef>
  /** The same while every topic is the same: when it moves, what the deliverables say of their topics may have moved. */
  key: string
}

const numberOf = (id: string): string => id.slice(1)

let last: { text: string; read: VisionRead } | undefined

/** Reads a description once: every row of a drawing asks for the same one. */
export function visionOf(description: string): VisionRead {
  if (last?.text === description) return last.read
  const found = readVision(description)
  const vision = found && (found.phrase || found.topics.length > 0 || found.rest) ? found : undefined
  const topics = new Map((vision?.topics ?? []).map((t): [string, TopicRef] => [t.id, { id: t.id, n: numberOf(t.id), text: t.text }]))
  const read: VisionRead = { vision, body: found ? withoutVision(description) : description, topics, key: JSON.stringify([...topics.values()]) }
  last = { text: description, read }
  return read
}

/** What a deliverable says of the vision: the topics it serves (none: it is outside them) and the rest of its `why`. */
export interface ServesView { topics: TopicRef[]; reason?: string }

/** Undefined when the vision has no topics: there is nothing to serve, and the `why` stays unsaid. */
export function servesOf(read: VisionRead, why: string | undefined): ServesView | undefined {
  if (read.topics.size === 0) return undefined
  const { topics, reason } = readWhy(why)
  // In the order of the vision, whatever order the `why` cites them in (the `why` itself stays as written).
  const cited = new Set(topics)
  return { topics: [...read.topics.values()].filter((t) => cited.has(t.id)), ...(reason ? { reason } : {}) }
}

/** The summary of the deliverables, with ", 1 fora da visão" when there are any. */
export function withOutside(summary: string, read: VisionRead, deliverables: readonly Deliverable[]): string {
  const n = coverVision(read.vision, deliverables).outside.length
  return n === 0 ? summary : [summary, outsideCount(n)].filter(Boolean).join(', ')
}

export type ShownState = DeliverableState | PlanState
export interface TopicDelivery { id: string; text: string; state: ShownState; word: string }
export interface TopicView extends TopicRef {
  /** "2 entregas", "sem entrega". */
  count: string
  served: boolean
  /** Its deliverables, only while the person has the topic open. */
  open?: TopicDelivery[]
}
export interface VisionView {
  phrase: string
  topics: TopicView[]
  rest: string
  /** "5 tópicos, 1 sem entrega"; '' without topics. */
  summary: string
}

/** `stateOf`: how the deliverables' own section says the state of one, so both say the same. */
export function visionView(vision: Vision, deliverables: readonly Deliverable[], opened: ReadonlySet<string>, stateOf: (d: Deliverable) => { state: ShownState; word: string }): VisionView {
  const cover = coverVision(vision, deliverables)
  const byId = new Map(deliverables.map((d) => [d.id, d]))
  const topics = vision.topics.map((t, i): TopicView => {
    const ids = cover.topics[i]!.deliverables
    return {
      id: t.id, n: numberOf(t.id), text: t.text, count: topicDeliveries(ids.length), served: ids.length > 0,
      ...(opened.has(t.id) ? { open: ids.map((id) => { const d = byId.get(id)!; return { id, text: d.text, ...stateOf(d) } }) } : {}),
    }
  })
  const bare = cover.uncovered.length
  const summary = topics.length === 0 ? '' : `${topicCount(topics.length)}${bare > 0 ? `, ${withoutDelivery(bare)}` : ''}`
  return { phrase: vision.phrase, topics, rest: vision.rest, summary }
}
