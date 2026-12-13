// The openclaude extension in tetherd (and in the CLI/main through src/agents/load.ts): OpenClaude is the claude engine's
// factory (src/agents/claude-like.ts, claude-like-agent.ts) with its own data, and its doctor checks. What differs from
// Claude Code (fonte: hammer/study/openclaude 0.37): the `openclaude` executable (an npm shim, so `node <script>` on Windows),
// OPENCLAUDE_CONFIG_DIR or ~/.openclaude (it ignores CLAUDE_CONFIG_DIR), `.openclaude` in the project, the provider's
// CLAUDE_CODE_USE_* variables kept, and `--bare` reserved (it turns the hooks off).
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { claudeLikeAdapter, type ClaudeLikeSpec } from '../../src/agents/claude-like.ts'
import { claudeLikeAgent, skillsAfterPrefix } from '../../src/agents/claude-like-agent.ts'
import { cliDoctor, firstSemver, type CliDoctorDeps, type CliDoctorSpec } from '../../src/agents/cli-kit/doctor.ts'
import { pluginDirSkills, resolveCliCommand, type CliResolveSpec } from '../../src/agents/cli-kit/index.ts'
import type { AgentAdapter } from '../../src/agents/types.ts'
import type { AgentContribution, TetherDaemon } from '../../src/daemon/ext-api.ts'
import type { CheckResult } from '../../src/doctor.ts'
export { manifest } from './manifest.ts'

export const OPENCLAUDE = 'openclaude'
const LABEL = 'OpenClaude'
/** Env var with a full command line that wins over the PATH lookup (dev, tests). */
export const ENV_OPENCLAUDE_CMD = 'TETHER_OPENCLAUDE_CMD'
export const OPENCLAUDE_INSTALL_HINT = 'npm i -g @twigpine/openclaude'
/** README of 0.37: Node 24.22.1 or newer runs the CLI (the `node` on PATH, not the tether's Electron). */
export const OPENCLAUDE_MIN_NODE = '24.22.1'

/**
 * The provider's settings OpenClaude reads from CLAUDE* variables (src/utils/model/providers.ts, providerProfile.ts):
 * CLAUDE_CODE_USE_OPENAI/GEMINI/GITHUB/FOUNDRY/…, CLAUDE_CODE_DEFAULT_STARTUP_PROVIDER, CLAUDE_CODE_PROVIDER_PROFILE_*. (variable names: secret-guard:allow)
 * Every other CLAUDE* still goes (an inherited Claude Code session's variables).
 */
export const OPENCLAUDE_ENV_KEEP = /^CLAUDE_CODE_(USE_|DEFAULT_STARTUP_PROVIDER$|PROVIDER_PROFILE_)/i

/** The npm shim runs `bin/openclaude`, a node script without an extension (the kit reads only `.js` names from a shim). */
export const OPENCLAUDE_NPM_SCRIPT = 'node_modules/@twigpine/openclaude/bin/openclaude'

export const openclaudeResolveSpec: CliResolveSpec = { name: OPENCLAUDE, overrideVar: ENV_OPENCLAUDE_CMD, npmScript: OPENCLAUDE_NPM_SCRIPT }

export const OPENCLAUDE_SPEC: ClaudeLikeSpec = {
  name: OPENCLAUDE,
  label: LABEL,
  configDir: { env: 'OPENCLAUDE_CONFIG_DIR', dir: '.openclaude' },
  projectDirName: '.openclaude',
  envKeep: OPENCLAUDE_ENV_KEEP,
  resolve: (env, exec) => resolveCliCommand(openclaudeResolveSpec, env, {}, exec),
}

export const openclaudeAdapter: AgentAdapter = claudeLikeAdapter(OPENCLAUDE_SPEC)

export const openclaudeAgent: AgentContribution = claudeLikeAgent({
  adapter: openclaudeAdapter,
  label: LABEL,
  // `--bare` sets CLAUDE_CODE_SIMPLE and skips the hooks (main.tsx:906): the tether would lose the session and the turns.
  reservedArgs: { '--bare': 'desliga os hooks com que o tether registra a sessão e o fim de cada turno' },
  // The `tether` plugin by `--plugin-dir`, as Claude Code's, after the npm shim's script.
  skills: skillsAfterPrefix(pluginDirSkills({ agent: OPENCLAUDE })),
  // The core puts the ronda's channel first, where `node <script>` would take it: only the door's channel, after the prefix.
  channels: 'after-prefix',
})

const DOCTOR_SPEC: CliDoctorSpec = {
  ...openclaudeResolveSpec,
  label: LABEL,
  install: OPENCLAUDE_INSTALL_HINT,
  // `openclaude --version` prints "0.37.0 (OpenClaude)" (src/entrypoints/cli.tsx:366).
  parseVersion: (out) => /(\d+\.\d+\.\d+)\s*\(OpenClaude\)/.exec(out)?.[1],
  turnReport: { via: 'hooks', detail: 'os hooks do Claude Code (--settings)' },
}

const NODE_SPEC: CliDoctorSpec = {
  name: 'node',
  label: `node do ${LABEL}`,
  install: `instale o Node ${OPENCLAUDE_MIN_NODE} ou mais novo no PATH`,
  turnReport: { via: 'screen' },
}

const newer = (a: string, b: string): boolean => {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return true
}

/** The `node` that runs OpenClaude must be ≥ OPENCLAUDE_MIN_NODE (an older one is an ERRO; a missing one, an AVISO). */
export function checkOpenclaudeNode(install: CheckResult): CheckResult {
  if (install.level !== 'OK') return install
  const version = firstSemver(install.detail)
  if (!version || newer(version, OPENCLAUDE_MIN_NODE)) return install
  return { level: 'ERRO', name: install.name, detail: `${install.detail}: o ${LABEL} precisa do Node ${OPENCLAUDE_MIN_NODE} ou mais novo`, hint: NODE_SPEC.install }
}

/** The conductor rides on Claude Code's screen reading and TUI calibration, which no sonda checked on OpenClaude yet. */
export function checkOpenclaudeConductor(): CheckResult {
  return {
    level: 'AVISO',
    name: `condutor do ${LABEL}`,
    detail: 'leitura de tela, envio pela caixa e diálogo de confiança calibrados no Claude Code, sem sonda no OpenClaude',
    hint: 'send/answer/command do Tether para agentes podem errar nesta guia até a calibração; o reporte de turno pelos hooks não depende disso',
  }
}

/** install + version, the turn report, the node it runs on, and the conductor's calibration note. */
export function openclaudeDoctor(deps: CliDoctorDeps = {}): (() => Promise<CheckResult>)[] {
  const [nodeInstall] = cliDoctor(NODE_SPEC, deps)
  return [
    ...cliDoctor(DOCTOR_SPEC, deps),
    async () => checkOpenclaudeNode(await nodeInstall!()),
    async () => checkOpenclaudeConductor(),
  ]
}

export function activate(api: TetherDaemon): IDisposable[] {
  return [
    api.agents.register(openclaudeAgent),
    ...openclaudeDoctor().map((check) => api.doctor.register(check)),
  ]
}
