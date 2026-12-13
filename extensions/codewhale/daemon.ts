// The codewhale extension in tetherd (and in the CLI/main through src/agents/load.ts): the agent declared with the agent CLI
// kit, and its doctor checks. The adapter's code stays in src/agents/codewhale.ts, with the facts of the CLI it rests on.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { defineCliAgent, mcpSlotConfig, skillsDirSkills, turnByScreen } from '../../src/agents/cli-kit/index.ts'
import { cliDoctor } from '../../src/agents/cli-kit/doctor.ts'
import { CODEWHALE, CODEWHALE_MCP_ENV, CODEWHALE_SKILLS_ENV, CODEWHALE_UNSAFE_ARG, codewhaleAdapter, codewhaleResolveSpec, withAll } from '../../src/agents/codewhale.ts'
import type { AgentMcp } from '../../src/agents/registry.ts'
import type { AgentContribution, TetherDaemon } from '../../src/daemon/ext-api.ts'
export { manifest } from './manifest.ts'

const RESUME_REASON = 'o tether escolhe a sessão que o slot retoma'

/**
 * One MCP file of the slot's own (<TETHER_HOME>/mcp/codewhale/<slot>.json, `{ "mcpServers" }`, which codewhale reads as an
 * alias of `servers`), named by CODEWHALE_MCP_CONFIG and DEEPSEEK_MCP_CONFIG. Stdio only: codewhale sends HTTP headers as
 * they are, with no `${VAR}` expansion (tui/src/mcp.rs McpServerConfig.headers), so the daemon's bearer could not reach it.
 * The env var replaces `mcp_config_path`: while the tether injects servers, the user's own ~/.codewhale/mcp.json is not read
 * in that pane (it is never copied: it may hold tokens).
 */
export function codewhaleMcp(base: AgentMcp = mcpSlotConfig({ agent: CODEWHALE, deliver: { env: CODEWHALE_MCP_ENV[0] } })): AgentMcp {
  return {
    async inject(plan, configFile, servers) {
      const next = await base.inject(plan, configFile, servers)
      const file = next.env[CODEWHALE_MCP_ENV[0]]!
      return { ...next, env: withAll(next.env, CODEWHALE_MCP_ENV, file) }
    },
  }
}

export const codewhaleAgent: AgentContribution = defineCliAgent({
  adapter: codewhaleAdapter,
  label: 'CodeWhale',
  // No per-turn hook: Enter + output marks the turn busy, output going quiet marks it done, a bare BEL is a wait. Its
  // composer is a paste-burst one (tui/src/tui/paste_burst.rs: an Enter within 120 ms of fast input is part of the paste),
  // so the Enter waits as long as Codex's.
  turn: turnByScreen({ enterDelayMs: 300, pasteEnterDelayMs: 400 }),
  unsafeArg: CODEWHALE_UNSAFE_ARG,
  reservedArgs: {
    '--resume': RESUME_REASON,
    '-r': RESUME_REASON,
    '--session-id': RESUME_REASON,
  },
  mcp: codewhaleMcp(),
  // The skills folder as `skills_dir` (CODEWHALE_SKILLS_DIR / DEEPSEEK_SKILLS_DIR), under <TETHER_HOME>/skills/codewhale.
  skills: skillsDirSkills({ agent: CODEWHALE, deliver: { custom: (plan, dir) => ({ ...plan, env: withAll(plan.env, CODEWHALE_SKILLS_ENV, dir) }) } }),
  // No channel notifications: the ronda and the door's channel are unavailable to it; the door types into the pane.
})

export function activate(api: TetherDaemon): IDisposable[] {
  const checks = cliDoctor({ ...codewhaleResolveSpec, label: 'CodeWhale', install: 'npm i -g codewhale', turnReport: { via: 'screen' } })
  return [api.agents.register(codewhaleAgent), ...checks.map((c) => api.doctor.register(c))]
}
