// Whose is each process that keeps a folder from being removed: the pane it was born from, found by walking the process table up from
// it. A pid alone says nothing, since the system gives it again: the holder must have the birth the engine saw, and each parent
// must be older than its child. Nothing here ends a process.
import { slotIsLive, slotTitle } from '../../../app/shared/agent-info.ts'
import { agentExecutor } from '../../../src/agents/agent-exec.ts'
import { sampleProcessTable, type ProcRow } from '../../../src/daemon/memory.ts'
import type { SlotState } from '../../../src/daemon/protocol.ts'
import type { Holder } from '../clean/holders.ts'

/** A holder with the pane it belongs to; `self`: it is the pane's own process. No `pane`: of nobody we know. */
export interface Owned { pid: number; name: string; pane?: { id: string; name: string; self: boolean } }

export interface Probe { table(): Promise<ProcRow[]>; /** Birth of a process in ms; undefined when there is none, or it is not told. */ bornAt(pid: number): Promise<number | undefined> }
const system: Probe = {
  table: sampleProcessTable,
  bornAt: async (pid) => { const at = Date.parse(await agentExecutor().run('startTime', [pid]) ?? ''); return Number.isNaN(at) ? undefined : at },
}

/** The two ways of asking a birth round it differently. */
const SAME_MS = 100
/** Processes looked at in one job, and steps up from each. */
const HOLDERS_MAX = 40
const STEPS_MAX = 64

/** Who each holder is, by pid. What cannot be told is of nobody. */
export async function ownersOf(holders: readonly Holder[], slots: readonly SlotState[], probe: Probe = system): Promise<Map<number, Owned>> {
  const out = new Map<number, Owned>(holders.map((h) => [h.pid, { pid: h.pid, name: h.name }]))
  const panes = new Map(slots.filter((s) => s.pid !== undefined && slotIsLive(s)).map((s) => [s.pid!, s]))
  if (out.size === 0 || panes.size === 0) return out
  const rows = await probe.table().catch(() => [])
  const parent = new Map(rows.map((r) => [r.pid, r.ppid]))
  const births = new Map<number, Promise<number | undefined>>()
  const bornAt = (pid: number): Promise<number | undefined> => {
    const asked = births.get(pid) ?? probe.bornAt(pid).catch(() => undefined)
    births.set(pid, asked)
    return asked
  }
  const seen = new Set<number>()
  for (const h of holders) {
    if (seen.has(h.pid) || seen.size >= HOLDERS_MAX) continue
    seen.add(h.pid)
    let born = await bornAt(h.pid)
    if (born === undefined || !(h.startedAt > 0) || Math.abs(born - h.startedAt) > SAME_MS) continue
    for (let pid = h.pid, step = 0; step < STEPS_MAX; step++) {
      const s = panes.get(pid)
      if (s) { out.set(h.pid, { pid: h.pid, name: h.name, pane: { id: s.slotId, name: slotTitle(s), self: pid === h.pid } }); break }
      const up = parent.get(pid)
      const older = up === undefined || up === pid ? undefined : await bornAt(up)
      if (up === undefined || older === undefined || older > born + SAME_MS) break
      pid = up
      born = older
    }
  }
  return out
}
