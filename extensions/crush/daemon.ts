// The crush extension in tetherd (and in the CLI/main through src/agents/load.ts): the agent declared with the agent CLI kit,
// and its doctor checks. The adapter's code stays in src/agents/crush.ts, with the facts of the CLI it rests on.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { claimServers, defineCliAgent, parseMcpServers, skillsDirSkills, turnByReport } from '../../src/agents/cli-kit/index.ts'
import { cliDoctor, firstSemver, type CliDoctorDeps } from '../../src/agents/cli-kit/doctor.ts'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import {
  CRUSH, CRUSH_INSTALL_HINT, CRUSH_UNSAFE_ARG, ENV_CRUSH_GLOBAL_CONFIG, crushAdapter, crushLayerKept, crushResolveSpec, withCrushServers, withCrushSkillsDir,
  type CrushConfigIo,
} from '../../src/agents/crush.ts'
import type { AgentMcp } from '../../src/agents/registry.ts'
import type { AgentContribution, TetherDaemon } from '../../src/daemon/ext-api.ts'
import type { CheckResult } from '../../src/doctor.ts'
export { manifest } from './manifest.ts'

const RESUME_REASON = 'o tether escolhe a sessão que o slot retoma'
const LABEL = 'Crush'

/**
 * The tether's MCP servers in `mcp` of the slot's crush.json (the hooks stay), which Crush adds to the person's own servers. HTTP
 * servers go as `type: http` with the Bearer as `${TETHER_MCP_KEY}`, expanded by Crush from its env: no secret in the file; every
 * other value is written literal. When the person's layer was kept the plan has no folder of ours and nothing is added.
 */
export function crushMcp(io: CrushConfigIo = {}): AgentMcp {
  const read = io.read ?? ((file: string) => agentExecutor().run('readText', [file]))
  return {
    http: true,
    async inject(plan, configFile, servers) {
      if (servers) claimServers(plan.mcpServers, configFile, servers) // a declared collision is refused before any read
      const own = parseMcpServers(await read(configFile))
      const mcpServers = claimServers(plan.mcpServers, configFile, servers ?? Object.keys(own))
      return { ...(await withCrushServers(plan, own, io)), mcpServers }
    },
  }
}

export const crushAgent: AgentContribution = defineCliAgent({
  adapter: crushAdapter,
  label: LABEL,
  // The hooks of the slot's config report the turn (TurnStart = start, PermissionRequest = waiting, PermissionResult = busy again,
  // TurnEnd/StopFailure/Interrupt = done) into <home>/slots/<slot>.attention, as Claude's hook: no screen heuristics.
  turn: turnByReport(),
  unsafeArg: CRUSH_UNSAFE_ARG,
  reservedArgs: {
    '--session': RESUME_REASON,
    '-s': RESUME_REASON,
    '--continue': RESUME_REASON,
    '-C': RESUME_REASON,
  },
  mcp: crushMcp(),
  // The tether's skills folder is added to `options.skills_paths` of the slot's crush.json (it adds to the person's own folders).
  skills: skillsDirSkills({ agent: CRUSH, deliver: { custom: (plan, dir) => withCrushSkillsDir(plan, dir) } }),
  // No channel notifications: the ronda and the door's channel are unavailable to it; the door types into the pane.
})

type Env = Record<string, string | undefined>

/** Crush answers `--version` with `crush version v1.0.0`. */
export const crushVersion = (output: string): string | undefined => firstSemver(output)

/** Does the tether's config layer reach the pane, or did the person's own variable / global folder win? */
export async function checkCrushLayer(env: Env = process.env, exists: (p: string) => Promise<boolean> = (p) => agentExecutor().run('exists', [p])): Promise<CheckResult> {
  const name = `camada de configuração do ${LABEL}`
  const kept = await crushLayerKept(env, exists)
  if (!kept) return { level: 'OK', name, detail: `o tether soma ao seu config os hooks de turno, o MCP e as skills, por ${ENV_CRUSH_GLOBAL_CONFIG}` }
  const why = kept.by === 'env' ? `${kept.what} já está definida no seu ambiente` : `existe ${kept.what} na sua pasta de configuração global`
  return {
    level: 'AVISO',
    name,
    detail: `${why}: o tether a respeita e abre o painel sem a sua camada, ou seja, sem MCP do tether, sem skills do tether e sem reporte de turno (o tether não percebe o fim dos turnos)`,
    hint: kept.by === 'env' ? `tire ${ENV_CRUSH_GLOBAL_CONFIG} do ambiente do tether` : 'a pasta global do Crush esconde-se atrás da variável do tether; o tether não lê nem troca o que há nela',
  }
}

/** The kit's checks (install, turn report) and the config layer one. */
export function crushDoctor(deps: CliDoctorDeps & { env?: Env; exists?: (p: string) => Promise<boolean> } = {}): (() => Promise<CheckResult>)[] {
  const [install, turn] = cliDoctor({ ...crushResolveSpec, label: LABEL, install: CRUSH_INSTALL_HINT, parseVersion: crushVersion, turnReport: { via: 'hooks', detail: 'hooks do slot (TurnStart, PermissionRequest, TurnEnd, Interrupt); em modo dev não há pedido de permissão' } }, deps)
  return [install!, turn!, () => checkCrushLayer(deps.env, deps.exists)]
}

export function activate(api: TetherDaemon): IDisposable[] {
  return [api.agents.register(crushAgent), ...crushDoctor().map((c) => api.doctor.register(c))]
}
