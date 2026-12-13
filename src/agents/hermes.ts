// Hermes adapter (`hermes`, Nous Research's Hermes Agent, a Python CLI installed with `uv tool install hermes-agent`): an engine
// written on the agent CLI kit (src/agents/cli-kit), as codewhale. The contribution is in extensions/hermes/daemon.ts.
//
// What the CLI offers the tether (hermes 0.19.0; source read in a clone at 0505d2b4, notes in .tmp/cli-kit/hermes-install.md):
//   - interactive chat: bare `hermes` is `hermes chat` (hermes_cli/main.py main → _default_to_chat → cmd_chat). The chat runs
//     either the classic prompt_toolkit REPL (Python only) or the Ink TUI (Node, ui-tui, bootstrapped by `hermes postinstall`).
//     The choice (hermes_cli/main_tui_launch.py _resolve_use_tui): `--cli` wins, then `--tui`, then HERMES_TUI=1, then the
//     user's `display.interface` (default "cli"). The tether always passes `--cli`, so the pane never depends on Node nor on
//     what the user's config or env picked;
//   - no per-launch config: MCP servers, hooks and skill folders live only in <HERMES_HOME>/config.yaml (no flag or env names
//     another file). The tether neither edits that file nor points HERMES_HOME elsewhere (the user's keys and config live in
//     that home), so: no turn hook (the turn is read from the screen), no MCP, no skills — see extensions/hermes/daemon.ts;
//   - no session report, so no binding is ever written and the slot does not resume by itself (`resumes` false). A binding
//     that does exist is honoured with `--resume <id>` (hermes then cds into the session's recorded folder, the binding's cwd);
//   - no cwd flag: the process cwd is the working folder;
//   - `--yolo` skips the dangerous-command approvals (the hermes-dev profile).
//
// Finding the executable: the kit's resolver (TETHER_HERMES_CMD, then PATH), plus uv's tool bin folder (~/.local/bin, where
// `uv tool install` puts hermes.exe) for a tetherd whose PATH lacks it.
import { homedir } from 'node:os'
import path from 'node:path'
import type { Binding } from '../core/event.ts'
import { canonicalDir } from '../core/paths.ts'
import { agentExecutor } from './agent-exec.ts'
import { cleanEnv } from './claude.ts'
import { resolveCliCommand, type CliResolveSpec } from './cli-kit/resolve.ts'
import { withColorSupport } from './termenv.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT, type AgentAdapter, type LaunchPlan, type PlanInput } from './types.ts'

export const HERMES = 'hermes'
export const ENV_HERMES_CMD = 'TETHER_HERMES_CMD'
/** Always first: the classic prompt_toolkit REPL, never the Node TUI. */
export const HERMES_CLI_ARG = '--cli'
/** The flag of the "hermes-dev" profile: no dangerous-command approvals. */
export const HERMES_UNSAFE_ARG = '--yolo'

export const hermesResolveSpec: CliResolveSpec = { name: HERMES, overrideVar: ENV_HERMES_CMD, extraDirs: [path.join(homedir(), '.local', 'bin')] }

async function plan(input: PlanInput): Promise<LaunchPlan> {
  const { slot, home, resume, extraArgs, profile } = input
  const cwd = await canonicalDir(resume ? resume.cwd : slot.cwd)
  // Inherited CLAUDE* vars belong to a Claude session that launched tether; hermes does not need them.
  const env = withColorSupport(cleanEnv())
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
