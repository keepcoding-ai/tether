// The one ruler of a slot's context (proposta.md §2 and §4): `ContextGauge`, the same shape on every door (tool, protocol,
// CLI, dashboard), and one pure function per engine that turns what its reader saw into it. Pure: no node:fs. It runs in the
// executor's `context` worker (src/exec/ops-context.ts); the tetherd loop only receives the result and may import the types.
//
// The reference is `usedPercent = usedTokens / windowTokens * 100`: tokens the conversation takes in the window on the last
// request (input + cache read + cache created) over the whole window, no baseline, no reserve. The engine's own number goes
// apart, untranslated, in `engineReported`.
import type { LiveSummary } from './live.ts'

/** Engines the context service reads in this build (M1: Claude; M4: codex, soul and hands). */
export const CONTEXT_ENGINES = ['claude', 'codex', 'soul', 'hands'] as const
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

// ---------- codex ----------

/** Tokens Codex treats as always present; its footer takes them off both sides (codex-rs protocol.rs, percent_of_context_window_remaining). */
export const CODEX_BASELINE_TOKENS = 12_000

/** The percent left as the Codex footer shows it (integer), so the difference with the ruler can be explained. */
export function codexLeftPercent(usedTokens: number, windowTokens: number): number {
  if (windowTokens <= CODEX_BASELINE_TOKENS) return 0
  const effective = windowTokens - CODEX_BASELINE_TOKENS
  const used = Math.max(0, usedTokens - CODEX_BASELINE_TOKENS)
  return Math.round(Math.min(100, Math.max(0, (Math.max(0, effective - used) / effective) * 100)))
}

/** What the rollout told of the window on its last `token_count` (and `task_started`). */
export interface CodexUsageSnap {
  /** last_token_usage.total_tokens: what occupies the window now. */
  usedTokens?: number
  /** model_context_window. */
  windowTokens?: number
  /** ISO time of the last usage line. */
  at?: string
}

/**
 * Codex: the last usage of the session's rollout. `usedTokens` is the raw total of the last request (no baseline);
 * `engineReported.leftPercent` is the footer's figure. No auto-compact threshold (it lives in config.toml and in the model's
 * defaults, not in the rollout). `compactions` counts the rollout's `compacted` items over the whole session.
 */
export function codexGauge(slotId: string, usage: CodexUsageSnap | undefined, compactions: ContextCompactions | undefined, model: string | undefined, sessionId: string | undefined): ContextGauge {
  const g: ContextGauge = { slotId, engine: 'codex', freshness: 'unknown', source: 'rollout', rev: 0 }
  if (model) g.model = model
  if (sessionId) g.sessionId = sessionId
  if (compactions && compactions.count > 0) g.compactions = compactions
  if (!usage || (usage.usedTokens === undefined && !usage.at)) return g
  const usedTokens = pos(usage.usedTokens)
  const windowTokens = pos(usage.windowTokens) || undefined
  const r = ruler(usedTokens, windowTokens)
  g.freshness = 'last-response'
  if (usedTokens !== undefined) g.usedTokens = usedTokens
  if (windowTokens !== undefined) g.windowTokens = windowTokens
  if (r) {
    g.usedPercent = r.usedPercent
    g.leftPercent = r.leftPercent
    const left = codexLeftPercent(usedTokens!, windowTokens!)
    g.engineReported = { leftPercent: left }
    if (Math.abs(100 - left - r.usedPercent) > DISCREPANCY_POINTS) g.discrepancy = true
  }
  if (usage.at) g.measuredAt = usage.at
  return g
}

// ---------- soul and hands ----------

/** The last `kind:"context-state"` line of the session (soul-cli M3), reduced. The token fields are absent from old servers. */
export interface SoulStateSnap {
  ts?: string
  sessionId?: string
  usedTokens?: number
  windowTokens?: number
  percentLeft?: number
  level?: 'normal' | 'warning' | 'error'
  autoCompact?: boolean
  bufferTokens?: number
  compacting?: boolean
  compactions?: ContextCompactions
}

/** The last `kind:"context"` line of the session (end of turn, open, after /compact), reduced to the few numbers the gauge uses. */
export interface SoulTurnSnap {
  ts?: string
  sessionId?: string
  model?: string
  totalTokens?: number
  maxTokens?: number
  /** Used percent, as the engine reports it. */
  percentage?: number
  autoCompactThreshold?: number
  /** Credits the session spent, as the engine reports them. */
  credits?: number
}

function autoCompactOf(enabled: boolean, thresholdTokens: number | undefined, windowTokens: number | undefined, usedPercent: number | undefined): NonNullable<ContextGauge['autoCompact']> {
  const a: NonNullable<ContextGauge['autoCompact']> = { enabled }
  if (thresholdTokens !== undefined && thresholdTokens > 0) {
    a.thresholdTokens = thresholdTokens
    if (windowTokens) {
      a.thresholdPercent = round1((thresholdTokens / windowTokens) * 100)
      if (usedPercent !== undefined) a.untilPercent = Math.max(0, round1(a.thresholdPercent - usedPercent))
    }
  }
  return a
}

