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
  /** Longer text behind `text` (the full command, the question's options, ...). */
  detail?: string
}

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
export type DirectLineParser = (line: string, ref: LineRef) => DirectEvent[]

/** One line, whitespace collapsed, at most `max` characters (an ellipsis when cut). */
export function oneLine(s: string, max = 140): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** The events of one transcript line, with ids `<base>` (a single event) or `<base>#n`. */
export function withIds(base: string, at: string | undefined, evs: Omit<DirectEvent, 'id' | 'at'>[]): DirectEvent[] {
  return evs.map((e, i) => {
    const out: DirectEvent = { id: evs.length === 1 ? base : `${base}#${i}`, kind: e.kind, text: e.text }
    if (at) out.at = at
    if (e.detail) out.detail = e.detail
    return out
  })
}

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
