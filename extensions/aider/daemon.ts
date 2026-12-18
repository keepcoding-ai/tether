// The aider extension in tetherd (and in the CLI/main through src/agents/load.ts): the agent declared with the agent CLI kit,
// and its doctor checks. The adapter's code stays in src/agents/aider.ts, with the facts of the CLI it rests on.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { defineCliAgent, turnByScreen } from '../../src/agents/cli-kit/index.ts'
import { cliDoctor } from '../../src/agents/cli-kit/doctor.ts'
import { AIDER_INSTALL_HINT, AIDER_UNSAFE_ARG, aiderAdapter, aiderResolveSpec } from '../../src/agents/aider.ts'
import type { AgentContribution, TetherDaemon } from '../../src/daemon/ext-api.ts'
export { manifest } from './manifest.ts'

export const aiderAgent: AgentContribution = defineCliAgent({
  adapter: aiderAdapter,
  label: 'Aider',
  // Aider has no hook or event to report a turn. While it waits for the model it repaints a spinner every 0.15 s, so output keeps
  // coming and silence means it stopped. The prompt is prompt_toolkit: Enter submits, a bracketed paste stays one input. The
  // CLI's own `--notifications` is left to the person: it would replace theirs and cannot tell "done" from "asks approval".
  turn: turnByScreen(),
  unsafeArg: AIDER_UNSAFE_ARG,
  // No reserved args: Aider has no session the tether chooses. The history flags the tether passes first are the person's to override.
  // No `mcp` and no `skills`, on purpose: Aider has neither (no MCP client, no skill folders), so nothing of the tether is promised
  // to it and a launch with the tether's MCP servers on leaves its plan as it is. No channel notifications either: the ronda
  // and the door's channel are unavailable to it; the door types into the pane.
})

export function activate(api: TetherDaemon): IDisposable[] {
  const checks = cliDoctor({ ...aiderResolveSpec, label: 'Aider', install: AIDER_INSTALL_HINT, turnReport: { via: 'screen' } })
  return [api.agents.register(aiderAgent), ...checks.map((c) => api.doctor.register(c))]
}
