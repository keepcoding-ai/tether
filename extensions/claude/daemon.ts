// The claude extension in tetherd (and in the CLI/main through src/agents/load.ts): registers the agent and its checks.
// The adapter's code stays in src/agents/claude.ts (tests and the e2e read its transcript helpers from there).
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { claudeAdapter } from '../../src/agents/claude.ts'
import { claudeLikeAgent } from '../../src/agents/claude-like-agent.ts'
import { cliProfiles } from '../../src/agents/cli-kit/define.ts'
import { claudeSkills } from '../../src/agents/skills.ts'
import type { AgentContribution, TetherDaemon } from '../../src/daemon/ext-api.ts'
import { checkClaudeEnv, probeClaude, probeHookCheck } from '../../src/doctor.ts'
export { manifest } from './manifest.ts'

// The Claude-like contribution (src/agents/claude-like-agent.ts): the claude profile only (no factory "Claude modo dev"; one already in profiles.json stays), the reserved args,
// TETHER_CLAUDE_ARGS, MCP by --mcp-config with HTTP servers, the development channels first in the plan (ronda and door).
export const claudeAgent: AgentContribution = {
  ...claudeLikeAgent({
    adapter: claudeAdapter,
    label: 'Claude',
    // The tether's skills as a plugin named `tether` (`--plugin-dir`, this session only): `/tether:<skill>`.
    skills: claudeSkills,
    channels: 'leading',
  }),
  defaultProfiles: () => cliProfiles('claude', 'Claude'),
}

export function activate(api: TetherDaemon): IDisposable[] {
  return [
    api.agents.register(claudeAgent),
    api.doctor.register(async () => probeClaude()),
    api.doctor.register(async () => probeHookCheck()),
    api.doctor.register(async () => checkClaudeEnv(process.env)),
  ]
}
