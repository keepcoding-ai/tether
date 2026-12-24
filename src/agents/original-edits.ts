// The edits the person made to the agents that come with the tether (OriginalAgentEdit, kept in <home>/agents.json beside the
// derived agents): this process's copy, set by whoever reads that file (tetherd's DerivedAgentStore, the CLI's and Electron
// main's syncDerivedAgents) and read where each CLI is found. A leaf: every resolver imports it, so it imports nothing at run time.
//
// The order of a lookup, for every agent but claude-soul and led-claude (they run the tether's hands): the edited command, as is (an absolute path or a name on PATH),
// then the agent's own discovery (its TETHER_<NAME>_CMD, PATH, the known install folders). No edit, or a blank one: the
// discovery alone, as before.
import type { OriginalAgentEdit } from './derived-data.ts'

let byId = new Map<string, OriginalAgentEdit>()

/** The edits now in the file; the next launch of each agent follows them. */
export function setOriginalEdits(edits: readonly OriginalAgentEdit[] | undefined): void {
  byId = new Map((edits ?? []).map((e) => [e.id, e]))
}

export function originalEdit(agent: string): OriginalAgentEdit | undefined {
  return byId.get(agent)
}

/** The command the person set for `agent`, run in place of the one the tether would find; undefined = find it. */
export function editedCommand(agent: string): string | undefined {
  return byId.get(agent)?.command?.trim() || undefined
}

/** The args and env the person set for `agent` (OriginalAgentEdit.args/env); empty = none. */
export function editedLaunch(agent: string): { args: string[]; env: Record<string, string> } {
  const e = byId.get(agent)
  return { args: e?.args ?? [], env: e?.env ?? {} }
}

/** The config folder the person set for `agent`; undefined = the agent's own. */
export function editedConfigDir(agent: string): string | undefined {
  return byId.get(agent)?.configDir?.trim() || undefined
}
