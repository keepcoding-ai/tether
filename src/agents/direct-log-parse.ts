// Types of the Direto events and the small helpers the per-engine parsers share (kept apart so parsers and reader do not
// import each other).

export type DirectKind = 'me' | 'agent' | 'activity' | 'ask'

export interface DirectEvent {
  /** Stable: derived from the transcript (the line's own id, else its byte offset), with `#n` for the n-th event of a line. */
  id: string
  kind: DirectKind
  text: string
  /** ISO time of the line, when the transcript has one. */
  at?: string
  /** Longer text behind `text` (the full command, the question's options, ...). An activity's is cut at DETAIL_MAX. */
  detail?: string
  /**
   * A boundary of the agent's turn, when the transcript says it. `start`: this event reached an agent that was idle and put
   * it to work (what the person sent, a message from a channel, a task's notice). `end`: the turn is over with this event
   * (the agent's final answer, an interruption). Absent on everything in between, and on engines or versions that do not
   * mark it: the newest event that carries `turn` says whether the conversation rests ("end") or the agent works ("start").
   */
  turn?: 'start' | 'end'
}

/**
 * What a line parser gives: an event, plus `join` when the engine wrote ONE message of the agent over several lines (the
 * message's id in the engine). The reader folds neighbouring `agent` events of the same `join` into one event, under the id
 * of the first, and never lets `join` out (joinEvents).
 */
export type ParsedEvent = DirectEvent & { join?: string }

/** A parser's event before its id and time (withIds puts them). */
export type EventDraft = Omit<ParsedEvent, 'id' | 'at'>

/** The longest `detail` an activity carries (a whole patch, a command's whole output stay in the transcript, not in the chat). */
export const DETAIL_MAX = 4000

export interface DirectPage {
  /** Chronological within the page. */
  events: DirectEvent[]
  /** Pass back to get the next OLDER page; null when the page reached the start of the file. */
  cursor: string | null
  /** True when the engine has no parser: nothing could be read. */
  degraded: boolean
}

/** Where a line sits in the file, for ids derived from position. */
export interface LineRef { offset: number }

/** One transcript line -> its events (empty when the line is noise, unknown or malformed). Never throws. */
export type DirectLineParser = (line: string, ref: LineRef) => ParsedEvent[]

/** One line, whitespace collapsed, at most `max` characters (an ellipsis when cut). */
export function oneLine(s: string, max = 140): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** The events of one transcript line, with ids `<base>` (a single event) or `<base>#n`. */
export function withIds(base: string, at: string | undefined, evs: EventDraft[]): ParsedEvent[] {
  return evs.map((e, i) => {
    const out: ParsedEvent = { id: evs.length === 1 ? base : `${base}#${i}`, kind: e.kind, text: e.text }
    if (at) out.at = at
    if (e.detail) out.detail = e.kind === 'activity' && e.detail.length > DETAIL_MAX ? `${e.detail.slice(0, DETAIL_MAX - 1)}…` : e.detail
    if (e.turn) out.turn = e.turn
    if (e.join) out.join = e.join
    return out
  })
}

/** Whether `next` goes on the message `prev` began: two neighbouring pieces of one message of the agent. */
export const continues = (prev: ParsedEvent | undefined, next: ParsedEvent | undefined): boolean =>
  prev !== undefined && next !== undefined && prev.kind === 'agent' && next.kind === 'agent' && prev.join !== undefined && prev.join === next.join

/** `piece` added to the end of `head` (the same message): the head's id and time, the texts as paragraphs, the later turn mark. */
export function joined(head: ParsedEvent, piece: ParsedEvent): ParsedEvent {
  const out: ParsedEvent = { ...head, text: `${head.text}\n\n${piece.text}` }
  if (piece.turn) out.turn = piece.turn
  return out
}

/** Chronological events with the pieces of one message folded into one event (`join` kept: the last one may still grow). */
export function foldEvents(events: ParsedEvent[]): ParsedEvent[] {
  const out: ParsedEvent[] = []
  for (const e of events) {
    const last = out[out.length - 1]
    if (continues(last, e)) out[out.length - 1] = joined(last!, e)
    else out.push(e)
  }
  return out
}

/** Chronological events as the chat shows them: folded, `join` taken out. */
export function joinEvents(events: ParsedEvent[]): DirectEvent[] {
  return foldEvents(events).map(({ join: _join, ...e }) => e)
}

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
