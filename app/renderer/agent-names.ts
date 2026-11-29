// The screen's memory of agent names: what it saw arrive (live agents) plus the daemon's registry of last names seen, asked once at
// boot. `nameOf` is the one rule (src/core/agent-names.ts): current name > last name seen > the code. Memory only, no request per row.
import { agentName } from '../../src/core/agent-names.ts'
import { slotTitle } from '../shared/agent-info.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

const CAP = 4000

export class AgentNamesView {
  private readonly names = new Map<string, string>() // insertion order = recency

  /** A slot's state arrived: an agent's tab text is its latest name. A plain shell is no agent. */
  learn(slot: Pick<SlotState, 'slotId' | 'kind' | 'name' | 'title' | 'cwd'>): void {
    if (slot.kind === 'shell') return
    const name = slotTitle(slot)
    if (!name || this.names.get(slot.slotId) === name) return
    this.names.delete(slot.slotId)
    this.names.set(slot.slotId, name)
    while (this.names.size > CAP) {
      const oldest = this.names.keys().next()
      if (oldest.done) break
      this.names.delete(oldest.value)
    }
  }

  /** Merges the daemon's registry in; what the screen saw itself wins (it is newer). */
  merge(fromDaemon: Record<string, string> | undefined): void {
    if (!fromDaemon) return
    for (const [id, name] of Object.entries(fromDaemon)) if (name && !this.names.has(id)) this.names.set(id, name)
  }

  lastSeen(id: string): string | undefined { return this.names.get(id) }

  /** `current`: the name of the agent as it is now, when it exists. */
  nameOf(id: string, current?: string): string { return agentName(id, current, this.names.get(id)) }
}
