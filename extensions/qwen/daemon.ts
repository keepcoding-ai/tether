// The qwen extension in tetherd (and in the CLI/main through src/agents/load.ts): the agent declared with the agent CLI kit,
// and its doctor checks. The adapter's code stays in src/agents/qwen.ts, with the facts of the CLI it rests on.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { claimServers, defineCliAgent, parseMcpServers, promptSkills, turnByReport } from '../../src/agents/cli-kit/index.ts'
import { cliDoctor, firstSemver, type CliDoctorDeps } from '../../src/agents/cli-kit/doctor.ts'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import {
  ENV_QWEN_SYSTEM_SETTINGS, QWEN, QWEN_INSTALL_HINT, QWEN_PROMPT_FLAG, QWEN_UNSAFE_ARG, qwenAdapter, qwenLayerKept, qwenResolveSpec, withQwenServers,
  type QwenSettingsIo,
} from '../../src/agents/qwen.ts'
import type { AgentMcp } from '../../src/agents/registry.ts'
import type { AgentContribution, TetherDaemon } from '../../src/daemon/ext-api.ts'
import type { CheckResult } from '../../src/doctor.ts'
export { manifest } from './manifest.ts'

const RESUME_REASON = 'o tether escolhe a sessão que o slot retoma'
const LABEL = 'Qwen Code'

/**
 * The tether's MCP servers in `mcpServers` of the slot's settings file (the hooks stay), which Qwen adds to the person's own
 * servers. HTTP servers (the tether's, channels and agents_*) go as `httpUrl` with the Bearer as `${TETHER_MCP_KEY}`, expanded
 * by Qwen from its env: no secret in the file. When the person's layer was kept the plan has no file of ours and nothing is added.
 */
export function qwenMcp(io: QwenSettingsIo = {}): AgentMcp {
  const read = io.read ?? ((file: string) => agentExecutor().run('readText', [file]))
  return {
    http: true,
    async inject(plan, configFile, servers) {
      if (servers) claimServers(plan.mcpServers, configFile, servers) // a declared collision is refused before any read
      const own = parseMcpServers(await read(configFile))
      const mcpServers = claimServers(plan.mcpServers, configFile, servers ?? Object.keys(own))
      return { ...(await withQwenServers(plan, own, io)), mcpServers }
    },
  }
}

export const qwenAgent: AgentContribution = defineCliAgent({
  adapter: qwenAdapter,
  label: LABEL,
  // The hooks of the slot's settings layer report the turn (UserPromptSubmit = start, Notification permission_prompt = waiting,
  // Stop/StopFailure = done) into <home>/slots/<slot>.attention, as Claude's hook: no screen heuristics.
  turn: turnByReport(),
  unsafeArg: QWEN_UNSAFE_ARG,
  reservedArgs: {
    '--resume': RESUME_REASON,
    '-r': RESUME_REASON,
    '--continue': RESUME_REASON,
    '-c': RESUME_REASON,
    '--session-id': RESUME_REASON,
  },
  mcp: qwenMcp(),
  // Qwen has no per-launch skills folder: the skills meant for it travel as system prompt text.
  skills: promptSkills({ agent: QWEN, flag: QWEN_PROMPT_FLAG }),
  // No channel notifications: the ronda and the door's channel are unavailable to it; the door types into the pane.
})

type Env = Record<string, string | undefined>

/** Qwen answers `--version` with the number alone, after a Node warning line that may hold other numbers. */
export const qwenVersion = (output: string): string | undefined =>
  output.split(/\r?\n/).map((l) => l.trim()).find((l) => /^v?\d+\.\d+\.\d+$/.test(l))?.replace(/^v/, '') ?? firstSemver(output)

/** Does the tether's settings layer reach the pane, or did the person's own variable / machine-wide file win? */
export async function checkQwenLayer(env: Env = process.env, exists: (p: string) => Promise<boolean> = (p) => agentExecutor().run('exists', [p])): Promise<CheckResult> {
  const name = `camada de configuração do ${LABEL}`
  const kept = await qwenLayerKept(env, exists)
  if (!kept) return { level: 'OK', name, detail: `o tether soma ao seu config os hooks de turno e o MCP, por ${ENV_QWEN_SYSTEM_SETTINGS}` }
  const why = kept.by === 'env' ? `${kept.what} já está definida no seu ambiente` : `existe o arquivo de toda a máquina ${kept.what}`
  return {
    level: 'AVISO',
    name,
    detail: `${why}: o tether a respeita e abre o painel sem a sua camada, ou seja, sem MCP do tether e sem reporte de turno (o tether não percebe o fim dos turnos)`,
    hint: kept.by === 'env' ? `tire ${ENV_QWEN_SYSTEM_SETTINGS} do ambiente do tether` : 'o arquivo de toda a máquina esconde o do tether; o tether não o lê nem o troca',
  }
}

/** The kit's checks (install, turn report) and the settings layer one. */
export function qwenDoctor(deps: CliDoctorDeps & { env?: Env; exists?: (p: string) => Promise<boolean> } = {}): (() => Promise<CheckResult>)[] {
  const [install, turn] = cliDoctor({ ...qwenResolveSpec, label: LABEL, install: QWEN_INSTALL_HINT, parseVersion: qwenVersion, turnReport: { via: 'hooks', detail: 'hooks do slot (UserPromptSubmit, Notification, Stop); Esc não dispara evento' } }, deps)
  return [install!, turn!, () => checkQwenLayer(deps.env, deps.exists)]
}

export function activate(api: TetherDaemon): IDisposable[] {
  return [api.agents.register(qwenAgent), ...qwenDoctor().map((c) => api.doctor.register(c))]
}
