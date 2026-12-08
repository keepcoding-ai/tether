// One "Contexto" board, one data provider per agent kind, for what stays in Electron main (proposta.md P10): where the slot's
// session usage lives (a transcript/rollout path), the incremental reader behind the curve, and the folder's fixed-weight
// inventory. The header and the measured composition are not translated here any more: they come from tetherd's context
// service (extensions/context/daemon.ts), the same gauge the tool answers. The service owns the pools (readers, inventories)
// and the wire format; providers hold only small caches keyed by slot or session (bounded, re-validated by a stat).
import { readFileSync, statSync } from 'node:fs'
import { readLiveSummary, TranscriptUsageReader, type UsageTotals, type UsageTurn } from '../../src/context/live.ts'
import { readInventory, type Inventory } from '../../src/context/inventory.ts'
import { codexHome, CodexRolloutReader, findCodexRollout, readCodexInventory } from '../../src/context/codex.ts'
import { slotEventsPath } from '../../src/core/paths.ts'
import { parseEvents } from '../../src/core/store-model.ts'
import { SoulEventsReader } from '../../src/context/soul.ts'
import { HandsEventsReader } from '../../src/context/hands.ts'

export interface ReaderLike {
  poll(): number
  turns(): readonly UsageTurn[]
  last(): UsageTurn | undefined
  totals(): UsageTotals
}

/** What one snapshot needs from a provider about a slot's current session. */
export interface SessionHandle {
  /** The usage file to read incrementally; undefined before the session wrote one. */
  path: string | undefined
}

export interface ContextProvider {
  /** The board offers "Medir" (Claude's /context); other kinds hide it. */
  readonly canMeasure: boolean
  session(slotId: string): SessionHandle
  makeReader(path: string): ReaderLike
  readInventory(cwd: string): Promise<Inventory>
}

// ---------- claude ----------

export interface ClaudeProviderDeps {
  home: string
  readInventory?: (cwd: string) => Promise<Inventory>
  makeReader?: (path: string) => ReaderLike
}

export function claudeProvider(deps: ClaudeProviderDeps): ContextProvider {
  return {
    canMeasure: true,
    session(slotId) {
      return { path: readLiveSummary(deps.home, slotId)?.transcript_path }
    },
    makeReader: deps.makeReader ?? (p => new TranscriptUsageReader(p)),
    readInventory: deps.readInventory ?? (c => readInventory(c)),
  }
}

// ---------- codex ----------

export interface CodexProviderDeps {
  /** tether's home (slot events live in <home>/slots). */
  home: string
  codexHome?: string
  /** The slot's current session id; default: the last `start` event in the slot's events file. */
  sessionOf?: (slotId: string) => string | undefined
  readInventory?: (cwd: string) => Promise<Inventory>
  now?: () => number
}

/** A rollout not found yet is looked up again after this long (the file appears with the first turn). */
const MISS_RETRY_MS = 5_000
const MAX_CACHED = 64

const cap = <K, V>(m: Map<K, V>): void => { while (m.size > MAX_CACHED) m.delete(m.keys().next().value as K) }

export function codexProvider(deps: CodexProviderDeps): ContextProvider {
  const ch = deps.codexHome ?? codexHome()
  const now = deps.now ?? Date.now
  const bindings = new Map<string, { size: number; mtimeMs: number; sessionId: string | undefined }>()
  const rollouts = new Map<string, { path: string | undefined; at: number }>()

  const sessionFromEvents = (slotId: string): string | undefined => {
    if (!/^[\w-]+$/.test(slotId)) return undefined
    const p = slotEventsPath(deps.home, slotId)
    let st
    try { st = statSync(p) } catch { return undefined }
    const hit = bindings.get(slotId)
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.sessionId
    let sessionId: string | undefined
    try {
      const events = parseEvents(readFileSync(p, 'utf8'))
      for (let i = events.length - 1; i >= 0; i--) if (events[i]!.kind === 'start') { sessionId = events[i]!.sessionId; break }
    } catch { /* unreadable: no session */ }
    bindings.set(slotId, { size: st.size, mtimeMs: st.mtimeMs, sessionId })
    cap(bindings)
    return sessionId
  }

  const rolloutOf = (sessionId: string): string | undefined => {
    const hit = rollouts.get(sessionId)
    if (hit && (hit.path || now() - hit.at < MISS_RETRY_MS)) return hit.path
    const path = findCodexRollout(sessionId, ch)
    rollouts.set(sessionId, { path, at: now() })
    cap(rollouts)
    return path
  }

  return {
    canMeasure: false,
    session(slotId) {
      const id = (deps.sessionOf ?? sessionFromEvents)(slotId)
      const path = id ? rolloutOf(id) : undefined
      return { path }
    },
    makeReader: p => new CodexRolloutReader(p),
    readInventory: deps.readInventory ?? (c => readCodexInventory(c, { codexHome: ch })),
  }
}

// ---------- soul ----------

export interface SoulProviderDeps {
  /** tether's home (slot events live in <home>/slots). */
  home: string
}

/** Soul writes nothing on disk the board would estimate: the fixed weight comes from its measure, so the inventory is empty. */
export function emptyInventory(cwd: string): Inventory {
  return { cwd, claudeVersion: '', memory: [], skills: [], agents: [], commands: [], mcpServers: [], hooks: [], statusLine: undefined, plugins: [], files: [] }
}

export function soulProvider(deps: SoulProviderDeps): ContextProvider {
  return {
    canMeasure: false,
    session: slotId => ({ path: /^[\w-]+$/.test(slotId) ? slotEventsPath(deps.home, slotId) : undefined }),
    makeReader: p => new SoulEventsReader(p),
    readInventory: async c => emptyInventory(c),
  }
}

// ---------- hands ----------
// Its own reader of the hands' events file (src/context/hands.ts), derived from the soul's and kept apart.

export interface HandsProviderDeps {
  /** tether's home (slot events live in <home>/slots). */
  home: string
}

export function handsProvider(deps: HandsProviderDeps): ContextProvider {
  return {
    canMeasure: false,
    session: slotId => ({ path: /^[\w-]+$/.test(slotId) ? slotEventsPath(deps.home, slotId) : undefined }),
    makeReader: p => new HandsEventsReader(p),
    readInventory: async c => emptyInventory(c),
  }
}
