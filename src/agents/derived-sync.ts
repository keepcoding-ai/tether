// Derived agents, synchronous side (src/agents/derived.ts): <home>/agents.json read and written straight from disk, for the
// CLI, Electron main and the tests. tetherd never imports this file: it keeps a snapshot (derived-store.ts).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DERIVED_AGENTS_FILE, derivedAgentsText, parseDerivedAgents, type DerivedAgent, type DerivedAgentsRead, type OriginalAgentEdit } from './derived.ts'

export function derivedAgentsPath(home: string): string {
  return join(home, DERIVED_AGENTS_FILE)
}

/** The derived agents on disk: none when the file is missing; a malformed file reads as none, with `problem`. */
export function readDerivedAgents(home: string): DerivedAgentsRead {
  let text: string | undefined
  try { text = readFileSync(derivedAgentsPath(home), 'utf8') } catch { text = undefined }
  return parseDerivedAgents(text)
}

/** Atomic: the whole file goes to a temp name first, then replaces the old one. */
export function writeDerivedAgents(home: string, agents: DerivedAgent[], originals: readonly OriginalAgentEdit[] = []): void {
  const path = derivedAgentsPath(home)
  mkdirSync(home, { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, derivedAgentsText(agents, originals))
  renameSync(tmp, path)
}
