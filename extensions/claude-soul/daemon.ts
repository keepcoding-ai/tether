// The claude-soul extension in tetherd (and in the CLI/main through src/agents/load.ts): Claude Code launched by the hands,
// with its model served by a Soul agent. The command line is
//   <hands> <profile args: the hands' connection, -H/-a/--config-dir> [--append-system-prompt=<the person's>] launch claude -- <the Claude-like plan's args>
// Without `--proxy` the agent is present (the hands adds its system prompt and the `myself` tool), as in led-claude; with no `-a` the
// hands takes its last connection or shows its list. Everything after `--` reaches claude untouched, so the plan is the claude
// engine's factory (src/agents/claude-like.ts) with the profile's args moved before `launch`; the person's `--append-system-prompt`
// goes to the hands, for the reason written in src/agents/led-claude.ts. The hands' own report (HANDS_SESSION_EVENTS/HANDS_SLOT_ID) stays off: claude's
// hooks report the session, and two reporters would double it. The hands runs claude with CLAUDE_CONFIG_DIR fixed at
// <its config folder>/launch/claude/home; the tether gives its hands <TETHER_HOME>/hands (setHandsDefaults), so the
// transcript is read from <TETHER_HOME>/hands/launch/claude/home.
import { join } from 'node:path'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import { claudeLikeAdapter, type ClaudeLikeSpec } from '../../src/agents/claude-like.ts'
import { claudeLikeAgent, skillsAfterPrefix } from '../../src/agents/claude-like-agent.ts'
import { pluginDirSkills } from '../../src/agents/cli-kit/index.ts'
import { ENV_HANDS_REPORT, ENV_HANDS_SLOT, HANDS_CONFIG_DIR_ENV, handsDataDir, resolveHandsLaunch, setHandsDefaults, type HandsCommand } from '../../src/agents/hands.ts'
import { tetherHome } from '../../src/core/paths.ts'
import { APPEND_PROMPT, takeAppendedPrompt } from '../../src/agents/led-claude.ts'
import type { AgentAdapter, PlanInput } from '../../src/agents/types.ts'
import type { Executor } from '../../src/exec/executor.ts'
import type { AgentContribution, TetherDaemon } from '../../src/daemon/ext-api.ts'
export { manifest } from './manifest.ts'

export const CLAUDE_SOUL = 'claude-soul'
const LABEL = 'Claude Code pelo hands'
/** The hands' subcommand that opens claude, and the separator after which every arg goes to claude as is. */
export const HANDS_LAUNCH_CLAUDE = ['launch', 'claude', '--'] as const

/** The CLAUDE_CONFIG_DIR the hands gives the claude it launches, under the config folder the tether gives the hands. */
export const HANDS_CLAUDE_HOME = join(handsDataDir(tetherHome()), 'launch', 'claude', 'home')

export const CLAUDE_SOUL_SPEC: ClaudeLikeSpec = {
  name: CLAUDE_SOUL,
  label: LABEL,
  // No one sets this variable: it only lets a test or a slot's env point elsewhere; the default is the hands' fixed folder (absolute).
  configDir: { env: 'TETHER_CLAUDE_SOUL_CONFIG_DIR', dir: HANDS_CLAUDE_HOME },
  projectDirName: '.claude',
  // The command is the hands, put by claudeSoulAdapter's plan; the inner plan's args are claude's alone.
  resolve: async () => ({ command: '', prefix: [] }),
}

/**
 * The adapter: the Claude-like plan with an empty profile args list (they are the hands' flags, never claude's), then
 * `<hands> <profile args> launch claude -- <plan args>`. `hands` is a seam for tests.
 */
export function claudeSoulAdapterWith(hands: (home: string, exec: Executor) => Promise<HandsCommand> = resolveHandsLaunch): AgentAdapter {
  const inner = claudeLikeAdapter(CLAUDE_SOUL_SPEC)
  return {
    ...inner,
    async plan(input: PlanInput) {
      const profileArgs = input.profile?.args ?? []
      const p = await inner.plan({ ...input, profile: input.profile ? { ...input.profile, args: [] } : input.profile })
      const { args, prompt } = takeAppendedPrompt(p.args)
      const base = await hands(input.home, input.exec ?? agentExecutor())
      const ownDir = input.profile?.env?.[HANDS_CONFIG_DIR_ENV]
      setHandsDefaults(p.env, input.home)
      if (ownDir) p.env[HANDS_CONFIG_DIR_ENV] = ownDir
      delete p.env[ENV_HANDS_REPORT]
      delete p.env[ENV_HANDS_SLOT]
      return { ...p, command: base.command, args: [...base.args, ...profileArgs, ...(prompt ? [`${APPEND_PROMPT}=${prompt}`] : []), ...HANDS_LAUNCH_CLAUDE, ...args] }
    },
  }
}

export const claudeSoulAdapter: AgentAdapter = claudeSoulAdapterWith()

export const claudeSoulAgent: AgentContribution = {
  ...claudeLikeAgent({
    adapter: claudeSoulAdapter,
    label: LABEL,
    // Claude's skills (the `tether` plugin by `--plugin-dir`, materialized under <home>/skills/claude), after `--`.
    skills: skillsAfterPrefix(pluginDirSkills({ agent: 'claude' })),
    // The core puts the ronda's channel first, where the hands would take it: only the door's channel, after `--`.
    channels: 'after-prefix',
  }),
  // No channel at all: the hands runs claude on an API key (no claude.ai login), and Claude Code then drops the development
  // channels ("Channels are not currently available") while its MCP stream still opens. Asking for one would make the door
  // count the pane as reachable inside and send it messages that never arrive; an undefined plan marks the run unchanneled
  // (door/mcp.ts `wakes`), so the delivery types into the terminal instead.
  channelPlan: () => undefined,
  // Retired: no one gets a profile of it any more (the one it had: src/core/motor-shown.ts RETIRED_PROFILE).
  defaultProfiles: () => [],
}

export function activate(api: TetherDaemon): IDisposable[] {
  return [api.agents.register(claudeSoulAgent)]
}
