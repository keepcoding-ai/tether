// Derived agents, asynchronous side (src/agents/derived.ts): <home>/agents.json for Electron main, whose loop never touches the
// disk synchronously (test/unit/arch.sync-ratchet.test.ts). The CLI reads it synchronously (derived-sync.ts); tetherd keeps a
// snapshot (derived-store.ts).
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DERIVED_AGENTS_FILE, derivedAgentsText, parseDerivedAgents, type DerivedAgent, type DerivedAgentsRead, type OriginalAgentEdit } from './derived-data.ts'

/** The derived agents on disk: none when the file is missing; a malformed file reads as none, with `problem`. */
export async function loadDerivedAgents(home: string): Promise<DerivedAgentsRead> {
  let text: string | undefined
  try { text = await readFile(join(home, DERIVED_AGENTS_FILE), 'utf8') } catch { text = undefined }
  return parseDerivedAgents(text)
}

/** Atomic: the whole file goes to a temp name first, then replaces the old one. Both lists always: the file holds them together. */
export async function storeDerivedAgents(home: string, agents: DerivedAgent[], originals: readonly OriginalAgentEdit[] | undefined): Promise<void> {
  const path = join(home, DERIVED_AGENTS_FILE)
  await mkdir(home, { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  await writeFile(tmp, derivedAgentsText(agents, originals))
  await rename(tmp, path)
}
