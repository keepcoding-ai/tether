// The agent contribution of a Claude-like CLI (src/agents/claude-like.ts): what claude and its forks register. Apart from
// claude-like.ts because it reads core/profile.ts, which loads the extensions while it loads: claude.ts must not reach it.
// core/profile.ts comes last and nothing here is a top-level value read at load: a host that enters through this module
// reaches the extensions (claude's daemon.ts calls claudeLikeAgent) while it is still loading.
import { CLAUDE_RESERVED_ARGS, DEV_CHANNELS_CONFIRM, DEV_CHANNELS_FLAG, SETTINGS_FLAG } from './claude-like.ts'
import { cliProfiles, envArgsVarOf } from './cli-kit/define.ts'
import { withMcpConfigFlag } from './mcp.ts'
import type { AgentContribution } from './registry.ts'
import { withLeadingArgs, type AgentSkills } from './skills.ts'
import type { AgentAdapter, LaunchPlan } from './types.ts'
import { UNSAFE_ARG } from '../core/profile.ts'

export { CLAUDE_RESERVED_ARGS, DEV_CHANNELS_CONFIRM, DEV_CHANNELS_FLAG } from './claude-like.ts'

/** `args` inserted where a Claude-like plan's own args begin (after the command's prefix: an npm shim's script). */
export function afterPrefix(plan: LaunchPlan, args: readonly string[]): LaunchPlan {
  return withLeadingArgs(plan, args, Math.max(0, plan.args.indexOf(SETTINGS_FLAG)))
}

/** Skills whose leading flag lands after the command's prefix (`node <script> --plugin-dir …`, never `node --plugin-dir …`). */
export function skillsAfterPrefix(skills: AgentSkills): AgentSkills {
  return {
    async inject(plan, bundle) {
      const at = Math.max(0, plan.args.indexOf(SETTINGS_FLAG))
      if (at === 0) return skills.inject(plan, bundle)
      const out = await skills.inject({ ...plan, args: plan.args.slice(at) }, bundle)
      return { ...out, args: [...plan.args.slice(0, at), ...out.args] }
    },
  }
}

export interface ClaudeLikeAgentSpec {
  adapter: AgentAdapter
  label: string
  skills: AgentSkills
  /** Reserved on top of CLAUDE_RESERVED_ARGS. */
  reservedArgs?: Record<string, string>
  /**
   * How the channels' flag reaches the command line. `leading` (Claude Code, a native binary): `channel`, first in the plan,
   * so the ronda and the agent door both get theirs. `after-prefix` (a CLI that may run as `node <script>`): `channelPlan`
   * only, after the prefix: the door's channel works and the ronda, whose args the core puts first, stays unavailable.
   */
  channels: 'leading' | 'after-prefix'
}

/**
 * The contribution of one Claude-like CLI: profiles `<name>` and `<name>-dev` (UNSAFE_ARG, read only when the profiles are
 * built: core/profile.ts reaches this module while it loads), env args `TETHER_<NAME>_ARGS`, hooks for the turn (no screen
 * heuristics), MCP by `--mcp-config` with HTTP servers, the development channels with their start dialog.
 */
export function claudeLikeAgent(spec: ClaudeLikeAgentSpec): AgentContribution {
  const name = spec.adapter.name
  const channelArgs = (servers: readonly string[]): string[] => [DEV_CHANNELS_FLAG, ...servers.map((s) => `server:${s}`)]
  return {
    name,
    adapter: spec.adapter,
    attention: { idle: false, bel: false },
    defaultProfiles: () => cliProfiles(name, spec.label, UNSAFE_ARG),
    reservedArgs: { ...CLAUDE_RESERVED_ARGS, ...spec.reservedArgs },
    envArgsVar: envArgsVarOf(name),
    // `--mcp-config <file>`: added to the project's own .mcp.json servers (the default; --strict-mcp-config would drop them).
    // `type: "http"` servers with `${VAR}` in their headers: the browser and the bridge come from the daemon, no process per pane.
    mcp: { inject: withMcpConfigFlag, http: true },
    skills: spec.skills,
    // The ronda's channel (src/daemon/ronda-channel.ts): a server of the daemon's own, not on the approved channels list, so the
    // development flag; it asks for a confirmation at every start, option 1 already selected.
    ...(spec.channels === 'leading'
      ? {
          channel: (server: string) => [DEV_CHANNELS_FLAG, `server:${server}`],
          // One arg with `=`: the variadic `--allowedTools` swallows nothing that follows it.
          toolLicense: (server: string) => [`--allowedTools=mcp__${server}`],
        }
      : { channelPlan: (plan: LaunchPlan, servers: readonly string[]) => afterPrefix(plan, channelArgs(servers)) }),
    channelConfirm: DEV_CHANNELS_CONFIRM,
  }
}
