// Derived agents as tetherd sees them (src/agents/derived.ts): a snapshot of <home>/agents.json in memory, reloaded by the
// executor when the file changes (watcher, a check every few seconds) or on `fresh()`, kept in step with the agent registry.
// Electron main and the CLI write the file (derived-sync.ts); the app asks tetherd to `fresh()` right after a write.
import { join } from 'node:path'
import { FileSnapshot, type SnapshotIo } from '../core/file-snapshot.ts'
import { DERIVED_AGENTS_FILE, DerivedAgentSet, parseDerivedAgents, type DerivedAgent } from './derived.ts'
import { setOriginalEdits } from './original-edits.ts'
import type { AgentRegistry } from './registry.ts'

export class DerivedAgentStore {
  private readonly snap: FileSnapshot<DerivedAgent[]>
  private readonly set: DerivedAgentSet
  private applying = false

  constructor(home: string, io: SnapshotIo, registry: Pick<AgentRegistry, 'register'>, log?: (msg: string) => void) {
    this.set = new DerivedAgentSet(registry, log)
    this.snap = new FileSnapshot<DerivedAgent[]>(join(home, DERIVED_AGENTS_FILE), io, {
      decode: (text) => {
        const r = parseDerivedAgents(text)
        if (r.problem) log?.(r.problem)
        // The original agents' edits: the next launch of each finds its CLI by them (original-edits.ts).
        setOriginalEdits(r.originals)
        // A reload that read a new text: the registry follows it now (a decode runs only when the file changed).
        if (this.applying) this.set.apply(r.agents)
        return r.agents
      },
      initial: [],
      ...(log ? { log } : {}),
    })
  }

  list(): DerivedAgent[] { return this.snap.get() }

  /** Reloads the file; once `activate` ran, the registry is in step when this resolves. */
  fresh(): Promise<DerivedAgent[]> { return this.snap.fresh() }

  /** From now on the registry follows the file: what is loaded now is registered at once. */
  activate(): void {
    this.applying = true
    this.set.apply(this.snap.get())
  }

  /** The file watcher and the periodic check, each new text applied to the registry. */
  start(): void { this.snap.start() }

  stop(): void {
    this.snap.stop()
    this.set.dispose()
  }
}
