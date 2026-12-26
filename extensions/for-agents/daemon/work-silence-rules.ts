// Why a background command is quiet, told from what was seen of it. Pure: no disk, no timer, no hour of its own; the clock
// (work-silence.ts) looks and hands in what it saw. Every function returns a new value.
//
// - A silence is a stretch in which the output neither grew nor was rewritten. Growth starts everything over.
// - A look is what the processes that hold the output have spent. The first one of a silence is only the base; each later one is
//   compared with the one before it. A look that failed proves nothing: it is neither an advance nor the lack of one, and what
//   was already proved stays.
// - The words never go past the evidence: "stopped" says that nothing advanced, not that the command is stuck.
import type { FileHolders, HolderProcess } from '../../../src/daemon/ext-api.ts'
import { redactText } from '../../../src/core/faults-redact.ts'

/** Below this nobody is quiet; above it, only who is also past twice the longest gap it has already shown. */
export const QUIET_MS = 45_000
/** What a look must pass, for each `FLOOR_EVERY_MS` since the one before (at least one), to be an advance. */
export const FLOOR_EVERY_MS = 60_000
export const CPU_FLOOR_MS = 100
export const WRITES_FLOOR = 5
/** Comparisons in a row with no advance that make it `stopped`. */
export const STILL_LOOKS = 6

export type SilenceVerdict =
  /** The output shows signs of life. */
  | 'moving'
  /** No output, but its processes advanced between the last two looks. */
  | 'quiet-working'
  /** The last line is a request for input and nothing advanced. */
  | 'waiting-input'
  /** Nothing advanced in `STILL_LOOKS` comparisons in a row. */
  | 'stopped'
  /** Quiet, with too little seen to say more. */
  | 'gathering'
  /** Something could not be seen: `why`. */
  | 'unknown'

/** `unsupported`, `missing` and `failed` are those of `FileHolders`; `output`: the output is not to be read; `nobody` holds it. */
export type SilenceUnknown = 'unsupported' | 'missing' | 'failed' | 'output' | 'nobody'

export interface Silence {
  /** The output as last seen; absent until it is. `mtimeMs` is the file's, `signAt` when it last gave a sign. */
  readonly seen?: { readonly size: number; readonly mtimeMs: number; readonly signAt: number }
  readonly quietMs: number
  /** The longest time between two signs of the output, over the whole life of the command. */
  readonly longestGapMs: number
  /** The last look that answered. */
  readonly look?: { readonly at: number; readonly processes: readonly HolderProcess[] }
  /** Whether the last comparison was an advance; absent before the first. */
  readonly advanced?: boolean
  /** Comparisons in a row with no advance. */
  readonly still: number
  /** Failed looks in a row, and the reason of the last one while nothing answered after it. */
  readonly misses: number
  readonly why?: SilenceUnknown
  /** Spent since the first look of this silence. */
  readonly cpuMs: number
  readonly writes: number
  readonly prompt: boolean
  /** The edge of this silence was already told. */
  readonly told: boolean
}

export const FRESH: Silence = { quietMs: 0, longestGapMs: 0, still: 0, misses: 0, cpuMs: 0, writes: 0, prompt: false, told: false }

/** The output was measured. A size or an hour that changed is a sign of life. */
export function measured(s: Silence, size: number, mtimeMs: number, now: number): Silence {
  const { seen } = s
  if (seen && seen.size === size && seen.mtimeMs === mtimeMs) {
    const { why, ...rest } = s
    // Readable again: only the reason that came from the output goes.
    return { ...rest, ...(why && why !== 'output' ? { why } : {}), quietMs: Math.max(0, now - seen.signAt) }
  }
  // Windows may take a while to move the hour of a file kept open: one that grew under the same hour gave its sign now.
  const signAt = seen && mtimeMs <= seen.mtimeMs ? now : Math.min(mtimeMs, now)
  return {
    ...FRESH, seen: { size, mtimeMs, signAt }, quietMs: now - signAt,
    longestGapMs: seen ? Math.max(s.longestGapMs, signAt - seen.signAt) : 0,
  }
}

