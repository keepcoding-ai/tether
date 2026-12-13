// The hermes extension in tetherd (and in the CLI/main through src/agents/load.ts): the agent declared with the agent CLI kit,
// and its doctor checks. The adapter's code stays in src/agents/hermes.ts, with the facts of the CLI it rests on.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { defineCliAgent, turnByScreen } from '../../src/agents/cli-kit/index.ts'
import { cliDoctor } from '../../src/agents/cli-kit/doctor.ts'
import { HERMES_UNSAFE_ARG, hermesAdapter, hermesResolveSpec } from '../../src/agents/hermes.ts'
import type { AgentContribution, TetherDaemon } from '../../src/daemon/ext-api.ts'
export { manifest } from './manifest.ts'

const RESUME_REASON = 'o tether escolhe a sessão que o slot retoma'

export const hermesAgent: AgentContribution = defineCliAgent({
  adapter: hermesAdapter,
  label: 'Hermes',
  // The turn hook (`post_llm_call`) exists only as a `hooks:` entry of <HERMES_HOME>/config.yaml: there is no flag or env var
  // for an extra config, and the tether never edits the user's home nor swaps HERMES_HOME (that would lose the user's keys).
  // So the turn is read from the screen. The classic REPL is prompt_toolkit: Enter submits, a bracketed paste stays one input.
  turn: turnByScreen(),
  unsafeArg: HERMES_UNSAFE_ARG,
  reservedArgs: {
    '--resume': RESUME_REASON,
    '-r': RESUME_REASON,
    '--continue': RESUME_REASON,
    '-c': RESUME_REASON,
  },
  // No `mcp` and no `skills`, on purpose, so the tether knows this agent takes neither: hermes reads MCP servers only from
  // `mcp_servers:` and skill folders only from `skills.external_dirs` of <HERMES_HOME>/config.yaml (or `.agents/skills` in a
  // project listed in `skills.trusted_project_dirs`, again in that file), with no per-launch flag or env var for either. The
  // same reason as the turn hook above: the tether does not write the user's hermes config nor point HERMES_HOME elsewhere.
  // No channel notifications either: the ronda and the door's channel are unavailable to it; the door types into the pane.
})

export function activate(api: TetherDaemon): IDisposable[] {
  const checks = cliDoctor({ ...hermesResolveSpec, label: 'Hermes', install: 'uv tool install hermes-agent', turnReport: { via: 'screen' } })
  return [api.agents.register(hermesAgent), ...checks.map((c) => api.doctor.register(c))]
}
