// Hermes adapter (`hermes`, Nous Research's Hermes Agent, a Python CLI; official installer `install.ps1`/`install.sh`, or `uv tool
// install hermes-agent`): an engine
// written on the agent CLI kit (src/agents/cli-kit), as codewhale. The contribution is in extensions/hermes/daemon.ts.
//
// What the CLI offers the tether (hermes 0.19.0; source read in a clone at 0505d2b4, notes in .tmp/cli-kit/hermes-install.md):
//   - interactive chat: bare `hermes` is `hermes chat` (hermes_cli/main.py main → _default_to_chat → cmd_chat). The chat runs
//     either the classic prompt_toolkit REPL (Python only) or the Ink TUI (Node, ui-tui, bootstrapped by `hermes postinstall`).
//     The choice (hermes_cli/main_tui_launch.py _resolve_use_tui): `--cli` wins, then `--tui`, then HERMES_TUI=1, then the
//     user's `display.interface` (default "cli"). The tether always passes `--cli`, so the pane never depends on Node nor on
//     what the user's config or env picked;
//   - one extra config layer per launch: HERMES_MANAGED_DIR names a folder whose config.yaml hermes deep-merges ON TOP of
//     <HERMES_HOME>/config.yaml, leaf by leaf, with `${VAR}` expanded from the process env (hermes_cli/managed_scope.py
//     get_managed_dir; hermes_cli/config.py _load_config_impl). HERMES_HOME stays the user's, so their .env keys, sessions
//     (state.db) and memory are read as always, and save_config strips managed leaves, so nothing of ours lands in their
//     config.yaml. The tether puts its MCP servers there (extensions/hermes/daemon.ts hermesMcp), unless the user already has
//     a managed scope (inherited HERMES_MANAGED_DIR, or /etc/hermes), which ours would hide. Skills stay out (skills.external_dirs
//     is a list: the managed one would replace the user's) and so does the turn hook (hooks need a consent file in the home);
//   - lazy installs off: tools/lazy_deps.py pip-installs missing optional packages on first use, and the TTS check of the tool
//     registry did that (`uv pip install edge-tts`) while the banner drew, hanging the pane. HERMES_DISABLE_LAZY_INSTALLS=1
//     (lazy_deps._allow_lazy_installs) turns them off unless the inherited env sets it; a profile env may turn them back on;
//   - no session report, so no binding is ever written and the slot does not resume by itself (`resumes` false). A binding
//     that does exist is honoured with `--resume <id>` (hermes then cds into the session's recorded folder, the binding's cwd);
//   - no cwd flag: the process cwd is the working folder;
//   - `--yolo` skips the dangerous-command approvals (the hermes-dev profile).
//
// Finding the executable: the kit's resolver (TETHER_HERMES_CMD, then PATH), plus, for a tetherd whose PATH lacks them, uv's
// tool bin folder (~/.local/bin, where `uv tool install` puts hermes.exe) and the official installer's (<HERMES_HOME>\bin, by
// default %LOCALAPPDATA%\hermes\bin: scripts/install.ps1 Publish-UserCommand).
import { homedir } from 'node:os'
import path from 'node:path'
import type { Binding } from '../core/event.ts'
import { canonicalDir } from '../core/paths.ts'
import { agentExecutor } from './agent-exec.ts'
import { cleanEnv } from './claude.ts'
import type { McpServers } from './cli-kit/mcp.ts'
import { resolveCliCommand, type CliResolveSpec } from './cli-kit/resolve.ts'
import { withColorSupport } from './termenv.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT, type AgentAdapter, type LaunchPlan, type PlanInput } from './types.ts'

export const HERMES = 'hermes'
export const ENV_HERMES_CMD = 'TETHER_HERMES_CMD'
/** Always first: the classic prompt_toolkit REPL, never the Node TUI. */
export const HERMES_CLI_ARG = '--cli'
/** The flag of the "hermes-dev" profile: no dangerous-command approvals. */
export const HERMES_UNSAFE_ARG = '--yolo'