/** A look that says nothing. */
export const missed = (s: Silence, why: SilenceUnknown): Silence => ({ ...s, why, misses: s.misses + 1 })

/** Whether its silence is long enough, for this command, to look at its processes. */
export const isDue = (s: Silence): boolean => s.seen !== undefined && s.quietMs > QUIET_MS && s.quietMs > 2 * s.longestGapMs

/** Whether the next looks may be far apart: it is already proved still, or looking keeps failing. */
export const isSettled = (s: Silence): boolean => s.still >= STILL_LOOKS || s.misses >= STILL_LOOKS

const nameOf = (p: HolderProcess): string => `${p.pid} ${p.bornAt}`

/** The processes that hold the output were looked at, at `at`. */
export function looked(s: Silence, answer: FileHolders, at: number): Silence {
  if ('unread' in answer) return missed(s, answer.unread)
  // The console host that Windows hangs on a program is no work of the command: it neither counts nor changes the set.
  const processes = answer.processes.filter((p) => p.name.toLowerCase() !== 'conhost.exe')
  if (processes.length === 0) return missed(s, 'nobody')
  const { why: _why, ...rest } = s
  const next = { ...rest, misses: 0, look: { at, processes } }
  if (!s.look) return next
  // Process by process: who left takes its past spending along, and the sum of all would go down.
  const before = new Map(s.look.processes.map((p) => [nameOf(p), p]))
  let cpuMs = 0, writes = 0, same = processes.length === before.size
  for (const p of processes) {
    const old = before.get(nameOf(p))
    if (!old) same = false
    // One that is new here but older than the last look spent an unknown part before it.
    if (!old && Date.parse(p.bornAt) < s.look.at) continue
    cpuMs += Math.max(0, p.cpuMs - (old?.cpuMs ?? 0))
    writes += Math.max(0, p.writes - (old?.writes ?? 0))
  }
  // An idle process spends a little all the time: looks far apart must not add it up to an advance.
  const spans = Math.max(1, (at - s.look.at) / FLOOR_EVERY_MS)
  const advanced = !same || cpuMs > CPU_FLOOR_MS * spans || writes > WRITES_FLOOR * spans
  return {
    ...next, advanced, still: advanced ? 0 : s.still + 1, prompt: advanced ? false : s.prompt,
    cpuMs: s.cpuMs + cpuMs, writes: s.writes + writes,
  }
}

export function verdictOf(s: Silence): SilenceVerdict {
  if (s.why) return 'unknown'
  if (s.seen && s.quietMs <= QUIET_MS) return 'moving'
  if (s.still > 0 && s.prompt) return 'waiting-input'
  if (s.still >= STILL_LOOKS) return 'stopped'
  return s.advanced ? 'quiet-working' : 'gathering'
}

/** Whether there is something to tell that this silence did not tell yet. */
export function isEdge(s: Silence): boolean {
  const v = verdictOf(s)
  return !s.told && (v === 'stopped' || v === 'waiting-input')
}

const PROMPTS = [
  // At the end of the line, with at most a default after it ("(y/n) [n]: "): anything more is the answer already given.
  /(?:\(y\/n\)|\[y\/n\]|\(yes\/no\)|Continue\?|Overwrite\?)[\s:?>]*(?:(?:\[[^[\]]*\]|\([^()]*\))[\s:?>]*)?$/i,
  /\b(?:Do you|Would you|Shall I|Are you sure|Ready to)\b.*\? *$/i,
  /Press (?:any key|Enter)/i,
]

/** Whether the last line of the end of an output asks for something to be typed. Only the yes or no leaves here. */
export function looksLikePrompt(tail: string): boolean {
  const last = redactText(tail).trimEnd().split(/[\n\r]/).at(-1) ?? ''
  return PROMPTS.some((p) => p.test(last))
}
