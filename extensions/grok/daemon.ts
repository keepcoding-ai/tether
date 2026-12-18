// The grok extension in tetherd (and in the CLI/main through src/agents/load.ts): the agent declared with the agent CLI kit,
// and its doctor checks. The adapter's code stays in src/agents/grok.ts, with the facts of the CLI it rests on.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { claimServers, defineCliAgent, parseMcpServers, pluginDirSkills, turnByReport } from '../../src/agents/cli-kit/index.ts'
import { cliDoctor, type CliDoctorDeps } from '../../src/agents/cli-kit/doctor.ts'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import { GROK, GROK_INSTALL_HINT, GROK_UNSAFE_ARG, grokAdapter, grokResolveSpec, withGrokServers, type GrokMcpIo } from '../../src/agents/grok.ts'
import type { AgentMcp } from '../../src/agents/registry.ts'
import type { AgentContribution, TetherDaemon } from '../../src/daemon/ext-api.ts'
import type { CheckResult } from '../../src/doctor.ts'
export { manifest } from './manifest.ts'

const RESUME_REASON = 'o tether escolhe a sessão que o slot retoma'
const LABEL = 'Grok Build'

/**
 * The tether's MCP servers in the slot plugin's `.mcp.json`, which Grok adds to the person's own servers. HTTP servers (the tether's,
 * channels and agents_*) go as `type: http` with the Bearer as `${TETHER_MCP_KEY}`: no secret in the file. Whether Grok expands the
 * variable in a plugin's .mcp.json is not confirmed (src/agents/grok.ts).
 */
export function grokMcp(io: GrokMcpIo = {}): AgentMcp {
  const read = io.read ?? ((file: string) => agentExecutor().run('readText', [file]))
  return {
    http: true,
    async inject(plan, configFile, servers) {
      if (servers) claimServers(plan.mcpServers, configFile, servers) // a declared collision is refused before any read
      const own = parseMcpServers(await read(configFile))
      const mcpServers = claimServers(plan.mcpServers, configFile, servers ?? Object.keys(own))
      return { ...(await withGrokServers(plan, own, io)), mcpServers }
    },
  }
}

export const grokAgent: AgentContribution = defineCliAgent({
  adapter: grokAdapter,
  label: LABEL,
  // The hooks of the slot's plugin report the turn (UserPromptSubmit = start, Notification permission_prompt = waiting,
  // Stop/StopFailure/StopCancelled = done) into <home>/slots/<slot>.attention, as Claude's hook: no screen heuristics.
  turn: turnByReport(),
  unsafeArg: GROK_UNSAFE_ARG,
  reservedArgs: {
    '--resume': RESUME_REASON,
    '-r': RESUME_REASON,
    '--continue': RESUME_REASON,
    '-c': RESUME_REASON,
    '--session-id': RESUME_REASON,
    '-s': RESUME_REASON,
    '--fork-session': RESUME_REASON,
  },
  mcp: grokMcp(),
  // The tether's skills as a plugin of their own (`tether`), next to the slot's plugin; both through --plugin-dir.
  skills: pluginDirSkills({ agent: GROK }),
  // No channel notifications: the ronda and the door's channel are unavailable to it; the door types into the pane.
})

/** The kit's checks (install, turn report). Grok has no layer of the person to keep: the plugin dir only adds. */
export function grokDoctor(deps: CliDoctorDeps = {}): (() => Promise<CheckResult>)[] {
  const [install, turn] = cliDoctor({ ...grokResolveSpec, label: LABEL, install: GROK_INSTALL_HINT, turnReport: { via: 'hooks', detail: 'hooks do plugin do slot (UserPromptSubmit, Notification, Stop, StopFailure, StopCancelled); esperam a sua resposta à confiança na pasta' } }, deps)
  return [install!, turn!]
}

export function activate(api: TetherDaemon): IDisposable[] {
  return [api.agents.register(grokAgent), ...grokDoctor().map((c) => api.doctor.register(c))]
}
