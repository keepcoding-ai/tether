// Claude Code in the hands of a Soul agent: opened by the hands without `--proxy`, so the agent is present (the hands adds the
// agent's system prompt and the `myself` tool, before the args it was given after `--`). The command line is
//   <hands> -H <address> -a <agentId> [--append-system-prompt=<the person's>] launch claude -- <the Claude-like plan's args>
// The plan is the claude engine's factory (claude-like.ts) and every arg of the profile, the slot and the launch is claude's. One
// exception: the person's `--append-system-prompt` goes to the hands, which puts it after the agent's own in the one flag claude
// takes; after `--` it would replace the agent's.
//
// Two users: the `led-claude` agent (extensions/hands/daemon.ts), whose slot's own args say who conducts, and a derived agent with
// a `conductor` (derived.ts). The hands' own report stays off: claude's hooks report the session, and two reporters would double
// it. The hands fixes claude's config folder, so the sessions are read from there (handsClaudeHome). It starts claude with a short
// list of variables (soul-cli src/commands/launch/child.ts): a profile's own env reaches the hands, not claude.
//
// Nothing at load reads an import, claude-like-agent.ts comes last, and what the hands extension calls at its own load is a function
// declaration: core/profile.ts reaches this module, and that extension, while it loads.
import { join } from 'node:path'
import type { SlotMeta } from '../core/event.ts'
import { tetherHome } from '../core/paths.ts'
import type { Executor } from '../exec/executor.ts'
import { agentExecutor } from './agent-exec.ts'
import { claudeLikeAdapter, type ClaudeLikeSpec } from './claude-like.ts'
import { pluginDirSkills } from './cli-kit/index.ts'
import { ENV_HANDS_REPORT, ENV_HANDS_SLOT, handsDataDir, resolveHandsLaunch, setHandsDefaults, type HandsCommand } from './hands.ts'
import { checkedLedBy, LED_CLAUDE, type LedBy } from './led-by.ts'
import type { AgentContribution } from './registry.ts'
import type { AgentAdapter, PlanInput } from './types.ts'
import { claudeLikeAgent, skillsAfterPrefix } from './claude-like-agent.ts'

/** The CLAUDE_CONFIG_DIR the hands gives the claude it launches, under the data folder the tether gives the hands. */
export function handsClaudeHome(home: string = tetherHome()): string {
  return join(handsDataDir(home), 'launch', 'claude', 'home')
}

/** Who conducts one launch, and the slot's own args that are claude's. An address or id that does not serve is refused by the plan. */
export type LeadOf = (slot: SlotMeta) => { by: Partial<LedBy>; args: string[] }

/**
 * `-H <address> -a <id>` among a slot's own args; the others stay claude's (which has neither option). The slot keeps its args for
 * its whole life, so a resume and a restart of tetherd find the same agent.
 */
export function leadInSlotArgs(slot: Pick<SlotMeta, 'args'>): { by: Partial<LedBy>; args: string[] } {
  const by: Partial<LedBy> = {}
  const args: string[] = []
  for (let i = 0; i < slot.args.length; i++) {
    const a = slot.args[i]!
    if (a === '--') { args.push(...slot.args.slice(i)); break }
    if (a === '-H') by.address = slot.args[++i]
    else if (a === '-a') by.agentId = slot.args[++i]
    else args.push(a)
  }
  return { by, args }
}

/** The args of a new pane with the same conductor as `slot`: who conducts and nothing more (the license is of one session, led-by.ts). */
export function sameLeadArgs(slot: Pick<SlotMeta, 'agent' | 'args'>): string[] {
  if (slot.agent !== LED_CLAUDE) return []
  const { by } = leadInSlotArgs(slot)
  return by.address !== undefined && by.agentId !== undefined ? ['-H', by.address, '-a', by.agentId] : []
}

export const APPEND_PROMPT = '--append-system-prompt'