/** The folder of hermes' extra config layer, merged over the user's config.yaml (the tether's per-slot MCP servers). */
export const ENV_HERMES_MANAGED_DIR = 'HERMES_MANAGED_DIR'
/** The managed scope hermes reads when HERMES_MANAGED_DIR is unset (an administrator's policy). */
export const HERMES_SYSTEM_MANAGED_DIR = '/etc/hermes'
/** Seals hermes' venv against lazy `pip install`s (tools/lazy_deps.py). */
export const ENV_HERMES_NO_LAZY_INSTALLS = 'HERMES_DISABLE_LAZY_INSTALLS'

type Env = Record<string, string | undefined>

/** Where the official installer publishes `hermes.exe`: <HERMES_HOME>\bin, and the default home's bin. */
export function hermesInstallerBinDirs(env: Env = process.env, home: string = homedir()): string[] {
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
  const dirs = [path.join(local, 'hermes', 'bin')]
  const hermesHome = env.HERMES_HOME?.trim()
  if (hermesHome) dirs.unshift(path.join(hermesHome, 'bin'))
  return [...new Set(dirs)]
}

export const hermesResolveSpec: CliResolveSpec = {
  name: HERMES,
  overrideVar: ENV_HERMES_CMD,
  extraDirs: [path.join(homedir(), '.local', 'bin'), ...hermesInstallerBinDirs()],
}

/** The install line the docs recommend (README.md "Windows (native, PowerShell)" and the Linux/macOS one-liner). */
export function hermesInstallHint(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32'
    ? 'no PowerShell: iex (irm https://hermes-agent.nousresearch.com/install.ps1)'
    : 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash'
}

/**
 * A managed scope the user already has, which a HERMES_MANAGED_DIR of ours would hide: an inherited HERMES_MANAGED_DIR
 * other than the slot's own folder `ownDir`, or the system folder. Undefined when there is none.
 */
export async function hermesAdminScope(env: Env, ownDir: string | undefined, exists: (p: string) => Promise<boolean>): Promise<string | undefined> {
  const set = env[ENV_HERMES_MANAGED_DIR]?.trim()
  if (set) return set === ownDir ? undefined : set
  return (await exists(HERMES_SYSTEM_MANAGED_DIR)) ? HERMES_SYSTEM_MANAGED_DIR : undefined
}

/**
 * The slot's config.yaml for hermes: `mcp_servers:` written as JSON (valid YAML). Hermes picks HTTP by `url` (with `headers`,
 * whose `${VAR}` it expands from its env) and stdio by `command`/`args`/`env`; it has no `type` nor `cwd`.
 */
export function hermesMcpConfig(servers: McpServers): string {
  const out: Record<string, Record<string, unknown>> = {}
  for (const [name, s] of Object.entries(servers)) {
    out[name] = s.url
      ? { url: s.url, ...(s.headers ? { headers: s.headers } : {}) }
      : { command: s.command, args: s.args ?? [], ...(s.env ? { env: s.env } : {}) }
  }
  return JSON.stringify({ mcp_servers: out }, null, 2) + '\n'
}

async function plan(input: PlanInput): Promise<LaunchPlan> {
  const { slot, home, resume, extraArgs, profile } = input
  const cwd = await canonicalDir(resume ? resume.cwd : slot.cwd)
  // Inherited CLAUDE* vars belong to a Claude session that launched tether; hermes does not need them.
  const env = withColorSupport(cleanEnv())
  if (env[ENV_HERMES_NO_LAZY_INSTALLS] === undefined) env[ENV_HERMES_NO_LAZY_INSTALLS] = '1'
  Object.assign(env, profile?.env ?? {})
  env[ENV_SLOT] = slot.slotId
  env[ENV_AGENT] = HERMES
  env[ENV_HOME] = home
  const { command, prefix } = await resolveCliCommand(hermesResolveSpec, env, {}, input.exec ?? agentExecutor())
  const args = [...prefix, HERMES_CLI_ARG, ...(profile?.args ?? []), ...(resume ? ['--resume', resume.sessionId] : []), ...slot.args, ...extraArgs]
  return { command, args, cwd, env }
}

async function sessionExists(_binding: Binding): Promise<boolean | 'unknown'> {
  return 'unknown'
}

async function title(binding: Binding): Promise<string | undefined> {
  return binding.title
}

export const hermesAdapter: AgentAdapter = { name: HERMES, resumes: false, plan, sessionExists, title }
