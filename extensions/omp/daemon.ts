// The omp extension in tetherd (and in the CLI/main through src/agents/load.ts): the agent declared with the agent CLI kit,
// and its doctor checks. The adapter's code stays in src/agents/omp.ts, with the facts of the CLI it rests on.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { defineCliAgent, mcpSlotConfig, skillsDirSkills, turnByReport, type McpSlotConfigOptions } from '../../src/agents/cli-kit/index.ts'
import { cliDoctor } from '../../src/agents/cli-kit/doctor.ts'
import { ENV_OMP_EXTENSION, OMP, OMP_INSTALL_HINT, OMP_MCP_FILE, OMP_UNSAFE_ARG, ompAdapter, ompResolveSpec } from '../../src/agents/omp.ts'
import type { AgentMcp } from '../../src/agents/registry.ts'
import type { AgentContribution, TetherDaemon } from '../../src/daemon/ext-api.ts'
export { manifest } from './manifest.ts'

const RESUME_REASON = 'o tether escolhe a sessão que o slot retoma'

/**
 * The tether's MCP servers in the `.mcp.json` of the slot's extension package (<TETHER_HOME>/mcp/omp/<slot>/), the folder the
 * plan already hands omp with `-e`: omp loads them in addition to the user's own servers, and nothing is written in the
 * project or in ~/.omp. Stdio only: omp's MCP loader has no `${VAR}` expansion in HTTP headers, so the daemon's bearer could
 * not reach it.
 */
export function ompMcp(io: Pick<McpSlotConfigOptions, 'read' | 'write' | 'exec'> = {}): AgentMcp {
  return mcpSlotConfig({ agent: OMP, deliver: { envDir: ENV_OMP_EXTENSION, file: OMP_MCP_FILE }, ...io })
}

export const ompAgent: AgentContribution = defineCliAgent({
  adapter: ompAdapter,
  label: 'oh-my-pi',
  // The slot's omp extension reports the turn (input = start, session_stop = done, tool approval = waiting) into
  // <home>/slots/<slot>.attention, as Claude's hook: no screen heuristics.
  turn: turnByReport(),
  unsafeArg: OMP_UNSAFE_ARG,
  reservedArgs: {
    '--resume': RESUME_REASON,
    '-r': RESUME_REASON,
    '--continue': RESUME_REASON,
    '-c': RESUME_REASON,
    '--session-id': RESUME_REASON,
  },
  mcp: ompMcp(),
  // The SKILL.md folders under <TETHER_HOME>/skills/omp/skills, loaded with `--skill <dir>` after the slot's args (a flag
  // first would sit before TETHER_OMP_CMD's script in the args).
  // The skills' own agents are `<TETHER_HOME>/skills/omp/agents/<name>.md`: omp finds `agents/` in an extension root, so that root
  // goes with `-e` (a folder with no module in it loads nothing). The root also holds `skills/`, which `-e` exposes as well:
  // the same SKILL.md files reach omp twice and it keeps one (identical copies collapse), so `--skill` stays as it is.
  skills: skillsDirSkills({ agent: OMP, deliver: { flag: '--skill', leading: false }, subagents: { format: 'files', deliver: { flag: '-e', leading: false } } }),
  // No channel notifications: the ronda and the door's channel are unavailable to it; the door types into the pane.
})

export function activate(api: TetherDaemon): IDisposable[] {
  const checks = cliDoctor({ ...ompResolveSpec, label: 'oh-my-pi', install: OMP_INSTALL_HINT, turnReport: { via: 'plugin', detail: 'extensão do slot (-e), session_stop' } })
  return [api.agents.register(ompAgent), ...checks.map((c) => api.doctor.register(c))]
}
