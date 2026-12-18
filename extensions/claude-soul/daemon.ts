// The claude-soul extension in tetherd (and in the CLI/main through src/agents/load.ts): Claude Code launched by the soul-cli,
// with its model served by a Soul agent. The command line is
//   <soul> launch claude <profile args: the soul's flags, -a/-P/--config-dir...> -- <the Claude-like plan's args>
// Everything after `--` reaches claude untouched, so the plan is the claude engine's factory (src/agents/claude-like.ts) with
// the profile's args moved between `launch claude` and `--`. They go AFTER `launch` on purpose: a `--config-dir` there is the
// launch's (the folder claude uses as its config folder), while before `launch` it would be the soul's own folder; the soul's
// other global flags are read there all the same. The soul's own report (SOUL_SESSION_REPORT and kin) stays off: claude's hooks
// report the session, and two reporters would double it. The soul runs claude with CLAUDE_CONFIG_DIR fixed at
// <soul folder>/launch/claude/home (~/.soul by default), or at the profile's `--config-dir <folder>`: the transcript is read there.
import { isAbsolute, join, resolve } from 'node:path'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import { claudeLikeAdapter, type ClaudeLikeSpec } from '../../src/agents/claude-like.ts'
import { claudeLikeAgent, skillsAfterPrefix } from '../../src/agents/claude-like-agent.ts'
import { pluginDirSkills } from '../../src/agents/cli-kit/index.ts'
import { ENV_SOUL_REPORT, resolveSoulLaunch, type Command } from '../../src/agents/soul.ts'
import type { AgentAdapter, LookupOptions, PlanInput } from '../../src/agents/types.ts'
import type { Executor } from '../../src/exec/executor.ts'
import type { AgentContribution, TetherDaemon } from '../../src/daemon/ext-api.ts'
export { manifest } from './manifest.ts'

export const CLAUDE_SOUL = 'claude-soul'
const LABEL = 'Claude pela Soul'
/** The soul's subcommand that opens claude, and the separator after which every arg goes to claude as is. */
export const SOUL_LAUNCH_CLAUDE = ['launch', 'claude'] as const
export const SOUL_ARGS_END = '--'

/** The CLAUDE_CONFIG_DIR the soul gives the claude it launches, under the home folder (the soul's default folder is ~/.soul). */
export const SOUL_CLAUDE_HOME = join('.soul', 'launch', 'claude', 'home')
/** The variable that points the lookup elsewhere (tests, a slot's env); the profile's `--config-dir` is turned into it. */
export const ENV_CLAUDE_SOUL_CONFIG_DIR = 'TETHER_CLAUDE_SOUL_CONFIG_DIR'
/** The soul's own session-report variables: never inherited by the claude the soul launches. */
const SOUL_REPORT_ENV = [ENV_SOUL_REPORT, 'SOUL_CLI_SESSION_EVENTS', 'SOUL_CLI_SLOT_ID'] as const

/** The value of the last `--config-dir <folder>` / `--config-dir=<folder>` in the profile's args (the launch's: the claude folder). */
export function launchConfigDirOf(args: readonly string[] | undefined): string | undefined {
  let found: string | undefined
  for (let i = 0; i < (args?.length ?? 0); i++) {
    const a = args![i]!
    if (a === '--config-dir') { const v = args![i + 1]; if (v) { found = v; i++ } } else if (a.startsWith('--config-dir=') && a.length > 13) found = a.slice(13)
  }
  return found
}

/** The lookup options with the profile's `--config-dir` (relative: against the binding's folder, as the soul does against its cwd) as the config variable. */
function lookupWith(cwd: string, opts?: LookupOptions): LookupOptions | undefined {
  const dir = launchConfigDirOf(opts?.args)
  if (dir === undefined) return opts
  return { ...opts, env: { ...opts?.env, [ENV_CLAUDE_SOUL_CONFIG_DIR]: isAbsolute(dir) ? dir : resolve(cwd, dir) } }
}

export const CLAUDE_SOUL_SPEC: ClaudeLikeSpec = {
  name: CLAUDE_SOUL,
  label: LABEL,
  // The default is the soul's fixed folder; a profile's `--config-dir` replaces it at lookup time (lookupWith).
  configDir: { env: ENV_CLAUDE_SOUL_CONFIG_DIR, dir: SOUL_CLAUDE_HOME },
  projectDirName: '.claude',
  // The command is the soul, put by claudeSoulAdapter's plan; the inner plan's args are claude's alone.
  resolve: async () => ({ command: '', prefix: [] }),
}

/**
 * The adapter: the Claude-like plan with an empty profile args list (they are the soul's flags, never claude's), then
 * `<soul> launch claude <profile args> -- <plan args>`; the reads follow the profile's `--config-dir`. `soul` is a seam for tests.
 */
export function claudeSoulAdapterWith(soul: (home: string, exec: Executor) => Promise<Command> = resolveSoulLaunch): AgentAdapter {
  const inner = claudeLikeAdapter(CLAUDE_SOUL_SPEC)
  return {
    ...inner,
    async plan(input: PlanInput) {
      const profileArgs = input.profile?.args ?? []
      const p = await inner.plan({ ...input, profile: input.profile ? { ...input.profile, args: [] } : input.profile })
      const base = await soul(input.home, input.exec ?? agentExecutor())
      for (const name of SOUL_REPORT_ENV) delete p.env[name]
      return { ...p, command: base.command, args: [...base.args, ...SOUL_LAUNCH_CLAUDE, ...profileArgs, SOUL_ARGS_END, ...p.args] }
    },
    sessionExists: (binding, opts) => inner.sessionExists(binding, lookupWith(binding.cwd, opts)),
    title: (binding, opts) => inner.title(binding, lookupWith(binding.cwd, opts)),
    watchTitle: (binding, onTitle, intervalMs, opts) => inner.watchTitle!(binding, onTitle, intervalMs, lookupWith(binding.cwd, opts)),
    transcript: (binding, opts) => inner.transcript!(binding, lookupWith(binding.cwd, opts)),
  }
}

export const claudeSoulAdapter: AgentAdapter = claudeSoulAdapterWith()

export const claudeSoulAgent: AgentContribution = {
  ...claudeLikeAgent({
    adapter: claudeSoulAdapter,
    label: LABEL,
    // Claude's skills (the `tether` plugin by `--plugin-dir`, materialized under <home>/skills/claude), after `--`.
    skills: skillsAfterPrefix(pluginDirSkills({ agent: 'claude' })),
    // The core puts the ronda's channel first, where the soul would take it: only the door's channel, after `--`.
    channels: 'after-prefix',
  }),
  // No channel at all: the soul runs claude on an API key (no claude.ai login), and Claude Code then drops the development
  // channels ("Channels are not currently available") while its MCP stream still opens. Asking for one would make the door
  // count the pane as reachable inside and send it messages that never arrive; an undefined plan marks the run unchanneled
  // (door/mcp.ts `wakes`), so the delivery types into the terminal instead.
  channelPlan: () => undefined,
  // Empty args: the soul launches claude on its default agent.
  defaultProfiles: () => [{ id: 'claude-pela-soul', name: LABEL, agent: CLAUDE_SOUL, args: [], default: true }],
}

export function activate(api: TetherDaemon): IDisposable[] {
  return [api.agents.register(claudeSoulAgent)]
}
