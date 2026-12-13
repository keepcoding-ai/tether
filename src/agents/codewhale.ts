// CodeWhale adapter (`codewhale`, npm package `codewhale`, a DeepSeek-family TUI in Rust): the first engine written on the
// agent CLI kit (src/agents/cli-kit). The contribution is in extensions/codewhale/daemon.ts.
//
// What the CLI offers the tether (codewhale 0.10.5; source read in references/code-whale, 0.8.46):
//   - no per-turn hook (session_end fires only when the TUI exits): the turn is read from the screen (turnByScreen);
//   - no session report either, so no binding is ever written and the slot does not resume by itself (`resumes` false). A
//     binding that does exist (written by hand or by a later report) is honoured with `--resume <id>`;
//   - MCP: config.toml's `mcp_config_path`, overridden by the env var CODEWHALE_MCP_CONFIG (DEEPSEEK_MCP_CONFIG in 0.8.46,
//     tui/src/config.rs apply_env_overrides). `--config <toml>` is NOT used: it REPLACES ~/.codewhale/config.toml (Config::load
//     reads only the given path, tui/src/config.rs resolve_load_config_path), and the user's provider and key live there;
//   - skills: `skills_dir`, overridden by CODEWHALE_SKILLS_DIR (DEEPSEEK_SKILLS_DIR). The fixed folders (~/.agents/skills,
//     ~/.claude/skills, ~/.codewhale/skills and the workspace's) keep loading: they do not hang on `skills_dir`.
// Both env vars are set under both names: 0.10.5 knows the CODEWHALE_ ones, the source still read only DEEPSEEK_.
//
// Finding the executable: the kit's resolver (TETHER_CODEWHALE_CMD, then the npm shim → `node <pkg>/bin/codewhale.js`, which
// spawns the native binary with stdio inherited and forwards signals).
import type { Binding } from '../core/event.ts'
import { canonicalDir } from '../core/paths.ts'
import { agentExecutor } from './agent-exec.ts'
import { cleanEnv } from './claude.ts'
import { resolveCliCommand, type CliResolveSpec } from './cli-kit/resolve.ts'
import { withColorSupport } from './termenv.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT, type AgentAdapter, type LaunchPlan, type PlanInput } from './types.ts'

export const CODEWHALE = 'codewhale'
export const ENV_CODEWHALE_CMD = 'TETHER_CODEWHALE_CMD'
/** The env vars that point codewhale at an MCP file (current name first, the DeepSeek-era name after). */
export const CODEWHALE_MCP_ENV = ['CODEWHALE_MCP_CONFIG', 'DEEPSEEK_MCP_CONFIG'] as const
/** The env vars that set codewhale's `skills_dir`. */
export const CODEWHALE_SKILLS_ENV = ['CODEWHALE_SKILLS_DIR', 'DEEPSEEK_SKILLS_DIR'] as const
/** The flag of the "codewhale-dev" profile: no approvals, no sandbox (alias `--yolo`). */
export const CODEWHALE_UNSAFE_ARG = '--full-access'

export const codewhaleResolveSpec: CliResolveSpec = { name: CODEWHALE, overrideVar: ENV_CODEWHALE_CMD }

/** `env` with every name of `names` set to `value` (a copy). */
export function withAll(env: Record<string, string>, names: readonly string[], value: string): Record<string, string> {
  return { ...env, ...Object.fromEntries(names.map((n) => [n, value])) }
}

async function plan(input: PlanInput): Promise<LaunchPlan> {
  const { slot, home, resume, extraArgs, profile } = input
  const cwd = await canonicalDir(resume ? resume.cwd : slot.cwd)
  // Inherited CLAUDE* vars belong to a Claude session that launched tether; codewhale does not need them.
  const env = withColorSupport(cleanEnv())
  Object.assign(env, profile?.env ?? {})
  env[ENV_SLOT] = slot.slotId
  env[ENV_AGENT] = CODEWHALE
  env[ENV_HOME] = home
  const { command, prefix } = await resolveCliCommand(codewhaleResolveSpec, env, {}, input.exec ?? agentExecutor())
  const args = [...prefix, ...(profile?.args ?? []), ...(resume ? ['--resume', resume.sessionId] : []), ...slot.args, ...extraArgs]
  return { command, args, cwd, env }
}

async function sessionExists(_binding: Binding): Promise<boolean | 'unknown'> {
  return 'unknown'
}

async function title(binding: Binding): Promise<string | undefined> {
  return binding.title
}

export const codewhaleAdapter: AgentAdapter = { name: CODEWHALE, resumes: false, plan, sessionExists, title }
