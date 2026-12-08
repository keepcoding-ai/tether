// The context extension's channels between its renderer and main sides (the bus `ext:context:<channel>`): the curve, the
// folder's inventory and "Medir". The header and the measured composition come from tetherd (wire.ts, daemon.ts). Payloads are
// small and carry no secret: the inventory view holds names, sizes and token estimates only (hook commands arrive
// already redacted by src/context/inventory.ts).
import type { ContextReport } from '../../src/context/context-report.ts'
import type { ContextComposition } from '../../src/context/composition.ts'

export type { ContextReport }

/** One turn, compact: [ts, ctxTokens, cacheRead, cacheCreate, input, output, sidechain(0|1)]. */
export type TurnRow = readonly [number, number, number, number, number, number, number]

export interface JumpView {
  /** Index into `turns`. */
  index: number
  delta: number
}

export interface TranscriptView {
  /** Identity of this content; the renderer sends it back and gets 'same' when nothing changed. */
  rev: string
  turns: TurnRow[]
  /** The 1-based number of the first sent turn in the session. */
  firstTurn: number
  jumps: JumpView[]
  totals: { turns: number; input: number; cacheRead: number; cacheCreate: number; output: number }
  /** Cache hit share of the last turn, 0..1; undefined without turns. */
  cacheHit: number | undefined
  /** The last turn read nothing from the cache. */
  cold: boolean
}

export interface SkillView { name: string; scope: string; promptTokens: number; bodyTokens: number }
export interface MemoryView { path: string; kind: string; tokens: number }

export interface InventoryView {
  key: string
  memory: MemoryView[]
  skills: SkillView[]
  agents: SkillView[]
  commands: number
  mcpServers: { name: string; transport: string }[]
  hooks: { event: string; count: number; commands: string[] }[]
  plugins: number
}

/** A composition measured by the agent itself (soul, hands: one per finished turn), not estimated from the disk. It comes from
 * tetherd (extensions/context/daemon.ts), never from main. */
export type MeasuredView = ContextComposition

export type SnapshotReply =
  | { supported: false; reason: 'not-claude' | 'unknown-slot' }
  | {
      supported: true
      /** The agent kind whose provider answered ('claude', 'codex'). */
      agent: string
      /** The board offers "Medir" (only Claude has /context). */
      canMeasure: boolean
      transcript: TranscriptView | 'same' | undefined
      inventory: InventoryView | 'same' | undefined
    }

export type MeasureReply =
  | { supported: false; reason: 'not-claude' | 'unknown-slot' }
  | { supported: true; ok: true; report: ContextReport; measuredAt: number; fromCache: boolean; inventoryKey: string }
  | { supported: true; ok: false; message: string }

export interface SnapshotRequest {
  slotId: string
  cwd: string
  /** The `rev` / inventory key the renderer already holds: unchanged content is answered 'same'. */
  rev?: string
  invKey?: string
}

/** `model`: the session's model id as the pad knows it from tetherd's gauge (main falls back on its transcript reader). */
export interface MeasureRequest { slotId: string; cwd: string; force?: boolean; model?: string }

export interface ContextChannels {
  invoke: {
    snapshot(req: SnapshotRequest): Promise<SnapshotReply>
    measure(req: MeasureRequest): Promise<MeasureReply>
  }
}
