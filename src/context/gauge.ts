// The one ruler of a slot's context (proposta.md §2 and §4): `ContextGauge`, the same shape on every door (tool, protocol,
// CLI, dashboard), and one pure function per engine that turns what its reader saw into it. Pure: no node:fs. It runs in the
// executor's `context` worker (src/exec/ops-context.ts); the tetherd loop only receives the result and may import the types.
//
// The reference is `usedPercent = usedTokens / windowTokens * 100`: tokens the conversation takes in the window on the last
// request (input + cache read + cache created) over the whole window, no baseline, no reserve. The engine's own number goes
// apart, untranslated, in `engineReported`.
import type { LiveSummary } from './live.ts'

/** Engines the context service reads in this build. M1: Claude only; codex, soul and hands come in M4. */
export const CONTEXT_ENGINES = ['claude'] as const
export type ContextEngine = (typeof CONTEXT_ENGINES)[number]
export const isContextEngine = (kind: string): kind is ContextEngine => (CONTEXT_ENGINES as readonly string[]).includes(kind)

/** `live`: pushed during this answer; `last-response`: the model's last answer (mid-turn too); `last-turn`: the end of the previous turn; `unknown`: no data yet. */
export type ContextFreshness = 'live' | 'last-response' | 'last-turn' | 'unknown'
export type ContextSource = 'statusline' | 'rollout' | 'events:context-state' | 'events:context'

export interface ContextCompactions {
  count: number
  lastAt?: string
  lastPreTokens?: number
  lastPostTokens?: number
  /** Counted since this run of the engine started (soul), not over the whole session. */
  sinceStart?: boolean
}

export interface ContextGauge {
  slotId: string
  engine: string
  model?: string
  usedTokens?: number
  windowTokens?: number
  /** The reference: usedTokens / windowTokens * 100, one decimal. Present only when both are known. */
  usedPercent?: number
  leftPercent?: number
  autoCompact?: { enabled: boolean; thresholdTokens?: number; thresholdPercent?: number; untilPercent?: number }
  level?: 'normal' | 'warning' | 'error'
  compactions?: ContextCompactions
  compacting?: boolean
  pendingCompact?: boolean
  /** The engine's own numbers, as it shows them. */
  engineReported?: { usedPercent?: number; leftPercent?: number }
  /** The ruler and the engine's number differ by more than DISCREPANCY_POINTS. */
  discrepancy?: boolean
  sessionId?: string
  /** When the engine produced the data (ISO). Absent while `freshness` is `unknown`. */
  measuredAt?: string
  /** When the service last read the files (ISO). Absent before the first read. */
  readAt?: string
  freshness: ContextFreshness
  source: ContextSource
  /** The service's counter: rises at every change of this entry (0 = never published). */
  rev: number
}

export const DISCREPANCY_POINTS = 5

const round1 = (n: number): number => Math.round(n * 10) / 10
const pos = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)

/** The ruler: used and left percent of the whole window, one decimal; undefined when either side is unknown. */
export function ruler(usedTokens: number | undefined, windowTokens: number | undefined): { usedPercent: number; leftPercent: number } | undefined {
  if (usedTokens === undefined || !windowTokens) return undefined
  const usedPercent = round1((usedTokens / windowTokens) * 100)
  return { usedPercent, leftPercent: round1(100 - usedPercent) }
}

/**
 * Claude: the statusline summary (<home>/context/<slotId>.json) plus the compactions found in the transcript. `usedTokens`
 * comes from `current_usage`; when it is absent or zero, from `used_percentage` of the window (the engine's own figure).
 * No auto-compact threshold (P4: no trustworthy source). `summary` undefined = nothing written yet: an `unknown` gauge.
 */
export function claudeGauge(slotId: string, summary: LiveSummary | undefined, compactions: ContextCompactions | undefined, fallbackModel = ''): ContextGauge {
  if (!summary) return { slotId, engine: 'claude', freshness: 'unknown', source: 'statusline', rev: 0, ...(compactions?.count ? { compactions } : {}) }
  const cw = summary.context_window
  const u = cw?.current_usage
  const fromUsage = u ? (pos(u.input_tokens) ?? 0) + (pos(u.cache_creation_input_tokens) ?? 0) + (pos(u.cache_read_input_tokens) ?? 0) : undefined
  const windowTokens = pos(cw?.context_window_size) || undefined
  const enginePct = pos(cw?.used_percentage)
  const engineLeft = pos(cw?.remaining_percentage)
  const usedTokens = fromUsage !== undefined && fromUsage > 0
    ? fromUsage
    : windowTokens !== undefined && enginePct !== undefined ? Math.round((windowTokens * enginePct) / 100) : undefined
  const r = ruler(usedTokens, windowTokens)
  const at = summary.at && Number.isFinite(Date.parse(summary.at)) ? new Date(summary.at).toISOString() : undefined
  const model = summary.model?.id || fallbackModel || undefined
  const g: ContextGauge = { slotId, engine: 'claude', freshness: at || r ? 'last-response' : 'unknown', source: 'statusline', rev: 0 }
  if (model) g.model = model
  if (usedTokens !== undefined) g.usedTokens = usedTokens
  if (windowTokens !== undefined) g.windowTokens = windowTokens
  if (r) { g.usedPercent = r.usedPercent; g.leftPercent = r.leftPercent }
  if (enginePct !== undefined || engineLeft !== undefined) {
    g.engineReported = {}
    if (enginePct !== undefined) g.engineReported.usedPercent = enginePct
    if (engineLeft !== undefined) g.engineReported.leftPercent = engineLeft
    if (r && enginePct !== undefined && Math.abs(enginePct - r.usedPercent) > DISCREPANCY_POINTS) g.discrepancy = true
  }
  if (compactions && compactions.count > 0) g.compactions = compactions
  if (summary.session_id) g.sessionId = summary.session_id
  if (at) g.measuredAt = at
  return g
}

/**
 * What one engine's read carries from slice to slice and from event to event, kept by the service in memory (a few hundred
 * bytes per slot) and sent back with the next `contextRead`: the worker keeps no state, a respawned worker loses nothing.
 */
export interface ContextCursor {
  engine: string
  /** The file being followed (Claude: the transcript named by the statusline summary). */
  path?: string
  /** Bytes of `path` consumed, always at a line boundary. */
  offset: number
  /** Inside a line longer than a whole slice: skip to its end (it is never a compaction marker). */
  skipping?: boolean
  compactions: ContextCompactions
  /** A compaction was seen and the first usage after it (its post tokens) not yet. */
  awaitingPost?: boolean
  /** The last model seen in the transcript (fallback when the summary has none). */
  model?: string
}

export interface ContextReadReply {
  /** The gauge as of this slice; the service publishes it only when `done`. */
  gauge: ContextGauge
  cursor: ContextCursor
  /** false: the file has more past `budgetBytes`; the service re-queues the slot at the tail. */
  done: boolean
  /** Bytes read from disk by this call (summary included). */
  bytes: number
}
