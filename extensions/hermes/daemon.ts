// The hermes extension in tetherd (and in the CLI/main through src/agents/load.ts): the agent declared with the agent CLI kit,
// and its doctor checks. The adapter's code stays in src/agents/hermes.ts, with the facts of the CLI it rests on.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import { defineCliAgent, mcpSlotConfig, slotConfigDir, turnByScreen } from '../../src/agents/cli-kit/index.ts'
import { cliDoctor } from '../../src/agents/cli-kit/doctor.ts'
import {
  ENV_HERMES_MANAGED_DIR,
  HERMES,
  HERMES_UNSAFE_ARG,
  hermesAdapter,
  hermesAdminScope,
  hermesInstallHint,
  hermesMcpConfig,
  hermesResolveSpec,
} from '../../src/agents/hermes.ts'
import type { AgentMcp } from '../../src/agents/registry.ts'
import type { CheckResult } from '../../src/doctor.ts'
import type { AgentContribution, TetherDaemon } from '../../src/daemon/ext-api.ts'
export { manifest } from './manifest.ts'

const RESUME_REASON = 'o tether escolhe a sessão que o slot retoma'

type Exists = (p: string) => Promise<boolean>
const execExists: Exists = (p) => agentExecutor().run('exists', [p])

/**
 * The tether's MCP servers in the slot's own folder (<TETHER_HOME>/mcp/hermes/<slot>/config.yaml), named by HERMES_MANAGED_DIR:
 * hermes merges that file over the user's config.yaml, so their own servers, keys, sessions and memory stay as they are and
 * nothing is written to their home. HTTP servers too: hermes expands `${VAR}` in their headers from its env. When the user
 * already has a managed scope (an inherited HERMES_MANAGED_DIR, or /etc/hermes), the plan stays as it is: pointing elsewhere
 * would hide that policy (and its .env); `tether doctor` says so.
 */
export function hermesMcp(
  base: AgentMcp = mcpSlotConfig({ agent: HERMES, deliver: { envDir: ENV_HERMES_MANAGED_DIR, file: 'config.yaml' }, render: hermesMcpConfig, http: true }),
  exists: Exists = execExists,
): AgentMcp {
  return {
    ...base,
    async inject(plan, configFile, servers) {
      if (await hermesAdminScope(plan.env, slotConfigDir(plan, HERMES), exists)) return plan
      return base.inject(plan, configFile, servers)
    },
  }
}

/** The doctor's word on the MCP layer: per pane, or off because the user's own managed scope would be hidden. */
export function checkHermesMcp(adminScope: string | undefined): CheckResult {
  const name = 'MCP do Hermes'
  if (adminScope) {
    return {
      level: 'AVISO',
      name,
      detail: `o hermes já tem um managed scope (${adminScope}): o tether não injeta os servidores MCP dele para não esconder essa política`,
      hint: 'acrescente os servidores do tether ao config.yaml desse managed scope, ou rode o hermes sem HERMES_MANAGED_DIR',
    }
  }
  return { level: 'OK', name, detail: 'por painel, via HERMES_MANAGED_DIR (o config.yaml e o .env do usuário ficam intocados)' }
}

export const hermesAgent: AgentContribution = defineCliAgent({
  adapter: hermesAdapter,
  label: 'Hermes',
  // The turn hook (`post_llm_call`) is a `hooks:` entry of the config, but running it needs a consent kept in the home
  // (shell-hooks-allowlist.json) or --accept-hooks: not done yet. So the turn is read from the screen. The classic REPL is prompt_toolkit: Enter submits, a bracketed paste stays one input.
  turn: turnByScreen(),
  unsafeArg: HERMES_UNSAFE_ARG,
  reservedArgs: {
    '--resume': RESUME_REASON,
    '-r': RESUME_REASON,
    '--continue': RESUME_REASON,
    '-c': RESUME_REASON,
  },
  mcp: hermesMcp(),
  // No `skills`, on purpose: hermes reads skill folders from `skills.external_dirs`, a list, and a list in the managed layer
  // REPLACES the user's (no per-launch flag or env var either); the tether does not write the user's config nor swap HERMES_HOME.
  // No channel notifications either: the ronda and the door's channel are unavailable to it; the door types into the pane.
})

export function activate(api: TetherDaemon): IDisposable[] {
  const checks = cliDoctor({ ...hermesResolveSpec, label: 'Hermes', install: hermesInstallHint(), turnReport: { via: 'screen' } })
  checks.push(async () => checkHermesMcp(await hermesAdminScope(process.env, undefined, execExists)))
  return [api.agents.register(hermesAgent), ...checks.map((c) => api.doctor.register(c))]
}