/**
 * soul and hands (one shape, two engines): the last `context-state` of the session when there is one (`live`), else the last
 * `context` (`last-turn`). Without tokens in the state (old server), the window comes from the last `context` and the used
 * tokens from the engine's percent left, as Claude falls back on its own figure. `untilPercent` = threshold - used, in points.
 */
export function soulGauge(slotId: string, engine: string, state: SoulStateSnap | undefined, turn: SoulTurnSnap | undefined): ContextGauge {
  const g: ContextGauge = { slotId, engine, freshness: 'unknown', source: 'events:context-state', rev: 0 }
  if (turn?.model) g.model = turn.model
  if (state) {
    const windowTokens = pos(state.windowTokens) || pos(turn?.maxTokens) || undefined
    const left = pos(state.percentLeft)
    const usedTokens = pos(state.usedTokens) ?? (windowTokens !== undefined && left !== undefined ? Math.round((windowTokens * (100 - left)) / 100) : undefined)
    const r = ruler(usedTokens, windowTokens)
    g.freshness = 'live'
    if (usedTokens !== undefined) g.usedTokens = usedTokens
    if (windowTokens !== undefined) g.windowTokens = windowTokens
    if (r) { g.usedPercent = r.usedPercent; g.leftPercent = r.leftPercent }
    if (left !== undefined) {
      g.engineReported = { leftPercent: left }
      if (r && Math.abs(100 - left - r.usedPercent) > DISCREPANCY_POINTS) g.discrepancy = true
    }
    if (state.autoCompact !== undefined) {
      const buffer = pos(state.bufferTokens)
      const threshold = windowTokens !== undefined && buffer !== undefined && buffer < windowTokens ? windowTokens - buffer : undefined
      g.autoCompact = autoCompactOf(state.autoCompact, threshold, windowTokens, r?.usedPercent)
    }
    if (state.level) g.level = state.level
    if (state.compactions) g.compactions = state.compactions
    if (state.compacting) g.compacting = true
    if (state.sessionId) g.sessionId = state.sessionId
    if (state.ts) g.measuredAt = state.ts
    return g
  }
  if (!turn) return g
  g.source = 'events:context'
  g.freshness = 'last-turn'
  const windowTokens = pos(turn.maxTokens) || undefined
  const usedTokens = pos(turn.totalTokens)
  const r = ruler(usedTokens, windowTokens)
  if (usedTokens !== undefined) g.usedTokens = usedTokens
  if (windowTokens !== undefined) g.windowTokens = windowTokens
  if (r) { g.usedPercent = r.usedPercent; g.leftPercent = r.leftPercent }
  const pct = pos(turn.percentage)
  if (pct !== undefined) {
    g.engineReported = { usedPercent: pct }
    if (r && Math.abs(pct - r.usedPercent) > DISCREPANCY_POINTS) g.discrepancy = true
  }
  if (turn.autoCompactThreshold !== undefined) g.autoCompact = autoCompactOf(true, turn.autoCompactThreshold, windowTokens, r?.usedPercent)
  if (turn.sessionId) g.sessionId = turn.sessionId
  if (turn.ts) g.measuredAt = turn.ts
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
  /** codex, soul, hands: the session whose lines count (the last `start` of the slot's events file). */
  sessionId?: string
  /** codex: bytes of the slot's events file consumed looking for `start` lines (`offset` follows the rollout). */
  eventsOffset?: number
  /** codex: the last usage of the rollout. */
  usage?: CodexUsageSnap
  /** soul/hands: the last `context-state` and `context` of the session. */
  state?: SoulStateSnap
  turn?: SoulTurnSnap
  /** soul/hands: where the last `context` line of the session sits in the events file, for its composition (contextComposition). */
  turnLine?: { offset: number; length: number }
  /** codex: the reasoning effort of the session's last settings. */
  effort?: string
}

/**
 * What only the "Contexto" pad shows beside the gauge, never in the tool's answer: the engine's own labels and spend. Claude:
 * from the statusline summary; codex: the effort of the rollout; soul/hands: the credits of the last `context` line.
 */
export interface ContextExtras {
  /** The engine's display name of the model (Claude), when it differs from the id. */
  modelName?: string
  effort?: string
  costUsd?: number
  credits?: number
  exceeds200k?: boolean
}

export interface ContextReadReply {
  /** The gauge as of this slice; the service publishes it only when `done`. */
  gauge: ContextGauge
  cursor: ContextCursor
  /** false: the file has more past `budgetBytes`; the service re-queues the slot at the tail. */
  done: boolean
  /** Bytes read from disk by this call (summary included). */
  bytes: number
  /** The pad's extras as of this slice (published with the gauge). */
  extras?: ContextExtras
}
