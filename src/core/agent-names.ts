// The name an agent is shown by, everywhere: the current name if the agent exists, else the last name seen, else its code (the id).
// The registry keeps `{name, at}` per slot id (names only: no key, path or secret) so a slot that went away is still called by what
// it was called. One small JSON file in the tether home; writes are async, coalesced into one pending write, with no timer.

/** The rule: current name (agent exists) > last name seen > the code. An empty text counts as absent. */
export function agentName(id: string, current?: string, lastSeen?: string): string {
  if (current) return current
  if (lastSeen) return lastSeen
  return id
}

export interface AgentNameEntry { name: string; at: number }

/** The slice of the daemon io the registry needs (DaemonIo satisfies it). */
export interface AgentNamesIo {
  tryReadText(path: string): Promise<string | undefined>
  writeTextAtomic(path: string, text: string): Promise<void>
}

export const AGENT_NAMES_FILE = 'agent-names.json'
export const AGENT_NAMES_CAP = 2000

export class AgentNames {
  private readonly entries = new Map<string, AgentNameEntry>() // insertion order = recency of learning
  private readonly path: string
  private readonly io: AgentNamesIo
  private readonly log: (msg: string) => void
  private readonly cap: number
  private dirty = false
  private writing: Promise<void> | undefined

  constructor(path: string, io: AgentNamesIo, log: (msg: string) => void = () => {}, cap = AGENT_NAMES_CAP) {
    this.path = path
    this.io = io
    this.log = log
    this.cap = cap
  }

  /** The last name seen for the slot, if any. */
  lastSeen(id: string): string | undefined { return this.entries.get(id)?.name }

  /** The rule applied: `current` is the live name of the slot, when it exists. */
  nameOf(id: string, current?: string): string { return agentName(id, current, this.lastSeen(id)) }

  /** A copy of what is known: slot id to last name. */
  snapshot(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const [id, e] of this.entries) out[id] = e.name
    return out
  }

  /** The slot's name was seen (first sight or a change). Same name again: nothing to write. */
  learn(id: string, name: string, now = Date.now()): void {
    if (!id || !name) return
    const had = this.entries.get(id)
    if (had && had.name === name) return
    this.entries.delete(id)
    this.entries.set(id, { name, at: now })
    this.trim()
    this.markDirty()
  }

  /** Merges the file in; what is already known in memory wins (it was seen later than the file was written). */
  async load(): Promise<void> {
    let text: string | undefined
    try { text = await this.io.tryReadText(this.path) } catch (e) { this.log(`agent-names: leitura falhou: ${(e as Error).message}`); return }
    if (!text) return
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { this.log('agent-names: arquivo ilegível, ignorado'); return }
    const names = (parsed as { names?: unknown } | null)?.names
    if (!names || typeof names !== 'object') return
    const fromFile: Array<[string, AgentNameEntry]> = []
    for (const [id, v] of Object.entries(names as Record<string, unknown>)) {
      const e = v as Partial<AgentNameEntry> | null
      if (e && typeof e.name === 'string' && e.name && typeof e.at === 'number') fromFile.push([id, { name: e.name, at: e.at }])
    }
    fromFile.sort((a, b) => a[1].at - b[1].at)
    const known = new Map(this.entries)
    this.entries.clear()
    for (const [id, e] of fromFile) if (!known.has(id)) this.entries.set(id, e)
    for (const [id, e] of known) this.entries.set(id, e)
    this.trim()
  }

  /** Resolves when no write is pending (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.writing) await this.writing
  }

  private trim(): void {
    while (this.entries.size > this.cap) {
      const oldest = this.entries.keys().next()
      if (oldest.done) break
      this.entries.delete(oldest.value)
    }
  }

  private markDirty(): void {
    this.dirty = true
    if (this.writing) return // the running write loops once more when it ends
    this.writing = this.flushLoop().finally(() => { this.writing = undefined })
  }

  private async flushLoop(): Promise<void> {
    while (this.dirty) {
      this.dirty = false
      const names: Record<string, AgentNameEntry> = {}
      for (const [id, e] of this.entries) names[id] = e
      try { await this.io.writeTextAtomic(this.path, JSON.stringify({ v: 1, names })) } catch (e) { this.log(`agent-names: escrita falhou: ${(e as Error).message}`) }
    }
  }
}