/** `args` without `--append-system-prompt <text>` (or `=<text>`), and its text: the last one, as claude reads a repeated option. */
export function takeAppendedPrompt(args: readonly string[]): { args: string[]; prompt?: string } {
  const kept: string[] = []
  let prompt: string | undefined
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--') { kept.push(...args.slice(i)); break }
    if (a === APPEND_PROMPT) {
      prompt = args[++i]
      if (prompt === undefined) throw new Error(`${APPEND_PROMPT} precisa de um texto`)
    } else if (a.startsWith(`${APPEND_PROMPT}=`)) prompt = a.slice(APPEND_PROMPT.length + 1)
    else kept.push(a)
  }
  return prompt ? { args: kept, prompt } : { args: kept }
}

/** The Claude-like data of a conducted Claude Code. The folder is fixed (`path`): the hands sets it whatever the env says. */
export function ledClaudeSpec(name: string, label: string, home?: string): ClaudeLikeSpec {
  const dir = handsClaudeHome(home)
  return {
    name,
    label,
    configDir: { env: 'CLAUDE_CONFIG_DIR', dir, path: dir },
    projectDirName: '.claude',
    // The command is the hands, put by ledClaudeAdapter's plan; the inner plan's args are claude's alone.
    resolve: async () => ({ command: '', prefix: [] }),
  }
}

/** The adapter: the Claude-like plan of `spec` behind the hands, conducted by who `leadOf` says. `hands` is a seam for tests. */
export function ledClaudeAdapter(spec: ClaudeLikeSpec, leadOf: LeadOf, hands: (home: string, exec: Executor) => Promise<HandsCommand> = resolveHandsLaunch): AgentAdapter {
  const inner = claudeLikeAdapter(spec)
  return {
    ...inner,
    async plan(input: PlanInput) {
      const lead = leadOf(input.slot)
      const by = checkedLedBy(lead.by)
      const p = await inner.plan({
        ...input,
        slot: { ...input.slot, args: lead.args },
        // The agent's own args (`lead`) are claude's here, not a wrapper's: they go with the profile's.
        ...(input.profile ? { profile: { ...input.profile, lead: 0 } } : {}),
      })
      const { args, prompt } = takeAppendedPrompt(p.args)
      const base = await hands(input.home, input.exec ?? agentExecutor())
      // After the profile's env: the sessions are looked up in the tether's own data folder of the hands.
      setHandsDefaults(p.env, input.home)
      delete p.env[ENV_HANDS_REPORT]
      delete p.env[ENV_HANDS_SLOT]
      return {
        ...p,
        command: base.command,
        // `=`: the hands refuses a separate value that starts with `-`.
        args: [...base.args, '-H', by.address, '-a', by.agentId, ...(prompt ? [`${APPEND_PROMPT}=${prompt}`] : []), 'launch', 'claude', '--', ...args],
      }
    },
  }
}

/** The contribution of a conducted Claude Code: claude's, with its sessions in the hands' folder and no profile of its own. */
export function ledClaudeAgent(name: string, label: string, leadOf: LeadOf, home?: string): AgentContribution {
  const spec = ledClaudeSpec(name, label, home)
  return {
    ...claudeLikeAgent({
      adapter: ledClaudeAdapter(spec, leadOf),
      label,
      // After `--`, as every arg of claude's.
      skills: skillsAfterPrefix(pluginDirSkills({ agent: 'claude' })),
      channels: 'after-prefix',
    }),
    // No channel at all, for the reason written in extensions/claude-soul/daemon.ts: the hands runs claude on an API key, Claude Code
    // then drops the development channels, and the door would count the pane as reachable inside. It types into the terminal instead.
    channelPlan: () => undefined,
    defaultProfiles: () => [],
    // The parts keyed by agent name (the conductor, the context gauge) treat it as claude.
    derived: { base: 'claude', configDir: spec.configDir.path! },
  }
}
