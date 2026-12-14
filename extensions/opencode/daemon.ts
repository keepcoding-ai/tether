// The opencode extension in tetherd (and in the CLI/main through src/agents/load.ts): the agent declared with the agent CLI kit,
// and its doctor checks. The adapter's code stays in src/agents/opencode.ts, with the facts of the CLI it rests on.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { claimServers, defineCliAgent, parseMcpServers, skillsDirSkills, turnByReport } from '../../src/agents/cli-kit/index.ts'
import { cliDoctor, firstSemver, type CliDoctorDeps } from '../../src/agents/cli-kit/doctor.ts'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import {
  ENV_OPENCODE_CONFIG_CONTENT, OPENCODE, OPENCODE_INSTALL_HINT, OPENCODE_UNSAFE_ARG, mergeOpencodeContent, opencodeAdapter,
  opencodeResolveSpec, opencodeSkillAgents, withOpencodeContent,
} from '../../src/agents/opencode.ts'
import type { AgentMcp } from '../../src/agents/registry.ts'
import { skillsFor, type AgentSkills } from '../../src/agents/skills.ts'
import type { AgentContribution, TetherDaemon } from '../../src/daemon/ext-api.ts'
import type { CheckResult } from '../../src/doctor.ts'
export { manifest } from './manifest.ts'

const RESUME_REASON = 'o tether escolhe a sessão que o slot retoma'
const LABEL = 'OpenCode'

/**
 * The tether's MCP servers in OPENCODE_CONFIG_CONTENT (`mcp.servers.<name>`, v2 shape), merged over what the variable already
 * holds: nothing is written in the project or in ~/.config/opencode, and a server name the user already set there keeps the
 * user's. Stdio files from the extensions and, as claude and codex, the tether's own HTTP servers (`tether`, channels and agents_*): they arrive as `remote` with the Bearer header as `{env:VAR}`, so no secret is written in the content.
 */
export function opencodeMcp(io: { read?: (file: string) => Promise<string> } = {}): AgentMcp {
  const read = io.read ?? ((file: string) => agentExecutor().run('readText', [file]))
  return {
    http: true,
    async inject(plan, configFile, servers) {
      if (servers) claimServers(plan.mcpServers, configFile, servers) // a declared collision is refused before any read
      const own = parseMcpServers(await read(configFile))
      const mcpServers = claimServers(plan.mcpServers, configFile, servers ?? Object.keys(own))
      return { ...withOpencodeContent(plan, { servers: own }), mcpServers }
    },
  }
}

/**
 * The SKILL.md folders under <TETHER_HOME>/skills/opencode/skills, added to OPENCODE_CONFIG_CONTENT's `skills` list (the lists
 * of every config layer add up, so the user's own skills stay), and the skills' own agents as `agents.<name>` of the same
 * content (an agent of that name the user already has prevails).
 */
export function opencodeSkills(): AgentSkills {
  const dirs = skillsDirSkills({ agent: OPENCODE, deliver: { custom: (plan, dir) => withOpencodeContent(plan, { skills: [dir] }) } })
  return {
    async inject(plan, bundle) {
      const out = await dirs.inject(plan, bundle)
      const agents = opencodeSkillAgents(skillsFor(OPENCODE, bundle.skills))
      return Object.keys(agents).length ? withOpencodeContent(out, { agents }) : out
    },
  }
}

export const opencodeAgent: AgentContribution = defineCliAgent({
  adapter: opencodeAdapter,
  label: LABEL,
  // The slot's server plugin reports the turn (session.status busy = start, idle = done, permission.asked = waiting) of the
  // root sessions into <home>/slots/<slot>.attention, as Claude's hook: no screen heuristics.
  turn: turnByReport(),
  unsafeArg: OPENCODE_UNSAFE_ARG,
  reservedArgs: {
    '--session': RESUME_REASON,
    '-s': RESUME_REASON,
    '--continue': RESUME_REASON,
    '-c': RESUME_REASON,
    '--server': 'o tether lança o opencode com servidor próprio (--standalone), para valer o ambiente do painel',
  },
  mcp: opencodeMcp(),
  skills: opencodeSkills(),
  // No channel notifications: the ronda and the door's channel are unavailable to it; the door types into the pane.
})

type Env = Record<string, string | undefined>

/** opencode ≥ 2 (v1, `opencode-ai`, keeps MCP servers directly under `mcp` and plugins under `plugin`). */
export function checkOpencodeMajor(install: CheckResult): CheckResult {
  if (install.level !== 'OK') return install
  const version = firstSemver(install.detail)
  if (!version || Number(version.split('.')[0]) >= 2) return install
  return { level: 'ERRO', name: install.name, detail: `${install.detail}: versão 1, o tether precisa da 2`, hint: OPENCODE_INSTALL_HINT }
}

/** What of the user's own OPENCODE_CONFIG_CONTENT prevails over the tether's (the tether adds, never replaces). */
export function checkOpencodeContent(env: Env = process.env): CheckResult {
  const name = `${ENV_OPENCODE_CONFIG_CONTENT} do ${LABEL}`
  const value = env[ENV_OPENCODE_CONFIG_CONTENT]
  if (value === undefined || value.trim() === '') return { level: 'OK', name, detail: 'não definida: o tether põe nela MCP, skills e o plugin do painel' }
  // A dry merge with every kind of thing the tether adds, under the names its servers use (`tether`, `tether-*`).
  let userServers: string[] = []
  try {
    const parsed = JSON.parse(value) as { mcp?: { servers?: unknown } }
    const servers = parsed?.mcp?.servers
    if (servers && typeof servers === 'object' && !Array.isArray(servers)) userServers = Object.keys(servers).filter((n) => n === 'tether' || n.startsWith('tether-'))
  } catch { /* reported by the merge below */ }
  const probe = Object.fromEntries(['tether-probe', ...userServers].map((n) => [n, { command: 'x' }]))
  const { kept } = mergeOpencodeContent(value, { servers: probe, skills: ['x'], plugins: ['x'] })
  if (!kept.length) return { level: 'OK', name, detail: 'definida por você: o tether soma a ela os servidores MCP, as skills e o plugin, sem trocar nada seu' }
  if (kept.includes(ENV_OPENCODE_CONFIG_CONTENT)) {
    return { level: 'AVISO', name, detail: 'definida por você e não é um objeto JSON: o tether a deixa como está e o painel fica sem MCP, skills e reporte de turno', hint: `corrija o JSON de ${ENV_OPENCODE_CONFIG_CONTENT} ou tire a variável` }
  }
  return { level: 'AVISO', name, detail: `definida por você; o seu valor prevalece sobre o do tether em: ${kept.join(', ')}`, hint: 'o que o tether não pôs fica faltando no painel (servidor MCP, skills ou o plugin que reporta o turno)' }
}

/** The kit's checks (install with version ≥ 2, turn report) and the OPENCODE_CONFIG_CONTENT one. */
export function opencodeDoctor(deps: CliDoctorDeps & { env?: Env } = {}): (() => Promise<CheckResult>)[] {
  const [install, turn] = cliDoctor({ ...opencodeResolveSpec, label: LABEL, install: OPENCODE_INSTALL_HINT, turnReport: { via: 'plugin', detail: 'plugin do slot, session.status das sessões raiz' } }, deps)
  return [async () => checkOpencodeMajor(await install!()), turn!, async () => checkOpencodeContent(deps.env)]
}

export function activate(api: TetherDaemon): IDisposable[] {
  return [api.agents.register(opencodeAgent), ...opencodeDoctor().map((c) => api.doctor.register(c))]
}
